# Plan: increase miner support

## Context
`js/minerkill.js` stops only three miner shapes: CoinHive-like, Mineralt and Webminerpool. It scans `window` once, 2 s after `document_idle`. Most current miners never put their instance on `window`. Checked against their source on 2026-12-20:

| Family | Where the instance lives | Reachable by the `window` scan? | Protocol | Hashing |
|---|---|---|---|---|
| Nimiq (`nimiq/core-js`, archived, `Miner` deprecated) | `$.miner`; `$` is on `window` only if the site sets `window.$ = $` (nimiq/web-miner also has `window.app.$.miner`) | One level deep, and only then | Pool: WebSocket JSON keyed by `message` (`register`, `share`, `payout` / `settings`, `balance`, `registered`). Solo: Nimiq P2P | Argon2d wasm in Workers (`_nimiq_argon2_target`) |
| duco.js (`Axorax/duco.js`, npm `duco`) | `const miner = new Duco()` inside `<script type="module">` | No: module scope | The class only adds a hidden iframe (`id="duco-js-…"`, `src` `webminer.html?username=…`) and re-adds it when removed (`onRemoveCreateNew`). The official web miner's worker talks plain text to `wss://magi.duinocoin.com:14808`: `JOB,<user>,LOW`, then `GOOD`/`BAD` | Pure-JS SHA1 in Workers, no wasm |
| webturtle (`japakar/webturtle`, 2019) | Top-level `const miner = new TurtleMiner()` in a classic script: a global lexical binding, not a `window` property | No (reachable by name only) | Loads `easyhash.de/tkefrep/tkefrep.js`, a renamed Webminerpool (`EverythingIsLife`, `stopM`, `totalh`) | cn-pico wasm in Workers |
| opd-ai `WebMiner` (active, consent-based) | `window.webminer` (auto-init) and always `window.WebMiner.activeMiner` | Yes (`webminer`), and one level deep | Stratum `login` / `job` / `submit` over a WebSocket proxy | Blob-URL Worker, toy wasm exporting `randomx` |
| cpu-web-miner (`@marco_ciaramella/cpu-web-miner`) | ES module; `start`/`stop` are exports, socket and workers are module-private | No | socket.io to `wss://websocket-stratum-server.com`: `start` (`client: 'cpu-web-miner'`), `work`, `submit`, `hashrate` | `data:` URL Workers with inline Emscripten wasm (`_cwm_yespower`, `_cwm_ghostrider`, …) |

So shape detectors (Phase 2) reach only Nimiq (sometimes), opd-ai and webturtle-via-Webminerpool. duco.js and cpu-web-miner need the family-agnostic hooks (Phase 3) or filters.

The goal is to stop more of the miners actually deployed, counted by family, which means measuring first. The user said yes to three things: running an HTTP Archive BigQuery query (if the dry run is cheap), adding a family-agnostic check, and blocking consent-based miners too. The last one was reversed on 2026-12-25: miners that ask for consent themselves are left alone for now (see "Later: consent-based miners").

Work goes on a new branch, `feat/more-miners`. There are four phases, each its own commit or PR.

## Phase 0: Measure (runs in parallel with Phase 1)
1. Signature list: Coinhive `.Anonymous(`, `_siteKey`, `startMining(` and `throttleMiner`, `startWork`/`stopWork` and `_nimiq_argon2_target` (Nimiq), `new Duco(`, `duco-js-`, `webminer.html?username=`, `magi.duinocoin.com`, `JOB,` (Duino), `TurtleMiner`, `EverythingIsLife`/`stopM`, `easyhash.de` (webturtle), `WebMiner.activeMiner`/`isMining`/`webminer_consent` (opd-ai), `cwm_` and `websocket-stratum-server.com` (cpu-web-miner), stratum and Coinhive messages (`"login"`, `"auth"`, `"job"`, `"submit"`), and cryptonight/RandomX wasm names.
2. HTTP Archive: run a `bq query --dry_run` on the latest crawl's response bodies (sampled table first) to get the cost, and report it before running for real. I need the user's GCP project ID and a `! gcloud auth login`. gcloud is not installed yet.
3. Add the free sources: script URLs implied by `assets/filters.txt` and the sites in open issues #41, #43, #44 and #57.
   - Fetched from Wayback Machine captures and classified by signature, as text only. Wayback blocks an IP for about an hour when rushed, so the collector runs serially with a few seconds between requests.
   - Issue sites as archived near each report date:
     - #41 mine4.com loads `mine4.com/stratum/miner.php?u=…`.
     - #43 thepiratebay.org/recent (Dec 2019) loads `static/js/tpb.js` (already filtered) and `static/si0Eim0u/ad-scroll.js`.
     - #44 webmine.cz is the provider's homepage with no miner on it; its miner and sockets are already filtered.
     - #57 cryptotabbrowser.com has only marketing and tracking scripts: it advertises a mining browser and has no miner in the page.
4. Output: `docs/miner-census.md`, a table of family, share, signature and whether we cover it. `docs/` is already in the webExt ignore list, so it stays out of the package. This table decides which detectors Phase 2 adds.

**Status:** done (`docs/miner-census.md`). Step 2 ran on 2026-12-24 in the BigQuery sandbox: no miner in the 10k-page sample; across the full crawl only cpu-web-miner (5 sites, socket not in `filters.txt`) and dead Coinhive copies. The Webminerpool count is noisy and needs a rerun in January.

## Phase 1: Refactor the detection layer (no change in behaviour)
**`js/minerkill.js`**
- Replace the three copied blocks with a `DETECTORS` array of `{label, match(obj), stop(obj)}` and one scan loop over the `window` globals.
- Keep `'webkitStorageInfo'` skipped and keep the per-global `try`/`catch`.
- Keep `triggerMblockEvent`.
- Still one file, one IIFE. Splitting it into several page-world files would need a shared global that the page can see and tamper with.

**`test/unit/utils.test.mjs`**
- The label-sync test greps for `triggerMblockEvent('…')`. Change it to read the `label:` entries of `DETECTORS`.

**New: `test/unit/minerkill.test.mjs`**
- Run `js/minerkill.js` in `node:vm` with a fake `globalThis`, `document.dispatchEvent`, `CustomEvent` and a controllable `setTimeout`.
- Assert which fakes get stopped and nulled, and which labels are dispatched.
- Cover the current three families and the look-alike from `test/browser/scenarios.mjs:55-62`. This becomes the cheap test harness for every new detector.

**Done when:** `npm test`, `npm run test:browser` and `npm run test:firefox` pass unchanged.

**Status:** done on branch `refactor/minerkill-detectors` (commit `0db01d5`); all of the above pass, lint has only the known warnings.

## Phase 2: Shape detectors for the families the census ranks highest
- Candidates, checked against source:
  - Nimiq: `startWork` and `stopWork` functions, `typeof working === 'boolean'`, `typeof hashrate === 'number'`, plus `throttleWait` or `numBlocksMined`. `working` and `hashrate` are prototype getters, so check with `typeof`, not `hasOwnProperty` or `Object.keys`. Found one level deep (`$.miner`), two on nimiq/web-miner (`app.$.miner`). Stop with `stopWork()`. Low priority: the library is archived, and its README says Nimiq PoS has launched.
  - opd-ai `WebMiner`: `isMining`, `getStats`, `stop`, `pauseMining` functions, boolean `mining`, object `stats`. Check `window.webminer` and `WebMiner.activeMiner`.
  - webturtle: no `window` instance, but the miner it loads is a renamed Webminerpool. Detect its globals (`EverythingIsLife`, `stopM`, `totalh`) and stop with `stopM()`. Optionally probe the name `miner` for a `TurtleMiner` (`wallet` and `workerName` strings, `fixedDiff` number, `report`/`dump` functions); this only works if the MAIN-world content script shares the page's global lexical scope, so check that first.
  - duco.js: dropped as a shape detector, because the instance lives in a module. Handle it in Phase 3 and with filters.
- Each detector requires several distinctive members, not a generic `stop` or `start`. False positives from too-loose shapes caused issues #5 (React) and #21 (googletag).
- Scan one level into object-valued globals, for miners held on a namespace like `$.miner` or `WebMiner.activeMiner`.
- Rescan more than once, at `load` and then a few times with back-off, instead of only once at 2 s.
- For each detector:
  - add its label to `utils.INLINE_LABELS` in `js/utils.js`, or the background drops it (`js/background.js:514`)
  - add a fake and a look-alike to the unit test, and to the `/` page and `MINER_STATE` in `test/browser/scenarios.mjs`
  - update the label lists in the e2e asserts (`scenarios.mjs:262-312`) and in `test/unit/background.test.mjs:457`

**Status:** first part done on branch `feat/more-detectors` (commit `017b7ac`, based on `refactor/minerkill-detectors`). `npm test`, `npm run test:browser`, `npm run test:firefox` (stable and ESR) pass; lint has only the known warnings.
- Webminerpool forks: the archived perfekt.js files and `tkefrep.js` show two lineages. perfekt keeps `stopMining`/`totalhashes` but has `addWorkers` and `EverythingIsBinary`/`PerfektStart`. tkefrep renames them to `addW`, `EverythingIsLife`, `stopM`, `totalh`. Every one keeps `removeWorker`, `deleteAllWorkers`, `informWorker`, `on_servermsg`, `on_workermsg`, so the new detector matches those five and stops with `stopMining`, `stopM`, or else `deleteAllWorkers()`. Same label as Webminerpool. This also covers webturtle, so the `TurtleMiner` probe is dropped. Caveat: in the obfuscated forks the functions are assigned in encrypted code. That they end up on `window` as functions follows from their top-level `var` declarations, but it hasn't been seen at runtime.
- Webminerpool's API is top-level functions, so the miner is the global object itself. The old scan only reached it through `window`/`self`/`frames` (nulling `self` on the way). The global object is now checked directly, by the Webminerpool detectors only, because the other shapes could match the window's native `stop()`. The aliases are skipped.
- opd-ai `WebMiner`: label `WebMiner (inline)`. Removed again on 2026-12-25 (consent-based).
- One-level scan: own data properties of each global, no getters, no arrays, at most 1000 keys.
- Rescans after 2, 5, 10, 30 and 60 s (cumulative 107 s), and on `load` if injected earlier. Each object is reported once; a rescan stops a restarted miner again.
- CryptoLoot (commit `7ff2aef`): seven builds decoded as text (see the census). The CoinHive detector matches all of them. Its code calls the instance by the bare name `miner`, so `minerkill.js` now also looks up a top-level `let`/`const miner` by name. The MAIN-world script shares the page's global lexical scope in Chromium, Firefox and Firefox ESR, which answers the webturtle question above: `const miner` is reached that way too.
- Nimiq (commit `7b31917`): `startWork`/`stopWork` and the prototype getters `working` (boolean), `hashrate` (number) and `throttleWait` or `numBlocksMined` (number), as read from core-js `Miner.js`/`BasePoolMiner.js`. Stopped with `stopWork()`, plus `disconnect()` for pool miners, because they reconnect to the pool by themselves otherwise. Found as `$.miner` (nimiq/web-miner and wp-nimiq both set `window.$`). Label `Nimiq (inline)`. The archived core-js README confirms the move to proof-of-stake.
- Phase 2 is complete.

## Phase 3: Family-agnostic check
**`js/minerkill.js`** now runs at `document_start`, so hooks are in place before page scripts run:
- **WebSocket:** wrap `WebSocket.prototype.send`. Parse and check each message (not a substring match), close the socket and report `Stratum miner (inline)` when it is one of these:
  - stratum JSON-RPC `login`/`submit` (opd-ai and most Monero proxies)
  - Coinhive `auth`/`submit`
  - Nimiq pool JSON `message: 'register'` with `mode`, `address` and `deviceId`, or `message: 'share'`
  - a socket.io frame `42["start",{…"client":"cpu-web-miner"…}]`, or `42["submit",…]` on a socket that sent such a `start`
  - Duino plain text `JOB,<user>,…`
- **Workers and WebAssembly:** wrap `WebAssembly.instantiate`/`compile` and `Worker`. Flag modules whose imports or exports show miner hashing (for example `cryptonight_hash`, `cn_`, `randomx`, `_nimiq_argon2_target`, `_cwm_`) and terminate their workers.
  - Caveat: miners hash inside Workers, and `minerkill.js` doesn't run there. So a page-world `WebAssembly` hook sees nothing for most families. The `Worker` wrapper has to judge the worker by its script instead: `data:` URLs (cpu-web-miner) can be decoded and checked for `cwm_`. Blob URLs (opd-ai) need `URL.createObjectURL` wrapped to remember the blob. Plain URLs are left to the filters.
  - The same goes for sockets opened inside a Worker. The official Duino web miner opens its socket in `worker.js`, so the `send` hook won't see `JOB,`. Cover Duino with filters for `magi.duinocoin.com` and `*/webminer.html?username=*` instead; removing the `duco-js-…` iframe doesn't help, because duco.js re-adds it.
- Report through `triggerMblockEvent`, so the labels and the forged-label protection are unchanged.
- The scan from Phase 2 keeps running after `DOMContentLoaded`.

**`js/background.js` `minerKillScript()`:** set `runAt: 'document_start'`. Keep the single `MINERKILL_ID` registration. The existing update-in-place path in `applyMinerKill()` moves current installs over without a gap. Change the expected `runAt` in `test/unit/background.test.mjs:314`.

**Status:** done on branch `feat/agnostic-hooks` (commit `2881ebb`, based on `feat/more-detectors`). `npm test`, `npm run test:browser`, `npm run test:firefox` (stable and ESR) pass. Lint now has 11 warnings: the new one is `COINMINER_USAGE_DETECTED` on the signature regex in `minerkill.js`, the same warning the filter lists already raise. What differs from the plan above:
- Labels: `Miner socket (inline)` and `Miner worker (inline)`, not `Stratum miner (inline)`. Not every protocol is stratum.
- Messages that count: a stratum `login` only with `login`, `pass` and `agent` (an app's own `login` with a user name and password is left alone); `submit` only with a share (`job_id`, hex `nonce`, 64-hex `result`); `mining.subscribe`/`authorize`/`submit`; Coinhive `auth` with `site_key` and `type`, or a share; the Webminerpool `handshake` (`login`, `pool`, `version`) and `solved` share, which the plan did not list; Nimiq `register`; cpu-web-miner `start`; Duino `JOB,`. Messages longer than 4 KiB are skipped.
- The stateful checks (Nimiq `share`, a cpu-web-miner `submit` after `start`) are dropped. The hook is in place before the first message, so the login or `start` already closes the socket.
- A miner socket runs a scan at once, so a known family is also stopped by its own `stop()`, which ends its workers. Workers are terminated only when they are known to be miners (their script, below). A first version terminated every Worker of the page; the user decided against that collateral (2026-12-24). The cost: an unknown miner caught only by its socket can keep hashing its last job.
- Worker scripts: `data:` URLs are decoded, and `blob:` URLs are read from the Blob remembered by `URL.createObjectURL` (media blobs skipped, revoked URLs forgotten, at most 100). Signatures: `cryptonight_hash`, `cn_slow_hash`, `hash_cn`, `_cwm_*`, `_nimiq_argon2_target`. opd-ai's `randomx` is too generic for a script search, and the miner is left alone anyway (consent-based).
- The page-world `WebAssembly` hook is dropped. No family hashes in the main thread.
- The hooks are Proxies of the native functions, so `toString`, `name` and `length` still look native, and builtins (`Reflect.apply`, `JSON.parse`, `atob`, `Blob.prototype.text`, the native `close`/`terminate`) are taken before page scripts run. A page can still get a clean `WebSocket` from a same-origin iframe, since `allFrames` is false.
- Scans also run on `DOMContentLoaded`.
- e2e: the test server accepts sockets to `/pool` and `/chat` and records their text messages. `/hooks` checks that the pool login never arrives and the chat login does; `/workers` checks the `data:` and `blob:` miner workers and a plain one.

**Open item:** `allFrames: false` means miners in iframes are still only caught by the blocklist. Change it only if the census shows iframe miners are common. duco.js is one: it mines in a same-origin `webminer.html` iframe.

## Phase 4: False-positive check and docs
- New `test/browser/fp-crawl.mjs` (manual, not in CI):
  - load the top ~300 sites (Tranco list) in Chromium with the extension
  - log every `minerBlocked` event
  - expect zero
- In particular, check that ordinary WebSocket traffic and ordinary wasm (video codecs, games, Figma-style apps) are left alone.
- README "How does it work?": describe the families, the protocol check and the `document_start` hook.

**Status:** done on branch `feat/agnostic-hooks` (commits `aabf2f8` and `6818abc`). All suites pass in Chromium, Firefox and Firefox ESR; lint has 11 warnings, as after Phase 3.
- `test/browser/fp-crawl.mjs` uses a fresh tab per site, because a site's late redirect (vimeo.com → `/de`) interrupted the next site's load in a reused tab. Pop-ups are closed. A site's result is the labels the background recorded for its tab, which is what the popup shows, so a page can't hide a kill by replacing `console.log`. A local page with a fake CoinHive was the positive control (reported, exit code 1).
- The default is the top 400 Tranco entries, because many of them are CDN and API hosts without a page.
- **Run of 2026-12-23** (Tranco list `WNLP9`, 20 s per site): 261 sites loaded, including a retry of 114 that failed when the connection dropped. The rest are hosts without a page, dead names or bot walls. A loaded page still counts if it turned out to be a bot wall.
  - **One false positive: amplitude.com.** `window.engagement` is Amplitude's queue stub, a Proxy that returns a function for every name. It matched the Webminerpool-fork shape (five functions); the scan called `stopMining()` on it and set `window.engagement` to null. `check()` now skips any object that answers a random member name (`aabf2f8`, with a unit test and a queue stub among the e2e look-alikes). On the retry amplitude.com had nothing.
  - No other inline kill, and no request blocked by the filters.
- `test/browser/fp-sites.txt`: 39 sites heavy on WebSockets, Workers and wasm (exchanges with live prices, WhatsApp/Telegram web, lichess, chess.com, .io games, Jitsi, block explorers, squoosh, photopea, ffmpeg.wasm, vscode.dev, StackBlitz, Pyodide, Figma, Canva, …), 30 s each: 37 loaded, zero kills. earth.google.com timed out; v86 moved to `copy.sh/v86/` (list fixed after the run).
- README "How does it work?" describes the blocklist, the shape detectors and rescans, and the socket and worker hooks.

### Coverage against the census
| Family | Covered by |
|---|---|
| Coinhive (official) and clones, CryptoNoter | CoinHive detector, protocol (`auth`, shares), blocklist |
| CryptoLoot | CoinHive detector (all 7 decoded builds), lexical `miner`, blocklist |
| Webminerpool and its forks (perfekt, tkefrep), webturtle | Webminerpool and fork detectors, protocol (`handshake`, `solved`), blocklist |
| Mineralt | Mineralt detector, blocklist |
| Nimiq | Nimiq detector, protocol (`register`) |
| opd-ai WebMiner | left alone on purpose (consent-based). Its login goes out from a socket inside its own Worker, which the `send` hook does not see |
| cpu-web-miner | protocol (socket.io `start`), `data:` worker signature (`_cwm_*`) |
| Unidentified obfuscated wasm miner (34 hosts) | blocklist only (host entries and `*n.2.1.js*` wildcards). Names are encrypted, so no shape; whether its socket messages match a known protocol is unknown |
| duco.js / Duino | blocklist: `*/webminer.html?username=*` (the hidden iframe), `*/js/webminer/worker-*.js*`, `wss://server.duinocoin.com/ws*` (the worker's socket bridge, web miner v5.4), `server.duinocoin.com/legacy_job*` (its HTTP fallback), `wss://magi.duinocoin.com/*`. The rest of `server.duinocoin.com` is the wallet and API and stays reachable. Not covered inline: the miner runs in an iframe and opens its socket in a Worker. The `JOB,` check only helps a Duino miner that sends from the page |
| JSEcoin, webmine.cz, single-host miners, mine4.com (#41) | blocklist only (mine4.com not even that) |

The plan's `wss://magi.duinocoin.com:14808` was out of date: the live worker (`worker-k9p2.js`, checked 2026-12-23) talks to `wss://server.duinocoin.com/ws` and falls back to HTTP `legacy_job`. Duino filters added on `feat/agnostic-hooks`.

Done: a filter for `websocket-stratum-server.com` (`163d572`). Still open: the Webminerpool rerun of the HTTP Archive query, and `allFrames`.

## Later: consent-based miners
Miners that ask for consent themselves (opd-ai/webminer) are not detected for now. Existing blocklist entries stay, `authedmine.com` included. To look at later: block them by default and let the user allow them.
- **Reuse the site whitelist.** It already turns MinerBlock off for one exact site. Little work, but it allows every miner on that site.
- **Allow by family**, as a global option or per site. More precise, but a page can imitate a consent-based miner's shape, so the check must not become a way around the other detectors.

## Verification
- Every phase: `npm test` (rules check, unit tests including the new `minerkill.test.mjs`), `npm run test:browser`, `npm run test:firefox` (stable and ESR), `npm run lint` (only the known warnings).
- Phase 2 and 3 e2e: real miner pages served by the test server. That means a fake stratum WebSocket server in `startServer()` (`scenarios.mjs`) that the test page talks to, and asserts that the socket is closed and the label shows in the popup and on the badge.
- Phase 4: the FP crawl shows zero events. Then check coverage against the census table: every family the census ranks highest is covered, and the uncovered ones are listed with the reason.

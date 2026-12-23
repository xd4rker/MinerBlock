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

The goal is to stop more of the miners actually deployed, counted by family, which means measuring first. The user said yes to three things: running an HTTP Archive BigQuery query (if the dry run is cheap), adding a family-agnostic check, and blocking consent-based miners too.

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

**Status:** steps 1, 3 and 4 done for the free sources (`docs/miner-census.md`). Step 2, the HTTP Archive query, still waits on gcloud (not installed as of 2026-12-21) and the GCP project ID.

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
- opd-ai `WebMiner`: label `WebMiner (inline)`.
- One-level scan: own data properties of each global, no getters, no arrays, at most 1000 keys.
- Rescans after 2, 5, 10, 30 and 60 s (cumulative 107 s), and on `load` if injected earlier. Each object is reported once; a rescan stops a restarted miner again.
- CryptoLoot (commit `7ff2aef`): seven builds decoded as text (see the census). The CoinHive detector matches all of them. Its code calls the instance by the bare name `miner`, so `minerkill.js` now also looks up a top-level `let`/`const miner` by name. The MAIN-world script shares the page's global lexical scope in Chromium, Firefox and Firefox ESR, which answers the webturtle question above: `const miner` is reached that way too.
- Nimiq (commit `7b31917`): `startWork`/`stopWork` and the prototype getters `working` (boolean), `hashrate` (number) and `throttleWait` or `numBlocksMined` (number), as read from core-js `Miner.js`/`BasePoolMiner.js`. Stopped with `stopWork()`, plus `disconnect()` for pool miners, because they reconnect to the pool by themselves otherwise. Found as `$.miner` (nimiq/web-miner and wp-nimiq both set `window.$`). Label `Nimiq (inline)`. The archived core-js README confirms the move to proof-of-stake.
- Phase 2 is complete. Next: Phase 3.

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

**Open item:** `allFrames: false` means miners in iframes are still only caught by the blocklist. Change it only if the census shows iframe miners are common. duco.js is one: it mines in a same-origin `webminer.html` iframe.

## Phase 4: False-positive check and docs
- New `test/browser/fp-crawl.mjs` (manual, not in CI):
  - load the top ~300 sites (Tranco list) in Chromium with the extension
  - log every `minerBlocked` event
  - expect zero
- In particular, check that ordinary WebSocket traffic and ordinary wasm (video codecs, games, Figma-style apps) are left alone.
- README "How does it work?": describe the families, the protocol check and the `document_start` hook.

## Verification
- Every phase: `npm test` (rules check, unit tests including the new `minerkill.test.mjs`), `npm run test:browser`, `npm run test:firefox` (stable and ESR), `npm run lint` (only the known warnings).
- Phase 2 and 3 e2e: real miner pages served by the test server. That means a fake stratum WebSocket server in `startServer()` (`scenarios.mjs`) that the test page talks to, and asserts that the socket is closed and the label shows in the popup and on the badge.
- Phase 4: the FP crawl shows zero events. Then check coverage against the census table: every family the census ranks highest is covered, and the uncovered ones are listed with the reason.

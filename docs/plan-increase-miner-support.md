# Plan: increase miner support

## Context
`js/minerkill.js` stops only three miner shapes: CoinHive-like, Mineralt and Webminerpool. It scans `window` once, 2 s after `document_idle`. Research showed that most current miners never put their instance on `window`:
- Nimiq keeps it on `$.miner`.
- duco.js and webturtle keep it in a `const miner`.
- cpu-web-miner is an ES module with no stop function.

The goal is to stop more of the miners actually deployed, counted by family, which means measuring first. The user said yes to three things: running an HTTP Archive BigQuery query (if the dry run is cheap), adding a family-agnostic check, and blocking consent-based miners too.

Work goes on a new branch, `feat/more-miners`. There are four phases, each its own commit or PR.

## Phase 0: Measure (runs in parallel with Phase 1)
1. Signature list: Coinhive `.Anonymous(`, `_siteKey`, `startMining(` and `throttleMiner`, `startWork`/`stopWork` (Nimiq), `new Duco(`, `TurtleMiner`, `WebMiner`/`isMining`, stratum and Coinhive messages (`"login"`, `"auth"`, `"job"`, `"submit"`), and cryptonight/RandomX wasm names.
2. HTTP Archive: run a `bq query --dry_run` on the latest crawl's response bodies (sampled table first) to get the cost, and report it before running for real. I need the user's GCP project ID and a `! gcloud auth login`. gcloud is not installed yet.
3. Add the free sources: script URLs implied by `assets/filters.txt` and the sites in open issues #41, #43, #44 and #57.
4. Output: `docs/miner-census.md`, a table of family, share, signature and whether we cover it. `docs/` is already in the webExt ignore list, so it stays out of the package. This table decides which detectors Phase 2 adds.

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

## Phase 2: Shape detectors for the families the census ranks highest
- Candidates from the docs:
  - Nimiq: `startWork`, `stopWork`, boolean `working`, `hashrate`, also checked on nested objects like `$.miner`
  - duco.js: `running`, `stop`, `start`, `startAfter`, `stopAfter`
  - webturtle: `TurtleMiner` instances with `start`, `stop`, `report`, `wallet`
  - opd-ai `WebMiner`: `isMining`, `getStats`, `stop`, `pauseMining`
- Each detector requires several distinctive members, not a generic `stop` or `start`. False positives from too-loose shapes caused issues #5 (React) and #21 (googletag).
- Scan one level into object-valued globals, for miners held on a namespace like `$.miner`.
- Rescan more than once, at `load` and then a few times with back-off, instead of only once at 2 s.
- For each detector:
  - add its label to `utils.INLINE_LABELS` in `js/utils.js`, or the background drops it (`js/background.js:514`)
  - add a fake and a look-alike to the unit test, and to the `/` page and `MINER_STATE` in `test/browser/scenarios.mjs`
  - update the label lists in the e2e asserts (`scenarios.mjs:262-312`) and in `test/unit/background.test.mjs:457`

## Phase 3: Family-agnostic check
**`js/minerkill.js`** now runs at `document_start`, so hooks are in place before page scripts run:
- **WebSocket:** wrap `WebSocket.prototype.send`. When a socket sends stratum `login`/`submit` or Coinhive `auth`/`submit` JSON (parsed and checked, not a substring match), close the socket and report `Stratum miner (inline)`.
- **Workers and WebAssembly:** wrap `WebAssembly.instantiate`/`compile` and `Worker`. Flag modules whose imports or exports show cryptonight/RandomX hashing (for example `cryptonight_hash`, `cn_` or `randomx` exports) and terminate their workers.
- Report through `triggerMblockEvent`, so the labels and the forged-label protection are unchanged.
- The scan from Phase 2 keeps running after `DOMContentLoaded`.

**`js/background.js` `minerKillScript()`:** set `runAt: 'document_start'`. Keep the single `MINERKILL_ID` registration. The existing update-in-place path in `applyMinerKill()` moves current installs over without a gap. Change the expected `runAt` in `test/unit/background.test.mjs:314`.

**Open item:** `allFrames: false` means miners in iframes are still only caught by the blocklist. Change it only if the census shows iframe miners are common.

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

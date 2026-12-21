# Miner census

Phase 0 of `docs/plan-increase-miner-support.md`. **Status: partial.** This covers the free sources only: `assets/filters.txt` and issues #41, #43, #44 and #57. The HTTP Archive query, which is the only source that can say what share of today's web runs which miner, is still waiting on gcloud and a GCP project.

## What this measures, and what it can't

- **Source:** every `filters.txt` entry with a concrete host (655 targets after de-duplication; wildcard-host and `wss://` entries can't be looked up), plus the four issue sites. For each, the Wayback Machine's CDX index gave the archived JavaScript and wasm under that host or path. The newest capture of up to two distinct URLs per target was downloaded and classified by signature, as text only. Nothing was run.
- **Result:** 654 targets looked up, 476 with any capture, 391 with scripts, 480 distinct files (2026-12-20/21).
- **Bias 1: it only finds what we already block.** Every host comes from `filters.txt`, so the census ranks families inside the blocklist. It can't find families the list has never heard of, and none of the five modern families from the plan's Context table (Nimiq, duco.js, webturtle, opd-ai, cpu-web-miner) shows up as code. `filters.txt` has Nimiq pool hosts and `easyhash.de`, but no captured script for any of them except `easyhash.de`.
- **Bias 2: it's history, not share.** Host counts are "hosts in the list whose archived code is this family", not how many sites run it today. Most miner code was last captured in 2018–2019, after Coinhive shut down (March 2019).
- **"Shape match"** is a static stand-in for the current `DETECTORS`: the file contains all the member names the detector checks. It doesn't prove the instance lands on `window` at runtime. Obfuscated files hide their member names, so a "-" next to a high obfuscated count means "unknown", not "no match".

## Families

| Family | Hosts | Files | Miner code captured | Shape match (static) | Obfuscated | Blocklist | Notes |
|---|---:|---:|---|---|---:|---|---|
| Unidentified obfuscated wasm miner | 34 | 45 | 2018-01 – 2019-07 | unknown | 35 | yes: host entries, and `*n.2.1.js*` / `*n.2.1.l*.js*` on any domain | Rotating throwaway domains (`berateveng.ru`, `moonsade.com`, …) serving ~650 KB scripts named like `6171911565a11c81.2.n.2.1.js`, every string RC4-encrypted, with inline wasm, Worker and WebSocket. Also `webassembly.stream`, `1q2w3.website`, `streamplay.me`. Added in the Feb 2018 filter update; the family is never named. |
| Coinhive clones (own brand, Coinhive code) | 28 | 34 | 2017-09 – 2020-01 | CoinHive 19/34 | 8 | yes | `coin-have.com`, `ppoi.org` (Project Poi), `coinerra`, `coinblind`, `rocks.io`, `coinlab`, `minero.cc`/`minero.pw`, `monerominer.rocks`, `hide.ovh`, `cloudcoins.co`, `*.now.sh` CDNs, Coinhive copies renamed `jquery-3.2.1.min.js`. The rest are their worker/wasm files, which carry no instance. |
| Webminerpool, incl. perfekt / EverythingIsBinary forks | 21 | 24 | 2018-01 – **2026-04** | Webminerpool 11/24 | 5 | yes | `webmr.js`, `wmp.js`, `nerohut`, `minexmr.stream`, `swiftmining.win`, `webminerpool.com`, the `perfekt.js?perfekt=wss://…` forks (`eth-pocket.de`, `myeffect.net`, `thelifeisbinary.netlify.com`), and **`easyhash.de`**: `tkefrep.js` (captured 2024-04, what webturtle loads) and `mmh.js?…?perfekt=wss://…` (900 KB, captured **2026-04**). The only family here still demonstrably served. Its forks rename the globals (`EverythingIsLife`, `stopM`, `totalh`), so the current detector misses them. |
| Mineralt | 20 | 13 | 2018-01 – 2019-02 | Mineralt 13/13 | 13 | yes | Mostly video-hoster players (`estream`, `vidoza`, `vidto.me`, `flowplayer.space`, `gofile.io`, `cinemafacil.com`) and `bjorksta.men/am.rel.js`. Obfuscated but member names are plain. |
| CryptoLoot | 8 | 13 | 2017-10 – 2019-03 | unknown | 9 | yes | `crypto-loot.com`, `cryptoloot.pro`, `webmine.pro`, `gitgrub.pro/lib/crypta.js`, `cookiescript.info`, `verifypow.com` captcha. Its builds hide every member name. Internally it is Webminerpool-derived (`CRLT.addWorker`) with a Coinhive-style API (`_emit`). Issue #43 is this family (see below). |
| CoinHive (official) | 4 | 8 | 2017-09 – 2021-10 | match (manual check) | 0 | yes | `coinhive.com`, `coin-hive.com`, `authedmine.com`, `cnhv.co`. The census download picked UI, captcha, asm.js and wasm files; `coinhive.min.js` (fetched separately, 2018-03) has `isRunning`, `stop` and `_siteKey`, so the current detector matches it. Service shut down March 2019. |
| CryptoNoter (`processor.js`) | 3 | 3 | 2018-02 – 2018-12 | CoinHive 3/3 | 1 | yes | `minercry.pt`, `coinwebmining.com`, `nerdorium.org`. A self-hosted Coinhive clone. |
| JSEcoin | 2 | 3 | 2018-11 – 2020-02 | no | 1 | yes | `load.jsecoin.com` loader and a `drupalupdates.tk` copy. |
| webmine.cz | 1 | 2 | 2018-02 – 2018-04 | no | 0 | yes | Issue #44. Cryptonight wasm and a WebSocket/Worker loader. |
| Other single-host miners | 2 | 2 | 2018-01 – 2018-02 | no | 1 | yes | `coinpirate.cf/carrot.js`, `ewtuyytdf45.com/lib/animal.wasm`. |
| No miner signature | 282 | 337 | – | – | 50 | – | Parked domains, ad and analytics code, site JS on hosts the list blocks wholesale. 50 of these files are obfuscated, so a few may be miners the signatures can't see. |

## Issue sites

| Issue | Site | Finding |
|---|---|---|
| #41 | mine4.com | `stratum/miner.php?u=…` is a 536-byte loader that `document.write`s `stratum/worker/work_manager.php?u=…`, which the Wayback Machine doesn't have. Unknown family. Not in `filters.txt`. |
| #43 | thepiratebay.org/recent (Dec 2019) | `static/js/tpb.js` (771 KB) bundles an obfuscated CryptoLoot miner: `new Worker(CRLT[…])`, `CRLT.addWorker`, and a global `miner` with Coinhive's `_emit`. `filters.txt` now blocks `*/static/js/tpb.js*`. Whether `miner` matches the Coinhive shape can't be told without running it. |
| #44 | webmine.cz | The provider's homepage has no miner; its miner scripts (above) and sockets are blocked. |
| #57 | cryptotabbrowser.com | Marketing and tracking scripts only (`tr.cryptobrowser.site/js/cttr.js`, `index_v2.js`). It advertises a mining browser; no miner in the page. Nothing to add. |

## Modern families (from their source, not from the census)

See the table in the plan's Context. None of them is in the census data because `filters.txt` predates them, except `easyhash.de` (webturtle's backend, counted under Webminerpool above). Only the HTTP Archive query can say how widely they're deployed.

## What this means for Phase 2

- The three current detectors already target the biggest identified families: Coinhive and its clones (35 hosts incl. CryptoNoter), Webminerpool (21) and Mineralt (20). Every family here is also on the blocklist, which is why they were found.
- The largest group, the unidentified obfuscated family (34 hosts), can't get a shape detector: its member names are encrypted. The wildcard filters cover it on any domain.
- **Gap worth closing:** Webminerpool forks that rename the API (`EverythingIsLife` / `stopM` / `totalh`). They are the one family still served in 2026 (`easyhash.de`), and they also cover webturtle. This matches the plan's Phase 2 webturtle item.
- **Unknown:** CryptoLoot's runtime shape. Check it in the e2e browser with a fake built from its documented API (`CRLT.Anonymous`), not by running its code.
- The free sources can't rank the modern families. That ranking needs the HTTP Archive query; until then, Phase 2 should do the Webminerpool-fork detector and opd-ai (reachable, documented), and leave Nimiq at low priority.

## Reproducing

The collector, classifier and grouping scripts are kept locally for now and are not in the repo. Re-running needs Node ≥ 20 and about 9–10 hours, because the Wayback Machine has to be queried slowly. Node's `fetch` doesn't work for the downloads: it always sends `sec-fetch-mode: cors`, and Wayback playback answers every request carrying it with HTTP 429, so the collector uses `node:https`.

# Miner census

Phase 0 of `docs/plan-increase-miner-support.md`. This covers `assets/filters.txt`, issues #41, #43, #44 and #57, and, since 2026-12-24, the HTTP Archive crawl of 2026-12-01 (see "HTTP Archive" below).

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
| CryptoLoot | 8 | 13 | 2017-10 – 2019-03 | CoinHive, all 7 decoded builds (see below) | 9 | yes | `crypto-loot.com`, `cryptoloot.pro`, `webmine.pro`, `gitgrub.pro/lib/crypta.js`, `cookiescript.info`, `verifypow.com` captcha. Its builds hide every member name in string tables. Internally it is Webminerpool-derived (`CRLT.addWorker`) with a Coinhive-style API (`_emit`). Issue #43 is this family (see below). |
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
| #43 | thepiratebay.org/recent (Dec 2019) | `static/js/tpb.js` (771 KB) bundles an obfuscated CryptoLoot miner: `new Worker(CRLT[…])`, `CRLT.addWorker`, and a global `miner` with Coinhive's `_emit`. `filters.txt` now blocks `*/static/js/tpb.js*`. Decoded (see "CryptoLoot, decoded" below): a 4.9.x CryptoLoot build, and its instance matches the CoinHive shape. The file only defines the library; the archived page doesn't create the instance, so where it was created isn't known. |
| #44 | webmine.cz | The provider's homepage has no miner; its miner scripts (above) and sockets are blocked. |
| #57 | cryptotabbrowser.com | Marketing and tracking scripts only (`tr.cryptobrowser.site/js/cttr.js`, `index_v2.js`). It advertises a mining browser; no miner in the page. Nothing to add. |

## Modern families (from their source, not from the census)

See the table in the plan's Context. None of them is in the census data because `filters.txt` predates them, except `easyhash.de` (webturtle's backend, counted under Webminerpool above). Only the HTTP Archive query can say how widely they're deployed.

## CryptoLoot, decoded (2026-12-21)

The census couldn't tell CryptoLoot's runtime shape because its builds keep every name in an obfuscated string table. Seven builds were decoded as text: the string table read from the file, its rotation and its accessor (plain, base64, or base64 plus RC4 with a key at each call site) reimplemented in a separate script, and every accessor call replaced by its string. Nothing from the files was run.

| Build | Encoding | `this._siteKey =` in constructor | `isRunning`, `stop` on the prototype | Factory |
|---|---|---|---|---|
| `crypto-loot.com/lib/miner.min.js?ver=4.9.8` | base64 + RC4 | yes | yes | `CryptoLoot.Anonymous` |
| `cryptoloot.pro/lib/crlt.js?ver=4.9.4` | base64 + RC4 | yes | yes | `CRLT.Anonymous` |
| `webmine.pro/lib/crlt.js?ver=4.9.4` | base64 | yes | yes | `CRLT.Anonymous` |
| `thepiratebay.org/static/js/tpb.js` (Dec 2019, issue #43) | base64 | yes | yes | `CRLT.Anonymous` |
| `gitgrub.pro/lib/crypta.js` | hex strings | yes | yes | `CRLT.Anonymous` |
| `directprimal.com/assets/ads.min.js`, `cookiescript.info/libs/cookiescript.min.js` | hex strings | yes | yes | `CryptoLoot.Anonymous` |

- **The CoinHive detector matches every one**, so CryptoLoot needs no detector of its own.
- **From 4.9.x on, the code calls its instance by the bare name `miner`**, for example in `stop()` (`kill(); miner._emit('close')`), in the socket's `onopen`, and in `getTotalHashes`. So the library only works if the page holds the instance as `miner`.
  - `var miner` is a `window` property, and the scan finds it. `stop()` has to run before the global is cleared, which is the scan's order.
  - `let miner` or `const miner` is not on `window`. The MAIN-world script shares the page's global lexical scope (checked in Chromium, Firefox and Firefox ESR), so `minerkill.js` now also looks up the name `miner` itself. That also covers webturtle's `const miner`.
- **Not decoded:** `crypto.csgocpu.com/crypto.js`, which is packed with `eval(function(p,a,c,k,e,r)…)` and would need the packer reimplemented. Also left out are the three small UI and captcha files, which carry no miner.
- **Tests:** a fake with this shape, including the `stop()` that calls `miner._emit`, is in `test/unit/minerkill.test.mjs` and on the e2e `/` page; a `const miner` is on the e2e `/lexical` page.

## What this means for Phase 2

- The three current detectors already target the biggest identified families: Coinhive and its clones (35 hosts incl. CryptoNoter), Webminerpool (21) and Mineralt (20). Every family here is also on the blocklist, which is why they were found.
- The largest group, the unidentified obfuscated family (34 hosts), can't get a shape detector: its member names are encrypted. The wildcard filters cover it on any domain.
- **Gap worth closing:** Webminerpool forks that rename the API (`EverythingIsLife` / `stopM` / `totalh`). They are the one family still served in 2026 (`easyhash.de`), and they also cover webturtle. This matches the plan's Phase 2 webturtle item.
- **CryptoLoot:** covered by the CoinHive detector (decoded above). The one gap was an instance held as a top-level `let`/`const miner`, now looked up by name.
- The free sources can't rank the modern families. That ranking needs the HTTP Archive query; until then, Phase 2 should do the Webminerpool-fork detector and opd-ai (reachable, documented), and leave Nimiq at low priority.

## HTTP Archive, crawl of 2026-12-01 (run 2026-12-24)

Phase 0 step 2. Run in the BigQuery sandbox (no billing); together the two queries billed 0.91 TiB of the free 1 TiB per month. The queries are below.

**A. Miner signatures in script and HTML bodies, `httparchive.sample_data.requests_10k`** (the sample: about 10k pages, both clients, 137 GB): **no miner found.**
- 21 sites matched `jsecoin.com`, but every matching file is a fraud-detection or ad-verification script: Bank of America, Santander, Sabadell, Davivienda, `we-stats.com`, Confiant, Vicinity. Probably a list of miner domains they look for.
- 3 sites matched `mineralt`: a Google Tag Manager container and a bilibili script, probably the same kind of reference.
- Neither was confirmed: reading the bodies again would have cost the quota query B needed.

**B. Known miner URLs, `httparchive.crawl.requests`, every page of the crawl, both clients** (860 GB):

| Family | Sites (mobile / desktop) | Blocked by `filters.txt` | Notes |
|---|---:|---|---|
| Webminerpool | 347 / 283, **mostly noise** | the `?perfekt=wss://` forks: yes | `wmp\.js` also matched `shadowbox-wmp.js` (Shadowbox's Windows Media Player plugin) and Next.js chunks ending in `wmp.js`. Real ones among the examples: `daslebenistkeinponyhof.netlify.com/mmo.js?perfekt=wss://?algo=cn-heavy/xhv?jason=gulf.moneroocean.stream:10008`. The true count needs a rerun without `wmp\.js` (January, when the quota resets). |
| cpu-web-miner | 2 / 3 | yes, since `163d572` | `wss://websocket-stratum-server.com/socket.io/?EIO=4&transport=websocket`: the one modern family seen live. The socket hook catches its `start` message, and `filters.txt` now blocks the socket. |
| Coinhive | 4 / 2 | yes | `coinhive.com/lib/…` (the service is gone since 2019) and a self-hosted `lebanesenationallottery.com/js/coinhive.min.js`. |
| Everything else in the query | 0 | – | CryptoLoot, easyhash.de, Duino, Nimiq, JSEcoin, generic CryptoNight file names, `?proxy=ws` |

**What this says:**
- On the 2026 web, browser mining is rare: a handful of sites per family in a crawl of millions of pages.
- The only family growing since the census is cpu-web-miner.
- Caveat: B only finds miners loaded from a URL we recognize, and A covers 10k pages. Signatures in the bodies of the full crawl (C in the plan's cost table: about 5.2 TB, about $30, for the mobile home pages of the top 1M sites) would need billing.

<details><summary>Query A</summary>

```sql
-- Miner signatures in script and HTML bodies (docs/plan-increase-miner-support.md, Phase 0).
WITH sig AS (
  SELECT * FROM UNNEST([
    STRUCT('Coinhive' AS family, r'CoinHive\.(Anonymous|User|Token)\(|coinhive\.min\.js|authedmine\.com' AS re),
    ('CryptoLoot', r'(CRLT|CryptoLoot)\.Anonymous\(|crypto-loot\.com|cryptoloot\.pro'),
    ('Webminerpool (incl. forks)', r'\bon_workermsg\b|EverythingIsLife|EverythingIsBinary|PerfektStart|webminerpool'),
    ('webturtle / easyhash.de', r'TurtleMiner|easyhash\.de'),
    ('Mineralt', r'mineralt'),
    ('Nimiq', r'_nimiq_argon2_target|Nimiq\.(NanoPoolMiner|SmartPoolMiner)|nimiq\.watch|mine\.nimiq'),
    ('duco.js / Duino', r'new Duco\(|webminer\.html\?username=|duinocoin\.com'),
    ('opd-ai WebMiner', r'WebMiner\.activeMiner|webminer_consent'),
    ('cpu-web-miner', r'_cwm_(yespower|ghostrider|minotaurx|yescrypt)|websocket-stratum-server\.com|cpu-web-miner'),
    ('CryptoNight wasm (generic)', r'cryptonight_hash|cn_slow_hash|cryptonight\.wasm'),
    ('JSEcoin', r'jsecoin\.com'),
    ('deepMiner', r'deepMiner'),
    ('Stratum URL', r'stratum\+(tcp|ssl)://')
  ])
)
SELECT family, client, COUNT(DISTINCT root_page) AS sites, COUNT(DISTINCT url) AS urls,
       ARRAY_AGG(DISTINCT url LIMIT 5) AS example_urls
FROM `httparchive.sample_data.requests_10k` AS r
CROSS JOIN sig
WHERE r.date = '2026-12-01' AND r.type IN ('script', 'html')
  AND REGEXP_CONTAINS(r.response_body, sig.re)
GROUP BY family, client
ORDER BY sites DESC
```
</details>

<details><summary>Query B</summary>

```sql
-- Requests whose URL is a known miner script, pool or web miner, across every page of a crawl.
SELECT family, client, COUNT(DISTINCT root_page) AS sites, ARRAY_AGG(DISTINCT url LIMIT 5) AS example_urls
FROM (
  SELECT client, root_page, url,
    CASE
      WHEN REGEXP_CONTAINS(url, r'coinhive\.min\.js|coin-?hive\.com|authedmine\.com') THEN 'Coinhive'
      WHEN REGEXP_CONTAINS(url, r'crypto-loot\.com|cryptoloot\.pro|/lib/crlt\.js|webmine\.pro') THEN 'CryptoLoot'
      WHEN REGEXP_CONTAINS(url, r'easyhash\.de|tkefrep\.js|[?&]perfekt=wss?://|webmr\d?\.js|wmp\.js') THEN 'Webminerpool (incl. forks)'
      WHEN REGEXP_CONTAINS(url, r'webminer\.html\?username=|duinocoin\.com/js/webminer') THEN 'duco.js / Duino'
      WHEN REGEXP_CONTAINS(url, r'websocket-stratum-server\.com|cpu-web-miner') THEN 'cpu-web-miner'
      WHEN REGEXP_CONTAINS(url, r'nimiq\.com/miner|nimiq\.watch|nimiq-miner') THEN 'Nimiq'
      WHEN REGEXP_CONTAINS(url, r'jsecoin\.com') THEN 'JSEcoin'
      WHEN REGEXP_CONTAINS(url, r'cryptonight\.wasm|deepMiner|wasmminer|monero-miner\.js|cn-asmjs') THEN 'CryptoNight (generic file names)'
      WHEN REGEXP_CONTAINS(url, r'[?&]proxy=wss?://') THEN 'Miner proxy (?proxy=ws)'
    END AS family
  FROM `httparchive.crawl.requests`
  WHERE date = '2026-12-01'
)
WHERE family IS NOT NULL
GROUP BY family, client
ORDER BY sites DESC
```
</details>

## Reproducing

The collector, classifier and grouping scripts are kept locally for now and are not in the repo. Re-running needs Node ≥ 20 and about 9–10 hours, because the Wayback Machine has to be queried slowly. Node's `fetch` doesn't work for the downloads: it always sends `sec-fetch-mode: cors`, and Wayback playback answers every request carrying it with HTTP 429, so the collector uses `node:https`. The decoder used for the CryptoLoot section (`deobfuscate.mjs`) is kept locally with them.

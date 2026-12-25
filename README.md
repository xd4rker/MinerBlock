# <img src="/icons/icon_48.png" align="absmiddle"> MinerBlock
MinerBlock is an efficient browser extension that aims to block browser-based cryptocurrency miners all over the web.

[<img src="https://user-images.githubusercontent.com/7257362/196050028-71dd50f6-19a8-4405-ab7e-a022eb5a4287.png">](https://chrome.google.com/webstore/detail/minerblock/emikbbbebcdfohonlaifafnoanocnebl) [<img src="https://user-images.githubusercontent.com/7257362/196050050-f76e4c5b-6822-460b-bbe6-fc890550a1c8.png" width="206">](https://addons.opera.com/en/extensions/details/minerblock/) [<img src="https://user-images.githubusercontent.com/7257362/196050056-9afc4687-bc02-4b7f-ad4a-3b2e86e65507.png">](https://addons.mozilla.org/en-US/firefox/addon/minerblock-origin/)

![Alt text](https://user-images.githubusercontent.com/7257362/196050130-72c290b9-cb29-40da-8dad-6792f8c9d7ad.png)

# How does it work?
The extension uses two approaches to block miners.

**Blocklist.** Requests to known miner scripts, pools and WebSocket proxies are blocked, as most ad-blockers and other mining blockers do. The list is `assets/filters.txt`, turned into a `declarativeNetRequest` ruleset.

**Inline miner killer.** For miners the blocklist doesn't know (inline scripts, self-hosted copies, renamed forks, miners behind proxies), `js/minerkill.js` runs in each page before the page's own scripts and stops what it finds in two ways:

- *Known miner objects.* The page's globals, and one level below them (such as `$.miner`), are checked for the shape of a known miner family: CoinHive and its clones such as CryptoLoot, Mineralt, Webminerpool and its renamed forks, and Nimiq. A top-level `let`/`const miner` is checked too. Each shape needs several distinctive members, never a lone `stop()`. A match is stopped with the miner's own stop function. The check runs on `DOMContentLoaded`, on `load` and again after 2, 7, 17, 47 and 107 seconds, so miners that start late are caught too.
- *Mining protocol and hashing code*, for miners kept where no global reaches (ES modules, closures):
  - every message a page sends on a WebSocket is read, and a pool login or share (stratum, Coinhive, Webminerpool, Nimiq pool, cpu-web-miner, Duino-Coin) is not sent. The socket is closed; a worker is terminated only if its own script is miner code (next point).
  - a Worker started from a `data:` or `blob:` URL whose script contains miner hashing code is terminated.

Each stopped miner is listed in the popup (for example "CoinHive (inline)", "Miner socket (inline)") and counted on the badge. The killer runs in the top frame only; miners in iframes are left to the blocklist. Miners that ask for consent themselves (opd-ai WebMiner) are not detected for now.

# Supported browsers
Version 2 is a Manifest V3 extension:
- Chrome, Edge, Opera and other Chromium-based browsers: 121 or newer
- Firefox: 128 or newer (needed for page-world content scripts). If Firefox has not granted access to all websites, the settings page shows a button to grant it.

Request blocking uses `declarativeNetRequest`, so the badge shows the number of blocked *requests* on the current tab, plus the inline miners that were stopped. The popup lists the blocked domains or filters, and the inline miners that were stopped.

The whitelist works per host name. Pages served from an IP literal such as `http://[::1]/` cannot be whitelisted, and the popup hides the whitelist buttons on them.

# Development
`assets/filters.txt` is the source of truth for the blocklist. After editing it, regenerate the static ruleset:

```
npm run build:rules   # writes rules/filters.json and rules/filters-index.json
npm test              # checks that the rules are up to date + converter unit tests
npm install && npx playwright install chromium
npm run test:browser                  # end-to-end check in Chromium (Playwright)

sh scripts/get-test-browsers.sh       # pinned Firefox stable + ESR and geckodriver
npm run test:firefox                  # end-to-end check in Firefox (geckodriver)
npm run test:firefox -- --migrate     # update from the MV2 build on master, settings must survive
npm run test:firefox -- --mv2         # same checks against the old MV2 build on master

node test/browser/fp-crawl.mjs        # manual: top Tranco sites in Chromium, expects no inline kill
```

The end of `filters.txt` holds entries imported from the MIT-licensed [NoCoin Filter List](https://github.com/hoshsadiq/adblock-nocoin-list). `node scripts/import-lists.mjs` prints the upstream entries that are still missing, already converted; add `--skipped` to see what was left out and why (rules limited to certain sites, regex rules, file names too generic to block everywhere). Review its output before pasting it in, then run `npm run build:rules`.

The end-to-end scenarios live in `test/browser/scenarios.mjs` and are shared by both browsers. The Firefox test uses `FIREFOX_BIN` and `GECKODRIVER`, defaulting to `~/.cache/minerblock-test/firefox-stable/firefox/firefox` and `~/.cache/minerblock-test/bin/geckodriver`; the ESR build is in `firefox-esr/`. GitHub Actions runs all of the above (`.github/workflows/test.yml`).

Load the repository folder as an unpacked extension (`chrome://extensions`, or `about:debugging` in Firefox).

# Credit
- [Font Awesome](http://fontawesome.io/) by [Dave Gandy](https://github.com/davegandy)
- Icon grabbed from [tools-and-utensils](https://www.shareicon.net/author/tools-and-utensils)

# Donations
All donations are welcome and greatly appreciated.

[<img src="icons/donations/paypal.svg">](https://www.paypal.me/xd4rker/10)
[<img src="icons/donations/btc.svg">](https://blockchain.info/payment_request?address=1PYj4Bd6YwGzqjb46Ww6buGpTUEt3EZLx4)
[<img src="icons/donations/eth.svg">](https://etherdonation.com/d?to=0x3057b2648d905912ef511674aa3ffe9fcf5140db)
[<img src="icons/donations/amazon.svg">](https://www.amazon.com/registry/wishlist/QHAD9F3VEVJR)

# Press
- [The Wall Street Journal](https://www.wsj.com/articles/how-to-keep-cryptojackers-off-your-devices-as-bitcoin-soars-1513773371)
- [TechRadar](https://www.techradar.com/how-to/how-to-protect-yourself-from-cryptomining)
- [The Next Web](https://thenextweb.com/apps/2017/09/19/cpu-cryptocurrency-miner-blocker/)
- [TorrentFreak](https://torrentfreak.com/cryptocurrency-miner-targeted-by-anti-virus-and-adblock-tools-170926/)
- [CryptoCoinsNews](https://www.cryptocoinsnews.com/pirate-bay-resumes-mining-monero-using-visitor-cpu-power/)
- [The Hacker News](https://thehackernews.com/2017/10/coinhive-cryptocurrency-miner.html)
- [Bleeping Computer](https://www.bleepingcomputer.com/news/security/a-new-player-joins-coinhive-on-the-browser-cryptojacking-scene/)
- [Firstpost](http://www.firstpost.com/tech/news-analysis/how-to-keep-away-cryptocurrency-miners-away-from-chipping-away-at-your-cpu-4061301.html)
- [Bad Packets Report](https://badpackets.net/how-to-find-cryptojacking-malware/)

The extension was also recommended by various CERTs around the world:
- [SingCERT](https://www.csa.gov.sg/singcert/news/advisories-alerts/alert-on-browser-based-digital-currency-mining)
- [VNCERT](http://english.mic.gov.vn/Pages/TinTuc/136048/VNCERT-orders-quick-action-against-CoinHive.html)
- [CERT-IL](https://www.gov.il/he/Departments/publications/reports/cryptocurrency)
- [CERT-RO](https://www.cert.ro/citeste/criptomoneda-minare-webiste-romania-coinhive)
- [CERT-EE](https://blog.ria.ee/kruptorahad-ja-virtuaalne-kaevandamine/)
- [KZ-CERT](http://www.kz-cert.kz/page/635)

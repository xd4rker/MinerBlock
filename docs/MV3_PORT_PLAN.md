# Manifest V3 Port Plan

## Status (2026-11-29)

Steps 1–6 of "Suggested order of work" are implemented on `mv3-port`; step 7 is partly done (version
2.0.0, README). Not done: `web-ext lint`, store submissions.

Passing (all run by `.github/workflows/test.yml`):
- `npm test`: rules up to date + converter/matcher and build-script unit tests
- `npm run test:browser`: Chromium (Playwright)
- `npm run test:firefox`: Firefox 161 and Firefox ESR 128.14 (geckodriver)
- `npm run test:firefox -- --migrate`: install the MV2 build from `master`, seed 1.2.x settings, update
  to the working tree; settings must survive and the whitelist is normalised
- `npm run test:firefox -- --mv2`: the MV2 build from `master` in Firefox 161, as a baseline. Same
  results, except that MV2 lists root domains in the popup where MV3 lists filter labels.

The shared scenarios (`test/browser/scenarios.mjs`) cover test cases 1–7 below plus: iframes,
websocket-only filters and `?proxy=ws://`, exact-host whitelisting (not leaking to other sites, covering
iframes of a whitelisted page), the real popup and options UI (buttons, invalid filters, whitelist
add/remove), the "show count" toggle, browser acceptance of every static regex rule, and a full browser
restart (Chromium). Firefox can't restart temporary add-ons, so the two restart checks run in Chromium
only.

**MV2 is dropped.** Firefox supports MV3 (all APIs used here since 128), so there's no separate MV2
build. Firefox < 128 users (e.g. ESR 115) stay on 1.2.17 because of `strict_min_version`.

Decisions and deviations from the plan below:

- **Converter (`js/dnr.js`)**: `*://*.host/*` → `||host^`; `*://*/*frag*` → `frag` (end-anchored with `|`
  when the pattern has no trailing `*`). Host + path filters (e.g. `*://*.coinhive.com/lib*`) become a
  `regexFilter`, because match patterns ignore the port and a `urlFilter` can't (66 regex rules).
  `ws://`/`wss://` filters are restricted to `resourceTypes: ["websocket"]`, otherwise e.g.
  `wss://*.vidoza.net/*` would block the whole site. `main_frame` is not blocked (DNR default).
- **Badge and popup list in Chrome**: Chrome's built-in per-tab count of blocked requests
  (`setExtensionActionOptions`); inline kills are not in the badge. The popup takes labels from
  `getMatchedRules` (static rules via `rules/filters-index.json`, user rules by index) plus inline kills
  from `storage.session`. `getMatchedRules` showed no rate limit in 30 consecutive calls with
  `declarativeNetRequestFeedback`.
- **Badge and popup list in Firefox**: Firefox (161) has neither `getMatchedRules` nor
  `setExtensionActionOptions`, and `testMatchOutcome` only works with the hidden
  `extensions.dnr.feedback` pref. Instead, the background listens to the non-blocking
  `webRequest.onErrorOccurred` (only when `getMatchedRules` is missing). For `NS_ERROR_ABORT` failures it
  matches the URL against our own enabled rules in JS (`mbDnr.compileCondition`), stores the label per
  tab in `storage.session` and sets the badge by hand (unique labels, inline kills included, as in MV2).
  This needs the `webRequest` permission (no extra warning next to `<all_urls>`).
- **Whitelist**: exact host (as in MV2), as a `regexFilter` `allowAllRequests` rule on `main_frame`
  (priority 2), plus `excludeMatches` for the miner killer. Invalid entries are skipped.
- **Permissions**: `tabs` dropped (host permissions already expose `tab.url`); `webNavigation` not needed,
  inline kills are cleared on `tabs.onUpdated` `status: "loading"`.
- **`gecko.id`**: `xd4rker@gmail.com` (AMO listing `minerblock-origin`, 1.2.17resigned1). Only the
  listing owner can publish an update under it.
- `minerkill.js` dispatches a string `detail` (survives Firefox Xrays); `content.js` still accepts the
  old `{minerUrl}` object.

- A page opened in the second or so after install can miss the miner killer, because
  `registerContentScripts` hasn't finished yet. The Firefox test waits 1.5 s after install.

Test browsers: the Firefox tests expect Firefox and geckodriver in `~/.cache/minerblock-test`
(`firefox-stable/`, `firefox-esr/`, `bin/geckodriver`; override with `FIREFOX_BIN` / `GECKODRIVER`),
downloaded at pinned versions by `scripts/get-test-browsers.sh`.

Still open: `web-ext lint`, filter list refresh, a Firefox background-restart test.

## Why

Chrome no longer runs Manifest V2 extensions. In Chrome for Testing 159, MinerBlock 1.2.18 does not load
at all, even with the old MV2 re-enable feature flags. Firefox 161 still loads it and everything works:
request blocking, inline miner killing, popup and options pages.

The goal is **one MV3 codebase that runs on Chrome (and Chromium-based Opera/Edge) and Firefox**, with
feature parity where the platform allows it.

## What breaks under MV3

| Current (MV2) | File(s) | Problem in MV3 |
|---|---|---|
| `chrome.webRequest.onBeforeRequest` + `webRequestBlocking` | `js/background.js` | Blocking webRequest is unavailable in Chrome MV3 |
| Persistent background page (`background.scripts`, `persistent: true`) | `manifest.json` | Must be a service worker (Chrome); it is short-lived, so global state is lost |
| In-memory state: `mbTabs`, `mbwTabs`, `urls`, `mbSettings` | `js/background.js` | Lost whenever the service worker is suspended |
| `XMLHttpRequest` to read `assets/filters.txt` | `js/background.js` | No XHR in service workers (use `fetch`, but static rules replace this anyway) |
| `chrome.extension.getBackgroundPage()` | `js/popup.js`, `js/options.js` | Does not exist with a service worker |
| `chrome.browserAction` | `js/background.js`, `manifest.json` | Renamed to `chrome.action` |
| `chrome.extension.getURL` | `js/content.js` | Removed; use `chrome.runtime.getURL` |
| `<all_urls>` inside `permissions` | `manifest.json` | Must move to `host_permissions` |
| `web_accessible_resources` as string array | `manifest.json` | Must be objects with `resources` + `matches` |
| `window.utils` global on background page | `js/utils.js` | No `window` in a service worker; use `self` or an ES module |

## Target architecture

```
manifest.json (MV3)
├── background: service_worker  js/background.js   (Chrome)
│               scripts         [js/background.js] (Firefox; Chrome ignores it)
├── declarative_net_request: rules/filters.json   (generated from assets/filters.txt)
├── content_scripts:
│     js/content.js    ISOLATED world, document_start  (relays "minerBlocked" events)
├── scripting.registerContentScripts (dynamic):
│     js/minerkill.js  MAIN world, document_idle, excludeMatches = whitelist
├── action: popup.html
└── options_page: options.html
```

### 1. Blocklist → `declarativeNetRequest` static ruleset

- Add a small Node build script `scripts/build-rules.mjs` that converts `assets/filters.txt` into
  `rules/filters.json`. Keep `filters.txt` as the source of truth.
- Conversion of match patterns to DNR `urlFilter` (737 entries, well under the static rule limit):
  - `*://*.example.com/*` and `*://example.com/*` → `||example.com/`
  - `*://*/*coinhive.min.js*` → `coinhive.min.js`
  - `*://*/*cryptonight.wasm` → `cryptonight.wasm|`
  - `*://*/*?proxy=wss://*` → `?proxy=wss://`
  - Anything that doesn't convert cleanly becomes a `regexFilter`, or the script fails loudly.
- Every rule: `action: {type: "block"}`, all resource types except `main_frame`. The current code blocks
  everything matching, so check whether `main_frame` was intentional.
- The **"Use MinerBlock filters"** option (`mbFilters`) maps to
  `declarativeNetRequest.updateEnabledRulesets` (enable or disable the `filters` ruleset).
- Add a CI or `npm test` check that the generated JSON matches `filters.txt`.

### 2. User filters → dynamic rules

- `mbUserFilters` (validated by `utils.isValidFilter`) are converted at save time with the same
  converter (shared module) and written with `declarativeNetRequest.updateDynamicRules`.
- Reserve an ID range for them (e.g. 1000–9999) so they can be replaced in one call.

### 3. Pause / resume (`mbRunStatus`)

- Pause: disable the static ruleset, remove the user dynamic rules, unregister the `minerkill` content
  script, set the action icon to `icons/icon_off.png`.
- Resume: reverse all of the above.
- Keep it in one function, `applyState(settings)`, called on install, on startup and on settings change.
  It must be idempotent, because the service worker can restart at any time.

### 4. Whitelist (`mbWhiteList`)

- Per whitelisted domain, add a dynamic rule with
  `action: {type: "allowAllRequests"}`, `condition: {requestDomains: [domain], resourceTypes: ["main_frame", "sub_frame"]}`
  and a higher priority than the block rules. This matches the current "whitelisted tab = nothing
  blocked" behaviour.
- Also pass the whitelist as `excludeMatches` when registering the `minerkill.js` content script.
- The old `mbwTabs` tab tracking and the `tabs.onUpdated` listener are no longer needed.

### 5. Inline miner killer

- Today `content.js` asks the background for status, then injects `<script src=minerkill.js>` on
  `load`. In MV3:
  - Register `js/minerkill.js` via `chrome.scripting.registerContentScripts` with `world: "MAIN"`,
    `runAt: "document_idle"`, `matches: ["http://*/*", "https://*/*"]`, `excludeMatches` built from the
    whitelist. Re-register when the whitelist or run status changes.
  - This removes the need for `web_accessible_resources` (smaller fingerprinting surface) and for the
    `getmKillStatus` message.
- `minerkill.js` keeps dispatching the `minerBlocked` CustomEvent. `content.js` (isolated world) keeps
  relaying it with `runtime.sendMessage`.
- Fix: `for (let name in this)` inside `setTimeout` relies on sloppy-mode `this === window`. Use
  `globalThis` explicitly.
- Firefox supports `world: "MAIN"` since Firefox 128. Set `strict_min_version` to that.

### 6. Blocked counter and popup list

This is the main behaviour change. DNR does not tell the extension about every blocked request.

- **Badge count (`mbShowCount`)**: use
  `declarativeNetRequest.setExtensionActionOptions({displayActionCountAsBadgeText: true})`. Chrome
  maintains the per-tab count itself. Note: it counts *requests*, not unique root domains as today.
- **Popup "blocked domains" list**: on popup open, call `declarativeNetRequest.getMatchedRules({tabId})`
  (requires the `declarativeNetRequestFeedback` permission, which is fine for an extension already asking
  for all hosts). Map rule IDs back to filter strings or domains with a lookup table emitted by the build
  script.
- Inline kills reported by `content.js` (`minerBlockedFromContent`) are stored per tab in
  `chrome.storage.session` (key `tab:<id>`), cleared on `tabs.onRemoved` and on top-level navigation
  (`webNavigation.onCommitted` or `tabs.onUpdated` with `url`). The popup merges both sources.
- With the badge managed by Chrome, inline kills can't be added to it. Decide whether that's acceptable,
  or manage the badge manually (`action.setBadgeText`), combining `getMatchedRules` counts with inline
  kills.

### 7. Service-worker-safe background

- No top-level mutable state as the source of truth. Read settings from `chrome.storage.local` on each
  event (or cache them, but treat the cache as lost on restart).
- Register all listeners synchronously at top level (`runtime.onInstalled`, `runtime.onStartup`,
  `runtime.onMessage`, `storage.onChanged`, `tabs.onRemoved`).
- Replace the `optionUpdated` message with `chrome.storage.onChanged`, so the options page only writes
  storage and the background reacts.

### 8. Popup and options pages

- Remove every `chrome.extension.getBackgroundPage()` use:
  - `utils`: load `js/utils.js` directly via `<script>` in `popup.html` and `options.html` (already
    self-contained).
  - `mbSettings` / `mbTabs`: read from `chrome.storage.local` / `chrome.storage.session`, or ask the
    service worker with a `getTabState` message.
  - `updateIcon(...)`: send a message, or let `storage.onChanged` in the background handle it.
- `chrome.tabs.reload(ctab.tabId)` is a latent bug (`tab.id`, not `tab.tabId`). Fix it while touching it.

### 9. `utils.js`

- Change `(function (window) { … window.utils = utils; })(window)` to attach to `globalThis`, so it works
  in the service worker (`importScripts('js/utils.js')`) and in pages.
- Replace the callback-style storage helpers with promise-returning ones (MV3 `chrome.*` APIs return
  promises). Callers get simpler; behaviour stays the same.

### 10. Manifest

```json
{
  "manifest_version": 3,
  "name": "minerBlock",
  "version": "2.0.0",
  "description": "Blocks cryptocurrency miners all over the web.",
  "options_page": "options.html",
  "background": {
    "service_worker": "js/background.js",
    "scripts": ["js/utils.js", "js/background.js"]
  },
  "content_scripts": [{
    "matches": ["http://*/*", "https://*/*"],
    "js": ["js/content.js"],
    "run_at": "document_start"
  }],
  "declarative_net_request": {
    "rule_resources": [{ "id": "filters", "enabled": true, "path": "rules/filters.json" }]
  },
  "action": { "default_icon": "icons/icon.png", "default_popup": "popup.html" },
  "icons": { "19": "icons/icon.png", "48": "icons/icon_48.png", "128": "icons/icon_128.png" },
  "permissions": ["storage", "tabs", "scripting", "declarativeNetRequest", "declarativeNetRequestFeedback"],
  "host_permissions": ["<all_urls>"],
  "browser_specific_settings": {
    "gecko": { "id": "<existing AMO add-on id>", "strict_min_version": "128.0" }
  }
}
```

- The Firefox `gecko.id` **must match the existing AMO listing ID** so that current users get the
  update. Look it up before release.
- In the service worker, load `utils.js` with `importScripts` (Chrome) and guard it, since Firefox loads
  it through `background.scripts`.
- Firefox MV3 treats `host_permissions` as optional and user-granted. Add an onboarding prompt
  (`permissions.request`) if they aren't granted, otherwise content scripts and DNR host matching
  silently do nothing.

## Testing

Reuse the browser harness from the compatibility check (headless Chromium via Playwright; standalone
Firefox via geckodriver with `moz/addon/install`). A local page serves:

1. a script whose URL matches a static filter (`/lib/coinhive.min.js`): expect **blocked**
2. a CoinHive-shaped inline object (`_siteKey`, `isRunning`, `stop`): expect **stopped**
3. a user-added filter: expect **blocked** after saving it in options
4. whitelisted domain: expect **nothing blocked, minerkill not injected**
5. paused: expect **nothing blocked**; resumed: blocking returns
6. popup shows count and domains for the tab; badge count updates
7. service worker restart (`chrome://serviceworker-internals` stop, or wait 30s+): state survives and
   blocking still works

Run the matrix on Chrome stable and Firefox stable, plus Firefox ESR 128 for `world: "MAIN"`.

## Suggested order of work

1. `scripts/build-rules.mjs` + generated `rules/filters.json` + a consistency test
2. Manifest rewrite, `utils.js` → `globalThis`, `browserAction` → `action`, `getURL` fix
3. Background rewrite: `applyState()`, storage-driven, DNR rulesets, dynamic rules
4. `minerkill.js` as a registered MAIN-world script; `content.js` simplified to the event relay
5. Popup and options without `getBackgroundPage()`; counter via `getMatchedRules` + session storage
6. Browser test harness committed under `test/` (optional, but it keeps the port honest)
7. Bump to `2.0.0`, update README (supported browser versions), store submissions

## Open questions

- Should the badge count stay "unique blocked domains" (needs manual badge management) or switch to
  Chrome's built-in "blocked requests" count?
- Keep a separate MV2 build for older Firefox (< 128), or drop it?
- `filters.txt` dates from the CoinHive era (2017–2019) and many listed hosts are long dead. Refresh or
  trim the list as part of this, or leave it for later?

// Browser-independent end-to-end scenarios, run by chromium.mjs and firefox.mjs.
//
// Each driver provides:
//   name, mv                    browser label, manifest version under test
//   visit(url)                  load url in the site tab, wait for minerkill,
//                               resolve to the page's MINER_STATE expression
//   ext(body, ...args)          run an async function body in the extension tab;
//                               `api` is browser.* (Firefox) or chrome.*, `args` the args
//   openExt(path)               load an extension page in the extension tab
//   selectSite()                optional: make the site tab the active tab, like a user
//                               would before clicking the toolbar icon
//   restartBackground()         optional: stop the background so it restarts
//   restartBrowser()            optional: restart the browser, same profile
//
// The local server records every request, so a request missing from `hits`
// was blocked.

import { createServer } from 'node:http';
import assert from 'node:assert/strict';

// Evaluated in the site page after a visit: which fake inline miners were
// stopped (stopped = CoinHive, the one most checks look at).
export const MINER_STATE = `({
    stopped: window.minerStopped === true,
    mineralt: window.mineraltStopped === true,
    webminerpool: window.wmpStopped === true,
    lookalike: window.lookalikeStopped === true,
    globalsCleared: 'fakeMiner' in window && window.fakeMiner === null
        && window.fakeMineralt === null && window.fakeWmp === null,
})`;

// Hostnames the pages use; drivers must resolve all of them to 127.0.0.1.
export const HOSTS = [
    'site.test', 'other.test', 'frame.test', 'coinhive.com', 'cdn.userblocked.test',
    'webminerpool.com', 'pool.webminerpool.com',
];

export async function startServer() {
    const hits = [];
    let port;
    const pages = {
        // Static filters (path wildcard + host with path and port), user filter
        // host, an unrelated script, and inline miners shaped like the three
        // families minerkill.js detects, plus a look-alike that is no miner.
        '/': () => `<!doctype html><title>miner</title>
<script>
  window.fakeMiner = { _siteKey: 'k', isRunning() { return true; }, stop() { window.minerStopped = true; } };
  window.fakeMineralt = { db() {}, getlf() {}, hps() { return 42; }, stop() { window.mineraltStopped = true; } };
  window.fakeWmp = { addWorker() {}, startMining() {}, totalhashes: 0, stopMining() { window.wmpStopped = true; } };
  // Has isRunning/stop like CoinHive, but no site key: must be left alone.
  window.lookalike = { isRunning() { return false; }, stop() { window.lookalikeStopped = true; } };
</script>
<script src="/lib/coinhive.min.js"></script>
<script src="http://coinhive.com:${port}/lib/x.js"></script>
<script src="http://cdn.userblocked.test:${port}/u.js"></script>
<script src="/ok.js"></script>`,
        // A miner inside a third-party iframe.
        '/frame': () => `<!doctype html><title>frame</title>
<iframe src="http://frame.test:${port}/inner"></iframe>`,
        '/inner': () => `<!doctype html><script src="/lib/coinhive.min.js"></script>`,
        // Websocket-only filters (ws://*.webminerpool.com/*) must block the
        // socket but not ordinary requests to the same host.
        '/ws': () => `<!doctype html><title>ws</title>
<script src="http://webminerpool.com:${port}/site.js"></script>
<script>
  new WebSocket('ws://pool.webminerpool.com:${port}/socket');
  new WebSocket('ws://site.test:${port}/relay?proxy=ws://pool.example');
  new WebSocket('ws://site.test:${port}/chat');
</script>`,
    };
    const server = createServer((req, res) => {
        hits.push(`http://${req.headers.host}${req.url}`);
        const page = pages[req.url];
        res.writeHead(200, { 'content-type': page ? 'text/html' : 'text/javascript' });
        res.end(page ? page() : '');
    });
    server.on('upgrade', (req, socket) => {
        hits.push(`ws://${req.headers.host}${req.url}`);
        socket.destroy();
    });
    await new Promise((r) => server.listen(0, r)); // dual-stack
    port = server.address().port;
    return {
        hits, port,
        url: (host, path = '/') => `http://${host}:${port}${path}`,
        close: () => server.close(),
    };
}

export async function runScenarios(d, srv, { only: onlyNames } = {}) {
    const { hits } = srv;
    const site = srv.url('site.test');
    const MV = d.mv;
    let failures = 0, skipped = 0;

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const hit = (part) => hits.some((u) => u.includes(part));
    async function visit(url = site) {
        hits.length = 0;
        const r = await d.visit(url);
        return { ...r, hits: hits.slice() };
    }
    const settings = () => d.ext(`return (await api.storage.local.get('mbSettings')).mbSettings;`);
    async function setSettings(patch) {
        await d.ext(`const r = await api.storage.local.get('mbSettings');
                     await api.storage.local.set({ mbSettings: Object.assign(r.mbSettings, args[0]) });
                     api.runtime.sendMessage({ action: 'optionUpdated' }).catch(() => {}); // MV2 only`, patch);
        await sleep(700);
    }
    const siteTab = () => d.ext(`const t = (await api.tabs.query({})).find((t) => (t.url || t.pendingUrl || '').startsWith(args[0]));
                                 return t && { id: t.id, url: t.url };`, site);
    async function send(action) {
        const tab = await siteTab();
        // MV2 expects {tab}, MV3 {url}.
        await d.ext('return api.runtime.sendMessage(args[0]);', { action, url: tab.url, tab });
        await sleep(300);
    }
    // Opens popup.html in the extension tab, as if opened on the site tab
    // (the popup reads the active tab, which here is itself).
    async function openPopup() {
        await d.openExt('popup.html');
        return d.ext(`
            await new Promise((r) => setTimeout(r, 500)); // let the page's own init finish first
            const query = api.tabs.query.bind(api.tabs); // chrome.tabs === browser.tabs in Firefox MV3
            chrome.tabs.query = (info, cb) => {
                const p = query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').startsWith(args[0])));
                if (cb) p.then(cb);
                return p;
            };
            window.close = () => {};
            const errors = [];
            window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
            window.addEventListener('error', (e) => errors.push(String(e.message)));
            // Back to the initial HTML state before running init again.
            document.getElementById('blockedDomains').innerHTML = '';
            document.getElementById('blockedNum').textContent = '0';
            for (const id of ['startButton', 'pauseButton', 'addWlist', 'removeWlist']) {
                document.getElementById(id).style.display = 'none';
            }
            for (const id of ['hideWl', 'hidePs']) {
                document.getElementById(id).style.display = '';
            }
            document.dispatchEvent(new Event('DOMContentLoaded'));
            await new Promise((r) => setTimeout(r, 700));
            const shown = (id) => document.getElementById(id).style.display !== 'none';
            return { errors, num: document.getElementById('blockedNum').textContent,
                     rows: [...document.querySelectorAll('#blockedDomains td')].map((t) => t.textContent),
                     buttons: ['startButton', 'pauseButton', 'addWlist', 'removeWlist'].filter(shown) };`, site);
    }
    const click = (id) => d.ext(`document.getElementById(args[0]).click();`, id);
    // Blocking in its default state: static rules on, user filter set, not paused.
    async function assertBlocking(msg) {
        const r = await visit();
        assert.ok(!hit('/lib/coinhive.min.js') && !hit('coinhive.com') && r.stopped,
            `${msg}: ${JSON.stringify(r)}`);
    }

    async function step(name, fn, { mv, needs } = {}) {
        if (onlyNames && !onlyNames.some((n) => name.includes(n))) return;
        const why = mv && mv !== MV ? `MV${mv} only` : needs && !d[needs] ? `driver has no ${needs}` : null;
        if (why) {
            skipped++;
            console.log(`skip ${name} (${why})`);
            return;
        }
        try {
            await fn();
            console.log(`ok   ${name}`);
        } catch (e) {
            failures++;
            console.log(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}`);
        }
    }

    await d.openExt('options.html');

    await step('host permissions granted', async () => {
        assert.ok(await d.ext(`return api.permissions.contains({ origins: ['http://*/*', 'https://*/*'] });`));
    }, { mv: 3 });

    await step('browser accepts every regex rule of the static ruleset', async () => {
        const bad = await d.ext(`
            const rules = await (await fetch('/rules/filters.json')).json();
            const bad = [];
            for (const r of rules.filter((r) => r.condition.regexFilter)) {
                const res = await api.declarativeNetRequest.isRegexSupported({ regex: r.condition.regexFilter });
                if (!res.isSupported) bad.push(r.id + ': ' + r.condition.regexFilter + ' (' + res.reason + ')');
            }
            return bad;`);
        assert.deepEqual(bad, []);
    }, { mv: 3 });

    await step('static filters block, unrelated script loads, inline miner stopped', async () => {
        const r = await visit();
        assert.ok(!hit('/lib/coinhive.min.js'), 'coinhive.min.js reached server');
        assert.ok(!hit('coinhive.com'), 'coinhive.com (host + path + port) reached server');
        assert.ok(hit('userblocked.test'), 'userblocked.test should load before user filter is set');
        assert.ok(hit('/ok.js'), 'ok.js should load');
        assert.ok(r.stopped, 'inline miner not stopped');
    });

    await step('inline miner killer stops CoinHive, Mineralt and Webminerpool, not look-alikes', async () => {
        const r = await visit();
        assert.ok(r.stopped, 'CoinHive-style miner not stopped');
        assert.ok(r.mineralt, 'Mineralt-style miner not stopped');
        assert.ok(r.webminerpool, 'Webminerpool-style miner not stopped');
        assert.ok(r.globalsCleared, 'miner globals not set to null');
        assert.ok(!r.lookalike, 'look-alike object without a site key was stopped');
        const out = await openPopup();
        for (const e of ['CoinHive (inline)', 'Mineralt (inline)', 'Webminerpool (inline)']) {
            assert.ok(out.rows.includes(e), `popup misses "${e}": [${out.rows.join(', ')}]`);
        }
        await d.openExt('options.html');
    });

    await step('miner script inside a third-party iframe is blocked', async () => {
        await visit(srv.url('site.test', '/frame'));
        assert.ok(hit('frame.test') && hit('/inner'), 'iframe did not load');
        assert.ok(!hit('/lib/coinhive.min.js'), 'coinhive.min.js in iframe reached server');
    });

    await step('websocket filters block sockets only; ?proxy=ws:// blocked', async () => {
        await visit(srv.url('site.test', '/ws'));
        await sleep(500);
        assert.ok(hit('webminerpool.com:' + srv.port + '/site.js'), 'ws-only filter blocked a script from the same host');
        assert.ok(!hit('ws://pool.webminerpool.com'), 'pool websocket reached server');
        assert.ok(!hit('proxy=ws://'), '?proxy=ws:// websocket reached server');
        assert.ok(hit('ws://site.test:' + srv.port + '/chat'), 'unrelated websocket was blocked');
    });

    await step('badge counts blocked requests and inline kills (manual badge)', async () => {
        await visit();
        const tab = await siteTab();
        const s = await d.ext(`const s = await api.storage.session.get('tab:' + args[0]);
                               return { labels: s['tab:' + args[0]] || [], badge: await api.action.getBadgeText({ tabId: args[0] }) };`, tab.id);
        for (const l of ['coinhive.min.js', 'coinhive.com', 'CoinHive (inline)']) {
            assert.ok(s.labels.includes(l), `missing ${l}: ${JSON.stringify(s)}`);
        }
        assert.equal(s.badge, String(s.labels.length));
    }, { mv: 3, needs: 'manualBadge' });

    await step('popup lists what was blocked on the tab', async () => {
        await visit();
        const out = await openPopup();
        // MV2 lists root domains of blocked requests; MV3 lists filter labels.
        const expected = MV === 3 ? ['coinhive.min.js', 'coinhive.com', 'CoinHive (inline)']
                                  : ['site.test', 'coinhive.com', 'CoinHive (inline)'];
        for (const e of expected) {
            assert.ok(out.rows.includes(e), `missing "${e}" in [${out.rows.join(', ')}] (count ${out.num}) ${out.errors.join('; ')}`);
        }
        assert.equal(Number(out.num), out.rows.length);
        assert.deepEqual(out.buttons, ['pauseButton', 'addWlist']);
        await d.openExt('options.html');
    });

    await step('real toolbar popup shows the active site\'s blocked list', async () => {
        await visit();
        // The extension tab schedules action.openPopup() and reads the opened
        // popup through extension.getViews(); meanwhile the site tab becomes
        // the active tab. Switching tabs closes a popup, so the result is
        // stored and read afterwards.
        await d.ext(`
            await api.storage.session.remove('popupProbe');
            setTimeout(async () => {
                let result;
                try {
                    await api.action.openPopup();
                    await new Promise((r) => setTimeout(r, 1500));
                    const views = api.extension.getViews({ type: 'popup' });
                    const doc = views[0] && views[0].document;
                    result = doc ? {
                        views: views.length,
                        url: views[0].location.pathname,
                        num: doc.getElementById('blockedNum').textContent,
                        rows: [...doc.querySelectorAll('#blockedDomains td')].map((t) => t.textContent),
                        buttons: ['startButton', 'pauseButton', 'addWlist', 'removeWlist']
                            .filter((id) => doc.getElementById(id).style.display !== 'none'),
                        width: doc.documentElement.scrollWidth,
                    } : { views: views.length };
                } catch (e) {
                    result = { error: String(e) };
                }
                await api.storage.session.set({ popupProbe: result });
            }, 1000);`);
        await d.selectSite();
        let probe;
        for (let i = 0; i < 20 && !probe; i++) {
            await sleep(500);
            // Reading storage from the site tab's perspective would need the
            // extension tab; poll after the popup had its time.
            if (i >= 7) {
                probe = (await d.ext(`return api.storage.session.get('popupProbe');`)).popupProbe;
            }
        }
        assert.ok(probe, 'popup probe did not report');
        assert.ok(!probe.error, 'openPopup failed: ' + probe.error);
        assert.equal(probe.views, 1, 'no popup view open: ' + JSON.stringify(probe));
        assert.equal(probe.url, '/popup.html');
        for (const e of ['coinhive.min.js', 'coinhive.com', 'CoinHive (inline)']) {
            assert.ok(probe.rows.includes(e), `missing "${e}": ${JSON.stringify(probe)}`);
        }
        assert.equal(Number(probe.num), probe.rows.length);
        assert.deepEqual(probe.buttons, ['pauseButton', 'addWlist']);
        await d.openExt('options.html');
    }, { mv: 3, needs: 'selectSite' });

    await step('options: invalid user filter is rejected and not saved', async () => {
        await d.openExt('options.html');
        const out = await d.ext(`
            document.querySelector('.filters-btn').click();
            const ta = document.getElementById('mbUserFilters');
            ta.value = 'not a filter';
            document.getElementById('mbUserFiltersSave').click();
            await new Promise((r) => setTimeout(r, 500));
            return { border: ta.style.borderColor,
                     saved: (await api.storage.local.get('mbSettings')).mbSettings.mbUserFilters };`);
        assert.match(out.border, /216, 97, 97|d86161/i, 'no error border');
        assert.deepEqual(out.saved, []);
    });

    await step('options: saved user filter blocks', async () => {
        await d.openExt('options.html');
        await d.ext(`document.querySelector('.filters-btn').click();
                     document.getElementById('mbUserFilters').value = '*://*.userblocked.test/*';
                     document.getElementById('mbUserFiltersSave').click();`);
        await sleep(800);
        await visit();
        assert.ok(!hit('userblocked.test'), 'user filtered host reached server');
    });

    await step('popup: whitelist button disables blocking for that exact site only', async () => {
        await visit();
        await openPopup();
        await click('addWlist');
        await sleep(1500);
        assert.ok((await settings()).mbWhiteList.includes('site.test'), 'site.test not stored');

        let r = await visit();
        assert.ok(hit('/lib/coinhive.min.js') && hit('coinhive.com') && hit('userblocked.test'), 'still blocking: ' + JSON.stringify(r.hits));
        assert.ok(!r.stopped && !r.mineralt && !r.webminerpool, 'minerkill ran on whitelisted site');

        await visit(srv.url('site.test', '/frame'));
        assert.ok(hit('/lib/coinhive.min.js'), 'iframe of a whitelisted page still blocked');

        r = await visit(srv.url('other.test'));
        assert.ok(!hit('/lib/coinhive.min.js') && !hit('coinhive.com') && r.stopped, 'whitelist leaked to other.test');

        await visit();
        const popup = await openPopup();
        assert.deepEqual(popup.buttons, ['removeWlist']);
        await click('removeWlist');
        await sleep(1500);
        await d.openExt('options.html');
        await assertBlocking('blocking did not return after un-whitelisting');
    });

    await step('options: whitelist add (lowercased) and remove', async () => {
        await d.openExt('options.html');
        await d.ext(`document.querySelector('.Whitelist-btn').click();
                     document.getElementById('mbWhiteListDomain').value = 'http://Site.Test/some/page';
                     document.getElementById('mbWhiteListAdd').click();`);
        await sleep(800);
        const list = (await settings()).mbWhiteList;
        // MV2 stored entries as typed; MV3 lowercases them.
        assert.deepEqual(list, [MV === 3 ? 'site.test' : 'Site.Test']);
        if (MV === 2) {
            await setSettings({ mbWhiteList: ['site.test'] });
        }
        let r = await visit();
        assert.ok(hit('coinhive.com') && !r.stopped, 'whitelist from options not applied');

        await d.openExt('options.html');
        await d.ext(`document.getElementById('mbWhiteList').selectedIndex = 0;
                     document.getElementById('mbWhiteListRemove').click();`);
        await sleep(800);
        assert.deepEqual((await settings()).mbWhiteList, []);
        await assertBlocking('blocking did not return after removing the entry');
    });

    await step('pause and resume (popup buttons)', async () => {
        await visit();
        await openPopup();
        await click('pauseButton');
        await sleep(1500);
        assert.equal((await settings()).mbRunStatus, false);
        let r = await visit();
        assert.ok(hit('/lib/coinhive.min.js') && hit('coinhive.com') && hit('userblocked.test'), 'blocked while paused');
        assert.ok(!r.stopped && !r.mineralt && !r.webminerpool, 'minerkill ran while paused');

        const popup = await openPopup();
        assert.deepEqual(popup.buttons, ['startButton', 'addWlist']);
        await click('startButton');
        await sleep(1500);
        await d.openExt('options.html');
        assert.equal((await settings()).mbRunStatus, true);
        await assertBlocking('not blocking after resume');
        if ((await settings()).mbUserFilters.length) {
            assert.ok(!hit('userblocked.test'), 'user filter not restored after resume');
        }
    });

    await step('mbFilters off disables the bundled filters only', async () => {
        await setSettings({ mbFilters: false, mbUserFilters: ['*://*.userblocked.test/*'] });
        await visit();
        assert.ok(hit('coinhive.com'), 'bundled filter still active');
        assert.ok(!hit('userblocked.test'), 'user filter should stay active');
        await setSettings({ mbFilters: true });
        await assertBlocking('bundled filters did not come back');
    });

    // Clicks the "Show count" checkbox on the options page; resolves to its state.
    async function clickShowCount() {
        await d.openExt('options.html');
        await d.ext(`document.getElementById('mbShowCount').click();`);
        await sleep(700);
        return d.ext(`return document.getElementById('mbShowCount').checked;`);
    }

    await step('options: "Show count" checkbox saves the setting and survives reload', async () => {
        await d.openExt('options.html');
        assert.equal(await d.ext(`return document.getElementById('mbShowCount').checked;`), true);
        assert.equal(await clickShowCount(), false);
        assert.equal((await settings()).mbShowCount, false);
        await d.openExt('options.html');
        assert.equal(await d.ext(`return document.getElementById('mbShowCount').checked;`), false, 'not shown after reload');
        assert.equal(await clickShowCount(), true);
        assert.equal((await settings()).mbShowCount, true);
    });

    await step('options: "MinerBlock filters" checkbox reflects the setting (disabled in the UI)', async () => {
        await d.openExt('options.html');
        assert.deepEqual(await d.ext(`const e = document.getElementById('mbFilters');
                                      return { checked: e.checked, disabled: e.disabled };`),
            { checked: true, disabled: true });
    });

    await step('show count off clears the badge, on brings it back (manual badge)', async () => {
        await clickShowCount(); // off
        await visit();
        const tab = await siteTab();
        const badge = () => d.ext(`return api.action.getBadgeText({ tabId: args[0] });`, tab.id);
        assert.equal(await badge(), '');
        await clickShowCount(); // on
        await visit();
        assert.notEqual(await badge(), '');
    }, { mv: 3, needs: 'manualBadge' });

    await step('popup: Settings button opens the options page', async () => {
        // Counted from an options page: the popup page has a patched tabs.query.
        const count = () => d.ext(`return (await api.tabs.query({}))
            .filter((t) => (t.url || t.pendingUrl || '').endsWith('/options.html')).length;`);
        await d.openExt('options.html');
        const before = await count(); // this tab
        await openPopup(); // this tab becomes popup.html, so no options page is open
        await click('settingsBtn');
        await sleep(1000);
        await d.openExt('options.html');
        assert.equal(await count(), before + 1, 'options page not opened');
        await d.ext(`const me = await api.tabs.getCurrent();
                     const tabs = (await api.tabs.query({}))
                         .filter((t) => t.id !== me.id && (t.url || t.pendingUrl || '').endsWith('/options.html'));
                     await api.tabs.remove(tabs.map((t) => t.id));`);
        await sleep(300);
    });

    await step('background restart: blocking and state survive', async () => {
        await d.restartBackground();
        await sleep(500);
        await assertBlocking('after background restart');
        const out = await openPopup();
        assert.ok(out.rows.includes('CoinHive (inline)'), out.rows.join(', '));
        await d.openExt('options.html');
    }, { needs: 'restartBackground' });

    await step('browser restart: settings, rules and miner killer survive', async () => {
        await setSettings({ mbWhiteList: ['other.test'], mbUserFilters: ['*://*.userblocked.test/*'] });
        await d.restartBrowser();
        await d.openExt('options.html');
        await assertBlocking('after browser restart');
        assert.ok(!hit('userblocked.test'), 'user filter lost');
        const r = await visit(srv.url('other.test'));
        assert.ok(hit('coinhive.com') && !r.stopped, 'whitelist lost');
        await setSettings({ mbWhiteList: [] });
    }, { needs: 'restartBrowser' });

    return { failures, skipped };
}

// MV2 -> MV3 update (Firefox only: Chromium can't run the MV2 build).
// Settings written by 1.2.x must survive and be migrated.
export const LEGACY_SETTINGS = {
    mbShowCount: true,
    mbShowAlert: false,
    mbRunStatus: true,
    mbFilters: true,
    mbWhiteList: ['Other.Test', 'kept.org', 'other.test'],
    mbUserFilters: ['*://*.userblocked.test/*'],
};

export async function runMigrationChecks(d, srv) {
    let failures = 0;
    const check = async (name, fn) => {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) {
            failures++;
            console.log(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}`);
        }
    };
    const hits = srv.hits;
    const hit = (part) => hits.some((u) => u.includes(part));
    const visit = async (url) => { hits.length = 0; return d.visit(url); };

    await d.openExt('options.html');
    await check('update keeps settings and normalises the whitelist', async () => {
        const s = (await d.ext(`return api.storage.local.get('mbSettings');`)).mbSettings;
        assert.deepEqual(s.mbWhiteList, ['other.test', 'kept.org']);
        assert.deepEqual(s.mbUserFilters, LEGACY_SETTINGS.mbUserFilters);
        const shown = await d.ext(`return [...document.querySelectorAll('#mbWhiteList option')].map((o) => o.textContent);`);
        assert.deepEqual(shown, ['other.test', 'kept.org']);
    });
    await check('migrated user filter and static filters block', async () => {
        const r = await visit(srv.url('site.test'));
        assert.ok(!hit('userblocked.test') && !hit('coinhive.com') && r.stopped, JSON.stringify(hits));
    });
    await check('migrated whitelist applies', async () => {
        const r = await visit(srv.url('other.test'));
        assert.ok(hit('coinhive.com') && !r.stopped, JSON.stringify(hits));
    });
    return { failures, skipped: 0 };
}

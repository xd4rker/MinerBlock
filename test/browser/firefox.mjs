// End-to-end check in Firefox, through geckodriver (WebDriver classic over HTTP).
//
//   npm run test:firefox                    MV3 build in this working tree
//   npm run test:firefox -- --mv2 [ref]     MV2 build from git ref (default: master)
//
//   FIREFOX_BIN   Firefox binary  (default ~/.cache/minerblock-test/ff161/firefox/firefox)
//   GECKODRIVER   geckodriver     (default ~/.cache/minerblock-test/bin/geckodriver)
//   HEADED=1      show the browser
//
// Every test hostname resolves to a local server (network.dns.localDomains),
// so requests that reach the server were not blocked.

import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = join(homedir(), '.cache', 'minerblock-test');
const firefoxBin = process.env.FIREFOX_BIN || join(cache, 'ff161', 'firefox', 'firefox');
const geckodriver = process.env.GECKODRIVER || join(cache, 'bin', 'geckodriver');

const mv2Index = process.argv.indexOf('--mv2');
const tmpRoot = mkdtempSync(join(tmpdir(), 'mb-firefox-'));
let extDir = repo;
if (mv2Index > -1) {
    const ref = process.argv[mv2Index + 1] && !process.argv[mv2Index + 1].startsWith('-') ? process.argv[mv2Index + 1] : 'master';
    extDir = join(tmpRoot, 'ext');
    execFileSync('mkdir', ['-p', extDir]);
    execFileSync('sh', ['-c', `git -C "${repo}" archive "${ref}" | tar -x -C "${extDir}"`]);
}

// A fixed gecko ID lets us pin the moz-extension:// UUID with a pref. The MV2
// manifest has none, so give the test copy one.
const manifestPath = join(extDir, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const MV = manifest.manifest_version;
let addonId = manifest.browser_specific_settings?.gecko?.id;
if (!addonId) {
    addonId = 'minerblock-test@example.invalid';
    manifest.browser_specific_settings = { gecko: { id: addonId } };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}
const uuid = randomUUID();
const base = `moz-extension://${uuid}/`;

// --- Local server ---------------------------------------------------------

const hits = [];
let port;
const server = createServer((req, res) => {
    hits.push(`http://${req.headers.host}${req.url}`);
    if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><title>t</title>
<script>
  window.fakeMiner = { _siteKey: 'k', isRunning() { return true; }, stop() { window.minerStopped = true; } };
</script>
<script src="/lib/coinhive.min.js"></script>
<script src="http://coinhive.com:${port}/lib/x.js"></script>
<script src="http://cdn.userblocked.test:${port}/u.js"></script>
<script src="/ok.js"></script>`);
        return;
    }
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('');
});
await new Promise((r) => server.listen(0, r)); // dual-stack: localDomains may resolve to ::1
port = server.address().port;
const site = `http://site.test:${port}/`;

// --- Minimal WebDriver client ---------------------------------------------

const gdPort = 4444 + Math.floor(Math.random() * 1000);
const gd = spawn(geckodriver, ['--port', String(gdPort), '--allow-system-access'], { stdio: ['ignore', 'ignore', 'pipe'] });
let gdErr = '';
gd.stderr.on('data', (d) => { gdErr += d; });

async function wd(method, path, body) {
    const res = await fetch(`http://127.0.0.1:${gdPort}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json();
    if (json.value && json.value.error) {
        throw new Error(`${json.value.error}: ${json.value.message}`);
    }
    return json.value;
}

for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${gdPort}/status`); break; } catch (e) {
        if (i > 50) throw new Error('geckodriver did not start\n' + gdErr);
        await new Promise((r) => setTimeout(r, 100));
    }
}

const session = await wd('POST', '/session', {
    capabilities: { alwaysMatch: { 'moz:firefoxOptions': {
        binary: firefoxBin,
        // System access lets us load moz-extension:// pages (see go()).
        args: process.env.HEADED ? [] : ['-headless'],
        prefs: {
            'network.dns.localDomains': 'site.test,coinhive.com,cdn.userblocked.test',
            'extensions.webextensions.uuids': JSON.stringify({ [addonId]: uuid }),
            'network.proxy.type': 0,
        },
    } } },
});
const sid = session.sessionId;
const S = (p) => `/session/${sid}${p}`;
const browserVersion = session.capabilities.browserVersion;

await wd('POST', S('/moz/addon/install'), { path: extDir, temporary: true });
// Let onInstalled finish (rules, miner-killer registration).
await new Promise((r) => setTimeout(r, Number(process.env.INSTALL_SETTLE_MS ?? 1500)));

// WebDriver may not navigate to moz-extension:// URLs, so load those from
// Firefox's privileged chrome context, in the current (selected) tab.
async function go(url) {
    if (!url.startsWith('moz-extension:')) {
        return wd('POST', S('/url'), { url });
    }
    await wd('POST', S('/moz/context'), { context: 'chrome' });
    try {
        await wd('POST', S('/execute/sync'), {
            script: `const win = Services.wm.getMostRecentWindow('navigator:browser');
                     win.gBrowser.selectedBrowser.loadURI(Services.io.newURI(arguments[0]),
                         { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
            args: [url],
        });
    } finally {
        await wd('POST', S('/moz/context'), { context: 'content' });
    }
    for (let i = 0; i < 50; i++) {
        await sleep(100);
        try {
            const cur = await wd('GET', S('/url'));
            if (cur === url && await wd('POST', S('/execute/sync'), { script: 'return document.readyState', args: [] }) === 'complete') return;
        } catch (e) { /* page still loading */ }
    }
    throw new Error('timed out loading ' + url);
}
// Runs an async function body in the current page; `args` is available.
const run = (body, ...args) => wd('POST', S('/execute/async'), {
    script: `const done = arguments[arguments.length - 1];
             (async (args) => {
${body}
})(Array.from(arguments).slice(0, -1))
               .then((v) => done({ ok: v }), (e) => done({ err: String(e) }));`,
    args,
}).then((r) => { if (r && r.err) throw new Error(r.err); return r && r.ok; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Two tabs: an extension page (options.html) to drive the extension, and the site.
const extHandle = await wd('GET', S('/window'));
await go(base + 'options.html');
const { handle: siteHandle } = await wd('POST', S('/window/new'), { type: 'tab' });
const toExt = () => wd('POST', S('/window'), { handle: extHandle });
const toSite = () => wd('POST', S('/window'), { handle: siteHandle });

async function visit() {
    await toSite();
    hits.length = 0;
    await go(site);
    await sleep(3000); // minerkill scans 2s after load / document_idle
    const stopped = await run('return window.minerStopped === true;');
    await toExt();
    return { hits: hits.slice(), stopped };
}
const hit = (r, path) => r.hits.some((u) => u.includes(path));

async function siteTab() {
    // Match patterns can't carry a port in Firefox, so filter by hand.
    return run(`const t = (await browser.tabs.query({})).find((t) => t.url.startsWith(args[0]));
                return { id: t.id, url: t.url };`, site);
}
async function send(action) {
    const tab = await siteTab();
    // MV2 expects {tab}, MV3 {url}.
    await run('return browser.runtime.sendMessage(args[0]);', { action, url: tab.url, tab });
    await sleep(300);
}
async function setSettings(patch) {
    await run(`const r = await browser.storage.local.get('mbSettings');
               await browser.storage.local.set({ mbSettings: Object.assign(r.mbSettings, args[0]) });
               browser.runtime.sendMessage({ action: 'optionUpdated' }).catch(() => {}); // MV2 only`, patch);
    await sleep(500);
}

let failures = 0, skipped = 0;
async function step(name, fn, { only } = {}) {
    if (only && only !== MV) {
        skipped++;
        console.log(`skip ${name} (MV${only} only)`);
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

console.log(`Firefox ${browserVersion}, MV${MV} build from ${extDir === repo ? 'working tree' : extDir}\n`);

await step('host permissions granted', async () => {
    const granted = await run(`return chrome.permissions.contains({ origins: ['http://*/*', 'https://*/*'] });`);
    assert.ok(granted, 'host permissions not granted');
}, { only: 3 });

await step('static filters block, unrelated script loads, inline miner stopped', async () => {
    const r = await visit();
    assert.ok(!hit(r, '/lib/coinhive.min.js'), 'coinhive.min.js reached server');
    assert.ok(!hit(r, 'coinhive.com'), 'coinhive.com reached server');
    assert.ok(hit(r, 'userblocked.test'), 'userblocked.test should load before user filter is set');
    assert.ok(hit(r, '/ok.js'), 'ok.js should load');
    assert.ok(r.stopped, 'inline miner not stopped');
});

await step('popup data and badge: blocked requests and inline kill recorded for the tab', async () => {
    const tab = await siteTab();
    const s = await run(`const s = await chrome.storage.session.get('tab:' + args[0]);
                         return { labels: s['tab:' + args[0]] || [],
                                  badge: await chrome.action.getBadgeText({ tabId: args[0] }),
                                  hasMatchedRules: typeof chrome.declarativeNetRequest.getMatchedRules === 'function' };`, tab.id);
    assert.ok(!s.hasMatchedRules, 'Firefox now has getMatchedRules: the webRequest fallback can go');
    for (const l of ['coinhive.min.js', 'coinhive.com', 'CoinHive (inline)']) {
        assert.ok(s.labels.includes(l), `missing ${l}: ${JSON.stringify(s)}`);
    }
    assert.equal(s.badge, String(s.labels.length));
}, { only: 3 });

await step('user filter blocks after saving it in options', async () => {
    await go(base + 'options.html');
    await run(`document.querySelector('.filters-btn').click();
               document.getElementById('mbUserFilters').value = '*://*.userblocked.test/*';
               document.getElementById('mbUserFiltersSave').click();`);
    await sleep(800);
    const r = await visit();
    assert.ok(!hit(r, 'userblocked.test'), 'user filtered host reached server');
});

await step('whitelisted domain: nothing blocked, minerkill not injected', async () => {
    await send('addWlist');
    const r = await visit();
    assert.ok(hit(r, '/lib/coinhive.min.js') && hit(r, 'coinhive.com') && hit(r, 'userblocked.test'), JSON.stringify(r.hits));
    assert.ok(!r.stopped, 'minerkill ran on whitelisted site');
    await send('removeWlist');
    const r2 = await visit();
    assert.ok(!hit(r2, 'coinhive.com') && r2.stopped, 'blocking did not return after un-whitelisting');
});

await step('paused: nothing blocked; resumed: blocking returns', async () => {
    await send('mbPause');
    const r = await visit();
    assert.ok(hit(r, '/lib/coinhive.min.js') && hit(r, 'coinhive.com'), 'blocked while paused');
    assert.ok(!r.stopped, 'minerkill ran while paused');
    await send('mbStart');
    const r2 = await visit();
    assert.ok(!hit(r2, '/lib/coinhive.min.js') && !hit(r2, 'coinhive.com') && r2.stopped, 'not blocking after resume');
});

await step('mbFilters off disables the bundled filters only', async () => {
    await setSettings({ mbFilters: false });
    const r = await visit();
    assert.ok(hit(r, 'coinhive.com'), 'bundled filter still active');
    assert.ok(!hit(r, 'userblocked.test'), 'user filter should stay active');
    await setSettings({ mbFilters: true });
    const r2 = await visit();
    assert.ok(!hit(r2, 'coinhive.com'), 'bundled filters did not come back');
});

await step('popup page renders the blocked list', async () => {
    await toSite();
    hits.length = 0;
    await go(site);
    await sleep(3000);
    await toExt();
    await go(base + 'popup.html');
    await sleep(300);
    // The popup reads the active tab, which is this one; point it at the
    // site tab and run its init again.
    const out = await run(`
        // Use promise-based browser.* (chrome.* is callback-only in Firefox MV2),
        // bound before the override: in MV3 chrome.tabs and browser.tabs are one object.
        const query = browser.tabs.query.bind(browser.tabs);
        chrome.tabs.query = (info, cb) => {
            const p = query({}).then((ts) => ts.filter((t) => t.url.startsWith(args[0])));
            if (cb) p.then(cb);
            return p;
        };
        const errors = [];
        window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
        window.addEventListener('error', (e) => errors.push(String(e.message)));
        document.getElementById('blockedDomains').innerHTML = '';
        document.dispatchEvent(new Event('DOMContentLoaded'));
        await new Promise((r) => setTimeout(r, 700));
        return { errors, num: document.getElementById('blockedNum').textContent,
                 rows: [...document.querySelectorAll('#blockedDomains td')].map((t) => t.textContent) };`,
        site);
    // MV2 lists root domains of blocked requests; MV3 lists filter labels.
    const expected = MV === 3 ? ['coinhive.min.js', 'coinhive.com', 'CoinHive (inline)']
                              : ['site.test', 'coinhive.com', 'CoinHive (inline)'];
    for (const e of expected) {
        assert.ok(out.rows.includes(e), `missing "${e}" in [${out.rows.join(', ')}] (count ${out.num}) ${out.errors.join('; ')}`);
    }
    assert.equal(Number(out.num), out.rows.length);
});

await wd('DELETE', S(''));
gd.kill();
server.close();
rmSync(tmpRoot, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed, ${skipped} skipped` : `\nall passed (${skipped} skipped)`);
process.exit(failures ? 1 : 0);

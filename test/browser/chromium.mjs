// End-to-end check of the MV3 build in Chromium (Playwright).
//
//   npm run test:browser            (headless; HEADED=1 to watch)
//
// Every hostname resolves to a local server, so requests that reach the
// server were not blocked.

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const extPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const hits = [];
const server = createServer((req, res) => {
    const url = `http://${req.headers.host}${req.url}`;
    hits.push(url);
    if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!doctype html><title>t</title>
<script>
  // CoinHive-shaped inline miner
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
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const userDir = mkdtempSync(join(tmpdir(), 'mb-chromium-'));
const context = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium',
    headless: !process.env.HEADED,
    args: [
        `--disable-extensions-except=${extPath}`,
        `--load-extension=${extPath}`,
        `--host-resolver-rules=MAP * 127.0.0.1`,
    ],
});

let failures = 0;
async function step(name, fn) {
    try {
        await fn();
        console.log(`ok   ${name}`);
    } catch (e) {
        failures++;
        console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
    }
}

let [sw] = context.serviceWorkers();
sw = sw || await context.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;

const worker = async () => context.serviceWorkers()[0] || context.waitForEvent('serviceworker');
const extPage = await context.newPage();
await extPage.goto(`chrome-extension://${extId}/options.html`);
const send = (msg) => extPage.evaluate((m) => chrome.runtime.sendMessage(m), msg);
const setSettings = (patch) => extPage.evaluate(async (p) => {
    const s = await utils.getSettings();
    await utils.setSettings(Object.assign(s, p));
}, patch);
// Wait for the background to catch up with a storage change.
const settle = () => extPage.waitForTimeout(500);

const site = `http://site.test:${port}/`;
const page = await context.newPage();

async function visit() {
    hits.length = 0;
    await page.goto(site);
    await page.waitForTimeout(3000); // minerkill scans 2s after document_idle
    return {
        hits: hits.slice(),
        stopped: await page.evaluate(() => window.minerStopped === true),
    };
}

const hit = (r, path) => r.hits.some((u) => u.includes(path));

async function popupState() {
    // What the popup shows: getMatchedRules labels + inline kills.
    const w = await worker();
    return w.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        const m = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
        const s = await chrome.storage.session.get('tab:' + tab.id);
        return { rules: m.rulesMatchedInfo.map((i) => i.rule), kills: s['tab:' + tab.id] || [] };
    }, `http://site.test:${port}/*`);
}

await step('static filters block, unrelated script loads, inline miner stopped', async () => {
    const r = await visit();
    assert.ok(!hit(r, '/lib/coinhive.min.js'), 'coinhive.min.js reached server');
    assert.ok(!hit(r, 'coinhive.com'), 'coinhive.com reached server');
    assert.ok(hit(r, 'userblocked.test'), 'userblocked.test should load before user filter is set');
    assert.ok(hit(r, '/ok.js'), 'ok.js should load');
    assert.ok(r.stopped, 'inline miner not stopped');
});

await step('popup data: matched rules and inline kill for the tab', async () => {
    const s = await popupState();
    assert.ok(s.rules.length >= 2, JSON.stringify(s));
    assert.deepEqual(s.kills, ['CoinHive (inline)']);
});

await step('user filter blocks after saving it in options', async () => {
    await extPage.click('.filters-btn');
    await extPage.fill('#mbUserFilters', '*://*.userblocked.test/*');
    await extPage.click('#mbUserFiltersSave');
    await settle();
    const r = await visit();
    assert.ok(!hit(r, 'userblocked.test'), 'user filtered host reached server');
});

await step('whitelisted domain: nothing blocked, minerkill not injected', async () => {
    await send({ action: 'addWlist', url: site });
    const r = await visit();
    assert.ok(hit(r, '/lib/coinhive.min.js') && hit(r, 'coinhive.com') && hit(r, 'userblocked.test'), JSON.stringify(r.hits));
    assert.ok(!r.stopped, 'minerkill ran on whitelisted site');
    await send({ action: 'removeWlist', url: site });
    const r2 = await visit();
    assert.ok(!hit(r2, 'coinhive.com') && r2.stopped, 'blocking did not return after un-whitelisting');
});

await step('paused: nothing blocked; resumed: blocking returns', async () => {
    await send({ action: 'mbPause' });
    const r = await visit();
    assert.ok(hit(r, '/lib/coinhive.min.js') && hit(r, 'coinhive.com'), 'blocked while paused');
    assert.ok(!r.stopped, 'minerkill ran while paused');
    await send({ action: 'mbStart' });
    const r2 = await visit();
    assert.ok(!hit(r2, '/lib/coinhive.min.js') && !hit(r2, 'coinhive.com') && r2.stopped, 'not blocking after resume');
});

await step('mbFilters off disables the static ruleset only', async () => {
    await setSettings({ mbFilters: false });
    await settle();
    const r = await visit();
    assert.ok(hit(r, 'coinhive.com'), 'static rule still active');
    assert.ok(!hit(r, 'userblocked.test'), 'user rule should stay active');
    await setSettings({ mbFilters: true });
    await settle();
});

await step('service worker restart: blocking and settings survive', async () => {
    const cdp = await context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await page.waitForTimeout(500);
    const r = await visit();
    assert.ok(!hit(r, 'coinhive.com') && !hit(r, 'userblocked.test') && r.stopped, JSON.stringify(r));
    const s = await popupState();
    assert.deepEqual(s.kills, ['CoinHive (inline)']);
});

await step('popup page renders the blocked list', async () => {
    // The popup reads the active tab, so bring the site to front and open
    // popup.html in a background tab of the same window is not possible;
    // instead, load it and point tabs.query at the site tab.
    const popup = await context.newPage();
    await popup.addInitScript((url) => {
        const q = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = () => q({ url });
    }, `http://site.test:${port}/*`);
    popup.on('console', (m) => console.log('     popup console:', m.text()));
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.waitForTimeout(500);
    const num = await popup.textContent('#blockedNum');
    const rows = await popup.$$eval('#blockedDomains td', (tds) => tds.map((t) => t.textContent));
    assert.ok(Number(num) >= 3, `count ${num}: ${rows}`);
    assert.ok(rows.includes('coinhive.min.js') && rows.includes('coinhive.com') && rows.includes('CoinHive (inline)'), rows.join(', '));
    await popup.close();
});

await context.close();
server.close();
rmSync(userDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);

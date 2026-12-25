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
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const dnr = createRequire(import.meta.url)('../../js/dnr.js');
const utils = createRequire(import.meta.url)('../../js/utils.js');

// Our converter accepts this filter; Chrome's regex engine refuses the
// compiled rule (memoryLimitExceeded), which makes updateDynamicRules reject
// the whole batch. Steps that need a browser-rejected filter use it and are
// skipped in a browser that accepts it.
export const TOO_BIG = '*://*.x.test/' + 'a*'.repeat(400);

// The websocket step's own websocket-only filter, added as a user filter so
// the step works with any build's bundled list.
const WS_ONLY_FILTER = 'ws://*.wsonly.test/*';

const KNOWN_INLINE = utils.INLINE_LABELS;

// Evaluated in the site page after a visit: which fake inline miners were
// stopped (stopped = CoinHive, the one most checks look at).
export const MINER_STATE = `({
    stopped: window.minerStopped === true,
    mineralt: window.mineraltStopped === true,
    webminerpool: window.wmpStopped === true,
    wmpFork: window.wmpForkStopped === true,
    webMiner: window.webMinerStopped === true,
    cryptoLoot: window.crltStopped === true,
    nimiq: window.nimiqStopped === true && window.nimiqDisconnected === true,
    lexical: window.lexicalStopped === true,
    lookalike: window.lookalikeStopped === true,
    queueStub: window.queueStubCalled === true,
    poolClosed: window.poolClosed === true,
    chatOpen: window.chatOpen === true,
    minerWorkerAlive: window.minerWorkerAlive === true,
    blobWorkerAlive: window.blobWorkerAlive === true,
    okWorkerAlive: window.okWorkerAlive === true,
    ownWorkerAlive: window.ownWorkerAlive === true,
    globalsCleared: 'fakeMiner' in window && window.fakeMiner === null
        && window.fakeMineralt === null && window.fakeWmp === null
        && window.FakeWebMiner.activeMiner === null && window.miner === null && window.$.miner === null,
})`;

// Hostnames the pages use; drivers must resolve all of them to 127.0.0.1.
export const HOSTS = [
    'site.test', 'other.test', 'frame.test', 'coinhive.com', 'cdn.userblocked.test',
    'wsonly.test', 'pool.wsonly.test', 'server.duinocoin.com',
    'xn--mnchen-3ya.de', // münchen.de, for the IDN user filter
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
  // A queue stub that answers every name with a function (Amplitude's
  // window.engagement): must be left alone, nothing called on it.
  window.queueStub = new Proxy({}, { get: () => function () { window.queueStubCalled = true; } });
  // opd-ai WebMiner, held only by its class's static field (one level down).
  window.FakeWebMiner = class {
    static activeMiner = null;
    constructor() { this.mining = true; this.stats = {}; this.constructor.activeMiner = this; }
    isMining() { return this.mining; } getStats() { return {}; } pauseMining() {} resumeMining() {}
    stop() { window.webMinerStopped = true; }
  };
  new FakeWebMiner();
  // CryptoLoot 4.9.x: its stop() calls the instance by its global name, so
  // the miner killer must stop it before it clears the global.
  var miner = { _siteKey: 'k', isRunning() { return true; }, _emit() {},
    stop() { miner._emit('close'); window.crltStopped = true; } };
  // Nimiq NanoPoolMiner as nimiq/web-miner holds it: $.miner, getters on the prototype.
  window.$ = { miner: new (class {
    startWork() {} stopWork() { window.nimiqStopped = true; } disconnect() { window.nimiqDisconnected = true; }
    get working() { return true; } get hashrate() { return 5; } get throttleWait() { return 100; }
  })() };
</script>
<script>
  // A Webminerpool fork as easyhash.de's tkefrep.js defines it: top-level
  // functions with a renamed API, so the miner is the global object itself.
  function removeWorker() {} function deleteAllWorkers() {} function informWorker() {}
  function on_servermsg() {} function on_workermsg() {} function addW() {} function EverythingIsLife() {}
  function stopM() { window.wmpForkStopped = true; }
  var totalh = 0;
</script>
<script src="/lib/coinhive.min.js"></script>
<script src="http://coinhive.com:${port}/lib/x.js"></script>
<script src="http://cdn.userblocked.test:${port}/u.js"></script>
<script src="/ok.js"></script>`,
        // A miner inside a third-party iframe.
        '/frame': () => `<!doctype html><title>frame</title>
<iframe src="http://frame.test:${port}/inner"></iframe>`,
        '/inner': () => `<!doctype html><script src="/lib/coinhive.min.js"></script>`,
        // A top-level const miner (webturtle; CryptoLoot works with one too): no
        // window property, only a name in the global lexical scope.
        '/lexical': () => `<!doctype html><title>lexical</title>
<script>
  const miner = { _siteKey: 'k', isRunning() { return true; }, _emit() {},
    stop() { miner._emit('close'); window.lexicalStopped = true; } };
</script>`,
        // Miners the scan cannot reach (a closure here, an ES module in
        // cpu-web-miner): caught by the protocol on their socket (/hooks) and
        // by the script of their workers (/workers). The chat socket and the
        // plain workers must be left alone, also on the page whose socket is
        // a miner's.
        '/hooks': () => `<!doctype html><title>hooks</title>
<script>
  (() => {
    const pool = new WebSocket('ws://site.test:${port}/pool');
    pool.onopen = () => pool.send(JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'login',
      params: { login: 'wallet', pass: 'x', agent: 'webminer/1.0' } }));
    pool.onclose = () => { window.poolClosed = true; };
    const chat = new WebSocket('ws://site.test:${port}/chat');
    chat.onopen = () => { chat.send(JSON.stringify({ method: 'login', params: { login: 'alice', pass: 'pw' } }));
      window.chatOpen = true; };
    chat.onclose = () => { window.chatOpen = false; };
    // Posts after the pool login was refused: a miner socket must not
    // terminate the page's other workers.
    const own = new Worker('data:text/javascript,' + encodeURIComponent('setTimeout(() => postMessage("alive"), 800)'));
    own.onmessage = () => { window.ownWorkerAlive = true; };
  })();
</script>`,
        '/workers': () => `<!doctype html><title>workers</title>
<script>
  (() => {
    const glue = 'var Module = {}; Module["_cwm_yespower"] = function () {}; postMessage("alive");';
    const minerWorker = new Worker('data:text/javascript;base64,' + btoa(glue));
    minerWorker.onmessage = () => { window.minerWorkerAlive = true; };
    const blobUrl = URL.createObjectURL(new Blob(['self.cryptonight_hash = 1; setTimeout(() => postMessage("alive"), 300);'],
      { type: 'text/javascript' }));
    const blobWorker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
    blobWorker.onmessage = () => { window.blobWorkerAlive = true; };
    const okWorker = new Worker('data:text/javascript,' + encodeURIComponent('postMessage("alive")'));
    okWorker.onmessage = () => { window.okWorkerAlive = true; };
  })();
</script>`,
        // A websocket-only filter (WS_ONLY_FILTER) must block the socket but
        // not ordinary requests to the same host.
        '/ws': () => `<!doctype html><title>ws</title>
<script src="http://wsonly.test:${port}/site.js"></script>
<script>
  new WebSocket('ws://pool.wsonly.test:${port}/socket');
  new WebSocket('ws://site.test:${port}/relay?proxy=ws://pool.example');
  new WebSocket('ws://site.test:${port}/chat');
</script>`,
        // Dispatches the miner killer's DOM event with made-up labels; the
        // background must accept only the three real inline labels.
        '/spam': () => `<!doctype html><title>spam</title>
<script>
  for (let i = 0; i < 200; i++) document.dispatchEvent(new CustomEvent('minerBlocked', { detail: 'forged ' + i }));
  for (const l of ${JSON.stringify(KNOWN_INLINE)}) document.dispatchEvent(new CustomEvent('minerBlocked', { detail: l }));
</script>`,
        // duco.js's hidden iframe, the official Duino-Coin worker and its HTTP
        // fallback: all blocked by the bundled list. The API call duco.js
        // makes for stats must load.
        '/duino': () => `<!doctype html><title>duino</title>
<iframe style="display:none" src="/webminer.html?username=u&threads=1&rigid=duco.js&keyinput="></iframe>
<script>
  new Worker('http://site.test:${port}/js/webminer/worker-k9p2.js?v=5.4.4');
  fetch('http://server.duinocoin.com:${port}/legacy_job?u=u&i=x&nocache=1').catch(() => {});
  fetch('http://server.duinocoin.com:${port}/users/u').catch(() => {});
</script>`,
        // A script from an IDN host, blocked by the user filter "*://*.münchen.de/*".
        '/idn': () => `<!doctype html><title>idn</title>
<script src="http://xn--mnchen-3ya.de:${port}/x.js"></script>`,
    };
    const server = createServer((req, res) => {
        hits.push(`http://${req.headers.host}${req.url}`);
        const page = pages[req.url];
        res.writeHead(200, { 'content-type': page ? 'text/html' : 'text/javascript' });
        res.end(page ? page() : '');
    });
    // Sockets to /pool and /chat are accepted, and every text message they
    // get is recorded as "wsmsg <path> <text>"; the others are dropped.
    server.on('upgrade', (req, socket) => {
        hits.push(`ws://${req.headers.host}${req.url}`);
        if (req.url !== '/pool' && req.url !== '/chat') {
            socket.destroy();
            return;
        }
        const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        let buf = Buffer.alloc(0);
        socket.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            // Client frames are masked; the test pages send short ones (< 64 KiB).
            while (buf.length >= 6) {
                const op = buf[0] & 0x0f;
                let len = buf[1] & 0x7f, at = 2;
                if (len === 126) { len = buf.readUInt16BE(2); at = 4; }
                if (buf.length < at + 4 + len) break;
                const mask = buf.subarray(at, at + 4);
                const data = Buffer.from(buf.subarray(at + 4, at + 4 + len)).map((b, i) => b ^ mask[i % 4]);
                buf = buf.subarray(at + 4 + len);
                if (op === 1) hits.push(`wsmsg ${req.url} ${data.toString()}`);
                if (op === 8) { socket.end(); return; }
            }
        });
        socket.on('error', () => {});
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
    async function openPopup(prefix = site) {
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
                     buttons: ['startButton', 'pauseButton', 'addWlist', 'removeWlist'].filter(shown),
                     version: (document.getElementById('version') || {}).textContent };`, prefix);
    }
    const message = (msg) => d.ext(`return api.runtime.sendMessage(args[0]);`, msg);
    const badgeOf = (tabId) => d.ext(`return api.action.getBadgeText({ tabId: args[0] });`, tabId);
    const filterErrors = () => d.ext(`return (await api.storage.local.get('mbFilterErrors')).mbFilterErrors || [];`);
    const dynamicRuleIds = () => d.ext(`return (await api.declarativeNetRequest.getDynamicRules()).map((r) => r.id).sort((a, b) => a - b);`);
    // Types a filter list into the options page and clicks Save.
    async function saveFilters(text) {
        await d.openExt('options.html');
        return d.ext(`
            document.querySelector('.filters-btn').click();
            const ta = document.getElementById('mbUserFilters');
            ta.value = args[0];
            document.getElementById('mbUserFiltersSave').click();
            await new Promise((r) => setTimeout(r, 1200));
            const list = document.getElementById('mbUserFiltersErrors');
            return { border: ta.style.borderColor,
                     errors: list ? [...list.querySelectorAll('li')].map((li) => li.textContent) : [],
                     saved: (await api.storage.local.get('mbSettings')).mbSettings.mbUserFilters,
                     panel: [...document.querySelectorAll('#mbFilterErrorsList li')].map((li) => li.textContent),
                     filterErrors: (await api.storage.local.get('mbFilterErrors')).mbFilterErrors || [] };`, text);
    }
    const click = (id) => d.ext(`document.getElementById(args[0]).click();`, id);
    // Blocking in its default state: static rules on, user filter set, not paused.
    async function assertBlocking(msg) {
        const r = await visit();
        assert.ok(!hit('/lib/coinhive.min.js') && !hit('coinhive.com') && r.stopped,
            `${msg}: ${JSON.stringify(r)}`);
    }

    async function step(name, fn, { mv, needs, skip } = {}) {
        if (onlyNames && !onlyNames.some((n) => name.includes(n))) return;
        const why = mv && mv !== MV ? `MV${mv} only` : needs && !d[needs] ? `driver has no ${needs}` : skip || null;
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

    // Does this browser refuse the oversized regex rule? Checked with a rule
    // outside the extension's ID ranges, and with isRegexSupported.
    const tooBigRegex = dnr.filterToCondition(TOO_BIG).regexFilter;
    const browserRejectsTooBig = MV === 3 && await d.ext(`
        try {
            await api.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 999, priority: 1, action: { type: 'block' },
                condition: { regexFilter: args[0] } }] });
        } catch (e) { return true; }
        await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [999] });
        return false;`, tooBigRegex);
    const regexCheckRejectsTooBig = MV === 3 && !(await d.ext(
        `return (await api.declarativeNetRequest.isRegexSupported({ regex: args[0] })).isSupported;`, tooBigRegex));
    const acceptsTooBig = !browserRejectsTooBig && 'this browser accepts the oversized regex';
    if (MV === 3) {
        console.log(`oversized regex: updateDynamicRules ${browserRejectsTooBig ? 'rejects' : 'accepts'}, isRegexSupported ${regexCheckRejectsTooBig ? 'rejects' : 'accepts'}\n`);
    }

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

    // The families every build knows, the MV2 baseline included.
    await step('inline miner killer stops CoinHive, Mineralt and Webminerpool, not look-alikes', async () => {
        const r = await visit();
        assert.ok(r.stopped, 'CoinHive-style miner not stopped');
        assert.ok(r.mineralt, 'Mineralt-style miner not stopped');
        assert.ok(r.webminerpool, 'Webminerpool-style miner not stopped');
        assert.ok(!r.lookalike, 'look-alike object without a site key was stopped');
    });

    await step('inline miner killer stops Webminerpool forks, WebMiner, CryptoLoot and Nimiq, not a queue stub', async () => {
        const r = await visit();
        assert.ok(r.wmpFork, 'Webminerpool fork made of globals not stopped');
        assert.ok(r.webMiner, 'WebMiner on a static field not stopped');
        assert.ok(r.cryptoLoot, 'CryptoLoot-style var miner not stopped (or its stop() threw)');
        assert.ok(r.nimiq, 'Nimiq $.miner not stopped and disconnected');
        assert.ok(r.globalsCleared, 'miner globals not set to null');
        assert.ok(!r.queueStub, 'a function of the queue stub was called');
        const out = await openPopup();
        for (const e of ['CoinHive (inline)', 'Mineralt (inline)', 'Webminerpool (inline)', 'WebMiner (inline)', 'Nimiq (inline)']) {
            assert.ok(out.rows.includes(e), `popup misses "${e}": [${out.rows.join(', ')}]`);
        }
        await d.openExt('options.html');
    }, { mv: 3 });

    await step('inline miner killer stops a top-level const miner', async () => {
        const r = await visit(srv.url('site.test', '/lexical'));
        assert.ok(r.lexical, 'const miner not stopped: the MAIN-world script does not see the page\'s lexical globals');
    }, { mv: 3 });

    await step('hooks: a pool login closes the socket before it is sent, only miner workers are terminated', async () => {
        const r = await visit(srv.url('site.test', '/hooks'));
        assert.ok(hit('ws://site.test:' + srv.port + '/pool'), 'pool socket never opened');
        assert.ok(!hit('wsmsg /pool'), 'the pool login reached the server');
        assert.ok(r.poolClosed, 'pool socket not closed');
        assert.ok(hit('wsmsg /chat {"method":"login"'), 'the chat login did not reach the server');
        assert.ok(r.chatOpen, 'chat socket closed');
        assert.ok(r.ownWorkerAlive, 'the page\'s own worker was terminated with the miner socket');
        const socketOut = await openPopup();
        assert.ok(socketOut.rows.includes('Miner socket (inline)'), `popup misses the socket: [${socketOut.rows.join(', ')}]`);
        const w = await visit(srv.url('site.test', '/workers'));
        assert.ok(!w.minerWorkerAlive, 'data: worker with miner code ran');
        assert.ok(!w.blobWorkerAlive, 'blob: worker with miner code ran');
        assert.ok(w.okWorkerAlive, 'plain data: worker did not run');
        const out = await openPopup();
        assert.ok(out.rows.includes('Miner worker (inline)'), `popup misses the worker: [${out.rows.join(', ')}]`);
        assert.ok(!out.rows.includes('Miner socket (inline)'), `socket counted on the workers page: [${out.rows.join(', ')}]`);
        await d.openExt('options.html');
    }, { mv: 3 });

    await step('Duino-Coin web miner: iframe, worker and HTTP fallback blocked, API not', async () => {
        await visit(srv.url('site.test', '/duino'));
        assert.ok(hit('/duino'), 'page did not load');
        assert.ok(!hit('webminer.html'), 'webminer.html iframe reached the server');
        assert.ok(!hit('/js/webminer/worker-'), 'web miner worker reached the server');
        assert.ok(!hit('/legacy_job'), 'legacy_job fallback reached the server');
        assert.ok(hit('server.duinocoin.com:' + srv.port + '/users/u'), 'the API call was blocked');
    }, { mv: 3 });

    await step('miner script inside a third-party iframe is blocked', async () => {
        await visit(srv.url('site.test', '/frame'));
        assert.ok(hit('frame.test') && hit('/inner'), 'iframe did not load');
        assert.ok(!hit('/lib/coinhive.min.js'), 'coinhive.min.js in iframe reached server');
    });

    await step('websocket filters block sockets only; ?proxy=ws:// blocked', async () => {
        // A filter of the test's own, so the step does not depend on which
        // hosts the bundled list of the build under test blocks.
        const before = (await settings()).mbUserFilters;
        await setSettings({ mbUserFilters: [...before, WS_ONLY_FILTER] });
        try {
            await visit(srv.url('site.test', '/ws'));
            await sleep(500);
            assert.ok(hit('wsonly.test:' + srv.port + '/site.js'), 'ws-only filter blocked a script from the same host');
            assert.ok(!hit('ws://pool.wsonly.test'), 'pool websocket reached server');
            assert.ok(!hit('proxy=ws://'), '?proxy=ws:// websocket reached server');
            assert.ok(hit('ws://site.test:' + srv.port + '/chat'), 'unrelated websocket was blocked');
        } finally {
            await setSettings({ mbUserFilters: before });
        }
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

    await step('badge adds the inline kills to the browser count (browser badge)', async () => {
        const { hits } = await visit();
        const tab = await siteTab();
        const s = await d.ext(`const s = await api.storage.session.get('tab:' + args[0]);
                               return { labels: s['tab:' + args[0]] || [], badge: await api.action.getBadgeText({ tabId: args[0] }) };`, tab.id);
        // The browser counts the scripts it blocked (those never reach the
        // server); the background adds one per inline kill.
        const scripts = ['/lib/coinhive.min.js', 'coinhive.com:', 'cdn.userblocked.test:', '/ok.js'];
        const blocked = scripts.filter((part) => !hits.some((u) => u.includes(part)));
        assert.ok(blocked.length >= 2 && !blocked.includes('/ok.js'), 'blocked: ' + blocked.join(', '));
        assert.deepEqual([...s.labels].sort(), ['CoinHive (inline)', 'Mineralt (inline)', 'Nimiq (inline)', 'WebMiner (inline)', 'Webminerpool (inline)']);
        assert.equal(s.badge, String(blocked.length + s.labels.length));
    }, { mv: 3, needs: 'actionCount' });

    await step('badge is empty on a whitelisted page (browser badge)', async () => {
        await setSettings({ mbWhiteList: ['site.test'] });
        await visit();
        const tab = await siteTab();
        assert.equal(await badgeOf(tab.id), '');
        await setSettings({ mbWhiteList: [] });
        await visit();
        assert.notEqual(await badgeOf(tab.id), '');
    }, { mv: 3, needs: 'actionCount' });

    await step('popup lists what was blocked on the tab', async () => {
        await visit();
        // MV2 lists root domains of blocked requests; MV3 lists filter labels.
        const expected = MV === 3 ? ['coinhive.min.js', 'coinhive.com', 'CoinHive (inline)']
                                  : ['site.test', 'coinhive.com', 'CoinHive (inline)'];
        // The browser and the background record a blocked request or a kill
        // a little after the page has loaded, so reopen the popup until all
        // labels are there. Few tries: each one costs two getMatchedRules
        // calls, which Chrome rate-limits.
        let out;
        const seen = [];
        for (let i = 0; i < 4; i++) {
            if (i) await sleep(1000);
            out = await openPopup();
            seen.push(out.rows.join(', '));
            if (expected.every((e) => out.rows.includes(e))) break;
        }
        if (seen.length > 1) console.log(`  note: popup needed ${seen.length} tries; earlier rows: ${seen.slice(0, -1).map((s) => `[${s}]`).join(' ')}`);
        for (const e of expected) {
            assert.ok(out.rows.includes(e), `missing "${e}" in [${out.rows.join(', ')}] (count ${out.num}) ${out.errors.join('; ')}; tries: ${seen.map((s) => `[${s}]`).join(' ')}`);
        }
        assert.equal(Number(out.num), out.rows.length);
        assert.deepEqual(out.buttons, ['pauseButton', 'addWlist']);
        await d.openExt('options.html');
    });

    await step('page cannot forge inline labels', async () => {
        await visit(srv.url('site.test', '/spam'));
        const out = await openPopup();
        assert.deepEqual(out.rows.filter((r) => !KNOWN_INLINE.includes(r)), [], 'forged labels listed: ' + out.rows.join(', '));
        assert.ok(out.rows.length > 0 && out.rows.length <= KNOWN_INLINE.length, `rows: ${out.rows.join(', ')}`);
        assert.equal(Number(out.num), out.rows.length);
        // Nothing is blocked on this page, so the badge is the inline kills alone.
        const tab = await siteTab();
        assert.equal(await badgeOf(tab.id), String(out.rows.length));
        await d.openExt('options.html');
    }, { mv: 3 });

    await step('popup hides the whitelist buttons on unsupported hosts', async () => {
        const ipv6 = `http://[::1]:${srv.port}/`;
        const r = await visit(ipv6);
        assert.ok(r.stopped, 'page did not load / minerkill did not run: ' + JSON.stringify(r));
        const out = await openPopup(ipv6);
        assert.deepEqual(out.buttons, ['pauseButton'], out.errors.join('; '));
        await d.openExt('options.html');
    }, { mv: 3 });

    await step('whitelist message rejects unsupported hosts', async () => {
        const before = (await settings()).mbWhiteList;
        const reply = await message({ action: 'addWlist', url: `http://[::1]:${srv.port}/` });
        assert.equal(reply && reply.ok, false, JSON.stringify(reply));
        assert.deepEqual((await settings()).mbWhiteList, before);
    }, { mv: 3 });

    await step('popup and options page show the manifest version', async () => {
        const version = await d.ext(`return api.runtime.getManifest().version;`);
        assert.match(version, /^\d+\.\d+\.\d+$/);
        const out = await openPopup();
        assert.equal(out.version, 'Version ' + version);
        await d.openExt('options.html');
        assert.equal(await d.ext(`return document.getElementById('mbVersion').textContent;`), 'MinerBlock v' + version);
    }, { mv: 3 });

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

    await step('options: every bad line is reported, nothing is saved', async () => {
        const before = (await settings()).mbUserFilters;
        const out = await saveFilters(['*://*.ok.test/*', '', '# comment', '*://*.ex ample.com/*', 'not a filter', TOO_BIG].join('\n'));
        assert.match(out.border, /216, 97, 97|d86161/i, 'no error border');
        const line = (n) => out.errors.find((e) => e.startsWith(`Line ${n}: `)) || '';
        assert.ok(line(4).includes('*://*.ex ample.com/*') && line(4).includes('Unsupported host'), out.errors.join(' | '));
        assert.ok(line(5).includes('not a filter') && line(5).includes('Unsupported filter'), out.errors.join(' | '));
        assert.equal(line(1), '', 'valid line reported');
        if (regexCheckRejectsTooBig) {
            assert.ok(line(6).includes(d.name === 'Chromium' ? 'memoryLimitExceeded' : TOO_BIG.slice(0, 20)), out.errors.join(' | '));
        }
        assert.deepEqual(out.saved, before, 'saved despite errors');
    }, { mv: 3 });

    await step('options: a filter only the browser refuses is reported on save or in the panel', async () => {
        const before = (await settings()).mbUserFilters;
        const out = await saveFilters(TOO_BIG);
        if (out.errors.length) {
            // Refused by isRegexSupported before saving.
            assert.deepEqual(out.saved, before);
            assert.ok(out.errors[0].startsWith('Line 1: '), out.errors.join(' | '));
            if (d.name === 'Chromium') assert.ok(out.errors[0].endsWith('memoryLimitExceeded'), out.errors[0]);
        } else {
            // Saved; the background could not install it and says so.
            assert.deepEqual(out.saved, [TOO_BIG]);
            assert.ok(out.filterErrors.some((e) => e.filter === TOO_BIG && e.source === 'runtime' && e.error), JSON.stringify(out.filterErrors));
            assert.ok(out.panel.some((t) => t.includes(TOO_BIG.slice(0, 40))), 'panel rows: ' + out.panel.join(' | '));
        }
        // Saving a list without it clears its entry.
        const restored = await saveFilters(before.join('\n'));
        assert.deepEqual(restored.saved, before);
        assert.deepEqual(restored.filterErrors.filter((e) => e.filter === TOO_BIG), []);
        assert.deepEqual(restored.panel, []);
    }, { mv: 3, skip: acceptsTooBig });

    await step('options: saved user filter blocks', async () => {
        await d.openExt('options.html');
        await d.ext(`document.querySelector('.filters-btn').click();
                     document.getElementById('mbUserFilters').value = '*://*.userblocked.test/*';
                     document.getElementById('mbUserFiltersSave').click();`);
        await sleep(800);
        await visit();
        assert.ok(!hit('userblocked.test'), 'user filtered host reached server');
    });

    await step('options: IDN host is saved as typed and blocks its punycode form', async () => {
        const before = (await settings()).mbUserFilters;
        const out = await saveFilters([...before, '*://*.münchen.de/*'].join('\n'));
        assert.deepEqual(out.errors, []);
        assert.deepEqual(out.saved, [...before, '*://*.münchen.de/*']);
        const urlFilters = await d.ext(`return (await api.declarativeNetRequest.getDynamicRules()).map((r) => r.condition.urlFilter).filter(Boolean);`);
        assert.ok(urlFilters.includes('||xn--mnchen-3ya.de^'), urlFilters.join(', '));
        await visit(srv.url('site.test', '/idn'));
        assert.ok(!hit('xn--mnchen-3ya.de'), 'IDN host reached server');
        const restored = await saveFilters(before.join('\n'));
        assert.deepEqual(restored.saved, before);
    }, { mv: 3 });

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

    await step('options: remove picks the selected domain, not its index', async () => {
        await setSettings({ mbWhiteList: ['a.test', 'b.test'] });
        await d.openExt('options.html');
        await d.ext(`document.querySelector('.Whitelist-btn').click();`);
        // The list changes behind the page's back (popup, another options page).
        await setSettings({ mbWhiteList: ['z.test', 'a.test', 'b.test'] });
        await d.ext(`const sel = document.getElementById('mbWhiteList');
                     sel.selectedIndex = [...sel.options].findIndex((o) => o.textContent === 'b.test');
                     document.getElementById('mbWhiteListRemove').click();`);
        await sleep(800);
        assert.deepEqual((await settings()).mbWhiteList, ['z.test', 'a.test']);
        await setSettings({ mbWhiteList: [] });
    }, { mv: 3 });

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

    await step('a filter the browser rejects does not disable the rest', async () => {
        // Written directly: the options page would refuse it.
        await setSettings({ mbUserFilters: ['*://*.userblocked.test/*', TOO_BIG], mbWhiteList: ['other.test'] });
        await sleep(500);
        let r = await visit();
        assert.ok(!hit('userblocked.test'), 'valid user filter not applied');
        assert.ok(!hit('coinhive.com') && r.stopped, 'static rules / minerkill broken: ' + JSON.stringify(r));
        r = await visit(srv.url('other.test'));
        assert.ok(hit('coinhive.com') && !r.stopped, 'whitelist broken');
        assert.deepEqual(await dynamicRuleIds(), [1000, 10000], 'bad rule skipped, the others installed');
        const err = (await filterErrors()).find((e) => e.filter === TOO_BIG);
        assert.ok(err && err.source === 'runtime' && err.error.length, JSON.stringify(await filterErrors()));

        // Pause then resume with the bad filter still stored.
        assert.deepEqual(await message({ action: 'mbPause' }), { ok: true });
        await sleep(700);
        r = await visit();
        assert.ok(hit('coinhive.com') && hit('userblocked.test') && !r.stopped, 'not paused: ' + JSON.stringify(r));
        assert.deepEqual(await message({ action: 'mbStart' }), { ok: true });
        await sleep(700);
        r = await visit();
        assert.ok(!hit('coinhive.com') && !hit('userblocked.test') && r.stopped, 'not resumed: ' + JSON.stringify(r));

        await setSettings({ mbUserFilters: ['*://*.userblocked.test/*'], mbWhiteList: [] });
        await d.ext(`await api.storage.local.remove('mbFilterErrors');`);
    }, { mv: 3, skip: acceptsTooBig });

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

    // Smoke check only: rules removed and re-added look the same afterwards.
    // test/unit/background.test.mjs counts the writes.
    await step('show count toggle rewrites no rules and no scripts', async () => {
        const snapshot = () => d.ext(`return { rules: await api.declarativeNetRequest.getDynamicRules(),
                                                scripts: await api.scripting.getRegisteredContentScripts() };`);
        const before = await snapshot();
        assert.ok(before.rules.length > 0 && before.scripts.length === 1, JSON.stringify(before));
        await clickShowCount();
        await clickShowCount();
        assert.deepEqual(await snapshot(), before);
    }, { mv: 3 });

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
    // 1.x accepted any "scheme://host/path*"; ftp cannot become a DNR rule.
    mbUserFilters: ['*://*.userblocked.test/*', 'ftp://old.test/*'],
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
        assert.deepEqual(s.mbUserFilters, ['*://*.userblocked.test/*']);
        const shown = await d.ext(`return [...document.querySelectorAll('#mbWhiteList option')].map((o) => o.textContent);`);
        assert.deepEqual(shown, ['other.test', 'kept.org']);
    });
    await check('update moves unconvertible filters to mbFilterErrors and the options page shows them', async () => {
        const errors = await d.ext(`return (await api.storage.local.get('mbFilterErrors')).mbFilterErrors;`);
        assert.deepEqual(errors.map((e) => [e.filter, e.source]), [['ftp://old.test/*', 'update']]);
        assert.match(errors[0].error, /Unsupported filter/);
        await d.openExt('options.html');
        const panel = await d.ext(`return { shown: document.getElementById('mbFilterErrors').style.display !== 'none',
                                            rows: [...document.querySelectorAll('#mbFilterErrorsList li')].map((li) => li.textContent) };`);
        assert.ok(panel.shown, 'panel hidden');
        assert.ok(panel.rows.some((r) => r.includes('ftp://old.test/*')), panel.rows.join(' | '));
    });
    await check('saving the filter list keeps the migration notice until it is dismissed', async () => {
        await d.ext(`document.querySelector('.filters-btn').click();
                     document.getElementById('mbUserFilters').value = args[0];
                     document.getElementById('mbUserFiltersSave').click();`, '*://*.userblocked.test/*\n*://*.unused.test/*');
        await new Promise((r) => setTimeout(r, 1000));
        const errors = () => d.ext(`return (await api.storage.local.get('mbFilterErrors')).mbFilterErrors;`);
        const shown = () => d.ext(`return document.getElementById('mbFilterErrors').style.display !== 'none';`);
        assert.deepEqual((await errors()).map((e) => [e.filter, e.source]), [['ftp://old.test/*', 'update']]);
        assert.ok(await shown(), 'panel hidden after save');
        await d.ext(`document.getElementById('mbFilterErrorsDismiss').click();`);
        await new Promise((r) => setTimeout(r, 500));
        assert.ok((await errors()) == null, 'notice not removed'); // WebDriver returns undefined as null
        assert.ok(!(await shown()), 'panel shown after dismiss');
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

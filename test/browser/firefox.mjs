// End-to-end check in Firefox, through geckodriver (WebDriver classic over HTTP).
//
//   npm run test:firefox                      MV3 build in this working tree
//   npm run test:firefox -- --mv2 [ref]       MV2 build from git ref (default: master), as a baseline
//   npm run test:firefox -- --migrate [ref]   install the MV2 build from ref, seed 1.2.x settings,
//                                             update to this working tree, check the migration
//   --only name1,name2                        run matching scenarios only
//
//   FIREFOX_BIN   Firefox binary  (default ~/.cache/minerblock-test/firefox-stable/firefox/firefox)
//   GECKODRIVER   geckodriver     (default ~/.cache/minerblock-test/bin/geckodriver)
//   HEADED=1      show the browser
//
// Scenarios: scenarios.mjs. Test hostnames resolve locally (network.dns.localDomains).

import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { startServer, runScenarios, runMigrationChecks, LEGACY_SETTINGS, HOSTS, MINER_STATE } from './scenarios.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = join(homedir(), '.cache', 'minerblock-test');
const firefoxBin = process.env.FIREFOX_BIN || join(cache, 'firefox-stable', 'firefox', 'firefox');
const geckodriver = process.env.GECKODRIVER || join(cache, 'bin', 'geckodriver');

function flag(name) {
    const i = process.argv.indexOf(name);
    if (i < 0) return null;
    const next = process.argv[i + 1];
    return next && !next.startsWith('-') ? next : true;
}
const mv2Ref = flag('--mv2');
const migrateRef = flag('--migrate');
const onlyArg = flag('--only');
const only = typeof onlyArg === 'string' ? onlyArg.split(',') : undefined;

// Every build under test gets the AMO gecko ID, so the moz-extension:// UUID
// can be pinned with a pref and an MV2 -> MV3 install is an update.
const ADDON_ID = 'xd4rker@gmail.com';
const tmpRoot = mkdtempSync(join(tmpdir(), 'mb-firefox-'));

function checkout(ref) {
    const dir = join(tmpRoot, 'ext-' + ref.replace(/[^\w.-]/g, '_'));
    mkdirSync(dir, { recursive: true });
    execFileSync('sh', ['-c', `git -C "${repo}" archive "${ref}" | tar -x -C "${dir}"`]);
    const manifestPath = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.browser_specific_settings = { gecko: { id: ADDON_ID } };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    return dir;
}
const mvOf = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).manifest_version;

const legacyDir = migrateRef ? checkout(migrateRef === true ? 'master' : migrateRef) : null;
const extDir = mv2Ref ? checkout(mv2Ref === true ? 'master' : mv2Ref) : repo;

const uuid = randomUUID();
const base = `moz-extension://${uuid}/`;
const srv = await startServer();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
        await sleep(100);
    }
}

const session = await wd('POST', '/session', {
    capabilities: { alwaysMatch: { 'moz:firefoxOptions': {
        binary: firefoxBin,
        args: process.env.HEADED ? [] : ['-headless'],
        prefs: {
            'network.dns.localDomains': HOSTS.join(','),
            'extensions.webextensions.uuids': JSON.stringify({ [ADDON_ID]: uuid }),
            'network.proxy.type': 0,
            // Lets the test open the real toolbar popup with action.openPopup().
            'extensions.openPopupWithoutUserGesture.enabled': true,
        },
    } } },
});
const sid = session.sessionId;
const S = (p) => `/session/${sid}${p}`;
const browserVersion = session.capabilities.browserVersion;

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

// Runs an async function body in the current page. `api` is browser.*
// (promise-based in MV2 too), `args` the arguments.
const run = (body, ...args) => wd('POST', S('/execute/async'), {
    script: `const done = arguments[arguments.length - 1];
             (async (args) => { const api = globalThis.browser || globalThis.chrome;
${body}
})(Array.from(arguments).slice(0, -1))
               .then((v) => done({ ok: v }), (e) => done({ err: String(e) }));`,
    args,
}).then((r) => { if (r && r.err) throw new Error(r.err); return r && r.ok; });

async function install(dir) {
    await wd('POST', S('/moz/addon/install'), { path: dir, temporary: true });
    await sleep(Number(process.env.INSTALL_SETTLE_MS ?? 1500)); // onInstalled: rules, minerkill registration
}

// Two tabs: one for extension pages, one for the site.
const extHandle = await wd('GET', S('/window'));
const { handle: siteHandle } = await wd('POST', S('/window/new'), { type: 'tab' });
const toExt = () => wd('POST', S('/window'), { handle: extHandle });
const toSite = () => wd('POST', S('/window'), { handle: siteHandle });
await toExt();

if (legacyDir) {
    await install(legacyDir);
    await go(base + 'options.html');
    await run(`await api.storage.local.set({ mbSettings: args[0] });`, LEGACY_SETTINGS);
    await go('about:blank'); // an open extension page blocks the update
    await sleep(500);
}
await install(extDir);

const MV = mvOf(extDir);
const [hasMatchedRules, hasActionCount] = MV === 3 ? await (async () => {
    await go(base + 'options.html');
    return run(`return [typeof api.declarativeNetRequest.getMatchedRules === 'function',
                        typeof api.declarativeNetRequest.setExtensionActionOptions === 'function'];`);
})() : [false, false];

const driver = {
    name: 'Firefox',
    mv: MV,
    // Firefox lacks setExtensionActionOptions; the extension keeps its own
    // badge count (and lists blocked requests without getMatchedRules).
    manualBadge: MV === 3 && !hasActionCount,
    actionCount: MV === 3 && hasActionCount,
    async visit(url) {
        await toSite();
        await go('about:blank');
        await go(url);
        await sleep(3000); // minerkill scans 2s after load / document_idle
        const state = await run('return ' + MINER_STATE + ';');
        await toExt();
        return state;
    },
    // Always in the extension tab (selectSite / visit may have left another selected).
    async ext(body, ...args) {
        await toExt();
        return run(body, ...args);
    },
    async openExt(path) {
        await toExt();
        return go(base + path);
    },
    selectSite: toSite,
};

const what = legacyDir ? `update ${legacyDir} -> working tree` : `MV${MV} build from ${extDir === repo ? 'working tree' : extDir}`;
console.log(`Firefox ${browserVersion}, ${what}\n`);
if (MV === 3 && (hasMatchedRules || hasActionCount)) {
    console.log(`note: this Firefox has ${[hasMatchedRules && 'getMatchedRules', hasActionCount && 'setExtensionActionOptions'].filter(Boolean).join(' and ')}; the webRequest fallback may no longer be needed\n`);
}

const { failures, skipped } = legacyDir
    ? await runMigrationChecks(driver, srv)
    : await runScenarios(driver, srv, { only });

await wd('DELETE', S(''));
gd.kill();
srv.close();
rmSync(tmpRoot, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed, ${skipped} skipped` : `\nall passed (${skipped} skipped)`);
process.exit(failures ? 1 : 0);

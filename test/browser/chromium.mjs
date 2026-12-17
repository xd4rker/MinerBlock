// End-to-end check of the MV3 build in Chromium (Playwright).
//
//   npm run test:browser            (headless; HEADED=1 to watch)
//   node test/browser/chromium.mjs --only popup,whitelist
//
// Scenarios: scenarios.mjs. Every hostname resolves to the local server.

import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { startServer, runScenarios, MINER_STATE } from './scenarios.mjs';

const extPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const onlyIndex = process.argv.indexOf('--only');
const only = onlyIndex > -1 ? process.argv[onlyIndex + 1].split(',') : undefined;

const srv = await startServer();
const userDir = mkdtempSync(join(tmpdir(), 'mb-chromium-'));

let context, extId, extPage, sitePage;

async function launch() {
    context = await chromium.launchPersistentContext(userDir, {
        channel: 'chromium',
        headless: !process.env.HEADED,
        args: [
            `--disable-extensions-except=${extPath}`,
            `--load-extension=${extPath}`,
            '--host-resolver-rules=MAP * 127.0.0.1',
        ],
    });
    const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    extId = new URL(sw.url()).host;
    await new Promise((r) => setTimeout(r, 1000)); // let onInstalled / onStartup finish
    for (const p of context.pages()) await p.close().catch(() => {});
    extPage = await context.newPage();
    sitePage = await context.newPage();
}

await launch();

const driver = {
    name: 'Chromium',
    mv: 3,
    // Chromium draws the badge count itself (setExtensionActionOptions).
    actionCount: true,
    async visit(url) {
        await sitePage.goto('about:blank');
        await sitePage.goto(url);
        await sitePage.waitForTimeout(3000); // minerkill scans 2s after document_idle
        return sitePage.evaluate(MINER_STATE);
    },
    ext(body, ...args) {
        // A string expression is evaluated over CDP, so the page CSP doesn't apply.
        return extPage.evaluate(`(async (args) => { const api = chrome;\n${body}\n})(${JSON.stringify(args)})`);
    },
    async openExt(path) {
        await extPage.goto(`chrome-extension://${extId}/${path}`);
    },
    async selectSite() {
        await sitePage.bringToFront();
    },
    async restartBackground() {
        const cdp = await context.newCDPSession(sitePage);
        await cdp.send('ServiceWorker.enable');
        await cdp.send('ServiceWorker.stopAllWorkers');
        await cdp.detach();
    },
    async restartBrowser() {
        await context.close();
        await launch();
    },
};

console.log(`Chromium ${context.browser()?.version() ?? ''}, MV3 build from working tree\n`);
const { failures, skipped } = await runScenarios(driver, srv, { only });

await context.close();
srv.close();
rmSync(userDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed, ${skipped} skipped` : `\nall passed (${skipped} skipped)`);
process.exit(failures ? 1 : 0);

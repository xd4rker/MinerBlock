// False-positive crawl: loads the top sites of the Tranco list in Chromium
// with the extension and reports every inline miner it stopped there. On
// these sites that should be nothing. Manual, not part of CI: it loads real
// websites.
//
//   node test/browser/fp-crawl.mjs                  (top 400, 6 tabs, 20 s each)
//   node test/browser/fp-crawl.mjs --top 50 --tabs 4 --wait 30
//   node test/browser/fp-crawl.mjs --list sites.txt (one domain or URL per line)
//   HEADED=1 node test/browser/fp-crawl.mjs
//
// The list is cached in ~/.cache/minerblock-test. The report (every site,
// its inline kills, the filters that blocked something, load errors) is
// written to ~/.cache/minerblock-test/fp-crawl-report.json. Exit code 1 if
// any inline kill was seen.
//
// What a site gets is what the popup would list: the labels the background
// recorded for the tab, read from chrome.storage.session.

import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { createRequire } from 'node:module';

const extPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { INLINE_LABELS } = createRequire(import.meta.url)('../../js/utils.js');
const cache = join(homedir(), '.cache', 'minerblock-test');

function arg(name, fallback) {
    const i = process.argv.indexOf(name);
    return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
// Many top entries are CDNs and API hosts without a page (fbcdn.net,
// googleapis.com): 400 entries give about 300 pages that load.
const top = Number(arg('--top', 400));
const tabs = Number(arg('--tabs', 6));
// Scans run 2, 7, 17, 47 and 107 s after injection; 20 s covers the first
// three, the DOMContentLoaded and load scans, and the sockets and workers a
// page starts while loading.
const waitMs = Number(arg('--wait', 20)) * 1000;
const listFile = arg('--list', null);

async function trancoTop(n) {
    const latest = await (await fetch('https://tranco-list.eu/api/lists/date/latest')).json();
    const file = join(cache, `tranco-${latest.list_id}-1000.csv`);
    if (!existsSync(file)) {
        const res = await fetch(`https://tranco-list.eu/download/${latest.list_id}/1000`);
        if (!res.ok) throw new Error(`Tranco download: HTTP ${res.status}`);
        mkdirSync(cache, { recursive: true });
        writeFileSync(file, await res.text());
    }
    console.log(`Tranco list ${latest.list_id} (${latest.created_on.slice(0, 10)})`);
    return readFileSync(file, 'utf8').split('\n').map((l) => l.split(',')[1]).filter(Boolean).slice(0, n);
}

const domains = listFile
    ? readFileSync(listFile, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).slice(0, top)
    : await trancoTop(top);

const userDir = mkdtempSync(join(tmpdir(), 'mb-fpcrawl-'));
const context = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium',
    headless: !process.env.HEADED,
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});
const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
await new Promise((r) => setTimeout(r, 1000)); // onInstalled: rules, minerkill registration
const extPage = await context.newPage();
await extPage.goto(`chrome-extension://${extId}/options.html`);

// Pages the crawl opened; any other (a site's pop-up) is closed at once.
const ours = new Set([extPage]);
context.on('page', (p) => { if (!ours.has(p)) setTimeout(() => { if (!ours.has(p)) p.close().catch(() => {}); }, 0); });

// A new page for one site, and its tab id. The page first loads one of the
// extension's own pages with a marker, the one URL the extension can always
// read; each site gets a fresh tab, so a late redirect of the site before it
// cannot interrupt its load or bring its labels along.
async function openTab() {
    const page = await context.newPage();
    ours.add(page);
    const marker = Math.random().toString(36).slice(2);
    await page.goto(`chrome-extension://${extId}/popup.html#${marker}`);
    const tabId = await extPage.evaluate(async (m) => (await chrome.tabs.query({})).find((t) => (t.url || '').endsWith('#' + m)).id, marker);
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    return { page, tabId };
}

const results = [];
let next = 0;

async function crawlTab() {
    while (next < domains.length) {
        const i = next++;
        const domain = domains[i];
        const r = { rank: i + 1, domain, inline: [], filters: [], error: null };
        let page;
        try {
            let tabId;
            ({ page, tabId } = await openTab());
            await page.goto(/^https?:\/\//.test(domain) ? domain : 'https://' + domain + (domain.includes('/') ? '' : '/'), { waitUntil: 'domcontentloaded', timeout: 30000 });
            r.url = page.url();
            await page.waitForTimeout(waitMs);
            const labels = await extPage.evaluate(async (k) => (await chrome.storage.session.get(k))[k] || [], 'tab:' + tabId);
            r.inline = labels.filter((l) => INLINE_LABELS.includes(l));
            r.filters = labels.filter((l) => !INLINE_LABELS.includes(l));
        } catch (e) {
            r.error = String(e.message).split('\n')[0];
        }
        if (page) {
            ours.delete(page);
            await page.close().catch(() => {});
        }
        results.push(r);
        const mark = r.inline.length ? 'KILL' : r.error ? 'err ' : 'ok  ';
        console.log(`${mark} ${String(r.rank).padStart(4)} ${domain}${r.inline.length ? '  ' + r.inline.join(', ') : ''}${r.filters.length ? '  [filters: ' + r.filters.join(', ') + ']' : ''}${r.error ? '  ' + r.error : ''}`);
    }
}

console.log(`${domains.length} sites, ${tabs} tabs, ${waitMs / 1000} s each\n`);
await Promise.all(Array.from({ length: tabs }, crawlTab));
await context.close();
rmSync(userDir, { recursive: true, force: true });

results.sort((a, b) => a.rank - b.rank);
const killed = results.filter((r) => r.inline.length);
const filtered = results.filter((r) => r.filters.length);
const failed = results.filter((r) => r.error);
const reportFile = join(cache, 'fp-crawl-report.json');
writeFileSync(reportFile, JSON.stringify({ date: new Date().toISOString(), waitMs, results }, null, 2));
console.log(`\n${results.length} sites: ${killed.length} with inline kills, ${filtered.length} with blocked requests, ${failed.length} failed to load`);
for (const r of killed) console.log(`  inline kill: ${r.domain}: ${r.inline.join(', ')}`);
for (const r of filtered) console.log(`  blocked:     ${r.domain}: ${r.filters.join(', ')}`);
console.log('report: ' + reportFile);
process.exit(killed.length ? 1 : 0);

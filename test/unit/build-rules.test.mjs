import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from '../../scripts/build-rules.mjs';

test('build fails loudly on a filter it cannot convert', () => {
    assert.throws(() => build('*://*.ok.com/*\nftp://nope.example/*\n'), /Could not convert filters:\n.*ftp:\/\/nope/);
});

test('build skips comments, blanks and duplicates; IDs are sequential', () => {
    const out = build('# comment\n\n*://*.a.com/*\n*://*.a.com/*\n*://*/*miner.js*\n');
    const rules = JSON.parse(out.rules);
    assert.equal(out.count, 2);
    assert.deepEqual(rules.map((r) => r.id), [1, 2]);
    assert.deepEqual(JSON.parse(out.index), { 1: 'a.com', 2: 'miner.js' });
});

test('bundled ruleset blocks the Duino-Coin web miner, not its wallet or API', async () => {
    const { readFileSync } = await import('node:fs');
    const { createRequire } = await import('node:module');
    const dnr = createRequire(import.meta.url)('../../js/dnr.js');
    const rules = JSON.parse(readFileSync(new URL('../../rules/filters.json', import.meta.url), 'utf8'));
    const matchers = rules.map((r) => dnr.compileCondition(r.condition));
    const blocked = (url, type) => matchers.some((m) => m(url, type));
    // duco.js: a hidden iframe of a self-hosted copy; the official web
    // miner's worker, its WebSocket bridge and its HTTP fallback.
    assert.ok(blocked('https://site.example/webminer.html?username=u&threads=1&rigid=duco.js&keyinput=', 'sub_frame'));
    assert.ok(blocked('https://server.duinocoin.com/js/webminer/worker-k9p2.js?v=5.4.4', 'script'));
    assert.ok(blocked('wss://server.duinocoin.com/ws', 'websocket'));
    assert.ok(blocked('https://server.duinocoin.com/legacy_job?u=u&i=x&nocache=1', 'xmlhttprequest'));
    assert.ok(blocked('wss://magi.duinocoin.com:14808/', 'websocket'));
    // duco.js's own API calls and the wallet stay reachable.
    assert.ok(!blocked('https://server.duinocoin.com/users/u', 'xmlhttprequest'));
    assert.ok(!blocked('https://server.duinocoin.com/', 'sub_frame'));
    assert.ok(!blocked('https://wallet.duinocoin.com/', 'sub_frame'));
});

test('bundled ruleset blocks the cpu-web-miner socket.io pool', async () => {
    const { readFileSync } = await import('node:fs');
    const { createRequire } = await import('node:module');
    const dnr = createRequire(import.meta.url)('../../js/dnr.js');
    const rules = JSON.parse(readFileSync(new URL('../../rules/filters.json', import.meta.url), 'utf8'));
    const matchers = rules.map((r) => dnr.compileCondition(r.condition));
    const blocked = (url, type) => matchers.some((m) => m(url, type));
    // Seen on live sites in the HTTP Archive crawl of 2026-12-01.
    assert.ok(blocked('wss://websocket-stratum-server.com/socket.io/?EIO=4&transport=websocket', 'websocket'));
    assert.ok(blocked('wss://eu.websocket-stratum-server.com/socket.io/?EIO=4&transport=websocket', 'websocket'));
});

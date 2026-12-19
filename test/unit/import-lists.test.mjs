import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertAbp, convertPattern, diff, EXCLUDED } from '../../scripts/import-lists.mjs';

test('ABP host rules become host filters; options we cannot express are dropped', () => {
    assert.deepEqual(convertAbp('||coinimp.com$third-party').filters, ['*://*.coinimp.com/*']);
    assert.deepEqual(convertAbp('||2miners.com^$third-party').filters, ['*://*.2miners.com/*']);
    assert.deepEqual(convertAbp('||45.32.105.134^$third-party').filters, ['*://45.32.105.134/*']);
    assert.deepEqual(convertAbp('||nahnoji.cz^$websocket').filters, ['ws://*.nahnoji.cz/*', 'wss://*.nahnoji.cz/*']);
    assert.deepEqual(convertAbp('||shush.se/loader/load.js').filters, ['*://*.shush.se/loader/load.js*']);
    assert.deepEqual(convertAbp('||dekoder.ws^*?proxy=').filters, ['*://*.dekoder.ws/*?proxy=*']);
});

test('ABP unanchored rules keep their leading slash', () => {
    assert.deepEqual(convertAbp('/cn.wasm$third-party').filters, ['*://*/*/cn.wasm*']);
    assert.deepEqual(convertAbp('-crypto-miner/*').filters, ['*://*/*-crypto-miner/*']);
    assert.deepEqual(convertAbp('=wss://*?pool=').filters, ['*://*/*=wss://*?pool=*']);
});

test('ABP rules we cannot express are skipped with a reason', () => {
    assert.equal(convertAbp('@@||quiknode.pro^$websocket').skip, 'exception rule');
    assert.equal(convertAbp('example.com##.miner').skip, 'cosmetic rule');
    assert.equal(convertAbp('/^https?:\\/\\/x\\.(pw|tk)\\//$script').skip, 'regex rule');
    assert.equal(convertAbp('||authedwebmine.cz^$third-party,domain=~webmine.cz').skip, 'site-specific rule');
    assert.equal(convertAbp('$websocket,domain=a.com|b.com').skip, 'site-specific rule');
    assert.equal(convertAbp('||minero-proxy-*.now.sh^$third-party').skip, 'wildcard in host');
});

test('match patterns lose their port', () => {
    assert.deepEqual(convertPattern('wss://*.monerise.com:9333/proxy/*').filters, ['wss://*.monerise.com/proxy/*']);
});

test('diff leaves out what filters.txt already blocks', () => {
    const ours = '*://*.coinhive.com/*\nwss://*.a.com/*\n*://*/*miner.js*\n*://*.b.com/lib/*\n';
    const {added} = diff(ours, {
        'nocoin-ext': [
            '*://coinhive.com/lib*',       // host already blocked whole
            '*://*.b.com/lib/x.js',        // path under a blocked path
            'wss://*.a.com/*',             // duplicate
            'ws://*.a.com/*',              // wss doesn't cover ws
            '*://*.a.com/*'                // nor every other request
        ].join('\n'),
        'nocoin-abp': '||c.com^\n||c.com/m.js\n/xminer.js\n/hash.wasm\n'
    });
    assert.deepEqual(added, {
        'nocoin-ext': ['*://*.a.com/*'],
        'nocoin-abp': ['*://*.c.com/*']
    });
});

test('an end-anchored fragment covers only candidates that end with it', () => {
    const {added} = diff('*://*/*cryptonight.wasm\n', {
        'nocoin-ext': '*://*/*/cryptonight.wasm*\n*://*/*/x/cryptonight.wasm'
    });
    assert.deepEqual(added, {'nocoin-ext': ['*://*/*/cryptonight.wasm*']});
});

test('a filter that blocks subdomains is covered only by one that does too', () => {
    const ours = '*://b.com/lib/*\nhttp://d.com/*\n*://e.com/*\n';
    const {added} = diff(ours, {
        'nocoin-ext': [
            '*://*.b.com/lib/x.js',        // subdomains of b.com not blocked
            '*://b.com/lib/y.js',          // same host, path covered
            '*://*.x.d.com/*',             // http-only filter: no subdomains
            '*://*.x.e.com/*'              // "||e.com^" blocks subdomains
        ].join('\n')
    });
    assert.deepEqual(added, {'nocoin-ext': ['*://*.x.d.com/*', '*://*.b.com/lib/x.js']});
});

test('diff drops exclusions and reports them', () => {
    const {added, skipped} = diff('', {'nocoin-abp': '/hash.wasm\n'});
    assert.deepEqual(added, {});
    assert.match(skipped[0].reason, /^excluded: generic file name/);
});

test('excluded filters are not in filters.txt', () => {
    const ours = readFileSync(new URL('../../assets/filters.txt', import.meta.url), 'utf8').split('\n');
    for (const f of Object.keys(EXCLUDED)) {
        assert.ok(!ours.includes(f), f);
    }
});

test('--check exits with 2 only when something is new', () => {
    const script = fileURLToPath(new URL('../../scripts/import-lists.mjs', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'mb-import-'));
    try {
        const run = (abp) => {
            writeFileSync(join(dir, 'abp.txt'), abp);
            writeFileSync(join(dir, 'ext.txt'), '');
            return spawnSync(process.execPath, [script, '--check',
                '--file', 'nocoin-abp=' + join(dir, 'abp.txt'),
                '--file', 'nocoin-ext=' + join(dir, 'ext.txt')], {encoding: 'utf8'});
        };
        const fresh = run('||brand-new-miner.example^$third-party\n');
        assert.equal(fresh.status, 2, fresh.stderr);
        assert.match(fresh.stdout, /^\*:\/\/\*\.brand-new-miner\.example\/\*$/m);
        assert.equal(run('||coinimp.com^\n').status, 0);
    } finally {
        rmSync(dir, {recursive: true, force: true});
    }
});

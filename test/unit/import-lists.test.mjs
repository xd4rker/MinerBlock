import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { convertAbp, diff, EXCLUDED } from '../../scripts/import-lists.mjs';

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

test('diff leaves out what filters.txt already blocks', () => {
    const ours = '*://*.coinhive.com/*\nwss://*.a.com/*\n*://*/*miner.js*\n*://*.b.com/lib/*\n';
    const {added} = diff(ours, {
        'nocoin-abp': [
            '||coinhive.com/lib',          // host already blocked whole
            '||b.com/lib/x.js',            // path under a blocked path
            '||a.com^$websocket',          // wss duplicate; wss doesn't cover ws
            '||c.com^',                    // new host
            '||c.com/m.js',                // path on a newly blocked host
            '/xminer.js',                  // fragment already blocked
            '/hash.wasm'                   // excluded
        ].join('\n')
    });
    assert.deepEqual(added, {'nocoin-abp': ['*://*.c.com/*', 'ws://*.a.com/*']});
});

test('an end-anchored fragment covers only candidates that end with it', () => {
    const {added} = diff('*://*/*cryptonight.wasm\n*://*/*/miner.js\n', {
        'nocoin-abp': '/cryptonight.wasm\n/lib/miner.js'
    });
    assert.deepEqual(added, {'nocoin-abp': ['*://*/*/cryptonight.wasm*', '*://*/*/lib/miner.js*']});
});

test('a filter that blocks subdomains is covered only by one that does too', () => {
    const ours = '*://b.com/lib/*\nhttp://d.com/*\n*://e.com/*\n*://10.0.0.1/lib/*\n';
    const {added} = diff(ours, {
        'nocoin-abp': [
            '||b.com/lib/x.js',            // subdomains of b.com not blocked
            '||10.0.0.1/lib/y.js',         // IP host, no subdomains: path covered
            '||x.d.com^',                  // http-only filter: no subdomains
            '||x.e.com^'                   // "||e.com^" blocks subdomains
        ].join('\n')
    });
    assert.deepEqual(added, {'nocoin-abp': ['*://*.x.d.com/*', '*://*.b.com/lib/x.js*']});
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

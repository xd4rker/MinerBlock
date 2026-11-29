import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dnr = require('../../js/dnr.js');

const matches = (condition, url, type = 'script') => dnr.compileCondition(condition)(url, type);

const cases = [
    // [filter, url, type, expected]
    ['*://*.coinhive.com/*', 'https://coinhive.com/lib/x.js', 'script', true],
    ['*://*.coinhive.com/*', 'https://www.coinhive.com/lib/x.js', 'script', true],
    ['*://*.coinhive.com/*', 'https://coinhive.com:8443/x', 'script', true],
    ['*://*.coinhive.com/*', 'https://notcoinhive.com/x', 'script', false],
    ['*://*.coinhive.com/*', 'https://coinhive.com.evil.org/x', 'script', false],
    ['*://*.coinhive.com/*', 'https://coinhive.com/', 'main_frame', false],
    ['*://*/*coinhive.min.js*', 'https://cdn.example.org/a/coinhive.min.js?v=2', 'script', true],
    ['*://*/*cryptonight.wasm', 'https://x.org/lib/cryptonight.wasm', 'other', true],
    ['*://*/*cryptonight.wasm', 'https://x.org/lib/cryptonight.wasm?x', 'other', false],
    ['*://*/*?proxy=wss://*', 'https://x.org/w?proxy=wss://pool.example:3333', 'xmlhttprequest', true],
    ['*://*/*n.2.1.l*.js*', 'https://x.org/n.2.1.l50.js', 'script', true],
    ['*://*.coinhive.com/lib*', 'https://coinhive.com/lib/coinhive.min.js', 'script', true],
    ['*://*.coinhive.com/lib*', 'https://coinhive.com/other.js', 'script', false],
    ['*://*.coinhive.com/lib*', 'http://coinhive.com:8080/lib/x.js', 'script', true],
    ['*://*.coinhive.com/lib*', 'https://notcoinhive.com/lib/x.js', 'script', false],
    ['*://*.coinhive.com/lib*', 'https://cdn.coinhive.com/lib/x.js', 'script', true],
    ['wss://*.coinhive.com/proxy*', 'wss://ws1.coinhive.com:443/proxy0', 'websocket', true],
    ['*://harvest.surge.sh/h.js*', 'https://harvest.surge.sh/h.js?x', 'script', true],
    ['*://harvest.surge.sh/h.js*', 'https://a.harvest.surge.sh/h.js', 'script', false],
    ['wss://*.vidoza.net/*', 'wss://ws.vidoza.net/socket', 'websocket', true],
    ['wss://*.vidoza.net/*', 'https://vidoza.net/app.css', 'stylesheet', false],
    ['https://*.example.com/miner*', 'https://a.example.com/miner.js', 'script', true],
    ['https://*.example.com/miner*', 'http://a.example.com/miner.js', 'script', false],
    ['http://*/*evil.js', 'http://host.org/x/evil.js', 'script', true],
];

for (const [filter, url, type, expected] of cases) {
    test(`${filter} ${expected ? 'matches' : 'does not match'} ${url} (${type})`, () => {
        assert.equal(matches(dnr.filterToCondition(filter), url, type), expected);
    });
}

test('every bundled filter converts and no rule matches everything', () => {
    const filters = dnr.parseFilterList(readFileSync(new URL('../../assets/filters.txt', import.meta.url), 'utf8'));
    assert.ok(filters.length > 700);
    for (const f of filters) {
        const c = dnr.filterToCondition(f);
        assert.ok(c.urlFilter || c.regexFilter, f);
        assert.equal(matches(c, 'https://www.example.com/index.js'), false, f);
    }
});

test('rejects filters that cannot be expressed', () => {
    assert.throws(() => dnr.filterToCondition('example.com'));
    assert.throws(() => dnr.filterToCondition('*://*/*'));
    assert.throws(() => dnr.filterToCondition('ftp://x.org/*'));
});

test('user filters accepted by utils.isValidFilter convert', () => {
    require('../../js/utils.js');
    for (const f of ['*://*.domain.com/*', '*://*.domain.com/path*', 'wss://pool.example/*']) {
        assert.ok(globalThis.utils.isValidFilter(f));
        dnr.filterToCondition(f);
    }
});

test('normalizeWhiteList lowercases, trims and de-duplicates MV2 entries', () => {
    require('../../js/utils.js');
    const { normalizeWhiteList } = globalThis.utils;
    assert.deepEqual(normalizeWhiteList(['www.Example.com', ' kept.org ', 'www.example.com', '', 'KEPT.org']),
        ['www.example.com', 'kept.org']);
    assert.deepEqual(normalizeWhiteList(null), []);
    assert.deepEqual(normalizeWhiteList(['a.org']), ['a.org']);
});

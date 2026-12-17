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
    ['*://*.münchen.de/*', 'https://xn--mnchen-3ya.de/x.js', 'script', true],
    ['*://*.münchen.de/*', 'https://www.xn--mnchen-3ya.de/x.js', 'script', true],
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
    assert.throws(() => dnr.filterToCondition('example.com'), /Unsupported filter/);
    assert.throws(() => dnr.filterToCondition('*://*/*'), /matches everything/);
    assert.throws(() => dnr.filterToCondition('ftp://x.org/*'), /Unsupported filter/);
});

test('hosts are lowercased and IDNs converted to punycode, as the browser does', () => {
    assert.deepEqual(dnr.filterToCondition('*://*.münchen.de/*'), { urlFilter: '||xn--mnchen-3ya.de^' });
    assert.deepEqual(dnr.filterToCondition('*://*.MÜNCHEN.de/*'), { urlFilter: '||xn--mnchen-3ya.de^' });
    assert.equal(dnr.filterToCondition('*://*.münchen.de/lib*').regexFilter,
        '^[a-z]+://([^/:]+\\.)?xn--mnchen-3ya\\.de(:[0-9]+)?/lib');
    // Display keeps what the user typed.
    assert.equal(dnr.filterLabel('*://*.münchen.de/*'), 'münchen.de');
});

test('rejects hosts the URL parser does not read back as a hostname', () => {
    for (const f of ['*://*.ex ample.com/*', '*://user@example.com/*', '*://exam?ple.com/*', '*://a#b.com/*']) {
        assert.throws(() => dnr.filterToCondition(f), (e) => {
            assert.equal(e.reason, 'Unsupported host in filter');
            assert.equal(e.message, 'Unsupported host in filter: ' + f);
            return true;
        }, f);
    }
});

test('rejects non-ASCII characters Chrome refuses in urlFilter / regexFilter', () => {
    for (const f of ['*://*/*café.js*', '*://*.example.com/café*', '*://*/*€']) {
        assert.throws(() => dnr.filterToCondition(f), (e) => {
            assert.equal(e.reason, 'Non-ASCII characters in filter');
            return true;
        }, f);
    }
});

test('the error reason is the message without the filter', () => {
    assert.throws(() => dnr.filterToCondition('not a filter'), (e) => {
        assert.equal(e.reason, 'Unsupported filter');
        assert.equal(e.message, 'Unsupported filter: not a filter');
        return true;
    });
});

test('the filter shapes the options page documents convert', () => {
    for (const f of ['*://*.domain.com/*', '*://*.domain.com/path*', 'wss://pool.example/*']) {
        dnr.filterToCondition(f);
    }
});

test('escapeRegex is exported and escapes every regex metacharacter', () => {
    assert.equal(typeof dnr.escapeRegex, 'function');
    const s = 'a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o';
    assert.ok(new RegExp('^' + dnr.escapeRegex(s) + '$').test(s));
    assert.equal(dnr.escapeRegex('site.test'), 'site\\.test');
});

test('parseFilterLines keeps the 1-based line number, drops blanks and comments', () => {
    assert.deepEqual(dnr.parseFilterLines('# c\n\n  *://*.a.com/*  \r\nbad\n'), [
        { line: 3, filter: '*://*.a.com/*' },
        { line: 4, filter: 'bad' },
    ]);
    assert.deepEqual(dnr.parseFilterList('# c\n\n*://*.a.com/*\nbad\n'), ['*://*.a.com/*', 'bad']);
    assert.deepEqual(dnr.parseFilterLines(''), []);
});

test('ruleLabel: static ruleset, user range, whitelist range, unknown ruleset', () => {
    const index = { 1: 'cryptonight.wasm', 7: 'coinhive.com' };
    const userFilters = ['*://*.userblocked.test/*', '*://*/*evil.js*'];
    assert.equal(dnr.ruleLabel(dnr.STATIC_RULESET_ID, 7, index, userFilters), 'coinhive.com');
    assert.equal(dnr.ruleLabel(dnr.STATIC_RULESET_ID, 99, index, userFilters), null);
    assert.equal(dnr.ruleLabel(dnr.DYNAMIC_RULESET_ID, dnr.USER_RULE_MIN, index, userFilters), 'userblocked.test');
    assert.equal(dnr.ruleLabel(dnr.DYNAMIC_RULESET_ID, dnr.USER_RULE_MIN + 1, index, userFilters), 'evil.js');
    assert.equal(dnr.ruleLabel(dnr.DYNAMIC_RULESET_ID, dnr.USER_RULE_MIN + 2, index, userFilters), null, 'no such user filter');
    assert.equal(dnr.ruleLabel(dnr.DYNAMIC_RULESET_ID, dnr.WHITELIST_RULE_MIN, index, userFilters), null, 'whitelist rules have no label');
    assert.equal(dnr.ruleLabel('_session', dnr.USER_RULE_MIN, index, userFilters), null);
    assert.equal(dnr.ruleLabel(dnr.STATIC_RULESET_ID, 7, null, null), null);
});

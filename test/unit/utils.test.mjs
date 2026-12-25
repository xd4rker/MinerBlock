import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const utils = require('../../js/utils.js');

test('getDomain: lowercase host of a URL, without port or userinfo', () => {
    assert.equal(utils.getDomain('http://[::1]:8080/'), '[::1]');
    assert.equal(utils.getDomain('http://user:pw@host/'), 'host');
    assert.equal(utils.getDomain('HTTP://Host:8080/x'), 'host');
    assert.equal(utils.getDomain('https://www.Example.com/some/page?q=1'), 'www.example.com');
    assert.equal(utils.getDomain('http://127.0.0.1:3000/'), '127.0.0.1');
});

test('getDomain: bare hosts typed in the options page', () => {
    assert.equal(utils.getDomain('domain.com'), 'domain.com');
    assert.equal(utils.getDomain('www.Domain.com/path'), 'www.domain.com');
    assert.equal(utils.getDomain('domain.com:8080'), 'domain.com');
});

test('getDomain: garbage gives nothing a whitelist check would accept', () => {
    assert.equal(utils.getDomain(undefined), '');
    assert.equal(utils.getDomain(null), '');
    assert.equal(utils.getDomain(''), '');
    assert.equal(utils.getDomain('http://'), '');
});

test('every INLINE_LABELS string is what js/minerkill.js reports', () => {
    const minerkill = readFileSync(new URL('../../js/minerkill.js', import.meta.url), 'utf8');
    // Every report goes through the label of a DETECTORS or HOOKS entry ...
    const calls = [...minerkill.matchAll(/(?<!function )triggerMblockEvent\(([^)]*)\)/g)].map((m) => m[1]);
    assert.deepEqual(calls, ['detector.label', 'hook.label']);
    // ... and those labels are exactly INLINE_LABELS.
    const reported = new Set([...minerkill.matchAll(/\blabel: '([^']+)'/g)].map((m) => m[1]));
    assert.equal(utils.INLINE_LABELS.length, 6);
    assert.deepEqual([...reported].sort(), [...utils.INLINE_LABELS].sort());
});

test('normalizeWhiteList lowercases, trims and de-duplicates MV2 entries', () => {
    const { normalizeWhiteList } = utils;
    assert.deepEqual(normalizeWhiteList(['www.Example.com', ' kept.org ', 'www.example.com', '', 'KEPT.org']),
        ['www.example.com', 'kept.org']);
    assert.deepEqual(normalizeWhiteList(null), []);
    assert.deepEqual(normalizeWhiteList(['a.org']), ['a.org']);
});

test('removed helpers stay removed', () => {
    for (const name of ['noop', 'clearSettings', 'getRootDomain', 'cleanArray', 'isValidFilter']) {
        assert.equal(utils[name], undefined, name);
    }
    assert.deepEqual(Object.keys(utils.getDefaultSettings()).sort(),
        ['mbFilters', 'mbRunStatus', 'mbShowCount', 'mbUserFilters', 'mbWhiteList']);
});

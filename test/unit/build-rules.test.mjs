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

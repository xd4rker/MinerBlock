#!/usr/bin/env node
// Converts assets/filters.txt into the static declarativeNetRequest ruleset
// rules/filters.json, plus rules/filters-index.json (rule ID -> popup label).
//
//   node scripts/build-rules.mjs          write the files
//   node scripts/build-rules.mjs --check  fail if the files are out of date

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const dnr = require('../js/dnr.js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'assets/filters.txt');
const outRules = join(root, 'rules/filters.json');
const outIndex = join(root, 'rules/filters-index.json');

export function build(text) {
    const filters = dnr.parseFilterList(text);
    const seen = new Set();
    const rules = [];
    const index = {};
    const errors = [];

    for (const filter of filters) {
        if (seen.has(filter)) {
            continue;
        }
        seen.add(filter);
        const id = rules.length + 1;
        try {
            rules.push(dnr.filterToRule(filter, id));
            index[id] = dnr.filterLabel(filter);
        } catch (e) {
            errors.push(e.message);
        }
    }
    if (errors.length) {
        throw new Error('Could not convert filters:\n  ' + errors.join('\n  '));
    }
    if (rules.length >= dnr.USER_RULE_MIN) {
        throw new Error('Static ruleset is too large: ' + rules.length + ' rules');
    }
    return {
        rules: '[\n' + rules.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n',
        index: JSON.stringify(index, null, 1) + '\n',
        count: rules.length
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const out = build(readFileSync(src, 'utf8'));
    if (process.argv.includes('--check')) {
        const stale = [[outRules, out.rules], [outIndex, out.index]]
            .filter(([p, c]) => !existsSync(p) || readFileSync(p, 'utf8') !== c);
        if (stale.length) {
            console.error('Out of date: ' + stale.map(([p]) => p).join(', ') +
                '\nRun: npm run build:rules');
            process.exit(1);
        }
        console.log(`rules up to date (${out.count} rules)`);
    } else {
        writeFileSync(outRules, out.rules);
        writeFileSync(outIndex, out.index);
        console.log(`wrote ${out.count} rules`);
    }
}

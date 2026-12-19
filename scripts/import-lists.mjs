#!/usr/bin/env node
// Shows which entries of the upstream miner blocklists are missing from
// assets/filters.txt, already converted to MinerBlock filters (issue #12).
// It only prints: review the output, then paste what you keep into the
// "Imported" section at the end of filters.txt and run npm run build:rules.
//
//   node scripts/import-lists.mjs                 fetch the upstream lists
//   node scripts/import-lists.mjs --file <name>=<path> ...   use local copies
//   node scripts/import-lists.mjs --skipped       also list what can't be used
//   node scripts/import-lists.mjs --check         exit with 2 if anything is new
//                                                 (1 is left for errors)

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const dnr = require('../js/dnr.js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const SOURCES = [
    {
        name: 'nocoin-ext',
        title: 'NoCoin extension blacklist (keraf/NoCoin, MIT)',
        url: 'https://raw.githubusercontent.com/keraf/NoCoin/master/src/blacklist.txt',
        format: 'patterns'
    },
    {
        name: 'nocoin-abp',
        title: 'NoCoin Filter List (hoshsadiq/adblock-nocoin-list, MIT)',
        url: 'https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt',
        format: 'abp'
    }
];

// Upstream entries left out on purpose, keyed by the converted filter. Our
// filters can't be limited to third-party requests, so a generic file name
// would be blocked on every site that happens to use it.
export const EXCLUDED = {
    '*://*/*/hash.wasm*': 'generic file name',
    '*://*/*/c.wasm*': 'generic file name',
    '*://*/*/nano.wasm*': 'generic file name',
    '*://*/*/bootstrap.wasm*': 'generic file name',
    '*://*/*/helper.wasm*': 'generic file name',
    '*://*/*/noblock.js*': 'generic file name',
    '*://*/*/obfus.min.js*': 'generic file name',
    '*://*/*/inject.js?key=*': 'generic file name',
    '*://*/*/poolstatus?*': 'generic query (car pools, swimming pools, ...)',
    '*://*/*.aspx?poolid=*': 'generic query (car pools, swimming pools, ...)',
    '*://*/*.cfm?poolid=*': 'generic query (car pools, swimming pools, ...)',
    '*://*/*/lhnhelpouttab-current.min.js*': 'LiveHelpNow chat widget, a legitimate script',
    '*://*.my.domain/*': 'placeholder host',
    '*://*.kinokongo.cc/*.php*': 'blocks every PHP request of the site'
};

const PATTERN_RE = /^(\*|https?|wss?):\/\/(\*|(?:\*\.)?[^\/*:]+)(\/.*)$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

function hostFilter(scheme, host, path) {
    return scheme + '://' + (IPV4_RE.test(host) ? host : '*.' + host) + path;
}

// One line of an Adblock Plus list -> {filters} or {skip: reason}.
export function convertAbp(line) {
    if (line.startsWith('@@')) {
        return {skip: 'exception rule'};
    }
    if (/#[@?$]?#/.test(line)) {
        return {skip: 'cosmetic rule'};
    }
    const dollar = line.lastIndexOf('$');
    const body = dollar >= 0 ? line.slice(0, dollar) : line;
    const opts = dollar >= 0 ? line.slice(dollar + 1).split(',') : [];
    if (!body.length) {
        return {skip: 'site-specific rule'};
    }
    if (body.startsWith('/') && body.endsWith('/') && body.length > 1) {
        return {skip: 'regex rule'};
    }
    if (opts.some((o) => /^(domain|csp)=/.test(o) || o === 'subdocument')) {
        return {skip: 'site-specific rule'};
    }
    const schemes = opts.includes('websocket') ? ['ws', 'wss'] : ['*'];

    let path;
    if (body.startsWith('||')) {
        const m = /^\|\|([^\/^*|]+)(.*)$/.exec(body);
        if (!m || (m[2] && !/^(\^|\/)/.test(m[2]))) {
            return {skip: 'wildcard in host'};
        }
        let rest = m[2].replace(/^\^\*?/, (s) => (s === '^*' ? '/*' : ''));
        if (!rest.length) {
            path = '/*';
        } else if (rest === '/*' || rest.startsWith('/')) {
            path = rest.endsWith('*') ? rest : rest + '*';
        } else {
            return {skip: 'unsupported rule'};
        }
        if (/[\^|]/.test(path)) {
            return {skip: 'unsupported rule'};
        }
        return {filters: schemes.map((s) => hostFilter(s, m[1].toLowerCase(), path))};
    }
    if (/[\^|]/.test(body)) {
        return {skip: 'unsupported rule'};
    }
    // Unanchored: matches anywhere in the URL. A leading "/" stays in the
    // fragment, so "/cn.wasm" doesn't also catch "icn.wasm".
    const frag = body.replace(/^\*+/, '');
    return {filters: schemes.map((s) => s + '://*/*' + frag + (frag.endsWith('*') ? '' : '*'))};
}

// One line of a match-pattern list -> {filters} or {skip: reason}.
export function convertPattern(line) {
    // Match patterns ignore the port; ours can't contain one.
    return {filters: [line.replace(/^([a-z*]+:\/\/[^\/:]+):\d+\//, '$1/')]};
}

function hostOf(filter) {
    const m = PATTERN_RE.exec(filter);
    return m && m[2] !== '*' ? m[2].replace(/^\*\./, '').toLowerCase() : null;
}

const SCHEMES = ['*', 'http', 'https', 'ws', 'wss'];

// Does a filter with scheme `have` block requests that `want` matches?
// "*://..." blocks every resource type, websockets included.
function schemeCovers(have, want) {
    return have === '*' || have === want;
}

// Does the path of `have` cover the path of `want`? Only for paths whose
// sole "*" is a trailing one, which is what the lists use.
function pathCovers(have, want) {
    if (have.slice(0, -1).includes('*')) {
        return have === want;
    }
    return have.endsWith('*') ? want.startsWith(have.slice(0, -1)) : have === want;
}

// Coverage of a filter list: host filters by host, any-host fragments by
// scheme.
class Coverage {
    constructor(filters) {
        this.exact = new Set();
        this.byHost = new Map();
        this.fragments = Object.fromEntries(SCHEMES.map((s) => [s, []]));
        filters.forEach((f) => this.add(f));
    }

    add(filter) {
        this.exact.add(filter);
        const m = PATTERN_RE.exec(filter);
        if (!m) {
            return;
        }
        if (m[2] === '*') {
            this.fragments[m[1]].push({frag: fragmentOf(m[3]), anchored: !m[3].endsWith('*')});
            return;
        }
        const host = hostOf(filter);
        if (!this.byHost.has(host)) {
            this.byHost.set(host, []);
        }
        this.byHost.get(host).push({scheme: m[1], sub: coversSubdomains(m), path: m[3]});
    }

    covers(filter) {
        if (this.exact.has(filter)) {
            return true;
        }
        const m = PATTERN_RE.exec(filter);
        if (m[2] === '*') {
            const frag = fragmentOf(m[3]);
            const anchored = !m[3].endsWith('*');
            // An end-anchored fragment ("*://*/*x.wasm") only matches URLs
            // that end with it, so it covers only candidates that end so too.
            return SCHEMES.some((s) => schemeCovers(s, m[1]) &&
                this.fragments[s].some((f) => (f.anchored
                    ? anchored && frag.endsWith(f.frag)
                    : frag.includes(f.frag))));
        }
        // A filter on the host itself, or one that also blocks subdomains on
        // a parent host, covers the candidate if its path does. A candidate
        // that blocks subdomains needs one that does too.
        const sub = coversSubdomains(m);
        const parts = hostOf(filter).split('.');
        for (let i = 0; i < parts.length - 1; i++) {
            const entries = this.byHost.get(parts.slice(i).join('.')) || [];
            if (entries.some((e) => schemeCovers(e.scheme, m[1]) &&
                (e.sub || (i === 0 && !sub)) && pathCovers(e.path, m[3]))) {
                return true;
            }
        }
        return false;
    }
}

// Does a host filter (PATTERN_RE match) also block subdomains? "*." does,
// and so does a whole-host filter not limited to http(s), which dnr.js
// turns into "||host^".
function coversSubdomains(m) {
    return m[2].startsWith('*.') || (m[3] === '/*' && m[1] !== 'http' && m[1] !== 'https');
}

function fragmentOf(path) {
    return path.replace(/^\/\*+/, '').replace(/\*+$/, '').toLowerCase();
}

// texts: {sourceName: listText}. Returns {added: {source: [filter]}, skipped:
// [{source, line, reason}]} relative to the filters in `ours`.
export function diff(ours, texts) {
    const coverage = new Coverage(dnr.parseFilterList(ours));
    const candidates = [];
    const skipped = [];

    for (const source of SOURCES) {
        const text = texts[source.name];
        if (text == null) {
            continue;
        }
        for (let line of text.split('\n')) {
            line = line.trim();
            if (!line.length || /^[#!\[]/.test(line)) {
                continue;
            }
            const res = source.format === 'abp' ? convertAbp(line) : convertPattern(line);
            if (res.skip) {
                skipped.push({source: source.name, line, reason: res.skip});
                continue;
            }
            for (const filter of res.filters) {
                try {
                    dnr.filterToCondition(filter);
                } catch (e) {
                    skipped.push({source: source.name, line, reason: e.reason || e.message});
                    continue;
                }
                if (EXCLUDED[filter]) {
                    skipped.push({source: source.name, line, reason: 'excluded: ' + EXCLUDED[filter]});
                    continue;
                }
                candidates.push({source: source.name, filter});
            }
        }
    }

    // Whole hosts first, so a path filter on a newly blocked host is dropped.
    const isWholeHost = (f) => PATTERN_RE.exec(f)[3] === '/*' && hostOf(f);
    const ordered = candidates.filter((c) => isWholeHost(c.filter) && PATTERN_RE.exec(c.filter)[1] === '*')
        .concat(candidates.filter((c) => !(isWholeHost(c.filter) && PATTERN_RE.exec(c.filter)[1] === '*')));
    const added = {};
    for (const c of ordered) {
        if (coverage.covers(c.filter)) {
            continue;
        }
        coverage.add(c.filter);
        (added[c.source] = added[c.source] || []).push(c.filter);
    }
    return {added, skipped};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const files = {};
    args.forEach((a, i) => {
        if (a === '--file') {
            const [name, path] = args[i + 1].split(/=(.*)/);
            files[name] = path;
        }
    });
    const texts = {};
    for (const source of SOURCES) {
        if (files[source.name]) {
            texts[source.name] = readFileSync(files[source.name], 'utf8');
        } else {
            const res = await fetch(source.url);
            if (!res.ok) {
                throw new Error(`${source.url}: HTTP ${res.status}`);
            }
            texts[source.name] = await res.text();
        }
    }
    const {added, skipped} = diff(readFileSync(join(root, 'assets/filters.txt'), 'utf8'), texts);
    for (const source of SOURCES) {
        const list = added[source.name] || [];
        console.log(`\n# ${source.title}: ${list.length} new\n# ${source.url}\n`);
        list.forEach((f) => console.log(f));
    }
    if (args.includes('--check') && Object.values(added).some((l) => l.length)) {
        process.exitCode = 2;
    }
    if (args.includes('--skipped')) {
        console.log(`\n# Skipped (${skipped.length})\n`);
        skipped.forEach((s) => console.log(`# [${s.source}] ${s.reason}: ${s.line}`));
    } else {
        console.log(`\n# ${skipped.length} upstream entries skipped; see them with --skipped`);
    }
}

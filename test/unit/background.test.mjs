// Runs js/background.js in a vm context against an in-memory chrome.* and
// checks the state machine: independent apply steps, no-op detection,
// per-rule fallback, coalescing, label bookkeeping and input validation.
// The browser-level behaviour is covered by test/browser/scenarios.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SOURCES = ['../../js/utils.js', '../../js/dnr.js', '../../js/background.js'].map(read);
const STATIC_RULES = JSON.parse(read('../../rules/filters.json'));
const STATIC_INDEX = JSON.parse(read('../../rules/filters-index.json'));

const USER = '*://*.userblocked.test/*';
// Our converter accepts this; Chrome's regex engine refuses the compiled rule.
const TOO_BIG = '*://*.x.test/' + 'a*'.repeat(400);
const WRITES = new Set(['updateEnabledRulesets', 'updateDynamicRules', 'registerContentScripts',
    'updateContentScripts', 'unregisterContentScripts', 'setExtensionActionOptions', 'setBadgeText',
    'setBadgeBackgroundColor', 'setIcon']);

function event() {
    const fns = [];
    return {
        addListener: (fn) => fns.push(fn),
        fire: (...args) => Promise.all(fns.map((fn) => fn(...args))),
        get count() { return fns.length; },
    };
}

// chrome.* as the background uses it. `fail(name, ...args)` may return an
// Error to make that call reject; every call is logged in `calls`.
function fakeChrome({ actionCount = true, fail = () => null, nullPadding = false } = {}) {
    const calls = [];
    const st = {
        local: {}, session: {},
        dynamicRules: [], enabledRulesets: ['filters'], scripts: [],
        badge: {}, icon: null, actionOptions: null, displayCount: false, actionCount: {}, tabs: [{ id: 1 }, { id: 2 }],
    };
    const onChanged = event();
    // Resolves on a macrotask, like the real (IPC-backed) APIs, so that
    // storage.onChanged listeners can interleave with the caller.
    const api = (name, impl) => async (...args) => {
        await new Promise((r) => setTimeout(r, 0));
        const err = fail(name, ...args);
        calls.push({ name, args: structuredClone(args), rejected: !!err });
        if (err) throw err;
        return impl(...args);
    };
    const keysOf = (key) => Array.isArray(key) ? key : typeof key === 'object' && key ? Object.keys(key) : [key];
    const area = (name) => ({
        get: api(`storage.${name}.get`, (key) => {
            const out = {};
            for (const k of key == null ? Object.keys(st[name]) : keysOf(key)) {
                if (k in st[name]) out[k] = structuredClone(st[name][k]);
            }
            return out;
        }),
        set: api(`storage.${name}.set`, (items) => {
            const changes = {};
            for (const [k, v] of Object.entries(items)) {
                changes[k] = { oldValue: st[name][k], newValue: structuredClone(v) };
                st[name][k] = structuredClone(v);
            }
            setTimeout(() => onChanged.fire(changes, name), 0);
        }),
        remove: api(`storage.${name}.remove`, (key) => {
            for (const k of keysOf(key)) delete st[name][k];
        }),
    });
    const dnr = {
        getEnabledRulesets: api('getEnabledRulesets', () => st.enabledRulesets.slice()),
        updateEnabledRulesets: api('updateEnabledRulesets', ({ enableRulesetIds = [], disableRulesetIds = [] }) => {
            st.enabledRulesets = st.enabledRulesets.filter((id) => !disableRulesetIds.includes(id));
            for (const id of enableRulesetIds) if (!st.enabledRulesets.includes(id)) st.enabledRulesets.push(id);
        }),
        // Firefox returns every optional key as null; Chrome returns the rule as added.
        getDynamicRules: api('getDynamicRules', () => structuredClone(st.dynamicRules).map((r) => (nullPadding ? {
            id: r.id, priority: r.priority,
            action: { redirect: null, requestHeaders: null, responseHeaders: null, ...r.action },
            condition: { domainType: null, excludedInitiatorDomains: null, excludedRequestDomains: null, excludedRequestMethods: null,
                excludedResourceTypes: null, excludedTabIds: null, initiatorDomains: null, isUrlFilterCaseSensitive: null, regexFilter: null,
                requestDomains: null, requestMethods: null, resourceTypes: null, tabIds: null, urlFilter: null, ...r.condition },
        } : r))),
        updateDynamicRules: api('updateDynamicRules', ({ removeRuleIds = [], addRules = [] }) => {
            const kept = st.dynamicRules.filter((r) => !removeRuleIds.includes(r.id));
            for (const r of addRules) {
                if (kept.some((k) => k.id === r.id)) throw new Error(`Rule with id ${r.id} does not have a unique ID.`);
            }
            st.dynamicRules = kept.concat(structuredClone(addRules));
        }),
    };
    if (actionCount) {
        // Like Chrome: the per-tab count can only be adjusted while it is displayed.
        dnr.setExtensionActionOptions = api('setExtensionActionOptions', (o) => {
            if ('displayActionCountAsBadgeText' in o) {
                st.actionOptions = structuredClone(o);
                st.displayCount = o.displayActionCountAsBadgeText;
            }
            if (o.tabUpdate) {
                if (!st.displayCount) throw new Error('Cannot increment action count unless displaying action count as badge text.');
                st.actionCount[o.tabUpdate.tabId] = (st.actionCount[o.tabUpdate.tabId] || 0) + o.tabUpdate.increment;
            }
        });
    }
    const scripting = {
        getRegisteredContentScripts: api('getRegisteredContentScripts', ({ ids } = {}) =>
            structuredClone(st.scripts.filter((s) => !ids || ids.includes(s.id)))),
        registerContentScripts: api('registerContentScripts', (scripts) => {
            for (const s of scripts) if (st.scripts.some((x) => x.id === s.id)) throw new Error(`Duplicate script ID '${s.id}'`);
            st.scripts.push(...structuredClone(scripts));
        }),
        updateContentScripts: api('updateContentScripts', (scripts) => {
            for (const s of scripts) {
                const cur = st.scripts.find((x) => x.id === s.id);
                if (!cur) throw new Error(`Nonexistent script ID '${s.id}'`);
                Object.assign(cur, structuredClone(s));
            }
        }),
        unregisterContentScripts: api('unregisterContentScripts', ({ ids } = {}) => {
            st.scripts = st.scripts.filter((s) => !ids || !ids.includes(s.id));
        }),
    };
    const chrome = {
        runtime: { onInstalled: event(), onStartup: event(), onMessage: event(), getURL: (p) => p, openOptionsPage() {} },
        storage: { local: area('local'), session: area('session'), onChanged },
        tabs: { onUpdated: event(), onRemoved: event(), query: api('tabs.query', () => structuredClone(st.tabs)) },
        action: {
            setIcon: api('setIcon', ({ path }) => { st.icon = path; }),
            setBadgeText: api('setBadgeText', ({ tabId, text }) => { st.badge[tabId] = text; }),
            setBadgeBackgroundColor: api('setBadgeBackgroundColor', () => {}),
        },
        declarativeNetRequest: dnr,
        scripting,
        permissions: { contains: api('permissions.contains', () => true) },
        webRequest: { onErrorOccurred: event() },
    };
    return { chrome, calls, st };
}

// Loads the three scripts into a fresh global with the fake chrome.
// Returns the context (its globals are the background's functions).
function load({ settings, fetchOk = true, ...opts } = {}) {
    const fake = fakeChrome(opts);
    if (settings) fake.st.local.mbSettings = structuredClone(settings);
    const logs = [];
    const level = (l) => (...args) => logs.push({ level: l, text: args.map(String).join(' ') });
    const env = {
        fetchOk,
        chrome: fake.chrome,
        console: { log: level('log'), warn: level('warn'), error: level('error') },
        URL, setTimeout, clearTimeout,
        fetch: async (path) => {
            if (!env.fetchOk) throw new TypeError('NetworkError when attempting to fetch resource.');
            return { json: async () => (path.endsWith('filters-index.json') ? STATIC_INDEX : STATIC_RULES) };
        },
    };
    const ctx = vm.createContext(env);
    for (const src of SOURCES) vm.runInContext(src, ctx);
    const writes = () => fake.calls.filter((c) => WRITES.has(c.name));
    // Lets the storage.onChanged -> applyState chain and the queues drain.
    const idle = async () => {
        for (let i = 0; i < 5; i++) {
            await new Promise((r) => setTimeout(r, 10));
            await ctx.applyQueue;
            await ctx.labelQueue;
            await ctx.errorQueue;
        }
    };
    return { ...fake, ctx, env, logs, writes, idle };
}

const DEFAULTS = { mbShowCount: true, mbRunStatus: true, mbFilters: true, mbWhiteList: [], mbUserFilters: [] };
const settingsWith = (patch) => ({ ...DEFAULTS, ...patch });
const ruleIds = (st) => st.dynamicRules.map((r) => r.id).sort((a, b) => a - b);
// Objects made inside the vm context have another Object.prototype, which
// deepStrictEqual rejects; compare plain copies.
const plain = async (v) => structuredClone(await v);

test('a failing step does not stop the later steps, and is logged', async () => {
    const t = load({
        settings: settingsWith({ mbFilters: false, mbUserFilters: [USER], mbWhiteList: ['site.test'] }),
        fail: (name) => (name === 'updateEnabledRulesets' ? new Error('ruleset boom') : null),
    });
    await t.ctx.applyState();
    assert.deepEqual(ruleIds(t.st), [1000, 10000], 'user filter and whitelist installed');
    assert.equal(t.st.scripts.length, 1, 'minerkill registered');
    assert.deepEqual(t.st.scripts[0].excludeMatches, ['*://site.test/*']);
    assert.equal(t.st.icon, 'icons/icon.png');
    assert.deepEqual(t.st.actionOptions, { displayActionCountAsBadgeText: true });
    assert.ok(t.logs.some((l) => l.level === 'error' && l.text.includes('could not apply rulesets: ruleset boom')),
        JSON.stringify(t.logs));
});

test('pause then resume with a permanently failing step still toggles minerkill and the icon', async () => {
    const t = load({
        settings: settingsWith({ mbUserFilters: [USER] }),
        fail: (name, opts) => (name === 'updateDynamicRules' && opts.addRules && opts.addRules.length ? new Error('nope') : null),
    });
    await t.ctx.applyState();
    assert.equal(t.st.scripts.length, 1);

    t.st.local.mbSettings.mbRunStatus = false;
    await t.ctx.applyState();
    assert.equal(t.st.scripts.length, 0, 'minerkill unregistered while paused');
    assert.equal(t.st.icon, 'icons/icon_off.png');
    assert.deepEqual(t.st.actionOptions, { displayActionCountAsBadgeText: false });

    t.st.local.mbSettings.mbRunStatus = true;
    await t.ctx.applyState();
    assert.equal(t.st.scripts.length, 1, 'minerkill re-registered on resume');
    assert.equal(t.st.icon, 'icons/icon.png');
    assert.deepEqual(t.st.actionOptions, { displayActionCountAsBadgeText: true });
});

test('applying unchanged settings writes no rules and no scripts', async () => {
    const t = load({ settings: settingsWith({ mbUserFilters: [USER], mbWhiteList: ['site.test'] }) });
    await t.ctx.applyState();
    assert.deepEqual(ruleIds(t.st), [1000, 10000]);

    t.calls.length = 0;
    await t.ctx.applyState();
    assert.deepEqual(t.writes().map((c) => c.name), ['setExtensionActionOptions', 'setBadgeBackgroundColor', 'setIcon']);

    // A show-count toggle is such a change.
    t.calls.length = 0;
    t.st.local.mbSettings.mbShowCount = false;
    await t.ctx.applyState();
    assert.deepEqual(t.writes().map((c) => c.name), ['setExtensionActionOptions', 'setBadgeBackgroundColor', 'setIcon']);
    assert.deepEqual(t.st.actionOptions, { displayActionCountAsBadgeText: false });
});

test('no-op detection also holds for Firefox, which returns unset rule keys as null', async () => {
    const t = load({ nullPadding: true, settings: settingsWith({ mbUserFilters: [USER, '*://*.x.test/lib*'], mbWhiteList: ['site.test'] }) });
    await t.ctx.applyState();
    assert.deepEqual(ruleIds(t.st), [1000, 1001, 10000]);
    t.calls.length = 0;
    await t.ctx.applyState();
    assert.deepEqual(t.writes().map((c) => c.name), ['setExtensionActionOptions', 'setBadgeBackgroundColor', 'setIcon']);

    // ... and a real change is still seen.
    t.st.local.mbSettings.mbWhiteList = [];
    await t.ctx.applyState();
    assert.deepEqual(ruleIds(t.st), [1000, 1001]);
});

test('a rule the browser rejects is skipped and recorded; the other rules stay', async () => {
    const t = load({
        settings: settingsWith({ mbUserFilters: [USER, TOO_BIG], mbWhiteList: ['site.test'] }),
        fail: (name, opts) => (name === 'updateDynamicRules' && (opts.addRules || []).some((r) => r.id === 1001)
            ? new Error('Rule with id 1001 specifies a more complex regex than allowed.') : null),
    });
    await t.ctx.applyState();
    await t.idle();
    assert.deepEqual(ruleIds(t.st), [1000, 10000], 'valid user filter and whitelist installed, bad rule skipped');
    assert.equal(t.st.scripts.length, 1);
    assert.equal(t.st.icon, 'icons/icon.png');
    const errors = t.st.local.mbFilterErrors;
    assert.equal(errors.length, 1);
    assert.equal(errors[0].filter, TOO_BIG);
    assert.equal(errors[0].source, 'runtime');
    assert.match(errors[0].error, /more complex regex/);
    assert.equal(typeof errors[0].at, 'number');
    assert.ok(t.logs.every((l) => !l.text.includes('could not apply')), 'the step itself did not fail');

    // The recorded filter is left out of later applies: steady state is a no-op.
    t.calls.length = 0;
    await t.ctx.applyState();
    await t.idle();
    assert.deepEqual(t.writes().map((c) => c.name), ['setExtensionActionOptions', 'setBadgeBackgroundColor', 'setIcon']);
    assert.equal(t.st.local.mbFilterErrors.length, 1);
    assert.deepEqual(ruleIds(t.st), [1000, 10000]);

    // Dismissing the notice retries the filter, which records it again.
    delete t.st.local.mbFilterErrors;
    t.calls.length = 0;
    await t.ctx.applyState();
    await t.idle();
    assert.ok(t.calls.some((c) => c.name === 'updateDynamicRules' && c.rejected), 'not retried');
    assert.equal(t.st.local.mbFilterErrors.length, 1);
    assert.deepEqual(ruleIds(t.st), [1000, 10000]);
});

test('a failing error record does not abort the per-rule fallback', async () => {
    const t = load({
        settings: settingsWith({ mbUserFilters: [USER, TOO_BIG, '*://*.c.test/*'] }),
        fail: (name, opts) => (name === 'updateDynamicRules' && (opts.addRules || []).some((r) => r.id === 1001) ? new Error('rejected')
            : name === 'storage.local.set' && 'mbFilterErrors' in opts ? new Error('QUOTA_BYTES quota exceeded') : null),
    });
    await t.ctx.applyState();
    await t.idle();
    assert.deepEqual(ruleIds(t.st), [1000, 1002], 'the rule after the bad one was not installed');
    assert.ok(t.logs.some((l) => l.text.includes('could not record filter error')));
    assert.ok(t.logs.every((l) => !l.text.includes('could not apply')), JSON.stringify(t.logs));
});

test('dynamic rules outside both ID ranges are removed', async () => {
    const t = load({ settings: settingsWith({ mbUserFilters: [USER] }) });
    const stray = (id) => ({ id, priority: 1, action: { type: 'block' }, condition: { urlFilter: '||stray.test^' } });
    t.st.dynamicRules = [stray(1), stray(999), stray(20000)];
    await t.ctx.applyState();
    assert.deepEqual(ruleIds(t.st), [1000]);
});

test('a persisted minerkill registration from another version is brought up to date in place', async () => {
    const t = load({ settings: settingsWith({}) });
    t.st.scripts = [{ id: 'minerkill', js: ['js/old-minerkill.js'], matches: ['http://*/*', 'https://*/*'],
        runAt: 'document_idle', world: 'MAIN', allFrames: true, persistAcrossSessions: true }];
    await t.ctx.applyState();
    assert.deepEqual(t.writes().filter((c) => c.name.endsWith('ContentScripts')).map((c) => c.name), ['updateContentScripts']);
    const s = t.st.scripts[0];
    assert.deepEqual([s.js, s.runAt, s.allFrames, s.excludeMatches, s.persistAcrossSessions],
        [['js/minerkill.js'], 'document_start', false, [], true]);
    t.calls.length = 0;
    await t.ctx.applyState();
    assert.deepEqual(t.writes().filter((c) => c.name.endsWith('ContentScripts')), []);
});

test('a filter the converter refuses is recorded and the others keep their IDs', async () => {
    const t = load({ settings: settingsWith({ mbUserFilters: ['ftp://old.test/*', USER] }) });
    await t.ctx.applyState();
    await t.idle();
    assert.deepEqual(ruleIds(t.st), [1001], 'second filter keeps index-based ID 1001');
    assert.deepEqual(t.st.local.mbFilterErrors.map((e) => [e.filter, e.source, e.error]),
        [['ftp://old.test/*', 'runtime', 'Unsupported filter']]);
});

test('a batch rejection in the user range leaves the whitelist rules alone', async () => {
    const t = load({ settings: settingsWith({ mbUserFilters: [USER], mbWhiteList: ['site.test'] }) });
    await t.ctx.applyState();
    assert.deepEqual(ruleIds(t.st), [1000, 10000]);

    // Everything in the user range now fails, even one at a time.
    let fails = false;
    t.env.chrome.declarativeNetRequest.updateDynamicRules = ((orig) => (opts) =>
        fails && (opts.addRules || []).some((r) => r.id < 10000) ? Promise.reject(new Error('rejected')) : orig(opts)
    )(t.env.chrome.declarativeNetRequest.updateDynamicRules);
    fails = true;
    t.st.local.mbSettings.mbUserFilters = [USER, '*://*.other.test/*'];
    await t.ctx.applyState();
    await t.idle();
    assert.deepEqual(ruleIds(t.st), [10000], 'whitelist untouched');
    assert.deepEqual(t.st.local.mbFilterErrors.map((e) => e.filter).sort(), [USER, '*://*.other.test/*'].sort());
});

test('minerkill is updated in place when the whitelist changes, never re-registered', async () => {
    const t = load({ settings: settingsWith({ mbWhiteList: ['a.test'] }) });
    await t.ctx.applyState();
    assert.deepEqual(t.st.scripts[0].excludeMatches, ['*://a.test/*']);

    t.calls.length = 0;
    t.st.local.mbSettings.mbWhiteList = ['a.test', 'b.test'];
    await t.ctx.applyState();
    const names = t.writes().map((c) => c.name);
    assert.ok(names.includes('updateContentScripts'), names.join());
    assert.ok(!names.includes('registerContentScripts') && !names.includes('unregisterContentScripts'), names.join());
    assert.deepEqual(t.st.scripts[0].excludeMatches, ['*://a.test/*', '*://b.test/*']);
    assert.equal(t.st.scripts[0].world, 'MAIN', 'other properties kept');

    // Emptying the whitelist clears the exclude list.
    t.st.local.mbSettings.mbWhiteList = [];
    await t.ctx.applyState();
    assert.deepEqual(t.st.scripts[0].excludeMatches, []);
    assert.deepEqual(ruleIds(t.st), []);
});

test('minerkill falls back to re-registering when the in-place update is refused', async () => {
    const t = load({
        settings: settingsWith({ mbWhiteList: ['a.test'] }),
        fail: (name) => (name === 'updateContentScripts' ? new Error('not supported') : null),
    });
    await t.ctx.applyState();
    t.calls.length = 0;
    t.st.local.mbSettings.mbWhiteList = [];
    await t.ctx.applyState();
    assert.deepEqual(t.writes().filter((c) => c.name.endsWith('ContentScripts')).map((c) => c.name),
        ['updateContentScripts', 'unregisterContentScripts', 'registerContentScripts']);
    assert.equal(t.st.scripts.length, 1);
    assert.equal(t.st.scripts[0].excludeMatches, undefined);
});

test('applyState coalesces callers while a run is scheduled, and reads settings fresh', async () => {
    const t = load({ settings: settingsWith({}) });
    const p1 = t.ctx.applyState();
    const p2 = t.ctx.applyState();
    assert.equal(p1, p2, 'joined the scheduled run');
    await p1;
    assert.equal(t.calls.filter((c) => c.name === 'getDynamicRules').length, 3, 'one run: stray check + two ranges');

    // A caller arriving after a run started gets a new run with the latest settings.
    t.calls.length = 0;
    const p3 = t.ctx.applyState();
    await new Promise((r) => setTimeout(r, 0));
    t.st.local.mbSettings.mbRunStatus = false;
    const p4 = t.ctx.applyState();
    assert.notEqual(p3, p4);
    await p4;
    assert.equal(t.st.icon, 'icons/icon_off.png');
    assert.equal(t.st.scripts.length, 0);
});

test('a settings write triggers one apply through storage.onChanged', async () => {
    const t = load({ settings: settingsWith({}) });
    await t.ctx.applyState();
    t.calls.length = 0;
    await t.ctx.utils.setOption('mbWhiteList', ['site.test']);
    await t.idle();
    assert.deepEqual(ruleIds(t.st), [10000]);
    assert.equal(t.calls.filter((c) => c.name === 'updateDynamicRules').length, 1);
});

test('install: defaults are written once and applied', async () => {
    const t = load();
    await t.chrome.runtime.onInstalled.fire({ reason: 'install' });
    await t.idle();
    assert.deepEqual(t.st.local.mbSettings, DEFAULTS);
    assert.equal(t.st.scripts.length, 1);
    assert.equal(t.calls.filter((c) => c.name === 'storage.local.set').length, 1);
});

test('update from 1.x: unconvertible user filters move to mbFilterErrors, whitelist normalised', async () => {
    const t = load({ settings: settingsWith({
        mbUserFilters: [USER, 'ftp://old.test/*'],
        mbWhiteList: ['Other.Test', 'kept.org', 'other.test'],
    }) });
    await t.chrome.runtime.onInstalled.fire({ reason: 'update' });
    await t.idle();
    assert.deepEqual(t.st.local.mbSettings.mbUserFilters, [USER]);
    assert.deepEqual(t.st.local.mbSettings.mbWhiteList, ['other.test', 'kept.org']);
    assert.deepEqual(t.st.local.mbFilterErrors.map((e) => [e.filter, e.source, e.error]),
        [['ftp://old.test/*', 'update', 'Unsupported filter']]);
    assert.deepEqual(ruleIds(t.st), [1000, 10000, 10001]);
});

test('whitelist messages: unsupported hosts are refused without a write', async () => {
    const t = load({ settings: settingsWith({}) });
    await t.ctx.applyState();
    for (const url of ['http://[::1]:8080/', 'file:///etc/hosts', undefined, 42]) {
        const res = await plain(t.ctx.handleMessage({ action: 'addWlist', url }, {}));
        assert.deepEqual(res, { ok: false, error: 'unsupported host' }, String(url));
    }
    assert.deepEqual(t.st.local.mbSettings.mbWhiteList, []);
    assert.deepEqual(ruleIds(t.st), []);

    assert.deepEqual(await plain(t.ctx.handleMessage({ action: 'addWlist', url: 'http://user:pw@Example.com:8080/x' }, {})), { ok: true });
    assert.deepEqual(t.st.local.mbSettings.mbWhiteList, ['example.com']);
    assert.deepEqual(ruleIds(t.st), [10000], 'applied before replying');
    assert.deepEqual(t.st.scripts[0].excludeMatches, ['*://example.com/*']);

    assert.deepEqual(await plain(t.ctx.handleMessage({ action: 'removeWlist', url: 'https://EXAMPLE.com/' }, {})), { ok: true });
    assert.deepEqual(t.st.local.mbSettings.mbWhiteList, []);
    assert.deepEqual(ruleIds(t.st), []);
    await t.idle();
});

test('inline labels: only the known labels, only from the top frame of a tab', async () => {
    const t = load({ settings: settingsWith({}) });
    await t.ctx.applyState(); // count display on, as after install
    const send = (minerUrl, sender) => plain(t.ctx.handleMessage({ action: 'minerBlockedFromContent', minerUrl }, sender));
    const tab = { tab: { id: 5 }, frameId: 0 };

    assert.deepEqual(await send('CoinHive (inline)', tab), { ok: true });
    assert.deepEqual(await send('CoinHive (inline)', tab), { ok: true }, 'duplicate is fine');
    assert.deepEqual(await send('Mineralt (inline)', tab), { ok: true });
    assert.deepEqual(await send('spam', tab), { ok: false });
    assert.deepEqual(await send('coinhive.com', tab), { ok: false }, 'request labels cannot be forged');
    assert.deepEqual(await send('Webminerpool (inline)', { tab: { id: 5 }, frameId: 7 }), { ok: false }, 'subframe');
    assert.deepEqual(await send('Webminerpool (inline)', { frameId: 0 }), { ok: false }, 'no tab');
    assert.deepEqual(await send(['CoinHive (inline)'], tab), { ok: false }, 'not a string');
    assert.deepEqual(t.st.session['tab:5'], ['CoinHive (inline)', 'Mineralt (inline)']);
    assert.ok(t.logs.length === 0, 'dropped messages are not logged: ' + JSON.stringify(t.logs));
});

test('Chrome: an inline kill is added to the browser badge count, once per label', async () => {
    const t = load({ actionCount: true, settings: settingsWith({}) });
    await t.ctx.applyState();
    const send = (minerUrl) => plain(t.ctx.handleMessage({ action: 'minerBlockedFromContent', minerUrl }, { tab: { id: 5 }, frameId: 0 }));
    await send('CoinHive (inline)');
    await send('CoinHive (inline)'); // same miner reported twice: counted once
    await send('Mineralt (inline)');
    await send('spam');              // rejected: not counted
    await t.idle();
    assert.deepEqual(t.st.actionCount, { 5: 2 });
    assert.deepEqual(t.st.session['tab:5'], ['CoinHive (inline)', 'Mineralt (inline)']);
    assert.equal(t.calls.filter((c) => c.name === 'setBadgeText').length, 0, 'the browser draws the badge');
    assert.deepEqual(t.logs, []);
});

test('Chrome: no badge increment while the count is not displayed', async () => {
    for (const patch of [{ mbShowCount: false }, { mbRunStatus: false }]) {
        const t = load({ actionCount: true, settings: settingsWith(patch) });
        await t.ctx.applyState();
        assert.deepEqual(t.st.actionOptions, { displayActionCountAsBadgeText: false }, JSON.stringify(patch));
        const res = await plain(t.ctx.handleMessage({ action: 'minerBlockedFromContent', minerUrl: 'CoinHive (inline)' }, { tab: { id: 5 }, frameId: 0 }));
        await t.idle();
        assert.deepEqual(res, { ok: true }, JSON.stringify(patch));
        assert.deepEqual(t.st.session['tab:5'], ['CoinHive (inline)'], 'still listed in the popup ' + JSON.stringify(patch));
        assert.deepEqual(t.st.actionCount, {}, JSON.stringify(patch));
        assert.deepEqual(t.logs, [], JSON.stringify(patch));
    }
});

test('Chrome: a refused badge increment is logged and keeps the label', async () => {
    const t = load({ actionCount: true, settings: settingsWith({}) }); // display never turned on
    await t.ctx.addTabLabel(5, 'CoinHive (inline)');
    await t.idle();
    assert.deepEqual(t.st.session['tab:5'], ['CoinHive (inline)']);
    assert.ok(t.logs.some((l) => l.level === 'warn' && l.text.includes('could not count CoinHive (inline) on the badge')), JSON.stringify(t.logs));
});

test('labels per tab are capped', async () => {
    const t = load({ settings: settingsWith({}) });
    const jobs = [];
    for (let i = 0; i < 150; i++) jobs.push(t.ctx.addTabLabel(6, 'label ' + i));
    await Promise.all(jobs);
    assert.equal(t.st.session['tab:6'].length, t.ctx.MAX_TAB_LABELS);
    assert.equal(t.ctx.MAX_TAB_LABELS, 100);
    // Still de-duplicated once full.
    await t.ctx.addTabLabel(6, 'label 0');
    assert.equal(t.st.session['tab:6'].length, 100);
});

test('a label clear runs after the labels queued before it', async () => {
    const t = load({ settings: settingsWith({}) });
    const add = t.ctx.addTabLabel(7, 'coinhive.com');   // read-modify-write in flight
    const clear = t.ctx.clearTabLabels(7);               // the tab navigated
    await Promise.all([add, clear]);
    assert.equal(t.st.session['tab:7'], undefined, 'old label landed on the new page');

    await t.ctx.addTabLabel(7, 'new page');
    assert.deepEqual(t.st.session['tab:7'], ['new page']);

    await t.chrome.tabs.onUpdated.fire(7, { status: 'loading' });
    await t.idle();
    assert.equal(t.st.session['tab:7'], undefined);
    await t.ctx.addTabLabel(8, 'x');
    await t.chrome.tabs.onRemoved.fire(8);
    await t.idle();
    assert.equal(t.st.session['tab:8'], undefined);
});

test('Firefox: blocked requests are counted on the badge; a failed matcher load is retried', async () => {
    const t = load({ actionCount: false, settings: settingsWith({ mbUserFilters: [USER] }), fetchOk: false });
    assert.equal(t.chrome.webRequest.onErrorOccurred.count, 1, 'fallback registered when there is no action count');
    await t.ctx.applyState();

    const blocked = (url, tabId = 1) => t.chrome.webRequest.onErrorOccurred.fire({ tabId, error: 'NS_ERROR_ABORT', url, type: 'script' });
    await blocked('https://coinhive.com/lib/x.js');
    await t.idle();
    assert.equal(t.st.session['tab:1'], undefined, 'nothing recorded while the rules could not be loaded');
    assert.equal(t.ctx.activeMatchers, null, 'the failed load is not cached');
    assert.ok(t.logs.some((l) => l.text.includes('could not match failed request')));

    t.env.fetchOk = true;
    await blocked('https://coinhive.com/lib/x.js');
    await blocked('https://cdn.userblocked.test/u.js');
    await blocked('https://ok.test/fine.js');
    await t.chrome.webRequest.onErrorOccurred.fire({ tabId: 1, error: 'NS_ERROR_NET_RESET', url: 'https://coinhive.com/y.js', type: 'script' });
    await t.chrome.webRequest.onErrorOccurred.fire({ tabId: -1, error: 'NS_ERROR_ABORT', url: 'https://coinhive.com/z.js', type: 'script' });
    await t.idle();
    assert.deepEqual(t.st.session['tab:1'], ['coinhive.com', 'userblocked.test']);
    assert.equal(t.st.badge[1], '2');
    assert.notEqual(t.ctx.activeMatchers, null, 'the successful load is cached');

    // Show count off: badges are cleared and no longer set.
    t.st.local.mbSettings.mbShowCount = false;
    await t.ctx.applyState();
    assert.deepEqual(t.st.badge, { 1: '', 2: '' });
    assert.equal(t.ctx.activeMatchers, null, 'applyState resets the matcher cache');
    await blocked('https://coinhive.com/lib/x.js', 2);
    await t.idle();
    assert.deepEqual(t.st.session['tab:2'], ['coinhive.com']);
    assert.equal(t.st.badge[2], '');
});

test('Chrome: no webRequest fallback when the browser counts on the badge itself', () => {
    const t = load({ actionCount: true });
    assert.equal(t.chrome.webRequest.onErrorOccurred.count, 0);
});

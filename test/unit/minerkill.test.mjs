import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../../js/minerkill.js', import.meta.url), 'utf8');

// Runs js/minerkill.js in a fresh context whose globalThis holds `globals`,
// and returns the dispatched labels, the pending timers and the context.
// `readyState` is the document's at injection; before 'complete' the script
// also scans on load (returned as `listeners`).
function load(globals = {}, { readyState = 'complete' } = {}) {
    const events = [];
    const timers = [];
    const listeners = [];
    const context = vm.createContext({
        console: { log() {} },
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
        document: { readyState, dispatchEvent(e) { events.push({ type: e.type, detail: e.detail }); } },
        setTimeout(fn, ms) { timers.push({ fn, ms }); },
        addEventListener(type, fn, opts) { listeners.push({ type, fn, opts }); },
        ...globals,
    });
    vm.runInContext(SOURCE, context);
    return { events, timers, listeners, context };
}

// Runs every pending timer, the way the 2 s scan would fire.
function runTimers(timers) {
    for (const { fn } of timers.splice(0)) fn();
}

// Fakes shaped like the families minerkill.js detects. Each records stop().
function coinhive(key = '_siteKey') {
    const m = { stopped: false, isRunning() { return true; }, stop() { m.stopped = true; } };
    m[key] = 'k';
    return m;
}
function mineralt() {
    const m = { stopped: false, db() {}, getlf() {}, hps() { return 42; }, stop() { m.stopped = true; } };
    return m;
}
function webminerpool() {
    const m = { stopped: false, addWorker() {}, startMining() {}, totalhashes: 0, stopMining() { m.stopped = true; } };
    return m;
}

// Webminerpool as its own script defines it: top-level functions and vars,
// so the API sits on the global object. `names` maps the original names to a
// fork's renames.
function wmpGlobals(names = {}) {
    const state = { stopped: 0, deleted: 0 };
    const g = {};
    for (const k of ['removeWorker', 'informWorker', 'on_servermsg', 'on_workermsg', 'openWebSocket']) g[k] = function () {};
    g.deleteAllWorkers = function () { state.deleted++; };
    g[names.addWorker || 'addWorker'] = function () {};
    g[names.startMining || 'startMining'] = function () {};
    g[names.stopMining || 'stopMining'] = function () { state.stopped++; };
    g[names.totalhashes || 'totalhashes'] = 0;
    return { g, state };
}
// opd-ai/webminer's WebMiner: methods on the prototype, a static activeMiner.
function webMinerClass() {
    class WebMiner {
        static activeMiner = null;
        constructor() { this.mining = true; this.stats = { hashrate: 1 }; this.stopped = false; WebMiner.activeMiner = this; }
        isMining() { return this.mining; }
        getStats() { return { ...this.stats }; }
        pauseMining() {}
        resumeMining() {}
        stop() { this.mining = false; this.stopped = true; }
    }
    return WebMiner;
}

// CryptoLoot as its 4.9.x builds define it (decoded from crypto-loot.com
// miner.min.js 4.9.8, cryptoloot.pro crlt.js 4.9.4 and thepiratebay.org
// tpb.js, issue #43): the constructor sets _siteKey, isRunning and stop are
// prototype methods, and stop() kills the module's workers and socket and then
// calls the instance by its global name, `miner`. `state.killed` stands for
// the module's private workers.
function cryptoLootClass(context, state) {
    function Miner(siteKey, params) { this.params = params || {}; this._siteKey = siteKey; this._threads = []; }
    Miner.prototype.isRunning = function () { return this._threads.length > 0; };
    Miner.prototype._emit = function (ev) { state.emitted.push(ev); };
    Miner.prototype.stop = function () { state.killed = true; vm.runInContext('miner', context)._emit('close'); };
    return { Anonymous: (key, params) => new Miner(key, params) };
}

// Nimiq core-js: a Miner subclass as BasePoolMiner defines it. working and
// hashrate are prototype getters; pool miners have disconnect().
function nimiqMiner({ pool = true, getters = ['throttleWait', 'numBlocksMined'] } = {}) {
    const state = { stopped: false, disconnected: false };
    class Miner {
        constructor() { this._hashrateWorker = 1; this._hashrate = 7; this._numBlocksMined = 0; }
        startWork() { this._hashrateWorker = 1; }
        stopWork() { this._hashrateWorker = null; state.stopped = true; }
        get working() { return !!this._hashrateWorker; }
        get hashrate() { return this._hashrate; }
    }
    for (const g of getters) Object.defineProperty(Miner.prototype, g, { get() { return 0; } });
    if (pool) Miner.prototype.disconnect = function () { state.disconnected = true; };
    return { miner: new Miner(), state };
}

test('scans at 2 s, then 5, 10, 30 and 60 s after the one before', () => {
    const miner = coinhive();
    const { events, timers, listeners } = load({ fakeMiner: miner });
    assert.equal(events.length, 0);
    assert.equal(miner.stopped, false);
    assert.deepEqual(listeners, [], 'document already complete: no load listener');
    const delays = [];
    while (timers.length) {
        delays.push(timers[0].ms);
        runTimers(timers);
    }
    assert.deepEqual(delays, [2000, 5000, 10000, 30000, 60000]);
});

test('also scans on load when injected before it', () => {
    const miner = coinhive();
    const { events, listeners } = load({ fakeMiner: miner }, { readyState: 'interactive' });
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0].type, 'load');
    assert.equal(listeners[0].opts.once, true);
    listeners[0].fn();
    assert.equal(miner.stopped, true);
    assert.deepEqual(events.map((e) => e.detail), ['CoinHive (inline)']);
});

test('a miner started later is caught by a rescan, and each object is reported once', () => {
    const first = coinhive();
    const { events, timers, context } = load({ first });
    runTimers(timers);
    const late = mineralt();
    context.late = late;
    // The page keeps a second reference to the first miner and restarts it.
    context.holder = { m: first };
    first.stopped = false;
    runTimers(timers);
    assert.equal(late.stopped, true);
    assert.equal(first.stopped, true, 'stopped again');
    assert.equal(context.holder.m, null);
    assert.deepEqual(events.map((e) => e.detail), ['CoinHive (inline)', 'Mineralt (inline)']);
});

test('stops, nulls and reports each of the three families', () => {
    const fakes = { fakeMiner: coinhive(), fakeMineralt: mineralt(), fakeWmp: webminerpool() };
    const { events, timers, context } = load({ ...fakes });
    runTimers(timers);
    for (const [name, fake] of Object.entries(fakes)) {
        assert.equal(fake.stopped, true, name);
        assert.equal(context[name], null, name);
    }
    assert.deepEqual(events, [
        { type: 'minerBlocked', detail: 'CoinHive (inline)' },
        { type: 'minerBlocked', detail: 'Mineralt (inline)' },
        { type: 'minerBlocked', detail: 'Webminerpool (inline)' },
    ]);
});

test('CoinHive: any of the four site-key fields counts', () => {
    for (const key of ['_siteKey', '_sitek', '_newSiteKey', '_address']) {
        const miner = coinhive(key);
        const { events, timers } = load({ m: miner });
        runTimers(timers);
        assert.equal(miner.stopped, true, key);
        assert.deepEqual(events.map((e) => e.detail), ['CoinHive (inline)'], key);
    }
});

test('Webminerpool as global functions: stopped once, reported once, window aliases skipped', () => {
    const { g, state } = wmpGlobals();
    const { events, timers, context } = load(g);
    // window, self and frames are the global object itself.
    for (const alias of ['window', 'self', 'frames']) context[alias] = context;
    runTimers(timers);
    assert.equal(state.stopped, 1);
    for (const alias of ['window', 'self', 'frames']) assert.equal(context[alias], context, alias);
    assert.deepEqual(events.map((e) => e.detail), ['Webminerpool (inline)']);
    // A rescan stops it again (the page may have restarted it) but does not report it again.
    runTimers(timers);
    assert.equal(state.stopped, 2);
    assert.equal(events.length, 1);
});

test('Webminerpool forks with a renamed API are stopped', () => {
    const forks = {
        // perfekt.js: addWorkers, EverythingIsBinary/PerfektStart, stopMining kept.
        perfekt: { addWorker: 'addWorkers', startMining: 'EverythingIsBinary' },
        // easyhash.de tkefrep.js (what webturtle loads).
        tkefrep: { addWorker: 'addW', startMining: 'EverythingIsLife', stopMining: 'stopM', totalhashes: 'totalh' },
        // A fork that renames stop to something unknown: its workers are deleted.
        unknownStop: { addWorker: 'addW', startMining: 'go', stopMining: 'halt' },
    };
    for (const [fork, names] of Object.entries(forks)) {
        const { g, state } = wmpGlobals(names);
        const { events, timers } = load(g);
        runTimers(timers);
        if (fork === 'unknownStop') {
            assert.equal(state.stopped, 0, fork);
            assert.equal(state.deleted, 1, fork);
        } else {
            assert.equal(state.stopped, 1, fork);
        }
        assert.deepEqual(events.map((e) => e.detail), ['Webminerpool (inline)'], fork);
    }
});

test('Webminerpool fork shape held in an object is stopped and nulled', () => {
    const { g, state } = wmpGlobals({ stopMining: 'stopM' });
    const { events, timers, context } = load({ wmp: g });
    runTimers(timers);
    assert.equal(state.stopped, 1);
    assert.equal(context.wmp, null);
    assert.deepEqual(events.map((e) => e.detail), ['Webminerpool (inline)']);
});

test('WebMiner (opd-ai): found as window.webminer and as WebMiner.activeMiner, reported once', () => {
    const WebMiner = webMinerClass();
    const miner = new WebMiner();
    const { events, timers, context } = load({ WebMiner, webminer: miner });
    runTimers(timers);
    assert.equal(miner.stopped, true);
    assert.equal(context.webminer, null);
    assert.equal(WebMiner.activeMiner, null);
    assert.deepEqual(events.map((e) => e.detail), ['WebMiner (inline)']);

    // Created by hand, so only the static field holds it.
    const Only = webMinerClass();
    const hidden = new Only();
    const second = load({ WebMiner: Only });
    runTimers(second.timers);
    assert.equal(hidden.stopped, true);
    assert.equal(Only.activeMiner, null);
    assert.deepEqual(second.events.map((e) => e.detail), ['WebMiner (inline)']);
});

test('one level deep: a miner on a namespace object or function is stopped and nulled', () => {
    const inObject = coinhive();
    const $ = function () {};
    $.miner = mineralt();
    const { events, timers, context } = load({ app: { miner: inObject }, $ });
    runTimers(timers);
    assert.equal(inObject.stopped, true);
    assert.equal(context.app.miner, null);
    assert.equal($.miner, null);
    assert.deepEqual(events.map((e) => e.detail).sort(), ['CoinHive (inline)', 'Mineralt (inline)']);
});

test('one level deep only, no accessors, no arrays', () => {
    const deep = coinhive();
    const viaGetter = coinhive();
    const inArray = coinhive();
    let getterRead = false;
    const ns = {};
    Object.defineProperty(ns, 'miner', { enumerable: true, get() { getterRead = true; return viaGetter; } });
    const { events, timers } = load({ a: { b: { c: deep } }, ns, list: [inArray] });
    runTimers(timers);
    assert.equal(deep.stopped, false);
    assert.equal(getterRead, false);
    assert.equal(inArray.stopped, false);
    assert.deepEqual(events, []);
});

test('CryptoLoot as `var miner`: stopped before the global is cleared (its stop() needs it)', () => {
    const state = { killed: false, emitted: [] };
    const { events, timers, context } = load();
    context.CRLT = cryptoLootClass(context, state);
    vm.runInContext("var miner = CRLT.Anonymous('key', { threads: 2 });", context);
    runTimers(timers);
    assert.equal(state.killed, true);
    assert.deepEqual(state.emitted, ['close'], 'stop() ran to the end');
    assert.equal(context.miner, null);
    assert.deepEqual(events.map((e) => e.detail), ['CoinHive (inline)']);
});

test('CryptoLoot or webturtle as a top-level let/const miner: found by name', () => {
    for (const decl of ['let', 'const']) {
        const state = { killed: false, emitted: [] };
        const { events, timers, context } = load();
        context.CRLT = cryptoLootClass(context, state);
        vm.runInContext(`${decl} miner = CRLT.Anonymous('key');`, context);
        assert.equal('miner' in context, false, 'not a global object property');
        runTimers(timers);
        assert.equal(state.killed, true, decl);
        assert.deepEqual(state.emitted, ['close'], decl);
        // A let is cleared; a const can't be, and stays stopped.
        assert.equal(vm.runInContext('miner', context) === null, decl === 'let', decl);
        assert.deepEqual(events.map((e) => e.detail), ['CoinHive (inline)'], decl);
        // Rescans stop it again but report it once.
        runTimers(timers);
        assert.equal(events.length, 1, decl);
    }
});

test('a `miner` that is no miner, or not yet initialised, is left alone', () => {
    const { events, timers, context } = load();
    vm.runInContext('let miner = { stop() { globalThis.wrong = true; } };', context);
    runTimers(timers);
    assert.equal(context.wrong, undefined);
    assert.deepEqual(events, []);

    // A let whose initialiser threw stays uninitialised: reading it throws.
    const second = load({ zMiner: coinhive() });
    assert.throws(() => vm.runInContext('let miner = (() => { throw new Error(); })();', second.context));
    runTimers(second.timers);
    assert.deepEqual(second.events.map((e) => e.detail), ['CoinHive (inline)']);
    assert.equal(second.timers.length, 1, 'the scan did not throw: the next one is scheduled');
});

test('Nimiq: $.miner is stopped, disconnected from its pool, nulled and reported', () => {
    const { miner, state } = nimiqMiner();
    const $ = { consensus: {}, blockchain: {}, miner };
    const { events, timers } = load({ $ });
    runTimers(timers);
    assert.equal(state.stopped, true);
    assert.equal(state.disconnected, true);
    assert.equal($.miner, null);
    assert.deepEqual(events.map((e) => e.detail), ['Nimiq (inline)']);
});

test('Nimiq: a solo Miner (no disconnect), and either of the two extra getters, counts', () => {
    for (const getters of [['throttleWait'], ['numBlocksMined']]) {
        const { miner, state } = nimiqMiner({ pool: false, getters });
        const { events, timers } = load({ miner });
        runTimers(timers);
        assert.equal(state.stopped, true, getters[0]);
        assert.deepEqual(events.map((e) => e.detail), ['Nimiq (inline)'], getters[0]);
    }
});

test('the global object is only checked for the Webminerpool families', () => {
    // Mineralt and CoinHive shapes made of globals would call the window's
    // own stop(): never checked on the global object.
    let stopped = false;
    const { events, timers } = load({
        db() {}, getlf() {}, hps() { return 1; }, isRunning() {}, _siteKey: 'k',
        stop() { stopped = true; },
    });
    runTimers(timers);
    assert.equal(stopped, false);
    assert.deepEqual(events, []);
});

test('look-alikes are left alone', () => {
    const lookalikes = {
        // isRunning/stop like CoinHive, but no site key (test/browser/scenarios.mjs).
        lookalike: { stopped: false, isRunning() { return false; }, stop() { this.stopped = true; } },
        // Mineralt shape whose hps() is no number.
        notMineralt: { stopped: false, db() {}, getlf() {}, hps() { return 'x'; }, stop() { this.stopped = true; } },
        // Webminerpool shape without totalhashes.
        notWmp: { stopped: false, addWorker() {}, startMining() {}, stopMining() { this.stopped = true; } },
        // A lone stop() (React #5, googletag #21).
        loneStop: { stopped: false, stop() { this.stopped = true; } },
        // Four of Webminerpool's five worker functions.
        notWmpFork: { stopped: false, removeWorker() {}, deleteAllWorkers() { this.stopped = true; }, informWorker() {}, on_servermsg() {}, stopMining() { this.stopped = true; } },
        // WebMiner's methods, but `mining` is no boolean.
        notWebMiner: { stopped: false, mining: 1, stats: {}, isMining() {}, getStats() {}, pauseMining() {}, resumeMining() {}, stop() { this.stopped = true; } },
        // Nimiq's startWork/stopWork/working/hashrate, but neither throttleWait nor numBlocksMined.
        notNimiq: { stopped: false, working: true, hashrate: 1, startWork() {}, stopWork() { this.stopped = true; } },
        // A namespace holding a look-alike, one level down.
        ns: { stopped: false, inner: { isRunning() {}, stop() { lookalikes.ns.stopped = true; } } },
    };
    const { events, timers, context } = load({ ...lookalikes });
    runTimers(timers);
    assert.deepEqual(events, []);
    for (const [name, obj] of Object.entries(lookalikes)) {
        assert.equal(obj.stopped, false, name);
        assert.equal(context[name], obj, name);
    }
    assert.ok(lookalikes.ns.inner, 'look-alike on a namespace was nulled');
});

test('a throwing global does not stop the scan', () => {
    const miner = coinhive();
    const bad = {};
    Object.defineProperty(bad, 'isRunning', { get() { throw new Error('boom'); } });
    const throwingStop = { _siteKey: 'k', isRunning() {}, stop() { throw new Error('boom'); } };
    const { events, timers, context } = load({ bad, throwingStop, zMiner: miner });
    runTimers(timers);
    assert.equal(miner.stopped, true);
    assert.equal(context.zMiner, null);
    // stop() threw before the global was nulled or reported.
    assert.equal(context.throwingStop, throwingStop);
    assert.deepEqual(events.map((e) => e.detail), ['CoinHive (inline)']);
});

test('webkitStorageInfo is never touched', () => {
    // Reading it logs a deprecation warning in old Chrome; it is skipped by name.
    let read = false;
    const { events, timers, context } = load();
    Object.defineProperty(context, 'webkitStorageInfo', {
        enumerable: true,
        get() { read = true; return coinhive(); },
    });
    runTimers(timers);
    assert.equal(read, false);
    assert.deepEqual(events, []);
});

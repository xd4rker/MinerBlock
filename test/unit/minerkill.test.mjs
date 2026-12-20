import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../../js/minerkill.js', import.meta.url), 'utf8');

// Runs js/minerkill.js in a fresh context whose globalThis holds `globals`,
// and returns the dispatched labels, the pending timers and the context.
function load(globals = {}) {
    const events = [];
    const timers = [];
    const context = vm.createContext({
        console: { log() {} },
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
        document: { dispatchEvent(e) { events.push({ type: e.type, detail: e.detail }); } },
        setTimeout(fn, ms) { timers.push({ fn, ms }); },
        ...globals,
    });
    vm.runInContext(SOURCE, context);
    return { events, timers, context };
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

test('scans once, 2 s after load, and not before', () => {
    const miner = coinhive();
    const { events, timers } = load({ fakeMiner: miner });
    assert.deepEqual(timers.map((t) => t.ms), [2000]);
    assert.equal(events.length, 0);
    assert.equal(miner.stopped, false);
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
    };
    const { events, timers, context } = load({ ...lookalikes });
    runTimers(timers);
    assert.deepEqual(events, []);
    for (const [name, obj] of Object.entries(lookalikes)) {
        assert.equal(obj.stopped, false, name);
        assert.equal(context[name], obj, name);
    }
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

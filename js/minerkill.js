(function () {

'use strict';

// Runs in the page's MAIN world (chrome.scripting.registerContentScripts with
// world: "MAIN"), so it can see miner objects the page created.
var page = globalThis;

function triggerMblockEvent(miner) {
	// A string detail crosses into the content script's isolated world in
	// every browser (Firefox Xrays hide most page-created objects).
	let event = new CustomEvent('minerBlocked', {
		detail: miner
	});
	document.dispatchEvent(event);
}

// Webminerpool's worker plumbing. Every fork in docs/miner-census.md keeps
// these names, also those that rename the start/stop API (perfekt.js:
// EverythingIsBinary, PerfektStart; easyhash.de tkefrep.js: EverythingIsLife,
// stopM, totalh).
const WMP_INTERNALS = ['removeWorker', 'deleteAllWorkers', 'informWorker', 'on_servermsg', 'on_workermsg'];

// One entry per miner family. match() must require several distinctive
// members, never a lone stop/start: loose shapes stopped React (#5) and
// googletag (#21). js/utils.js INLINE_LABELS must list every label, or the
// background drops the event. onGlobal: the family's API can be plain global
// functions (a classic script's top-level declarations), so the global object
// itself is checked too. Only for families whose shape cannot pick up the
// window's own native stop().
const DETECTORS = [
	{
		name: 'Coinhive',
		label: 'CoinHive (inline)',
		match: (obj) => typeof obj.isRunning === 'function'
			&& typeof obj.stop === 'function'
			&& (typeof obj._siteKey === 'string' || typeof obj._sitek === 'string' || typeof obj._newSiteKey === 'string' || typeof obj._address === 'string'),
		stop: (obj) => obj.stop(),
	},
	{
		name: 'Mineralt',
		label: 'Mineralt (inline)',
		match: (obj) => typeof obj.db === 'function'
			&& typeof obj.getlf === 'function'
			&& typeof obj.stop === 'function'
			&& typeof obj.hps === 'function'
			&& typeof obj.hps() === 'number',
		stop: (obj) => obj.stop(),
	},
	{
		name: 'Webminerpool',
		label: 'Webminerpool (inline)',
		onGlobal: true,
		match: (obj) => typeof obj.addWorker === 'function'
			&& typeof obj.startMining === 'function'
			&& typeof obj.stopMining === 'function'
			&& typeof obj.totalhashes === 'number',
		stop: (obj) => obj.stopMining(),
	},
	{
		name: 'Webminerpool fork',
		label: 'Webminerpool (inline)',
		onGlobal: true,
		match: (obj) => WMP_INTERNALS.every((key) => typeof obj[key] === 'function'),
		stop: (obj) => {
			const stop = typeof obj.stopMining === 'function' ? obj.stopMining : obj.stopM;
			if(typeof stop === 'function') {
				stop.call(obj);
			} else {
				obj.deleteAllWorkers();
			}
		},
	},
	{
		// Nimiq core-js Miner and its pool miners (NanoPoolMiner,
		// SmartPoolMiner), mostly held as $.miner. working, hashrate,
		// throttleWait and numBlocksMined are prototype getters. A pool miner
		// also reconnects to its pool on its own: disconnect() closes the
		// socket and cancels that.
		name: 'Nimiq',
		label: 'Nimiq (inline)',
		match: (obj) => typeof obj.startWork === 'function'
			&& typeof obj.stopWork === 'function'
			&& typeof obj.working === 'boolean'
			&& typeof obj.hashrate === 'number'
			&& (typeof obj.throttleWait === 'number' || typeof obj.numBlocksMined === 'number'),
		stop: (obj) => {
			obj.stopWork();
			if(typeof obj.disconnect === 'function') {
				obj.disconnect();
			}
		},
	},
	{
		// opd-ai/webminer: window.webminer, and always WebMiner.activeMiner.
		name: 'WebMiner',
		label: 'WebMiner (inline)',
		match: (obj) => typeof obj.isMining === 'function'
			&& typeof obj.getStats === 'function'
			&& typeof obj.pauseMining === 'function'
			&& typeof obj.resumeMining === 'function'
			&& typeof obj.stop === 'function'
			&& typeof obj.mining === 'boolean'
			&& obj.stats !== null && typeof obj.stats === 'object',
		stop: (obj) => obj.stop(),
	},
];

// Delays between scans: miners that start late (after load, on a click, from
// a lazy bundle) are still caught. The page could restart a miner it holds a
// reference to; each scan stops it again.
const SCAN_DELAYS = [2000, 5000, 10000, 30000, 60000];

// Own properties of one global looked at for miners held on a namespace
// ($.miner, WebMiner.activeMiner). Bounds the cost of huge objects.
const MAX_CHILDREN = 1000;

// Objects already reported: each miner counts once, however many scans or
// paths find it.
const reported = new WeakSet();

function isObject(value) {
	return value !== null && (typeof value === 'object' || typeof value === 'function');
}

// Stops obj if a detector matches it, then clears the reference to it.
// Returns true if one matched.
function check(obj, clear, onGlobal) {
	for(const detector of DETECTORS) {
		if((onGlobal && !detector.onGlobal) || !detector.match(obj)) {
			continue;
		}
		console.log('[+] ' + detector.name + ' miner found, stopping...');
		detector.stop(obj);
		if(clear) {
			try { clear(); } catch(mberr) {}
		}
		if(!reported.has(obj)) {
			reported.add(obj);
			triggerMblockEvent(detector.label);
		}
		return true;
	}
	return false;
}

// Checks the object-valued own data properties of obj. Accessors are left
// alone: reading them would run page code.
function checkChildren(obj) {
	if(Array.isArray(obj)) {
		return;
	}
	const keys = Object.keys(obj);
	for(let i = 0; i < keys.length && i < MAX_CHILDREN; i++) {
		try {
			const desc = Object.getOwnPropertyDescriptor(obj, keys[i]);
			const child = desc && desc.value;
			if(isObject(child) && child !== page && child !== obj) {
				check(child, () => { obj[keys[i]] = null; });
			}
		} catch(mberr) {}
	}
}

// CryptoLoot's library calls its instance by the bare name `miner`, and
// webturtle declares `const miner`. A top-level let/const is no window
// property, so the scan below can't see it; this script shares the page's
// global lexical scope, so the name itself is looked up. `var miner` is a
// window property and found by the scan.
function checkLexical() {
	try {
		// typeof is safe for an undeclared name; reading a let before its
		// declaration ran throws (caught).
		const obj = typeof miner === 'undefined' ? undefined : miner;
		if(isObject(obj) && obj !== page) {
			check(obj, () => { miner = null; });
		}
	} catch(mberr) {}
}

function scan() {
	try {
		check(page, null, true);
	} catch(mberr) {}

	for(let name in page) {

		if(name === 'webkitStorageInfo') {
			continue;
		}

		try {
			const obj = page[name];
			// window, self, frames: the global object, checked above.
			if(!isObject(obj) || obj === page) {
				continue;
			}
			if(!check(obj, () => { page[name] = null; })) {
				checkChildren(obj);
			}
		} catch(mberr) {}
	}

	checkLexical();
}

function scanLater(i) {
	setTimeout(() => {
		scan();
		if(i + 1 < SCAN_DELAYS.length) {
			scanLater(i + 1);
		}
	}, SCAN_DELAYS[i]);
}

scanLater(0);
if(document.readyState !== 'complete') {
	page.addEventListener('load', scan, { once: true });
}

}());

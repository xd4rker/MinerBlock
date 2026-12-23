(function () {

'use strict';

// Runs in the page's MAIN world (chrome.scripting.registerContentScripts with
// world: "MAIN"), so it can see miner objects the page created. Injected at
// document_start, so the hooks below are in place before any page script.
var page = globalThis;

// Taken before page scripts run, so a page that replaces them cannot get
// its own code called from the hooks.
const apply = Reflect.apply;
const construct = Reflect.construct;
const parseJSON = JSON.parse;
const decodeBase64 = page.atob;
const blobText = page.Blob && page.Blob.prototype.text;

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

// A name no real object has. An object that answers it is a catch-all: a
// Proxy that returns a function for every name, such as the queue stub
// Amplitude puts on window.engagement. It looks like any shape made of
// functions (the Webminerpool fork's), so it is never checked.
const CANARY = 'mbNoSuchMember' + Math.random().toString(36).slice(2);

// Stops obj if a detector matches it, then clears the reference to it.
// Returns true if one matched.
function check(obj, clear, onGlobal) {
	if(obj[CANARY] !== undefined) {
		return false;
	}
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

// --- Family-agnostic hooks ---
//
// Most current miners keep their instance where the scan cannot reach it (an
// ES module, a closure). What they cannot hide is how they talk to the pool
// and what their workers run.

// Reported by the hooks below; listed in js/utils.js INLINE_LABELS.
const HOOKS = [
	{ name: 'socket', label: 'Miner socket (inline)' },
	{ name: 'worker', label: 'Miner worker (inline)' },
];

const hookReported = new Set();

function reportHook(name) {
	const hook = HOOKS.find((h) => h.name === name);
	console.log('[+] miner ' + name + ' found, stopping...');
	if(!hookReported.has(name)) {
		hookReported.add(name);
		triggerMblockEvent(hook.label);
	}
}

// Messages longer than this are not looked at: a pool login or share is a
// few hundred bytes.
const MAX_MESSAGE = 4096;

const HEX = /^[0-9a-f]+$/i;

function isPlainObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A found share: job id, nonce and a 32-byte hash (stratum, Coinhive and
// Webminerpool all send these three).
function isShare(p) {
	return isPlainObject(p)
		&& (typeof p.job_id === 'string' || typeof p.job_id === 'number')
		&& typeof p.nonce === 'string' && p.nonce.length <= 16 && HEX.test(p.nonce)
		&& typeof p.result === 'string' && p.result.length === 64 && HEX.test(p.result);
}

// True if a string sent on a WebSocket is a miner talking to its pool. Each
// case needs fields only a miner sends: an app's own JSON-RPC "login" with
// a user name and password is no match.
function isMinerMessage(data) {
	if(typeof data !== 'string' || data.length > MAX_MESSAGE) {
		return false;
	}
	// Duino-Coin: JOB,<user>,<difficulty>[,<mining key>]
	if(/^JOB,[^,\s]+,[A-Z0-9_]+(,|$)/.test(data)) {
		return true;
	}
	// cpu-web-miner: a socket.io event frame, 42["start",{…client:'cpu-web-miner'…}]
	const io = /^42(?:\/[^,]*,)?\d*(\[.*)$/s.exec(data);
	if(io) {
		const ev = parseJSON(io[1]);
		return Array.isArray(ev) && ev[0] === 'start' && isPlainObject(ev[1]) && ev[1].client === 'cpu-web-miner';
	}
	if(data[0] !== '{') {
		return false;
	}
	const m = parseJSON(data);
	if(!isPlainObject(m)) {
		return false;
	}
	const p = m.params;
	// Monero stratum (xmrig, opd-ai WebMiner and most pool proxies).
	if(m.method === 'login') {
		return isPlainObject(p) && typeof p.login === 'string' && typeof p.pass === 'string' && typeof p.agent === 'string';
	}
	if(m.method === 'submit') {
		return isShare(p);
	}
	// Bitcoin-style stratum.
	if(m.method === 'mining.subscribe' || m.method === 'mining.authorize' || m.method === 'mining.submit') {
		return true;
	}
	// Coinhive and its clones (CryptoLoot).
	if(m.type === 'auth') {
		return isPlainObject(p) && typeof p.site_key === 'string' && typeof p.type === 'string';
	}
	if(m.type === 'submit') {
		return isShare(p);
	}
	// Webminerpool and its forks.
	if(m.identifier === 'handshake') {
		return typeof m.login === 'string' && typeof m.pool === 'string' && 'version' in m;
	}
	if(m.identifier === 'solved') {
		return isShare(m);
	}
	// Nimiq pool miners.
	if(m.message === 'register') {
		return typeof m.mode === 'string' && typeof m.address === 'string' && 'deviceId' in m;
	}
	return false;
}

// Workers the page started, terminated when one of its sockets turns out to
// be a miner's: the socket is closed, but workers keep hashing the last job.
// A Set, as terminated workers cannot be told apart.
const workers = new Set();
const MAX_WORKERS = 256;

// Hashing code in a worker's script: Emscripten exports of the families in
// docs/miner-census.md, as named in their JavaScript glue.
const MINER_CODE = /cryptonight_hash|cn_slow_hash|\bhash_cn\b|_cwm_[a-z]|_nimiq_argon2_target/;

// Blob URLs the page made, so a blob: worker's script can be read. Media is
// never a worker script. Revoked URLs are forgotten.
const blobs = new Map();
const MAX_BLOBS = 100;
const MAX_SCRIPT = 16 * 1024 * 1024;

function stopWorkers() {
	for(const worker of workers) {
		try { apply(nativeTerminate, worker, []); } catch(mberr) {}
	}
	workers.clear();
}

function onMinerSocket(ws) {
	try { apply(nativeClose, ws, []); } catch(mberr) {}
	stopWorkers();
	reportHook('socket');
	// A known family is stopped by its own stop() as well.
	scan();
}

function killWorker(worker) {
	try { apply(nativeTerminate, worker, []); } catch(mberr) {}
	workers.delete(worker);
	reportHook('worker');
}

// The script of a data: URL, or null.
function dataScript(url) {
	const comma = url.indexOf(',');
	if(comma < 0) {
		return null;
	}
	const body = url.slice(comma + 1);
	return /;base64$/i.test(url.slice(0, comma)) ? apply(decodeBase64, page, [body]) : decodeURIComponent(body);
}

function checkWorker(worker, url) {
	if(url.startsWith('data:')) {
		if(url.length <= MAX_SCRIPT * 2) {
			const code = dataScript(url);
			if(code !== null && MINER_CODE.test(code)) {
				killWorker(worker);
			}
		}
		return;
	}
	const blob = url.startsWith('blob:') && blobs.get(url);
	if(blob && blob.size <= MAX_SCRIPT && blobText) {
		apply(blobText, blob, []).then((code) => {
			if(MINER_CODE.test(code)) {
				killWorker(worker);
			}
		}, () => {});
	}
}

const NativeWebSocket = page.WebSocket;
const nativeClose = NativeWebSocket && NativeWebSocket.prototype.close;
const NativeWorker = page.Worker;
const nativeTerminate = NativeWorker && NativeWorker.prototype.terminate;

// The hooks are Proxies of the native functions, so they still look native
// (toString, name, length) to the page's own checks.
if(NativeWebSocket && typeof NativeWebSocket.prototype.send === 'function') {
	NativeWebSocket.prototype.send = new Proxy(NativeWebSocket.prototype.send, {
		apply(target, ws, args) {
			let miner = false;
			try { miner = isMinerMessage(args[0]); } catch(mberr) {}
			if(miner) {
				onMinerSocket(ws);
				return undefined;
			}
			return apply(target, ws, args);
		},
	});
}

if(typeof NativeWorker === 'function') {
	page.Worker = new Proxy(NativeWorker, {
		construct(target, args, newTarget) {
			const worker = construct(target, args, newTarget);
			try {
				if(workers.size < MAX_WORKERS) {
					workers.add(worker);
				}
				checkWorker(worker, String(args[0]));
			} catch(mberr) {}
			return worker;
		},
	});
}

const NativeURL = page.URL;
if(NativeURL && typeof NativeURL.createObjectURL === 'function' && typeof page.Blob === 'function') {
	const NativeBlob = page.Blob;
	NativeURL.createObjectURL = new Proxy(NativeURL.createObjectURL, {
		apply(target, self, args) {
			const url = apply(target, self, args);
			try {
				const obj = args[0];
				if(obj instanceof NativeBlob && !/^(image|video|audio|font)\//.test(obj.type)) {
					if(blobs.size >= MAX_BLOBS) {
						blobs.delete(blobs.keys().next().value);
					}
					blobs.set(url, obj);
				}
			} catch(mberr) {}
			return url;
		},
	});
	if(typeof NativeURL.revokeObjectURL === 'function') {
		NativeURL.revokeObjectURL = new Proxy(NativeURL.revokeObjectURL, {
			apply(target, self, args) {
				try { blobs.delete(String(args[0])); } catch(mberr) {}
				return apply(target, self, args);
			},
		});
	}
}

// --- Scans ---

scanLater(0);
if(document.readyState === 'loading') {
	document.addEventListener('DOMContentLoaded', scan, { once: true });
}
if(document.readyState !== 'complete') {
	page.addEventListener('load', scan, { once: true });
}

}());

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

// One entry per miner family. match() must require several distinctive
// members, never a lone stop/start: loose shapes stopped React (#5) and
// googletag (#21). js/utils.js INLINE_LABELS must list every label, or the
// background drops the event.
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
		match: (obj) => typeof obj.addWorker === 'function'
			&& typeof obj.startMining === 'function'
			&& typeof obj.stopMining === 'function'
			&& typeof obj.totalhashes === 'number',
		stop: (obj) => obj.stopMining(),
	},
];

function scan() {
	for(let name in page) {

		if(name === 'webkitStorageInfo') {
			continue;
		}

		try {
			for(const detector of DETECTORS) {
				const obj = page[name];
				if(obj && detector.match(obj)) {
					console.log('[+] ' + detector.name + ' miner found, stopping...');
					detector.stop(obj);
					page[name] = null;
					triggerMblockEvent(detector.label);
					break;
				}
			}
		} catch(mberr) {}
	}
}

setTimeout(scan, 2000);

}());

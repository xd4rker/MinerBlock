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

setTimeout(function() {
	for(let name in page) {

		if(name === 'webkitStorageInfo') {
			continue;
		}

		try {

			// Check CoinHive like miners
			if(	page[name]
				&& typeof page[name] !== 'undefined'
				&& typeof page[name].isRunning === 'function'
				&& typeof page[name].stop === 'function'
				&& (typeof page[name]._siteKey === 'string' || typeof page[name]._sitek === 'string' || typeof page[name]._newSiteKey === 'string' || typeof page[name]._address === 'string')
				) {
				console.log('[+] Coinhive miner found, stopping...');
				page[name].stop();
				page[name] = null;
				triggerMblockEvent('CoinHive (inline)');
			}

			// Check Mineralt miners
			if( page[name]
				&& typeof page[name] !== 'undefined'
				&& typeof page[name].db === 'function'
				&& typeof page[name].getlf === 'function'
				&& typeof page[name].stop === 'function'
				&& typeof page[name].hps === 'function'
				&& typeof page[name].hps() === 'number'
				) {
				console.log('[+] Mineralt miner found, stopping...');
				page[name].stop();
				page[name] = null;
				triggerMblockEvent('Mineralt (inline)');
			}

			// Check Webminerpool miners
			if( page[name]
				&& typeof page[name] !== 'undefined'
				&& typeof page[name].addWorker === 'function'
				&& typeof page[name].startMining === 'function'
				&& typeof page[name].stopMining === 'function'
				&& typeof page[name].totalhashes === 'number'
				) {
				console.log('[+] Webminerpool miner found, stopping...');
				page[name].stopMining();
				page[name] = null;
				triggerMblockEvent('Webminerpool (inline)');
			}

		} catch(mberr) {}
	}
}, 2000);

}());

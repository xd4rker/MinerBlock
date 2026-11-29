(function () {

	'use strict';

	// minerkill.js runs in the page's MAIN world (registered by the background
	// script) and reports kills with a DOM event; relay them to the background.
	document.addEventListener('minerBlocked', function(e) {
		let detail = e.detail;
		let label = (typeof detail === 'string') ? detail : (detail && detail.minerUrl);
		if(typeof label !== 'string' || !label.length) {
			return;
		}
		chrome.runtime.sendMessage({action: 'minerBlockedFromContent', minerUrl: label.slice(0, 100)})
			.catch(function() {});
	}, false);

}());

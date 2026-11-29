(function () {

    'use strict';
    var initmKillerFired = false;

    function injectmKiller(status) {
    	if(status) {
		    var node = document.getElementsByTagName('body')[0];
		    var script = document.createElement('script');
		    script.setAttribute('type', 'text/javascript');
		    script.setAttribute('src', chrome.extension.getURL('js/minerkill.js'));
		    node.appendChild(script);
    	}
    }

    function initmKiller() {
      if(initmKillerFired == true) {
    		return;
    	} else {
        chrome.runtime.sendMessage({action: 'getmKillStatus', url: location.host}, function(res) {
        	injectmKiller(res.mKillStatus);
        });
        initmKillerFired = true;
      }
    }

    window.addEventListener("load", initmKiller);

	document.addEventListener('minerBlocked', function(e) {
		let detail = e.detail;
		let label = (typeof detail === 'string') ? detail : (detail && detail.minerUrl);
		if(typeof label !== 'string' || !label.length) {
			return;
		}
		chrome.runtime.sendMessage({action: 'minerBlockedFromContent', minerUrl: label.slice(0, 100)}, function() {});
	}, false);

}());

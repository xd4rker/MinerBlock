(function () {

    'use strict';

    var dnr = globalThis.mbDnr;

    async function getActiveTab() {
        let tabs = await chrome.tabs.query({active: true, currentWindow: true});
        return tabs && tabs[0];
    }

    function send(action, extra) {
        return chrome.runtime.sendMessage(Object.assign({action: action}, extra || {}));
    }

    async function initPopupPage() {
        document.getElementById('version').textContent = 'Version ' + chrome.runtime.getManifest().version;

        let [ctab, settings] = await Promise.all([getActiveTab(), utils.getSettings()]);

        // The whitelist works on hosts the allow rules and the miner killer's
        // exclude patterns can express; IPv6 literals and the like cannot be
        // whitelisted, so the buttons are hidden for them.
        let domain = ctab && !utils.isSpecialTab(ctab) ? utils.getDomain(ctab.url) : '';
        let canWhitelist = dnr.isValidDomain(domain);
        let wlisted = canWhitelist && utils.checkWhiteList(domain, settings['mbWhiteList']);

        document.getElementById('startButton').addEventListener('click', async function () {
            await send('mbStart');
            chrome.tabs.reload();
            window.close();
        });

        document.getElementById('pauseButton').addEventListener('click', async function () {
            await send('mbPause');
            chrome.tabs.reload();
            window.close();
        });

        document.getElementById('settingsBtn').addEventListener('click', function () {
            chrome.runtime.openOptionsPage();
            window.close();
        });

        // The background refuses hosts it cannot whitelist ({ok: false});
        // the page is only reloaded when the whitelist changed.
        async function toggleWhitelist(action) {
            if(!canWhitelist) {
                return;
            }
            let res = await send(action, {url: ctab.url});
            if(res && res.ok) {
                chrome.tabs.reload(ctab.id);
            }
            window.close();
        }

        document.getElementById('addWlist').addEventListener('click', function () {
            toggleWhitelist('addWlist');
        });

        document.getElementById('removeWlist').addEventListener('click', function () {
            toggleWhitelist('removeWlist');
        });

        setWlistStatus(!canWhitelist ? 'unavailable' : wlisted ? 'remove' : 'add');

        if(!wlisted) {
            setBtnStatus(settings['mbRunStatus'] !== false);
            if(ctab) {
                showBlocked(await getBlockedLabels(ctab.id, settings));
            }
        }
    }

    // Labels (domains or filter fragments) of the rules that matched in this
    // tab, plus the inline miners the content script reported.
    async function getBlockedLabels(tabId, settings) {
        let labels = [];

        // Firefox has no getMatchedRules; the background records its blocked
        // requests in storage.session together with the inline kills.
        if(typeof chrome.declarativeNetRequest.getMatchedRules === 'function') try {
            let [matched, index] = await Promise.all([
                chrome.declarativeNetRequest.getMatchedRules({tabId: tabId}),
                fetch(chrome.runtime.getURL('rules/filters-index.json')).then(function(r) { return r.json(); })
            ]);
            let userFilters = settings['mbUserFilters'] || [];

            matched.rulesMatchedInfo.forEach(function(info) {
                let label = dnr.ruleLabel(info.rule.rulesetId, info.rule.ruleId, index, userFilters);
                if(label) {
                    labels.push(label);
                }
            });
        } catch(e) {
            // getMatchedRules is rate-limited in Chrome; show what we have.
            console.warn('[MinerBlock] getMatchedRules failed', e);
        }

        try {
            let key = 'tab:' + tabId;
            let res = await chrome.storage.session.get(key);
            labels = labels.concat(res[key] || []);
        } catch(e) {
            console.warn('[MinerBlock] storage.session unavailable', e);
        }

        return labels.filter(function(l, i) { return labels.indexOf(l) === i; });
    }

    function showBlocked(labels) {
        document.getElementById('blockedNum').innerText = labels.length;
        let tableEl = document.getElementById('blockedDomains');
        labels.forEach(function(label) {
            let trEl = document.createElement('tr');
            let tdEl = document.createElement('td');
            tdEl.innerText = label;
            trEl.appendChild(tdEl);
            tableEl.appendChild(trEl);
        });
    }

    // 'add': offer to whitelist, 'remove': whitelisted, 'unavailable': the
    // host cannot be whitelisted (special tab, IPv6 literal, ...).
    function setWlistStatus(state) {
        document.getElementById('addWlist').style.display = (state === 'add') ? '' : 'none';
        document.getElementById('removeWlist').style.display = (state === 'remove') ? '' : 'none';
        document.getElementById('hideWl').style.display = (state === 'remove') ? 'none' : '';
    }

    function setBtnStatus(status) {
        document.getElementById('pauseButton').style.display = (status === true) ? '' : 'none';
        document.getElementById('startButton').style.display = (status === true) ? 'none' : '';
        document.getElementById('hidePs').style.display = (status === true) ? '' : 'none';
    }

    document.addEventListener('DOMContentLoaded', function () {
        initPopupPage();
    });

}());

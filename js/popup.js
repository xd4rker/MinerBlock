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
        let [ctab, settings] = await Promise.all([getActiveTab(), utils.getSettings()]);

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

        document.getElementById('addWlist').addEventListener('click', async function () {
            if(!ctab || utils.isSpecialTab(ctab)) {
                return;
            }
            await send('addWlist', {url: ctab.url});
            chrome.tabs.reload(ctab.id);
            window.close();
        });

        document.getElementById('removeWlist').addEventListener('click', async function () {
            if(!ctab || !ctab.url) {
                return;
            }
            await send('removeWlist', {url: ctab.url});
            chrome.tabs.reload(ctab.id);
            window.close();
        });

        let wlisted = !!ctab && !!ctab.url &&
            utils.checkWhiteList(utils.getDomain(ctab.url).toLowerCase(), settings['mbWhiteList']);
        setWlistStatus(wlisted);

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
                let rule = info.rule, label;
                if(rule.rulesetId === dnr.STATIC_RULESET_ID) {
                    label = index[rule.ruleId];
                } else if(rule.ruleId >= dnr.USER_RULE_MIN && rule.ruleId <= dnr.USER_RULE_MAX) {
                    let filter = userFilters[rule.ruleId - dnr.USER_RULE_MIN];
                    label = filter && dnr.filterLabel(filter);
                }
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

    function setWlistStatus(status) {
        document.getElementById('addWlist').style.display = (status === true) ? 'none' : '';
        document.getElementById('removeWlist').style.display = (status === true) ? '' : 'none';
        document.getElementById('hideWl').style.display = (status === true) ? 'none' : '';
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

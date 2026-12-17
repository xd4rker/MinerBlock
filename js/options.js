(function () {

    'use strict';

    var selectElement;

    function loopEls(className, callback) {
        Array.prototype.forEach.call(document.getElementsByClassName(className), callback);
    }

    async function initOptionPage() {

        selectElement = document.getElementById('mbWhiteList');
        document.getElementById('mbVersion').textContent = 'MinerBlock v' + chrome.runtime.getManifest().version;

        toggleTab(document.getElementsByClassName('tablinks')[0], 0);
        loopEls('tablinks', addTabClickListener);

        let settings = await utils.getSettings();

        loopEls('opt', function(e) {

            updateOption(e, settings[e.id]);

            if(e.tagName === 'INPUT' && e.getAttribute('type') === 'checkbox') {
                e.addEventListener('click', toggleCheckBox);
            }

        });

        loopEls('btn', function(e) {
            if(e.id === 'mbUserFiltersSave') {
                e.addEventListener('click', saveUserFilters);

            } else if(e.id === 'mbWhiteListAdd') {
                e.addEventListener('click', addWhiteListDomain);

            } else if(e.id === 'mbWhiteListRemove') {
                e.addEventListener('click', removeWhiteListDomain);
            }

        });

        let flistElement = document.getElementById('mbUserFilters');
        flistElement.addEventListener('click', function() {
            flistElement.style.borderColor = '#ccc';
        });

        initHostAccess();
        initFilterErrors();
    }

    // Firefox MV3 lets users withhold host permissions. Without them the
    // miner killer is not injected and host-based rules may not apply.
    async function initHostAccess() {
        let origins = {origins: ['http://*/*', 'https://*/*']};
        let banner = document.getElementById('mbHostAccess');
        let granted;
        try {
            granted = await chrome.permissions.contains(origins);
        } catch(e) {
            granted = true;
        }
        banner.style.display = granted ? 'none' : '';
        document.getElementById('mbHostAccessGrant').addEventListener('click', async function() {
            if(await chrome.permissions.request(origins)) {
                banner.style.display = 'none';
            }
        });
    }

    // Filters the background could not install (the browser rejected them)
    // or the update from 1.x removed because they no longer convert. Kept in
    // storage.local.mbFilterErrors by the background.
    async function initFilterErrors() {
        document.getElementById('mbFilterErrorsDismiss').addEventListener('click', function() {
            chrome.storage.local.remove('mbFilterErrors');
        });
        chrome.storage.onChanged.addListener(function(changes, area) {
            if(area === 'local' && changes.mbFilterErrors) {
                showFilterErrors(changes.mbFilterErrors.newValue);
            }
        });
        let res = await chrome.storage.local.get('mbFilterErrors');
        showFilterErrors(res.mbFilterErrors);
    }

    function showFilterErrors(list) {
        let panel = document.getElementById('mbFilterErrors');
        let listEl = document.getElementById('mbFilterErrorsList');
        listEl.innerHTML = '';
        if(!Array.isArray(list) || !list.length) {
            panel.style.display = 'none';
            return;
        }
        list.forEach(function(entry) {
            let li = document.createElement('li');
            let code = document.createElement('code');
            code.textContent = String(entry.filter);
            li.appendChild(code);
            li.appendChild(document.createTextNode(': ' + entry.error));
            listEl.appendChild(li);
        });
        panel.style.display = '';
    }

    // Browser rejections of filters that are not in the saved list any more
    // are stale: the user removed or fixed the filter. Filters the update
    // from 1.x removed are never in the list; their notice stays until
    // dismissed. (Should the background record an error while this runs,
    // the apply that follows the save retries that filter and records it
    // again, so a lost entry is not a lost notice.)
    async function pruneFilterErrors(saved) {
        let res = await chrome.storage.local.get('mbFilterErrors');
        let list = Array.isArray(res.mbFilterErrors) ? res.mbFilterErrors : [];
        let kept = list.filter(function(e) {
            return e && (e.source !== 'runtime' || saved.indexOf(e.filter) > -1);
        });
        if(kept.length === list.length) {
            return;
        }
        if(kept.length) {
            await chrome.storage.local.set({mbFilterErrors: kept});
        } else {
            await chrome.storage.local.remove('mbFilterErrors');
        }
    }

    async function removeWhiteListDomain() {
        let option = selectElement.options[selectElement.selectedIndex];
        if(!option) {
            return;
        }
        // By value, not by index: the list may have changed since the
        // select was filled (popup, another options page).
        let domain = option.textContent;
        let value = await utils.getOption('mbWhiteList');
        if(!Array.isArray(value)) {
            value = [];
        }
        let index = value.indexOf(domain);
        if(index > -1) {
            value.splice(index, 1);
            await utils.setOption('mbWhiteList', value);
        }
        populateSelect(selectElement, value);
    }

    async function addWhiteListDomain() {
        let wdomainEl = document.getElementById('mbWhiteListDomain');
        let wdomainText = wdomainEl.value.trim();

        if(wdomainText.length) {
            let value = await utils.getOption('mbWhiteList');

            if(!Array.isArray(value)) {
                value = [];
            }

            wdomainText = utils.getDomain(wdomainText);

            if(!mbDnr.isValidDomain(wdomainText)) {
                wdomainEl.style.borderColor = '#d86161';
                return;
            }
            wdomainEl.style.borderColor = '';

            if(utils.checkWhiteList(wdomainText, value)) {
                return;
            }

            value.push(wdomainText);
            await utils.setOption('mbWhiteList', value);
            wdomainEl.value = '';
            populateSelect(selectElement, value);
        }
    }

    // Validates what the browser enforces: the converter (shared with the
    // background and the build script) for the syntax, and the browser's
    // own isRegexSupported for regex rules it may refuse (e.g. too large).
    // Resolves to [{line, filter, error}], empty when everything is fine.
    async function validateFilters(entries) {
        let errors = [], checks = [];
        let canCheckRegex = chrome.declarativeNetRequest &&
            typeof chrome.declarativeNetRequest.isRegexSupported === 'function';

        entries.forEach(function(entry) {
            let condition;
            try {
                condition = mbDnr.filterToCondition(entry.filter);
            } catch(e) {
                errors.push({line: entry.line, filter: entry.filter, error: e.reason || e.message});
                return;
            }
            if(condition.regexFilter && canCheckRegex) {
                checks.push(chrome.declarativeNetRequest.isRegexSupported({regex: condition.regexFilter}).then(function(res) {
                    if(!res.isSupported) {
                        errors.push({line: entry.line, filter: entry.filter, error: res.reason || 'unsupported regular expression'});
                    }
                }));
            }
        });
        await Promise.all(checks);
        return errors.sort(function(a, b) { return a.line - b.line; });
    }

    function showFilterLineErrors(errors) {
        let listEl = document.getElementById('mbUserFiltersErrors');
        listEl.innerHTML = '';
        errors.forEach(function(err) {
            let li = document.createElement('li');
            let code = document.createElement('code');
            code.textContent = err.filter;
            li.appendChild(document.createTextNode('Line ' + err.line + ': '));
            li.appendChild(code);
            li.appendChild(document.createTextNode(': ' + err.error));
            listEl.appendChild(li);
        });
        listEl.style.display = errors.length ? '' : 'none';
    }

    // Saves the filter list, or refuses it with one error per bad line.
    async function saveUserFilters() {
        let flistElement = document.getElementById('mbUserFilters');
        let entries = mbDnr.parseFilterLines(flistElement.value);
        let errors = await validateFilters(entries);

        showFilterLineErrors(errors);
        if(errors.length) {
            flistElement.style.borderColor = '#d86161';
            return;
        }

        let dlist = entries.map(function(e) { return e.filter; });
        // Prune first: the background may record new errors for this list
        // as soon as it is written.
        await pruneFilterErrors(dlist);
        await utils.setOption('mbUserFilters', dlist);
        flistElement.style.borderColor = '#98af63';
    }

    // The background script reacts to storage.onChanged; no message needed.
    async function toggleCheckBox(e) {
        let targetElement = e.target;
        await utils.setOption(targetElement.id, targetElement.checked);
    }

    function populateSelect(e, value) {
        e.innerHTML = '';
        let prop;
        for(prop in value) {
            let optTag = document.createElement("option");
            optTag.value = prop;
            optTag.appendChild(document.createTextNode(value[prop]));
            e.appendChild(optTag);
        }
    }

    function updateOption(e, value) {
        if(e.tagName === 'INPUT' && e.getAttribute('type') === 'checkbox') {
            e.checked = value;

        } else if(e.tagName === 'TEXTAREA') {
            if(Array.isArray(value)) {
                e.value = value.join('\n');
            }

        } else if (e.tagName === 'SELECT') {
            populateSelect(e, value);

        }
    }

    function addTabClickListener(el ,index) {
        el.addEventListener('click', function () {
            toggleTab(el, index);
        });
    }

    function toggleContainers(activeIndex) {
        loopEls('tab-cnt', function(e, i) {
            if(i === activeIndex) {
                e.style.display = 'block';
            } else {
                e.style.display = 'none';
            }
        });
    }

    function toggleTab(elm, elIndex) {
        elm.style.backgroundColor = '#fff';
        elm.style.borderBottom = '1px solid #fff';

        loopEls('tablinks', function(el, index) {
            if(index === elIndex) {
                return;
            }
            el.style.backgroundColor = '#eee';
            el.style.borderBottom = '1px solid #ccc';
            toggleContainers(elIndex);

        });
    }

    initOptionPage();

}());

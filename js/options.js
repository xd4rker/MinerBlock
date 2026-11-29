(function () {

    'use strict';
    
    var selectElement;

    function loopEls(className, callback) {
        Array.prototype.forEach.call(document.getElementsByClassName(className), callback);
    }

    async function initOptionPage() {

        selectElement = document.getElementById('mbWhiteList');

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

        initHostAccess();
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

    async function removeWhiteListDomain() {
        if(selectElement.selectedIndex !== -1) {
            let value = await utils.getOption('mbWhiteList');
            value.splice(selectElement.selectedIndex, 1);
            await utils.setOption('mbWhiteList', value);
            populateSelect(selectElement, value);
        }
    }

    async function addWhiteListDomain() {
        let wdomainEl = document.getElementById('mbWhiteListDomain');
        let wdomainText = wdomainEl.value.trim();

        if(wdomainText.length) {
            let value = await utils.getOption('mbWhiteList');

            if(!Array.isArray(value)) {
                value = [];
            }

            wdomainText = utils.getDomain(wdomainText).toLowerCase();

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

    async function saveUserFilters() {
        let flistElement = document.getElementById('mbUserFilters'),
            dlist;

        flistElement.addEventListener('click', function() {
            flistElement.style.borderColor = '#ccc';
        });

        if(flistElement.value.length) {
            dlist = utils.cleanArray(flistElement.value.split('\n'));
            let prop;
            for(prop in dlist) {
                if(!isConvertibleFilter(dlist[prop])) {
                    flistElement.style.borderColor = '#d86161';
                    return;
                }
            }

        } else {
            let dfs = utils.getDefaultSettings();
            dlist = dfs['mbUserFilters'];
        }
        await utils.setOption('mbUserFilters', dlist);
        flistElement.style.borderColor = '#98af63';
    }

    function isConvertibleFilter(filter) {
        if(!utils.isValidFilter(filter)) {
            return false;
        }
        try {
            mbDnr.filterToCondition(filter);
            return true;
        } catch(e) {
            return false;
        }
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
(function (root) {

    'use strict';

    var utils = {

        // Labels js/minerkill.js reports for the miners it stops. minerkill
        // runs in the page world and cannot import this file, so the strings
        // there must be kept identical (test/unit/utils.test.mjs checks).
        INLINE_LABELS: ['CoinHive (inline)', 'Mineralt (inline)', 'Webminerpool (inline)'],

        getDefaultSettings: function() {

            let dfSettings = {};
            dfSettings['mbShowCount'] = true;
            dfSettings['mbRunStatus'] = true;
            dfSettings['mbFilters'] = true;
            dfSettings['mbWhiteList'] = [];
            dfSettings['mbUserFilters'] = [];

            return dfSettings;
        },

        // Resolves to the stored settings, with defaults filled in for
        // missing keys. Writes the defaults on first run.
        getSettings: async function() {
            let res = await chrome.storage.local.get('mbSettings');
            if(!res.mbSettings) {
                let settings = this.getDefaultSettings();
                await this.setSettings(settings);
                return settings;
            }
            return Object.assign(this.getDefaultSettings(), res.mbSettings);
        },

        setSettings: function(settings) {
            return chrome.storage.local.set({'mbSettings' : settings});
        },

        setOption: async function(option, value) {
            let settings = await this.getSettings();
            settings[option] = value;
            await this.setSettings(settings);
            return settings;
        },

        getOption: async function(option) {
            let settings = await this.getSettings();
            return settings[option];
        },

        cleanArray: function(arr) {
            return arr.map(function(e){
                return e.trim();
            }).filter(function(str) {
                return /^[^#]\S/.test(str);
            });
        },

        isValidFilter: function(filter) {
            return /^.*:\/\/.*\/.*?\*$/.test(filter);
        },

        // Lowercase host of a URL: no port, no userinfo, IPv6 literals in
        // brackets. A bare host typed in the options page ("domain.com",
        // "www.domain.com/x") is returned as its first path-less part.
        getDomain: function(url) {
            if(typeof url !== 'string') {
                return '';
            }
            if(/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
                try {
                    return new URL(url).hostname.toLowerCase();
                } catch(e) {
                    return '';
                }
            }
            return (url.split('/')[2] || url.split('/')[0]).split(':')[0].toLowerCase();
        },

        checkWhiteList: function(url, array) {
            if(!Array.isArray(array)) {
                return false;
            } else {
                return (array.indexOf(url) > -1);
            }
        },

        // Lowercased, trimmed, without blanks or duplicates. The MV2 options
        // page stored whitelist domains as typed ("www.Example.com"), while
        // lookups use the lowercase domain of the tab.
        normalizeWhiteList: function(list) {
            if(!Array.isArray(list)) {
                return [];
            }
            let out = [];
            list.forEach(function(d) {
                d = String(d).trim().toLowerCase();
                if(d.length && out.indexOf(d) === -1) {
                    out.push(d);
                }
            });
            return out;
        },

        isSpecialTab(tab) {
            return !tab.url || /^((chrome:)|(chrome\-extension:)|(moz\-extension:)|(about:)|(file:)|(blob:)|(data:)|(edge:)|(opera:))/.test(tab.url);
        },

    };

    root.utils = utils;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = utils;
    }

}(globalThis));

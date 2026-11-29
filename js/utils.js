(function (root) {

    'use strict';

    var utils = {

        noop: function() {},

        getDefaultSettings: function() {

            let dfSettings = {};
            dfSettings['mbShowCount'] = true;
            dfSettings['mbShowAlert'] = false;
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

        clearSettings: function() {
            return chrome.storage.local.clear();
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

        getDomain: function(url) {
            return (url.split('/')[2] || url.split('/')[0]).split(':')[0];
        },

        getRootDomain: function(url) {
            let domain = this.getDomain(url);

            if(/^(?!0)(?!.*\.$)((1?\d?\d|25[0-5]|2[0-4]\d)(\.|$)){4}$/.test(domain) === true) {
                return domain;
            }

            let pieces = domain.split('.');
            return pieces.slice((pieces.length > 2) ? 1 : 0).join('.');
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

}(globalThis));

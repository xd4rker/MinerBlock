/*
 * Converts MinerBlock filters (WebExtension match patterns, as used by the MV2
 * webRequest listener) into declarativeNetRequest rule conditions.
 *
 * Shared by the background script, the options page, the popup and
 * scripts/build-rules.mjs. filterToCondition is the single place that decides
 * whether a filter is valid, so the three cannot disagree.
 */
(function (root) {

    'use strict';

    var STATIC_RULESET_ID = 'filters',
        // What getMatchedRules reports as the rulesetId of dynamic rules.
        DYNAMIC_RULESET_ID = '_dynamic';

    // Dynamic rule ID ranges, so each group can be replaced in one call.
    var USER_RULE_MIN = 1000,
        USER_RULE_MAX = 9999,
        WHITELIST_RULE_MIN = 10000,
        WHITELIST_RULE_MAX = 19999;

    var PATTERN_RE = /^(\*|https?|wss?):\/\/(\*|(?:\*\.)?[^\/*:]+)(\/.*)$/;

    function escapeRegex(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // Turns a match pattern into a DNR rule condition, or throws.
    function filterToCondition(filter) {
        var m = PATTERN_RE.exec(filter);
        if (!m) {
            throw new Error('Unsupported filter: ' + filter);
        }

        var scheme = m[1],
            host = m[2].toLowerCase(),
            path = m[3],
            condition = {};

        if (/[|^]/.test(path)) {
            throw new Error('Unsupported characters in filter path: ' + filter);
        }

        // Match patterns are anchored at both ends of the path; a trailing
        // "*" lifts the end anchor.
        var endAnchor = !path.endsWith('*');
        var pathRe = path.replace(/\*+$/, '').split('*').map(escapeRegex).join('.*');

        if (host === '*') {
            // "/*foo.js*" -> urlFilter "foo.js": any host, URL contains it.
            if (!path.startsWith('/*')) {
                throw new Error('Unsupported any-host filter: ' + filter);
            }
            var fragment = path.replace(/^\/\*+/, '').replace(/\*+$/, '');
            if (!fragment.length) {
                throw new Error('Filter matches everything: ' + filter);
            }
            if (scheme === '*' || scheme === 'ws' || scheme === 'wss') {
                condition.urlFilter = fragment + (endAnchor ? '|' : '');
            } else {
                condition.regexFilter = '^' + scheme + '://[^/]+' + pathRe + (endAnchor ? '$' : '');
            }
        } else {
            host = host.replace(/^\*\./, '');
            var exactHost = !m[2].startsWith('*.');
            if (path === '/*' && scheme !== 'http' && scheme !== 'https') {
                // "*://*.example.com/*" -> "||example.com^". The exact-host
                // form also gets subdomains, which is fine for a blocklist.
                condition.urlFilter = '||' + host + '^';
            } else {
                // Host plus path: match patterns ignore the port, which a
                // urlFilter can't express, so use a regex.
                var schemeRe = scheme === '*' ? '[a-z]+' : scheme;
                condition.regexFilter = '^' + schemeRe + '://' +
                    (exactHost ? '' : '([^/:]+\\.)?') + escapeRegex(host) +
                    '(:[0-9]+)?' + pathRe + (endAnchor ? '$' : '');
            }
        }

        // Keep ws(s)-only filters ws(s)-only: e.g. "wss://*.vidoza.net/*"
        // must not block the site itself.
        if (scheme === 'ws' || scheme === 'wss') {
            condition.resourceTypes = ['websocket'];
        }
        // Resource types left out = everything except main_frame.

        return condition;
    }

    function filterToRule(filter, id, priority) {
        return {
            id: id,
            priority: priority || 1,
            action: {type: 'block'},
            condition: filterToCondition(filter)
        };
    }

    // Lines of a filter list -> [{line, filter}], with the 1-based line
    // number kept for error messages (comments and blanks removed).
    function parseFilterLines(text) {
        var out = [];
        String(text).split('\n').forEach(function (l, i) {
            l = l.trim();
            if (l.length && l[0] !== '#') {
                out.push({line: i + 1, filter: l});
            }
        });
        return out;
    }

    // Lines of filters.txt -> filter strings (comments and blanks removed).
    function parseFilterList(text) {
        return parseFilterLines(text).map(function (e) {
            return e.filter;
        });
    }

    // Human-readable label for the popup: the domain for host filters,
    // the matched fragment for wildcard filters.
    function filterLabel(filter) {
        var m = PATTERN_RE.exec(filter);
        if (!m) {
            return filter;
        }
        if (m[2] === '*') {
            return m[3].replace(/^\/\*+/, '').replace(/\*+$/, '');
        }
        return m[2].replace(/^\*\./, '');
    }

    // Label of a matched rule: static ruleset -> the bundled index
    // (rules/filters-index.json), dynamic rule in the user range -> the label
    // of the user filter it was built from, anything else -> null.
    function ruleLabel(rulesetId, ruleId, index, userFilters) {
        if (rulesetId === STATIC_RULESET_ID) {
            return (index && index[ruleId]) || null;
        }
        if (rulesetId === DYNAMIC_RULESET_ID && ruleId >= USER_RULE_MIN && ruleId <= USER_RULE_MAX) {
            var filter = userFilters && userFilters[ruleId - USER_RULE_MIN];
            return typeof filter === 'string' ? filterLabel(filter) : null;
        }
        return null;
    }

    // Compiles the subset of DNR conditions that filterToCondition produces
    // into a JS matcher: urlFilter with | || ^ *, or regexFilter; both
    // case-insensitive (the DNR default).
    function urlFilterToRegex(f) {
        var re = '';
        if (f.startsWith('||')) {
            re = '^[a-z][a-z0-9+.-]*://([^/]*\\.)?';
            f = f.slice(2);
        } else if (f.startsWith('|')) {
            re = '^';
            f = f.slice(1);
        }
        var end = '';
        if (f.endsWith('|')) {
            end = '$';
            f = f.slice(0, -1);
        }
        for (var i = 0; i < f.length; i++) {
            var c = f[i];
            if (c === '*') {
                re += '.*';
            } else if (c === '^') {
                re += '([^a-zA-Z0-9_.%-]|$)';
            } else {
                re += escapeRegex(c);
            }
        }
        return new RegExp(re + end, 'i');
    }

    function compileCondition(condition) {
        var re = condition.regexFilter
            ? new RegExp(condition.regexFilter, 'i')
            : urlFilterToRegex(condition.urlFilter);
        var types = condition.resourceTypes;
        return function (url, type) {
            if (types ? types.indexOf(type) === -1 : type === 'main_frame') {
                return false;
            }
            return re.test(url);
        };
    }

    function isValidDomain(domain) {
        return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(domain);
    }

    var api = {
        STATIC_RULESET_ID: STATIC_RULESET_ID,
        DYNAMIC_RULESET_ID: DYNAMIC_RULESET_ID,
        USER_RULE_MIN: USER_RULE_MIN,
        USER_RULE_MAX: USER_RULE_MAX,
        WHITELIST_RULE_MIN: WHITELIST_RULE_MIN,
        WHITELIST_RULE_MAX: WHITELIST_RULE_MAX,
        escapeRegex: escapeRegex,
        filterToCondition: filterToCondition,
        filterToRule: filterToRule,
        parseFilterLines: parseFilterLines,
        parseFilterList: parseFilterList,
        filterLabel: filterLabel,
        ruleLabel: ruleLabel,
        compileCondition: compileCondition,
        isValidDomain: isValidDomain
    };

    root.mbDnr = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }

}(globalThis));

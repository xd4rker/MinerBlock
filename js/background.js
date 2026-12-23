'use strict';

// Chrome runs this file as a service worker; Firefox loads it as an event page
// after utils.js and dnr.js (manifest "background.scripts").
if (typeof importScripts === 'function' && typeof utils === 'undefined') {
	importScripts('/js/utils.js', '/js/dnr.js');
}

var pauseIcon = 'icons/icon_off.png',
	startIcon = 'icons/icon.png',
	MINERKILL_ID = 'minerkill',
	// Chrome shows the number of blocked requests on the badge itself and the
	// background adds the inline kills to that count (see addTabLabel);
	// Firefox does not, so the background counts both (see onRequestError).
	HAS_ACTION_COUNT = typeof chrome.declarativeNetRequest.setExtensionActionOptions === 'function',
	PAGE_MATCHES = ['http://*/*', 'https://*/*'],
	// Per-tab labels are page-influenced (inline kills): bound them so a page
	// cannot fill the storage.session quota.
	MAX_TAB_LABELS = 100;

// Nothing in here is a source of truth: the worker can be stopped at any time.
// Settings live in storage.local, per-tab inline kills in storage.session.

function whitelistDomains(settings) {
	return (settings['mbWhiteList'] || [])
		.map(function(d) { return String(d).toLowerCase(); })
		.filter(mbDnr.isValidDomain);
}

// Dynamic block rules for the user's own filters, as [{filter, rule}] so a
// rejected rule can be reported by its filter text. Filters the converter
// refuses are reported too and left out.
function buildUserRules(settings) {
	let entries = [], errors = [];

	(settings['mbUserFilters'] || []).forEach(function(filter, i) {
		let id = mbDnr.USER_RULE_MIN + i;
		if(id > mbDnr.USER_RULE_MAX) {
			return;
		}
		try {
			entries.push({filter: filter, rule: mbDnr.filterToRule(filter, id, 1)});
		} catch(e) {
			errors.push({filter: filter, error: filterReason(e)});
		}
	});

	return {entries: entries, errors: errors};
}

// A whitelisted top-level page gets nothing blocked, like the MV2
// whitelisted-tab behaviour. Exact host, same as the old domain check.
function buildWhitelistRules(settings) {
	let entries = [];

	whitelistDomains(settings).forEach(function(domain, i) {
		let id = mbDnr.WHITELIST_RULE_MIN + i;
		if(id > mbDnr.WHITELIST_RULE_MAX) {
			return;
		}
		entries.push({filter: domain, rule: {
			id: id,
			priority: 2,
			action: {type: 'allowAllRequests'},
			condition: {
				regexFilter: '^https?://' + mbDnr.escapeRegex(domain) + '(:[0-9]+)?/',
				resourceTypes: ['main_frame']
			}
		}});
	});

	return entries;
}

function errorMessage(e) {
	return String(e && e.message ? e.message : e);
}

// Converter errors carry the reason without the filter (mbDnr.filterError).
function filterReason(e) {
	return (e && e.reason) || errorMessage(e);
}

// Filters the browser or the update migration refused, shown by the options
// page. Outside mbSettings so writing it does not trigger applyState.
// Never rejects: bookkeeping must not stop the rules from being installed.
var errorQueue = Promise.resolve();
function recordFilterError(filter, error, source) {
	errorQueue = errorQueue.then(async function() {
		let res = await chrome.storage.local.get('mbFilterErrors');
		let list = (Array.isArray(res.mbFilterErrors) ? res.mbFilterErrors : [])
			.filter(function(e) { return e && e.filter !== filter; });
		list.push({filter: filter, error: error, source: source, at: Date.now()});
		await chrome.storage.local.set({mbFilterErrors: list});
	}).catch(function(e) {
		console.warn('[MinerBlock] could not record filter error', e);
	});
	return errorQueue;
}

async function recordedFilterErrors() {
	let res = await chrome.storage.local.get('mbFilterErrors');
	return (Array.isArray(res.mbFilterErrors) ? res.mbFilterErrors : [])
		.filter(function(e) { return e && typeof e.filter === 'string'; })
		.map(function(e) { return e.filter; });
}

async function applyRulesets(enabled) {
	let current = await chrome.declarativeNetRequest.getEnabledRulesets();
	let isEnabled = current.indexOf(mbDnr.STATIC_RULESET_ID) > -1;
	if(enabled === isEnabled) {
		return;
	}
	await chrome.declarativeNetRequest.updateEnabledRulesets(enabled
		? {enableRulesetIds: [mbDnr.STATIC_RULESET_ID]}
		: {disableRulesetIds: [mbDnr.STATIC_RULESET_ID]});
}

// Dynamic rules in neither ID range (another build's scheme, an interrupted
// write) are removed: nothing else would ever show or clear them.
async function removeStrayRules() {
	let inRange = function(id) {
		return (id >= mbDnr.USER_RULE_MIN && id <= mbDnr.USER_RULE_MAX) ||
			(id >= mbDnr.WHITELIST_RULE_MIN && id <= mbDnr.WHITELIST_RULE_MAX);
	};
	let ids = (await chrome.declarativeNetRequest.getDynamicRules())
		.map(function(r) { return r.id; })
		.filter(function(id) { return !inRange(id); });
	if(ids.length) {
		await chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds: ids});
	}
}

// Rules in a comparable form: sorted by ID, keys sorted, unset keys dropped.
// Chrome's getDynamicRules returns rules exactly as added; Firefox fills
// every optional key with null.
function sortKeys(value) {
	if(Array.isArray(value)) {
		return value.map(sortKeys);
	}
	if(value && typeof value === 'object') {
		let out = {};
		Object.keys(value).sort().forEach(function(k) {
			if(value[k] !== null && value[k] !== undefined) {
				out[k] = sortKeys(value[k]);
			}
		});
		return out;
	}
	return value;
}

function canonical(rules) {
	return JSON.stringify(rules.slice().sort(function(a, b) { return a.id - b.id; }).map(sortKeys));
}

// Replaces the dynamic rules with IDs in [min, max] by `entries`
// ([{filter, rule}]). Writes nothing when they are already installed. If the
// browser rejects the batch, the rules are installed one at a time and the
// rejected ones are recorded, so one bad filter cannot take the rest down.
async function applyRuleRange(min, max, entries) {
	let existing = (await chrome.declarativeNetRequest.getDynamicRules()).filter(function(r) {
		return r.id >= min && r.id <= max;
	});
	let rules = entries.map(function(e) { return e.rule; });
	if(canonical(existing) === canonical(rules)) {
		return;
	}

	let removeRuleIds = existing.map(function(r) { return r.id; });
	try {
		await chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds: removeRuleIds, addRules: rules});
		return;
	} catch(e) {
		if(!rules.length) {
			throw e;
		}
		console.warn('[MinerBlock] rules rejected as a batch, retrying one by one:', errorMessage(e));
	}

	await chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds: removeRuleIds});
	for(let entry of entries) {
		try {
			await chrome.declarativeNetRequest.updateDynamicRules({addRules: [entry.rule]});
		} catch(e) {
			await recordFilterError(entry.filter, errorMessage(e), 'runtime');
		}
	}
}

async function applyUserFilters(running, settings) {
	let built = running ? buildUserRules(settings) : {entries: [], errors: []};
	for(let err of built.errors) {
		await recordFilterError(err.filter, err.error, 'runtime');
	}
	// A filter the browser refused stays out until the user changes the list
	// (the options page drops its record) or dismisses the notice; otherwise
	// every apply would redo the per-rule fallback and briefly remove the
	// other user rules.
	let rejected = built.entries.length ? await recordedFilterErrors() : [];
	let entries = built.entries.filter(function(e) { return rejected.indexOf(e.filter) < 0; });
	await applyRuleRange(mbDnr.USER_RULE_MIN, mbDnr.USER_RULE_MAX, entries);
}

function applyWhitelist(running, settings) {
	return applyRuleRange(mbDnr.WHITELIST_RULE_MIN, mbDnr.WHITELIST_RULE_MAX,
		running ? buildWhitelistRules(settings) : []);
}

function minerKillScript(settings) {
	return {
		id: MINERKILL_ID,
		js: ['js/minerkill.js'],
		matches: PAGE_MATCHES,
		excludeMatches: whitelistDomains(settings).map(function(d) { return '*://' + d + '/*'; }),
		runAt: 'document_start',
		world: 'MAIN',
		allFrames: false
	};
}

// For registerContentScripts: no excludeMatches key when there is nothing
// to exclude.
function registrable(script) {
	let out = Object.assign({}, script);
	if(!out.excludeMatches.length) {
		delete out.excludeMatches;
	}
	return out;
}

// True when the registered script has every property of `desired` (the
// browser adds keys of its own, e.g. persistAcrossSessions; those are
// ignored, and a missing excludeMatches counts as empty).
function scriptMatches(registered, desired) {
	return Object.keys(desired).every(function(k) {
		let current = registered[k] === undefined && Array.isArray(desired[k]) ? [] : registered[k];
		return JSON.stringify(current) === JSON.stringify(desired[k]);
	});
}

// Keeps the miner killer registered as minerKillScript describes it, with
// the whitelist as its exclude list. Registrations persist, so a script left
// by an older version is brought up to date in place: there is no window in
// which the script is missing.
async function applyMinerKill(running, settings) {
	let registered = await chrome.scripting.getRegisteredContentScripts({ids: [MINERKILL_ID]});
	if(!running) {
		if(registered.length) {
			await chrome.scripting.unregisterContentScripts({ids: [MINERKILL_ID]});
		}
		return;
	}

	let desired = minerKillScript(settings);
	if(!registered.length) {
		await chrome.scripting.registerContentScripts([registrable(desired)]);
		return;
	}
	if(scriptMatches(registered[0], desired)) {
		return;
	}
	try {
		// An empty excludeMatches clears the list (Chromium 159, Firefox 128 and 161).
		await chrome.scripting.updateContentScripts([desired]);
	} catch(e) {
		// Not seen in any tested browser: a browser that will not update the
		// script in place gets a fresh registration instead.
		console.warn('[MinerBlock] updateContentScripts failed, re-registering:', errorMessage(e));
		await chrome.scripting.unregisterContentScripts({ids: [MINERKILL_ID]});
		await chrome.scripting.registerContentScripts([registrable(desired)]);
	}
}

async function applyBadge(running, settings) {
	let show = running && settings['mbShowCount'] !== false;
	if(HAS_ACTION_COUNT) {
		await chrome.declarativeNetRequest.setExtensionActionOptions({displayActionCountAsBadgeText: show});
	} else if(!show) {
		// Manual badge (Firefox): clear the per-tab counts.
		let tabs = await chrome.tabs.query({});
		await Promise.all(tabs.map(function(t) {
			return chrome.action.setBadgeText({tabId: t.id, text: ''});
		}));
	}
	if(chrome.action.setBadgeBackgroundColor) {
		await chrome.action.setBadgeBackgroundColor({color: [200, 0, 0, 255]});
	}
}

function applyIcon(running) {
	return chrome.action.setIcon({path: running ? startIcon : pauseIcon});
}

// Brings the browser in line with the stored settings. Idempotent, so it
// is safe to call on install, on startup and on every settings change.
// Each step runs on its own: a failing step is logged and the next one
// still runs, so the extension never gets stuck half-applied.
async function applyStateNow() {
	let settings = await utils.getSettings();
	let running = settings['mbRunStatus'] !== false;

	let steps = [
		['rulesets', function() { return applyRulesets(running && settings['mbFilters'] !== false); }],
		['stray rules', removeStrayRules],
		['user filters', function() { return applyUserFilters(running, settings); }],
		['whitelist', function() { return applyWhitelist(running, settings); }],
		['minerkill', function() { return applyMinerKill(running, settings); }],
		['badge', function() { return applyBadge(running, settings); }],
		['icon', function() { return applyIcon(running); }]
	];
	try {
		for(let [name, step] of steps) {
			try {
				await step();
			} catch(e) {
				console.error('[MinerBlock] could not apply ' + name + ': ' + errorMessage(e), e);
			}
		}
	} finally {
		// The enabled rules may have changed: Firefox request matching
		// (loadMatchers) starts over.
		activeMatchers = null;
	}
	return settings;
}

// Serialise calls: overlapping updateDynamicRules / registerContentScripts
// calls would fight over the same rule and script IDs. A run that has been
// scheduled but not started is shared by every caller in the meantime: each
// run reads the settings fresh, so joining it applies the latest state.
var applyQueue = Promise.resolve(),
	pendingApply = null;
function applyState() {
	if(pendingApply) {
		return pendingApply;
	}
	let run = applyQueue.then(function() {
		pendingApply = null;
		return applyStateNow();
	});
	pendingApply = run;
	applyQueue = run.catch(function(e) {
		console.error('[MinerBlock] applyState failed', e);
	});
	return run;
}

async function hasHostAccess() {
	try {
		return await chrome.permissions.contains({origins: PAGE_MATCHES});
	} catch(e) {
		return true;
	}
}

// Adds or removes the host of `url` from the whitelist. Hosts the allow
// rules and exclude patterns cannot express (IPv6 literals, ...) are refused.
async function setWhiteListed(url, listed) {
	let domain = utils.getDomain(url);
	if(!mbDnr.isValidDomain(domain)) {
		return {ok: false, error: 'unsupported host'};
	}
	let settings = await utils.getSettings();
	let list = Array.isArray(settings['mbWhiteList']) ? settings['mbWhiteList'] : [];
	let index = list.indexOf(domain);

	if(listed && index < 0) {
		list.push(domain);
	} else if(!listed && index > -1) {
		list.splice(index, 1);
	} else {
		return {ok: true, changed: false};
	}
	await utils.setOption('mbWhiteList', list);
	return {ok: true, changed: true};
}

function tabKey(tabId) {
	return 'tab:' + tabId;
}

// Per-tab labels the browser can't report itself: inline kills everywhere,
// and in Firefox also the blocked requests (see onRequestError).
// Serialised, since concurrent read-modify-write calls would drop labels,
// and the clears go through the same queue so a queued label of the
// previous page cannot land on the next one.
var labelQueue = Promise.resolve();
function queueLabelJob(job, what) {
	let run = labelQueue.then(job);
	labelQueue = run.catch(function(e) {
		console.warn('[MinerBlock] could not ' + what, e);
	});
	return run;
}

function addTabLabel(tabId, label) {
	return queueLabelJob(async function() {
		let key = tabKey(tabId);
		let res = await chrome.storage.session.get(key);
		let labels = res[key] || [];
		if(labels.indexOf(label) > -1 || labels.length >= MAX_TAB_LABELS) {
			return;
		}
		labels.push(label);
		await chrome.storage.session.set({[key]: labels});

		let settings = await utils.getSettings();
		if(settings['mbRunStatus'] === false || settings['mbShowCount'] === false) {
			return;
		}
		if(HAS_ACTION_COUNT) {
			// Add the kill to the browser's own count for the tab (the
			// blocked requests, see applyBadge). The browser refuses this
			// while the count is not displayed, hence the check above.
			try {
				await chrome.declarativeNetRequest.setExtensionActionOptions({tabUpdate: {tabId: tabId, increment: 1}});
			} catch(e) {
				console.warn('[MinerBlock] could not count ' + label + ' on the badge: ' + errorMessage(e));
			}
		} else {
			await chrome.action.setBadgeText({tabId: tabId, text: String(labels.length)});
		}
	}, 'record ' + label);
}

function clearTabLabels(tabId) {
	return queueLabelJob(function() {
		return chrome.storage.session.remove(tabKey(tabId));
	}, 'clear labels of tab ' + tabId);
}

// Firefox has no built-in badge count (and no getMatchedRules), and its
// testMatchOutcome needs a hidden pref. Requests that declarativeNetRequest
// blocked fail with NS_ERROR_ABORT, so match those (rare) failed requests
// against our own enabled rules here.
var activeMatchers = null;

async function loadMatchers() {
	let matchers = [];
	let add = function(rule, label) {
		if(label && rule.action.type === 'block') {
			matchers.push({label: label, test: mbDnr.compileCondition(rule.condition)});
		}
	};

	let enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
	if(enabled.indexOf(mbDnr.STATIC_RULESET_ID) > -1) {
		let [rules, index] = await Promise.all(['rules/filters.json', 'rules/filters-index.json'].map(async function(path) {
			let res = await fetch(chrome.runtime.getURL(path));
			return res.json();
		}));
		rules.forEach(function(rule) {
			add(rule, mbDnr.ruleLabel(mbDnr.STATIC_RULESET_ID, rule.id, index, null));
		});
	}

	let filters = (await utils.getOption('mbUserFilters')) || [];
	(await chrome.declarativeNetRequest.getDynamicRules()).forEach(function(rule) {
		add(rule, mbDnr.ruleLabel(mbDnr.DYNAMIC_RULESET_ID, rule.id, null, filters));
	});
	return matchers;
}

// Cached until the next applyState. A failed load (e.g. fetch of the
// bundled rules) is not cached, so the next request tries again.
function getMatchers() {
	if(!activeMatchers) {
		let p = loadMatchers().catch(function(e) {
			if(activeMatchers === p) {
				activeMatchers = null;
			}
			throw e;
		});
		activeMatchers = p;
	}
	return activeMatchers;
}

async function onRequestError(details) {
	if(details.tabId < 0 || details.error !== 'NS_ERROR_ABORT') {
		return;
	}
	let matchers = await getMatchers();
	for(let m of matchers) {
		if(m.test(details.url, details.type)) {
			await addTabLabel(details.tabId, m.label);
			return;
		}
	}
}

async function handleMessage(message, sender) {
	switch(message && message.action) {
		case 'mbPause':
		case 'mbStart':
			await utils.setOption('mbRunStatus', message.action === 'mbStart');
			await applyState();
			return {ok: true};

		case 'addWlist':
		case 'removeWlist': {
			let res = await setWhiteListed(message.url, message.action === 'addWlist');
			if(res.ok && res.changed) {
				await applyState();
			}
			return res.ok ? {ok: true} : {ok: false, error: res.error};
		}

		case 'minerBlockedFromContent':
			// Any page can dispatch the DOM event behind this message, so
			// only the labels the miner killer itself reports are accepted,
			// and only from the top frame, where it runs.
			if(sender.tab && sender.frameId === 0 && utils.INLINE_LABELS.indexOf(message.minerUrl) > -1) {
				await addTabLabel(sender.tab.id, message.minerUrl);
				return {ok: true};
			}
			return {ok: false};
	}
	return undefined;
}

// --- Listeners: registered synchronously at top level. ---

// Settings written by older versions: fix them up once. User filters that
// no longer convert (1.x accepted any "scheme://host/path*") are moved to
// mbFilterErrors, where the options page shows them, so a later Save of the
// filter list is not refused because of them. One settings write at the end:
// every write triggers applyState, which must only ever see the fixed list.
async function migrateSettings() {
	let settings = await utils.getSettings();
	let changed = false;

	let list = utils.normalizeWhiteList(settings['mbWhiteList']);
	if(JSON.stringify(list) !== JSON.stringify(settings['mbWhiteList'])) {
		settings['mbWhiteList'] = list;
		changed = true;
	}

	let filters = Array.isArray(settings['mbUserFilters']) ? settings['mbUserFilters'] : [];
	let kept = [];
	for(let filter of filters) {
		try {
			mbDnr.filterToCondition(filter);
			kept.push(filter);
		} catch(e) {
			await recordFilterError(filter, filterReason(e), 'update');
		}
	}
	if(kept.length !== filters.length) {
		settings['mbUserFilters'] = kept;
		changed = true;
	}

	if(changed) {
		await utils.setSettings(settings);
	}
}

chrome.runtime.onInstalled.addListener(async function(details) {
	if(details.reason === 'update') {
		try {
			await migrateSettings();
		} catch(e) {
			console.error('[MinerBlock] settings migration failed', e);
		}
	}
	await applyState();
	if(details.reason === 'install' && !(await hasHostAccess())) {
		// Firefox MV3 lets the user withhold host permissions; without them
		// neither the miner killer nor host matching works.
		chrome.runtime.openOptionsPage();
	}
});

chrome.runtime.onStartup.addListener(function() {
	applyState();
});

chrome.storage.onChanged.addListener(function(changes, area) {
	if(area === 'local' && changes.mbSettings) {
		applyState();
	}
});

chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
	let pending = handleMessage(message, sender);
	pending.then(function(res) {
		sendResponse(res);
	}, function(e) {
		console.error('[MinerBlock]', e);
		sendResponse({ok: false, error: String(e)});
	});
	return true;
});

chrome.tabs.onUpdated.addListener(function(tabId, changeInfo) {
	// A new top-level document: forget the previous page's labels.
	if(changeInfo.status === 'loading') {
		clearTabLabels(tabId);
	}
});

chrome.tabs.onRemoved.addListener(function(tabId) {
	clearTabLabels(tabId);
});

if(!HAS_ACTION_COUNT && chrome.webRequest) {
	chrome.webRequest.onErrorOccurred.addListener(function(details) {
		onRequestError(details).catch(function(e) {
			console.warn('[MinerBlock] could not match failed request', e);
		});
	}, {urls: ['<all_urls>']});
}

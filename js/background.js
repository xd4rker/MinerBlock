'use strict';

// Chrome runs this file as a service worker; Firefox loads it as an event page
// after utils.js and dnr.js (manifest "background.scripts").
if (typeof importScripts === 'function' && typeof utils === 'undefined') {
	importScripts('/js/utils.js', '/js/dnr.js');
}

var pauseIcon = 'icons/icon_off.png',
	startIcon = 'icons/icon.png',
	MINERKILL_ID = 'minerkill',
	// Chrome reports blocked requests itself (getMatchedRules, badge count);
	// Firefox does not.
	HAS_MATCHED_RULES = typeof chrome.declarativeNetRequest.getMatchedRules === 'function',
	HAS_ACTION_COUNT = typeof chrome.declarativeNetRequest.setExtensionActionOptions === 'function',
	PAGE_MATCHES = ['http://*/*', 'https://*/*'];

// Nothing in here is a source of truth: the worker can be stopped at any time.
// Settings live in storage.local, per-tab inline kills in storage.session.

function escapeRegex(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function whitelistDomains(settings) {
	return (settings['mbWhiteList'] || [])
		.map(function(d) { return String(d).toLowerCase(); })
		.filter(mbDnr.isValidDomain);
}

function buildDynamicRules(settings) {
	let rules = [];

	(settings['mbUserFilters'] || []).forEach(function(filter, i) {
		let id = mbDnr.USER_RULE_MIN + i;
		if(id > mbDnr.USER_RULE_MAX) {
			return;
		}
		try {
			rules.push(mbDnr.filterToRule(filter, id, 1));
		} catch(e) {
			console.warn('[MinerBlock] skipping user filter', filter, e.message);
		}
	});

	// A whitelisted top-level page gets nothing blocked, like the MV2
	// whitelisted-tab behaviour. Exact host, same as the old domain check.
	whitelistDomains(settings).forEach(function(domain, i) {
		let id = mbDnr.WHITELIST_RULE_MIN + i;
		if(id > mbDnr.WHITELIST_RULE_MAX) {
			return;
		}
		rules.push({
			id: id,
			priority: 2,
			action: {type: 'allowAllRequests'},
			condition: {
				regexFilter: '^https?://' + escapeRegex(domain) + '(:[0-9]+)?/',
				resourceTypes: ['main_frame']
			}
		});
	});

	return rules;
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

async function applyDynamicRules(rules) {
	let existing = await chrome.declarativeNetRequest.getDynamicRules();
	await chrome.declarativeNetRequest.updateDynamicRules({
		removeRuleIds: existing.map(function(r) { return r.id; }),
		addRules: rules
	});
}

async function applyMinerKill(running, settings) {
	let registered = await chrome.scripting.getRegisteredContentScripts({ids: [MINERKILL_ID]});
	if(registered.length) {
		await chrome.scripting.unregisterContentScripts({ids: [MINERKILL_ID]});
	}
	if(!running) {
		return;
	}

	let script = {
		id: MINERKILL_ID,
		js: ['js/minerkill.js'],
		matches: PAGE_MATCHES,
		runAt: 'document_idle',
		world: 'MAIN',
		allFrames: false
	};
	let exclude = whitelistDomains(settings).map(function(d) { return '*://' + d + '/*'; });
	if(exclude.length) {
		script.excludeMatches = exclude;
	}
	await chrome.scripting.registerContentScripts([script]);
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

// Brings the browser in line with the stored settings. Idempotent, so it
// is safe to call on install, on startup and on every settings change.
async function applyStateNow() {
	let settings = await utils.getSettings();
	let running = settings['mbRunStatus'] !== false;

	await applyRulesets(running && settings['mbFilters'] !== false);
	await applyDynamicRules(running ? buildDynamicRules(settings) : []);
	await applyMinerKill(running, settings);
	await applyBadge(running, settings);
	await chrome.action.setIcon({path: running ? startIcon : pauseIcon});
	activeMatchers = null;
	return settings;
}

// Serialise calls: overlapping updateDynamicRules / registerContentScripts
// calls would fight over the same rule and script IDs.
var applyQueue = Promise.resolve();
function applyState() {
	let run = applyQueue.then(applyStateNow);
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

async function setWhiteListed(url, listed) {
	let domain = utils.getDomain(url).toLowerCase();
	let settings = await utils.getSettings();
	let list = Array.isArray(settings['mbWhiteList']) ? settings['mbWhiteList'] : [];
	let index = list.indexOf(domain);

	if(listed && index < 0) {
		list.push(domain);
	} else if(!listed && index > -1) {
		list.splice(index, 1);
	} else {
		return;
	}
	await utils.setOption('mbWhiteList', list);
}

function tabKey(tabId) {
	return 'tab:' + tabId;
}

// Per-tab labels the browser can't report itself: inline kills everywhere,
// and in Firefox also the blocked requests (see onRequestError).
// Serialised, since concurrent read-modify-write calls would drop labels.
var labelQueue = Promise.resolve();
function addTabLabel(tabId, label) {
	let run = labelQueue.then(async function() {
		let key = tabKey(tabId);
		let res = await chrome.storage.session.get(key);
		let labels = res[key] || [];
		if(labels.indexOf(label) > -1) {
			return;
		}
		labels.push(label);
		await chrome.storage.session.set({[key]: labels});

		if(!HAS_ACTION_COUNT && (await utils.getOption('mbShowCount')) !== false) {
			await chrome.action.setBadgeText({tabId: tabId, text: String(labels.length)});
		}
	});
	labelQueue = run.catch(function(e) {
		console.warn('[MinerBlock] could not record', label, e);
	});
	return run;
}

// Firefox has no getMatchedRules / built-in badge count, and its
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
		let [rules, labels] = await Promise.all(['rules/filters.json', 'rules/filters-index.json'].map(async function(path) {
			let res = await fetch(chrome.runtime.getURL(path));
			return res.json();
		}));
		rules.forEach(function(rule) { add(rule, labels[rule.id]); });
	}

	let filters = (await utils.getOption('mbUserFilters')) || [];
	(await chrome.declarativeNetRequest.getDynamicRules()).forEach(function(rule) {
		if(rule.id >= mbDnr.USER_RULE_MIN && rule.id <= mbDnr.USER_RULE_MAX) {
			let filter = filters[rule.id - mbDnr.USER_RULE_MIN];
			add(rule, filter && mbDnr.filterLabel(filter));
		}
	});
	return matchers;
}

async function onRequestError(details) {
	if(details.tabId < 0 || details.error !== 'NS_ERROR_ABORT') {
		return;
	}
	activeMatchers = activeMatchers || loadMatchers();
	let matchers = await activeMatchers;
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
		case 'removeWlist':
			await setWhiteListed(message.url, message.action === 'addWlist');
			await applyState();
			return {ok: true};

		case 'minerBlockedFromContent':
			if(sender.tab && typeof message.minerUrl === 'string') {
				await addTabLabel(sender.tab.id, message.minerUrl.slice(0, 100));
			}
			return {ok: true};
	}
	return undefined;
}

// --- Listeners: registered synchronously at top level. ---

// Settings written by older versions: fix them up once.
async function migrateSettings() {
	let settings = await utils.getSettings();
	let list = utils.normalizeWhiteList(settings['mbWhiteList']);
	if(JSON.stringify(list) !== JSON.stringify(settings['mbWhiteList'])) {
		await utils.setOption('mbWhiteList', list);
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
		chrome.storage.session.remove(tabKey(tabId));
	}
});

chrome.tabs.onRemoved.addListener(function(tabId) {
	chrome.storage.session.remove(tabKey(tabId));
});

if(!HAS_MATCHED_RULES && chrome.webRequest) {
	chrome.webRequest.onErrorOccurred.addListener(function(details) {
		onRequestError(details).catch(function(e) {
			console.warn('[MinerBlock] could not match failed request', e);
		});
	}, {urls: ['<all_urls>']});
}

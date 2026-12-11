/* global chrome, importScripts, HubPWAOrientationCore */
importScripts('src/orientationCore.js');

(function () {
  'use strict';

  var DEFAULT_HUB_ORIGINS = ['http://127.0.0.1:3030', 'http://127.0.0.1:3000'];
  var STORAGE_CONFIG_KEY = 'hubpwa_extension_config_v1';
  var STORAGE_SESSION_KEY = 'hubpwa_active_work_session_v1';
  var STORAGE_HUB_ORIGIN_KEY = 'hubpwa_hub_origin_v1';

  var orientationMachine = new HubPWAOrientationCore.OrientationTabStateMachine();
  var cachedHubOrigin = null;
  var activeSessionBinding = null; // { sessionId, windowId, tabId, profileDirectory, sessionSnapshot, pendingNav: { pwaId, index, url, navToken, requestedAt } | null }
  var iconDataUrlCache = new Map();
  var hubSseAbortController = null;
  var hubSseSessionId = null;

  function createNavToken() {
    return 'nav_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  }

  function normalizeOrigin(origin) {
    if (!origin || typeof origin !== 'string') return '';
    return origin.trim().replace(/\/+$/g, '');
  }

  function storageGet(keys) {
    return new Promise(function (resolve) {
      chrome.storage.local.get(keys, function (res) {
        resolve(res || {});
      });
    });
  }

  function storageSet(obj) {
    return new Promise(function (resolve) {
      chrome.storage.local.set(obj, function () {
        resolve();
      });
    });
  }

  function fetchWithTimeout(url, opts, timeoutMs) {
    var ms = timeoutMs || 4000;
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return fetch(url, Object.assign({}, opts || {}, { signal: AbortSignal.timeout(ms) }));
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () {
      ctrl.abort();
    }, ms);
    return fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal })).finally(function () {
      clearTimeout(timer);
    });
  }

  async function resolveHubOrigin() {
    if (cachedHubOrigin) {
      try {
        var quick = await fetchWithTimeout(cachedHubOrigin + '/api/extension/status', { cache: 'no-store' }, 350);
        if (quick.ok) return cachedHubOrigin;
      } catch (_e) {
        cachedHubOrigin = null;
      }
    }

    var saved = await storageGet([STORAGE_HUB_ORIGIN_KEY]);
    var candidates = [];
    if (saved[STORAGE_HUB_ORIGIN_KEY]) {
      candidates.push(normalizeOrigin(saved[STORAGE_HUB_ORIGIN_KEY]));
    }
    for (var i = 0; i < DEFAULT_HUB_ORIGINS.length; i++) {
      if (candidates.indexOf(DEFAULT_HUB_ORIGINS[i]) === -1) {
        candidates.push(DEFAULT_HUB_ORIGINS[i]);
      }
    }

    for (var j = 0; j < candidates.length; j++) {
      var origin = candidates[j];
      try {
        var res = await fetchWithTimeout(origin + '/api/extension/status', { cache: 'no-store' }, 350);
        if (res.ok) {
          cachedHubOrigin = origin;
          await storageSet({ [STORAGE_HUB_ORIGIN_KEY]: origin });
          return origin;
        }
      } catch (_err) {}
    }
    return saved[STORAGE_HUB_ORIGIN_KEY] ? normalizeOrigin(saved[STORAGE_HUB_ORIGIN_KEY]) : DEFAULT_HUB_ORIGINS[0];
  }

  async function hubFetch(path, options) {
    var origin = await resolveHubOrigin();
    var opts = Object.assign(
      {
        headers: { 'Content-Type': 'application/json' },
      },
      options || {}
    );
    var res = await fetchWithTimeout(origin + path, opts, 4500);
    var text = await res.text();
    var data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_e) {
      data = { raw: text };
    }
    if (!res.ok) {
      var err = new Error((data && data.error) || 'Hub API HTTP ' + res.status);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function resolveIconDataUrl(rawIconUrl) {
    if (!rawIconUrl || typeof rawIconUrl !== 'string') return '';
    if (rawIconUrl.indexOf('data:') === 0) return rawIconUrl;
    var origin = await resolveHubOrigin();
    var targetUrl = rawIconUrl.indexOf('/') === 0 ? origin + rawIconUrl : rawIconUrl;
    if (iconDataUrlCache.has(targetUrl)) {
      return iconDataUrlCache.get(targetUrl) || '';
    }
    try {
      var res = await fetchWithTimeout(targetUrl, { cache: 'force-cache' }, 1500);
      if (!res.ok) return '';
      var blob = await res.blob();
      var dataUrl = await new Promise(function (resolve) {
        var reader = new FileReader();
        reader.onloadend = function () {
          resolve(typeof reader.result === 'string' ? reader.result : '');
        };
        reader.onerror = function () {
          resolve('');
        };
        reader.readAsDataURL(blob);
      });
      if (dataUrl) {
        if (iconDataUrlCache.size > 200) iconDataUrlCache.clear();
        iconDataUrlCache.set(targetUrl, dataUrl);
      }
      return dataUrl;
    } catch (_err) {
      return '';
    }
  }

  async function migrateLegacyStorageIfNeeded() {
    var rawAll = await storageGet(null);
    if (rawAll[STORAGE_CONFIG_KEY]) {
      var existing = rawAll[STORAGE_CONFIG_KEY];
      if (existing.orientation) {
        orientationMachine.updateConfig(existing.orientation);
      }
      return existing;
    }

    // Migrate legacy keys from earlier extension versions if present
    var legacyRules = [];
    if (Array.isArray(rawAll.manualRules)) legacyRules = legacyRules.concat(rawAll.manualRules);
    if (Array.isArray(rawAll.antipopupRules)) legacyRules = legacyRules.concat(rawAll.antipopupRules);
    if (Array.isArray(rawAll.domainRules)) legacyRules = legacyRules.concat(rawAll.domainRules);

    var migrated = {
      version: 1,
      orientation: {
        defaultMode: rawAll.orientationMode || 'normal',
        touchEmulation: typeof rawAll.touchEmulation === 'boolean' ? rawAll.touchEmulation : true,
        resizeWindow: typeof rawAll.resizeWindow === 'boolean' ? rawAll.resizeWindow : true,
        autoDetectPG: typeof rawAll.autoDetectPG === 'boolean' ? rawAll.autoDetectPG : true,
        portraitSize: rawAll.portraitSize || { width: 539, height: 993 },
        landscapeSize: rawAll.landscapeSize || { width: 1180, height: 760 },
      },
      antipopup: {
        enabled: typeof rawAll.antipopupEnabled === 'boolean' ? rawAll.antipopupEnabled : true,
        paused: Boolean(rawAll.antipopupPaused),
        pausedDomains: Array.isArray(rawAll.pausedDomains) ? rawAll.pausedDomains : [],
        blockFrameworks: { vant: true, vue: true, ionic: true, genericOverlays: true },
        preserveLegitimateModals: true,
        preserveGameIframes: true,
        showBlockedThumbnail: true,
        thumbnailDurationMs: 4500,
        domainRules: legacyRules,
      },
      floatingMenuPosition: rawAll.floatingMenuPosition || { x: 24, y: 84 },
      panelVisible: Boolean(rawAll.panelVisible),
      updatedAt: new Date().toISOString(),
    };

    await storageSet({ [STORAGE_CONFIG_KEY]: migrated });
    orientationMachine.updateConfig(migrated.orientation);
    return migrated;
  }

  async function syncExtensionConfigWithHub() {
    var localCfg = await migrateLegacyStorageIfNeeded();
    try {
      var remote = await hubFetch('/api/extension/config');
      if (remote && remote.config) {
        // Merge legacy local domain rules into Hub config without discarding either side
        var localRules = (localCfg.antipopup && localCfg.antipopup.domainRules) || [];
        var remoteRules = (remote.config.antipopup && remote.config.antipopup.domainRules) || [];
        var mergedRules = remoteRules.slice();
        var seen = new Set(
          mergedRules.map(function (r) {
            return r.domain + '::' + r.selector;
          })
        );
        for (var i = 0; i < localRules.length; i++) {
          var lr = localRules[i];
          if (!lr || !lr.domain || !lr.selector) continue;
          var key = lr.domain + '::' + lr.selector;
          if (!seen.has(key)) {
            seen.add(key);
            mergedRules.push(lr);
          }
        }

        var nextCfg = Object.assign({}, remote.config, {
          antipopup: Object.assign({}, remote.config.antipopup, {
            domainRules: mergedRules,
          }),
        });
        await storageSet({ [STORAGE_CONFIG_KEY]: nextCfg });
        orientationMachine.updateConfig(nextCfg.orientation);

        if (mergedRules.length !== remoteRules.length) {
          await hubFetch('/api/extension/config', {
            method: 'PUT',
            body: JSON.stringify({ config: nextCfg }),
          }).catch(function () {});
        }
        return nextCfg;
      }
    } catch (_err) {
      // Offline from Hub: keep local config
    }
    return localCfg;
  }

  async function applyTouchEmulationToMainWorld(tabId, enabled) {
    if (!tabId || tabId < 0) return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId, allFrames: false },
        world: 'MAIN',
        args: [Boolean(enabled)],
        func: function (shouldEmulate) {
          try {
            window.__HUBPWA_TOUCH_EMULATION__ = shouldEmulate;
            if (!window.__HUBPWA_ORIG_TOUCH_DESC__) {
              window.__HUBPWA_ORIG_TOUCH_DESC__ =
                Object.getOwnPropertyDescriptor(Navigator.prototype, 'maxTouchPoints') || null;
            }
            Object.defineProperty(navigator, 'maxTouchPoints', {
              configurable: true,
              get: function () {
                return shouldEmulate ? 5 : 0;
              },
            });
            if (shouldEmulate && !('ontouchstart' in window)) {
              window.ontouchstart = null;
            }
          } catch (_err) {}
        },
      });
    } catch (_e) {
      // Restricted pages (chrome://) cannot be scripted
    }
  }

  async function applyTabOrientationEffects(tabId, evalResult) {
    if (!tabId || !evalResult) return;
    var state = evalResult.state;
    await applyTouchEmulationToMainWorld(tabId, state.touchEmulation && state.effectiveMode !== 'normal');

    if (evalResult.targetBounds) {
      try {
        var tab = await chrome.tabs.get(tabId);
        if (tab && tab.windowId) {
          await chrome.windows.update(tab.windowId, {
            width: evalResult.targetBounds.width,
            height: evalResult.targetBounds.height,
            state: 'normal',
          });
        }
      } catch (_err) {}
    }

    try {
      chrome.tabs.sendMessage(tabId, {
        type: 'HUBPWA_ORIENTATION_UPDATED',
        tabState: state,
      });
    } catch (_err) {}
  }

  async function loadSavedBinding() {
    if (activeSessionBinding) return activeSessionBinding;
    var saved = await storageGet([STORAGE_SESSION_KEY]);
    if (saved[STORAGE_SESSION_KEY]) {
      activeSessionBinding = saved[STORAGE_SESSION_KEY];
    }
    return activeSessionBinding;
  }

  async function saveBinding(binding) {
    activeSessionBinding = binding;
    await storageSet({ [STORAGE_SESSION_KEY]: binding });
  }

  function stopHubSseStream() {
    if (hubSseAbortController) {
      try {
        hubSseAbortController.abort();
      } catch (_e) {}
      hubSseAbortController = null;
    }
    hubSseSessionId = null;
  }

  async function pushAsyncSessionMetadata(tabId, sessionId) {
    if (!sessionId) return;
    try {
      var wsData = await hubFetch(
        '/api/work-sessions/' + encodeURIComponent(sessionId) + '?includeMeta=1'
      );
      if (!wsData || !wsData.session) return;

      var session = wsData.session;
      if (session.status !== 'active') {
        if (activeSessionBinding && activeSessionBinding.sessionId === sessionId) {
          activeSessionBinding = null;
          stopHubSseStream();
          await storageSet({ [STORAGE_SESSION_KEY]: null });
        }
        if (tabId) {
          chrome.tabs.sendMessage(
            tabId,
            { type: 'HUBPWA_SESSION_ENDED', sessionId: sessionId },
            function () {
              void chrome.runtime.lastError;
            }
          );
        }
        return;
      }

      if (activeSessionBinding && activeSessionBinding.sessionId === sessionId) {
        activeSessionBinding.sessionSnapshot = session;
        saveBinding(activeSessionBinding).catch(function () {});
      }

      var curIcon = '';
      if (
        Array.isArray(session.items) &&
        session.currentIndex >= 0 &&
        session.currentIndex < session.items.length
      ) {
        var curEntry = session.items[session.currentIndex];
        var metaItem =
          wsData.itemsMeta && curEntry && wsData.itemsMeta[curEntry.pwaId];
        var rawIcon = (metaItem && metaItem.icon) || (curEntry && curEntry.icon) || '';
        if (rawIcon) {
          curIcon = await resolveIconDataUrl(rawIcon);
        }
      }

      if (tabId) {
        chrome.tabs.sendMessage(
          tabId,
          {
            type: 'HUBPWA_METADATA_READY',
            session: session,
            itemsMeta: wsData.itemsMeta || {},
            folders: Array.isArray(wsData.folders) ? wsData.folders : [],
            groups: Array.isArray(wsData.groups) ? wsData.groups : [],
            profiles: Array.isArray(wsData.chromeProfiles) ? wsData.chromeProfiles : [],
            iconDataUrl: curIcon,
          },
          function () {
            void chrome.runtime.lastError;
          }
        );
      }
    } catch (_err) {}
  }

  function ensureHubSseStream(sessionId) {
    if (!sessionId) return;
    if (hubSseAbortController && hubSseSessionId === sessionId) return;
    stopHubSseStream();

    hubSseSessionId = sessionId;
    var ctrl = new AbortController();
    hubSseAbortController = ctrl;

    (async function () {
      try {
        var origin = await resolveHubOrigin();
        var res = await fetch(origin + '/api/events', {
          signal: ctrl.signal,
          headers: { Accept: 'text/event-stream' },
        });
        if (!res.ok || !res.body) return;
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        while (!ctrl.signal.aborted) {
          var chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          var parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (var i = 0; i < parts.length; i++) {
            var block = parts[i];
            if (!block || block.indexOf('event:') === -1) continue;
            var lines = block.split('\n');
            var evName = '';
            for (var l = 0; l < lines.length; l++) {
              if (lines[l].indexOf('event:') === 0) {
                evName = lines[l].slice(6).trim();
              }
            }
            if (
              evName === 'work_session_updated' ||
              evName === 'pwa_updated' ||
              evName === 'folders_updated' ||
              evName === 'state_updated' ||
              evName === 'extension_config_updated'
            ) {
              var binding = activeSessionBinding;
              if (binding && binding.tabId && binding.sessionId === sessionId) {
                chrome.tabs.sendMessage(
                  binding.tabId,
                  { type: 'HUBPWA_HUB_SYNC_EVENT', event: evName, sessionId: sessionId },
                  function () {
                    void chrome.runtime.lastError;
                  }
                );
              }
            }
          }
        }
      } catch (_err) {
      } finally {
        if (hubSseAbortController === ctrl) {
          hubSseAbortController = null;
          hubSseSessionId = null;
        }
      }
    })();
  }

  async function navigateSessionInBoundTab(sessionId, action, index) {
    var origin = await resolveHubOrigin();
    var binding = await loadSavedBinding();
    var res = await hubFetch('/api/work-sessions/' + encodeURIComponent(sessionId) + '/navigate', {
      method: 'POST',
      body: JSON.stringify({ action: action, index: index }),
    });

    var session = res && res.session;
    var targetItem = res && res.targetItem;
    if (!session) return res;

    var targetUrl =
      action === 'list'
        ? origin + '/?workSession=' + encodeURIComponent(session.id)
        : targetItem && targetItem.url;

    if (!targetUrl) return res;

    var nextBinding = Object.assign({}, binding || {}, {
      sessionId: session.id,
      profileDirectory: session.profileDirectory,
      sessionSnapshot: session,
      pendingNav:
        action === 'list'
          ? null
          : {
              pwaId: targetItem.pwaId,
              index: session.currentIndex,
              url: targetItem.url,
              navToken: createNavToken(),
              requestedAt: Date.now(),
            },
    });

    var tabId = nextBinding.tabId;
    var windowId = nextBinding.windowId;

    if (tabId) {
      try {
        await saveBinding(nextBinding);
        await chrome.tabs.update(tabId, { url: targetUrl, active: true });
        if (windowId) {
          chrome.windows.update(windowId, { focused: true }).catch(function () {});
        }
        return res;
      } catch (_err) {
        tabId = null;
      }
    }

    // Fallback: open or reuse window if tabId was not yet bound
    var createdWin = await chrome.windows.create({
      url: targetUrl,
      focused: true,
      width: 1120,
      height: 840,
    });
    if (createdWin && createdWin.tabs && createdWin.tabs[0]) {
      nextBinding.windowId = createdWin.id;
      nextBinding.tabId = createdWin.tabs[0].id;
    }
    await saveBinding(nextBinding);
    return res;
  }

  async function navigateTabDirectlyToUrl(msg, sender) {
    var binding = await loadSavedBinding();
    var tabId = (sender && sender.tab && sender.tab.id) || (binding && binding.tabId) || null;
    var windowId = (sender && sender.tab && sender.tab.windowId) || (binding && binding.windowId) || null;
    var isList = msg.action === 'list';

    var nextBinding = Object.assign({}, binding || {}, {
      sessionId: msg.sessionId || (binding && binding.sessionId) || null,
      windowId: windowId,
      tabId: tabId,
      profileDirectory: msg.profileDirectory || (binding && binding.profileDirectory) || 'Default',
      sessionSnapshot: msg.session || (binding && binding.sessionSnapshot) || null,
      pendingNav:
        isList || !msg.pwaId
          ? null
          : {
              pwaId: msg.pwaId,
              index: typeof msg.index === 'number' ? msg.index : 0,
              url: msg.url,
              navToken: createNavToken(),
              requestedAt: Date.now(),
            },
    });

    if (tabId) {
      try {
        await saveBinding(nextBinding);
        await chrome.tabs.update(tabId, { url: msg.url, active: true });
        if (windowId) {
          chrome.windows.update(windowId, { focused: true }).catch(function () {});
        }
        return { ok: true, handled: true, tabId: tabId, windowId: windowId };
      } catch (_err) {
        tabId = null;
      }
    }

    var createdWin = await chrome.windows.create({
      url: msg.url,
      focused: true,
      width: 1120,
      height: 840,
    });
    if (createdWin && createdWin.tabs && createdWin.tabs[0]) {
      nextBinding.windowId = createdWin.id;
      nextBinding.tabId = createdWin.tabs[0].id;
    }
    await saveBinding(nextBinding);
    return {
      ok: true,
      handled: true,
      tabId: nextBinding.tabId,
      windowId: nextBinding.windowId,
    };
  }

  async function endBoundSession(sessionId) {
    var res = await hubFetch('/api/work-sessions/' + encodeURIComponent(sessionId) + '/end', {
      method: 'POST',
      body: JSON.stringify({ keepPageOpen: true }),
    });
    activeSessionBinding = null;
    stopHubSseStream();
    await storageSet({ [STORAGE_SESSION_KEY]: null });
    // Notify active tabs so floating menu updates cleanly
    chrome.tabs.query({}, function (tabs) {
      tabs.forEach(function (t) {
        if (t.id) {
          chrome.tabs.sendMessage(t.id, { type: 'HUBPWA_SESSION_ENDED', sessionId: sessionId }, function () {
            void chrome.runtime.lastError;
          });
        }
      });
    });
    return res;
  }

  // Track effective navigations & redirects on the bound work-session tab without double-counting failures
  chrome.webNavigation.onCommitted.addListener(function (details) {
    if (details.frameId !== 0) return;
    if (!activeSessionBinding || activeSessionBinding.tabId !== details.tabId) return;
    if (details.url && details.url.indexOf('chrome-error://') === 0) {
      var pending = activeSessionBinding.pendingNav;
      if (pending) {
        activeSessionBinding.pendingNav = null;
        saveBinding(activeSessionBinding);
        hubFetch('/api/work-sessions/' + encodeURIComponent(activeSessionBinding.sessionId) + '/record-navigation', {
          method: 'POST',
          body: JSON.stringify({
            pwaId: pending.pwaId,
            index: pending.index,
            navToken: pending.navToken,
            ok: false,
            finalUrl: details.url,
            errorMessage: 'Página de erro do navegador',
          }),
        }).catch(function () {});
      }
    }
  });

  chrome.webNavigation.onCompleted.addListener(function (details) {
    if (details.frameId !== 0) return;
    if (!activeSessionBinding || activeSessionBinding.tabId !== details.tabId) return;
    var pending = activeSessionBinding.pendingNav;
    if (!pending) return;

    // Ignore the Hub work-session listing URL itself
    if (details.url && details.url.indexOf('workSession=') !== -1) return;
    if (details.url && details.url.indexOf('chrome-error://') === 0) return;

    activeSessionBinding.pendingNav = null;
    saveBinding(activeSessionBinding);

    hubFetch('/api/work-sessions/' + encodeURIComponent(activeSessionBinding.sessionId) + '/record-navigation', {
      method: 'POST',
      body: JSON.stringify({
        pwaId: pending.pwaId,
        index: pending.index,
        navToken: pending.navToken,
        ok: true,
        finalUrl: details.url,
      }),
    })
      .then(function (recRes) {
        if (recRes && recRes.session && activeSessionBinding) {
          activeSessionBinding.sessionSnapshot = recRes.session;
          saveBinding(activeSessionBinding).catch(function () {});
        }
        chrome.tabs.sendMessage(
          details.tabId,
          {
            type: 'HUBPWA_SESSION_UPDATED',
            session: recRes && recRes.session ? recRes.session : null,
            updatedPwa: recRes && recRes.item ? recRes.item : null,
          },
          function () {
            void chrome.runtime.lastError;
          }
        );
      })
      .catch(function () {});
  });

  chrome.webNavigation.onErrorOccurred.addListener(function (details) {
    if (details.frameId !== 0) return;
    if (!activeSessionBinding || activeSessionBinding.tabId !== details.tabId) return;
    // Ignore benign ERR_ABORTED triggered when navigating swiftly to the next URL
    if (details.error === 'net::ERR_ABORTED') return;
    var pending = activeSessionBinding.pendingNav;
    if (!pending) return;

    activeSessionBinding.pendingNav = null;
    saveBinding(activeSessionBinding);

    hubFetch('/api/work-sessions/' + encodeURIComponent(activeSessionBinding.sessionId) + '/record-navigation', {
      method: 'POST',
      body: JSON.stringify({
        pwaId: pending.pwaId,
        index: pending.index,
        navToken: pending.navToken,
        ok: false,
        finalUrl: details.url,
        errorMessage: details.error || 'Falha ao carregar URL',
      }),
    }).catch(function () {});
  });

  chrome.tabs.onRemoved.addListener(function (tabId) {
    orientationMachine.removeTab(tabId);
    if (activeSessionBinding && activeSessionBinding.tabId === tabId) {
      activeSessionBinding = null;
      stopHubSseStream();
      storageSet({ [STORAGE_SESSION_KEY]: null });
    }
  });

  chrome.commands.onCommand.addListener(async function (command) {
    var binding = await loadSavedBinding();
    if (command === 'hubpwa-next-url' && binding && binding.sessionId) {
      await navigateSessionInBoundTab(binding.sessionId, 'next');
      return;
    }
    if (command === 'hubpwa-prev-url' && binding && binding.sessionId) {
      await navigateSessionInBoundTab(binding.sessionId, 'prev');
      return;
    }
    if (command === 'hubpwa-toggle-panel') {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        var activeTab = tabs && tabs[0];
        if (activeTab && activeTab.id) {
          chrome.tabs.sendMessage(activeTab.id, { type: 'HUBPWA_TOGGLE_PANEL' }, function () {
            void chrome.runtime.lastError;
          });
        }
      });
    }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return false;
    var tabId = sender && sender.tab && sender.tab.id;

    (async function () {
      try {
        if (msg.type === 'HUBPWA_PING') {
          sendResponse({
            ok: true,
            version: '1.0.0',
            tabId: tabId || null,
            windowId: sender && sender.tab ? sender.tab.windowId : null,
          });
          return;
        }

        if (msg.type === 'HUBPWA_REGISTER_ORIGIN' && msg.origin) {
          var clean = normalizeOrigin(msg.origin);
          if (clean) {
            cachedHubOrigin = clean;
            await storageSet({ [STORAGE_HUB_ORIGIN_KEY]: clean });
          }
          sendResponse({ ok: true, origin: cachedHubOrigin });
          return;
        }

        if (msg.type === 'HUBPWA_BIND_WORK_TAB') {
          var sessionId = msg.sessionId;
          var prevBinding = await loadSavedBinding();
          var nextBinding = Object.assign({}, prevBinding || {}, {
            sessionId: sessionId,
            windowId: sender && sender.tab ? sender.tab.windowId : (prevBinding && prevBinding.windowId) || null,
            tabId: tabId || (prevBinding && prevBinding.tabId) || null,
            profileDirectory: msg.profileDirectory || (prevBinding && prevBinding.profileDirectory) || 'Default',
            sessionSnapshot: msg.session || (prevBinding && prevBinding.sessionSnapshot) || null,
            pendingNav: null,
          });
          await saveBinding(nextBinding);
          if (sessionId) {
            ensureHubSseStream(sessionId);
            hubFetch('/api/work-sessions/' + encodeURIComponent(sessionId) + '/bind-window', {
              method: 'POST',
              body: JSON.stringify({
                windowId: nextBinding.windowId,
                tabId: nextBinding.tabId,
              }),
            }).catch(function () {});
          }
          sendResponse({ ok: true, binding: nextBinding });
          return;
        }

        if (msg.type === 'HUBPWA_NAVIGATE_TAB_TO_URL' && msg.url) {
          var directRes = await navigateTabDirectlyToUrl(msg, sender);
          sendResponse(directRes);
          return;
        }

        if (msg.type === 'HUBPWA_SET_PENDING_NAV') {
          var existing = await loadSavedBinding();
          if (existing && msg.sessionId === existing.sessionId) {
            existing.pendingNav = {
              pwaId: msg.pwaId,
              index: msg.index,
              url: msg.url,
              navToken: msg.navToken || createNavToken(),
              requestedAt: Date.now(),
            };
            await saveBinding(existing);
          }
          sendResponse({ ok: true });
          return;
        }

        if (msg.type === 'HUBPWA_GET_BOOTSTRAP') {
          var config = await migrateLegacyStorageIfNeeded();
          var binding = await loadSavedBinding();
          var senderWinId = sender && sender.tab ? sender.tab.windowId : null;
          var matchesBindingTab =
            binding &&
            binding.sessionId &&
            (!tabId ||
              !binding.tabId ||
              binding.tabId === tabId ||
              (senderWinId && binding.windowId && binding.windowId === senderWinId));
          var session =
            matchesBindingTab && binding.sessionSnapshot && binding.sessionSnapshot.status === 'active'
              ? binding.sessionSnapshot
              : null;

          var tabEval = tabId
            ? orientationMachine.evaluateNavigation(tabId, {
                url: msg.url || (sender.tab && sender.tab.url) || '',
                title: msg.title || '',
                iframeUrls: msg.iframeUrls || [],
              })
            : { state: orientationMachine.getTabState('default'), changed: false, targetBounds: null };

          if (tabId && tabEval.changed) {
            applyTabOrientationEffects(tabId, tabEval).catch(function () {});
          }

          if (matchesBindingTab && binding.sessionId) {
            pushAsyncSessionMetadata(tabId, binding.sessionId).catch(function () {});
            ensureHubSseStream(binding.sessionId);
          }
          syncExtensionConfigWithHub().catch(function () {});

          sendResponse({
            ok: true,
            hubOrigin: cachedHubOrigin || DEFAULT_HUB_ORIGINS[0],
            config: config,
            binding: binding,
            session: session,
            hubState: null,
            profiles: [],
            iconDataUrl: '',
            tabOrientation: tabEval.state,
          });
          return;
        }

        if (msg.type === 'HUBPWA_FETCH_ICON' && msg.iconUrl) {
          var fetchedIcon = await resolveIconDataUrl(msg.iconUrl);
          sendResponse({ ok: true, iconDataUrl: fetchedIcon });
          return;
        }

        if (msg.type === 'HUBPWA_NAVIGATE_SESSION') {
          var navRes = await navigateSessionInBoundTab(msg.sessionId, msg.action, msg.index);
          sendResponse({ ok: true, data: navRes });
          return;
        }

        if (msg.type === 'HUBPWA_END_SESSION') {
          var endRes = await endBoundSession(msg.sessionId);
          sendResponse({ ok: true, data: endRes });
          return;
        }

        if (msg.type === 'HUBPWA_SET_TAB_ORIENTATION' && tabId) {
          var updatedState = orientationMachine.setTabMode(tabId, msg.mode, msg.touchEmulation);
          var bounds = orientationMachine.config.resizeWindow
            ? HubPWAOrientationCore.computeWindowBoundsForMode(updatedState.effectiveMode, orientationMachine.config)
            : null;
          await applyTabOrientationEffects(tabId, { state: updatedState, targetBounds: bounds });
          sendResponse({ ok: true, tabOrientation: updatedState });
          return;
        }

        if (msg.type === 'HUBPWA_SET_TAB_TOUCH' && tabId) {
          var tState = orientationMachine.setTabTouchEmulation(tabId, msg.enabled);
          await applyTouchEmulationToMainWorld(tabId, tState.touchEmulation && tState.effectiveMode !== 'normal');
          sendResponse({ ok: true, tabOrientation: tState });
          return;
        }

        if (msg.type === 'HUBPWA_PG_SCAN' && tabId) {
          var scanEval = orientationMachine.evaluateNavigation(tabId, {
            url: msg.url,
            title: msg.title,
            iframeUrls: msg.iframeUrls || [],
          });
          if (scanEval.changed) {
            await applyTabOrientationEffects(tabId, scanEval);
          }
          sendResponse({ ok: true, tabOrientation: scanEval.state });
          return;
        }

        if (msg.type === 'HUBPWA_API_FETCH') {
          var apiData = await hubFetch(msg.path, msg.options);
          sendResponse({ ok: true, data: apiData });
          return;
        }

        if (msg.type === 'HUBPWA_SAVE_CONFIG' && msg.config) {
          await storageSet({ [STORAGE_CONFIG_KEY]: msg.config });
          if (msg.config.orientation) {
            orientationMachine.updateConfig(msg.config.orientation);
          }
          var savedRes = await hubFetch('/api/extension/config', {
            method: 'PUT',
            body: JSON.stringify({ config: msg.config }),
          }).catch(function () {
            return null;
          });
          sendResponse({ ok: true, config: (savedRes && savedRes.config) || msg.config });
          return;
        }

        sendResponse({ ok: false, error: 'Unsupported message type' });
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Erro interno' });
      }
    })();

    return true;
  });

  chrome.runtime.onInstalled.addListener(function () {
    syncExtensionConfigWithHub().catch(function () {});
  });
})();

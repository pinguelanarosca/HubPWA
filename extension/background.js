/* global chrome, importScripts, HubPWAOrientationCore */
importScripts('src/orientationCore.js');

(function () {
  'use strict';

  var DEFAULT_HUB_ORIGINS = ['http://127.0.0.1:3030', 'http://127.0.0.1:3000'];
  var STORAGE_CONFIG_KEY = 'hubpwa_extension_config_v1';
  var STORAGE_SESSION_KEY = 'hubpwa_active_work_session_v1';
  var STORAGE_HUB_ORIGIN_KEY = 'hubpwa_hub_origin_v1';
  var STORAGE_HUD_EXPANDED_KEY = 'hubpwa_hud_expanded_v1';
  var STORAGE_HUD_POSITION_KEY = 'hubpwa_hud_position_v1';

  var orientationMachine = new HubPWAOrientationCore.OrientationTabStateMachine();
  var operationQueue = Promise.resolve();
  var cachedHubOrigin = null;
  var activeSessionBinding = null;
  var iconDataUrlCache = new Map();
  var hubSseAbortController = null;
  var hubSseSessionId = null;

  function serialize(task) {
    var p = operationQueue.then(task, task);
    operationQueue = p.catch(function () {});
    return p;
  }

  function createNavToken() {
    return 'nav_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  }

  function normalizeOrigin(origin) {
    if (!origin || typeof origin !== 'string') return '';
    return origin.trim().replace(/\/+$/g, '');
  }

  function normalizeVisitUrl(raw) {
    try {
      var u = new URL(String(raw || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
    } catch (_e) {
      return null;
    }
  }

  function normalizeHostname(hostname) {
    return String(hostname || '')
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
  }

  function isHubInternalUrl(rawUrl) {
    var normalized = normalizeVisitUrl(rawUrl);
    if (!normalized) return true;
    try {
      var u = new URL(normalized);
      var host = normalizeHostname(u.hostname);
      if (
        (host === '127.0.0.1' || host === 'localhost' || host === '::1') &&
        (u.port === '3000' || u.port === '3030' || u.searchParams.has('workSession'))
      ) {
        return true;
      }
      if (cachedHubOrigin && normalized.indexOf(cachedHubOrigin) === 0) {
        return true;
      }
      return u.searchParams.has('workSession');
    } catch (_e) {
      return false;
    }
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
    return saved[STORAGE_HUB_ORIGIN_KEY]
      ? normalizeOrigin(saved[STORAGE_HUB_ORIGIN_KEY])
      : DEFAULT_HUB_ORIGINS[0];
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
    } catch (_e) {}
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
      chrome.tabs.sendMessage(
        tabId,
        {
          type: 'HUBPWA_ORIENTATION_UPDATED',
          tabState: state,
        },
        function () {
          void chrome.runtime.lastError;
        }
      );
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
    return binding;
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

  // Reference pattern: target active tab in lastFocusedWindow or previously bound tabId (never spawns per-PWA windows)
  async function targetTab(binding, sender) {
    if (sender && sender.tab && Number.isInteger(sender.tab.id)) {
      return sender.tab;
    }
    if (binding && Number.isInteger(binding.tabId)) {
      try {
        var boundTab = await chrome.tabs.get(binding.tabId);
        if (boundTab && Number.isInteger(boundTab.id)) {
          return boundTab;
        }
      } catch (_e) {}
    }
    var queryOpts = binding && binding.windowId
      ? { active: true, windowId: binding.windowId }
      : { active: true, lastFocusedWindow: true };
    var tabs = await chrome.tabs.query(queryOpts);
    var active = (tabs || []).find(function (t) {
      return Number.isInteger(t.id);
    });
    if (active) return active;

    var fallbackTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    var fallback = (fallbackTabs || []).find(function (t) {
      return Number.isInteger(t.id);
    });
    if (fallback) return fallback;

    throw new Error('Abra uma aba normal no Chrome antes de avançar.');
  }

  // Reference pattern: skip keyboard shortcuts when user is typing inside inputs/textareas/contentEditable/shadow/iframe
  function isTypingInPage() {
    if (document.designMode === 'on') return true;
    var el = document.activeElement;
    for (var depth = 0; el && depth < 5; depth++) {
      if (el.isContentEditable) return true;
      var tag = el.tagName ? el.tagName.toLowerCase() : '';
      if (tag === 'textarea' || tag === 'select') return true;
      if (
        tag === 'input' &&
        ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].indexOf(
          el.type ? el.type.toLowerCase() : ''
        ) === -1
      ) {
        return true;
      }
      if (el.shadowRoot && el.shadowRoot.activeElement) {
        el = el.shadowRoot.activeElement;
        continue;
      }
      if (tag === 'iframe') {
        try {
          if (el.contentDocument && el.contentDocument.activeElement) {
            el = el.contentDocument.activeElement;
            continue;
          }
        } catch (_e) {}
      }
      break;
    }
    return false;
  }

  async function isTypingInTab(tabId) {
    try {
      var result = await chrome.scripting.executeScript({
        target: { tabId: tabId },
        func: isTypingInPage,
      });
      return Array.isArray(result) && result.some(function (frame) {
        return frame && frame.result === true;
      });
    } catch (_e) {
      return false;
    }
  }

  async function pushAsyncSessionMetadata(tabId, sessionId) {
    if (!sessionId) return;
    try {
      var wsData = await hubFetch(
        '/api/work-sessions/' + encodeURIComponent(sessionId) + '?includeMeta=1'
      );
      if (!wsData || !wsData.session) return;

      var session = wsData.session;
      var binding = await loadSavedBinding();
      if (session.status !== 'active') {
        if (binding && binding.sessionId === sessionId) {
          stopHubSseStream();
          await saveBinding(null);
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

      if (binding && binding.sessionId === sessionId) {
        binding.sessionSnapshot = session;
        saveBinding(binding).catch(function () {});
      }

      var curIcon = '';
      if (
        Array.isArray(session.items) &&
        session.currentIndex >= 0 &&
        session.currentIndex < session.items.length
      ) {
        var curEntry = session.items[session.currentIndex];
        var metaItem = wsData.itemsMeta && curEntry && wsData.itemsMeta[curEntry.pwaId];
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
              var binding = await loadSavedBinding();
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

  /**
   * Records navigation outcome in HubPWA storage ONLY after technical confirmation
   * (or explicit error/failure), strictly isolating pwaId and profileDirectory.
   */
  async function recordAccessImmediateInHub(binding, payload) {
    if (!binding || !binding.sessionId || !payload || !payload.pwaId) return null;
    try {
      var recRes = await hubFetch(
        '/api/work-sessions/' + encodeURIComponent(binding.sessionId) + '/record-navigation',
        {
          method: 'POST',
          body: JSON.stringify({
            pwaId: payload.pwaId,
            index: payload.index,
            profileDirectory: binding.profileDirectory,
            navToken: payload.navToken,
            ok: payload.ok !== false,
            finalUrl: payload.finalUrl,
            errorMessage: payload.errorMessage,
            forceFailure: Boolean(payload.forceFailure),
          }),
        }
      );

      var latestBinding = await loadSavedBinding();
      if (recRes && recRes.session && latestBinding && latestBinding.sessionId === binding.sessionId) {
        latestBinding.sessionSnapshot = recRes.session;
        if (payload.ok !== false) {
          latestBinding.lastError = '';
        }
        await saveBinding(latestBinding);
      }

      if (binding.tabId && recRes) {
        chrome.tabs.sendMessage(
          binding.tabId,
          {
            type: 'HUBPWA_SESSION_UPDATED',
            session: recRes.session || null,
            updatedPwa: recRes.item || null,
          },
          function () {
            void chrome.runtime.lastError;
          }
        );
      }
      return recRes;
    } catch (_err) {
      return null;
    }
  }

  async function navigateSessionInBoundTab(sessionId, action, index, options) {
    var origin = await resolveHubOrigin();
    var binding = await loadSavedBinding();
    var fromShortcut = Boolean(options && options.fromShortcut);

    if (fromShortcut && binding && Number.isInteger(binding.tabId)) {
      if (await isTypingInTab(binding.tabId)) {
        return { ok: true, skippedTyping: true, session: binding.sessionSnapshot || null };
      }
    }

    var res = await hubFetch('/api/work-sessions/' + encodeURIComponent(sessionId) + '/navigate', {
      method: 'POST',
      body: JSON.stringify({ action: action, index: index }),
    });

    var session = res && res.session;
    var targetItem = res && res.targetItem;
    if (!session) return res;

    // Boundary reached at start or end of queue: surface message without navigating/reloading
    if (action !== 'list' && res.boundary && !res.changed) {
      var boundaryMsg =
        res.boundaryMessage ||
        (res.boundary === 'end'
          ? 'Fim da lista. Use Anterior ou Listagem.'
          : 'Você já está no início da lista.');
      var boundaryBinding = Object.assign({}, binding || {}, {
        sessionId: session.id,
        profileDirectory: session.profileDirectory,
        sessionSnapshot: session,
        lastError: boundaryMsg,
        pendingNav: null,
      });
      await saveBinding(boundaryBinding);
      return Object.assign({}, res, { lastError: boundaryMsg });
    }

    var targetUrl =
      action === 'list'
        ? origin + '/?workSession=' + encodeURIComponent(session.id)
        : targetItem && targetItem.url;

    if (!targetUrl) return res;

    var tab = await targetTab(binding, options && options.sender);
    if (fromShortcut && (await isTypingInTab(tab.id))) {
      return { ok: true, skippedTyping: true, session: session };
    }

    var navToken = action === 'list' ? null : createNavToken();
    var nextBinding = Object.assign({}, binding || {}, {
      sessionId: session.id,
      tabId: tab.id,
      windowId: tab.windowId,
      profileDirectory: session.profileDirectory,
      sessionSnapshot: session,
      lastError: '',
      pendingNav:
        action === 'list'
          ? null
          : {
              pwaId: targetItem.pwaId,
              index: session.currentIndex,
              targetUrl: targetUrl,
              navToken: navToken,
              requestedAt: Date.now(),
              committed: false,
              committedUrl: '',
              completed: false,
            },
    });

    await saveBinding(nextBinding);

    try {
      await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
      if (tab.windowId) {
        chrome.windows.update(tab.windowId, { focused: true }).catch(function () {});
      }
    } catch (navErr) {
      var errText = 'Não foi possível navegar: ' + (navErr && navErr.message ? navErr.message : String(navErr));
      nextBinding.lastError = errText;
      nextBinding.pendingNav = null;
      await saveBinding(nextBinding);
      if (action !== 'list' && targetItem && targetItem.pwaId) {
        await recordAccessImmediateInHub(nextBinding, {
          pwaId: targetItem.pwaId,
          index: session.currentIndex,
          navToken: navToken,
          ok: false,
          finalUrl: targetUrl,
          errorMessage: errText,
        });
      }
      throw navErr;
    }

    // Access will be automatically confirmed upon real technical completion (onCommitted + onCompleted / tabs.onUpdated)
    return Object.assign({}, res, { tabId: tab.id, windowId: tab.windowId, navToken: navToken });
  }

  async function navigateTabDirectlyToUrl(msg, sender) {
    var binding = await loadSavedBinding();
    var isList = msg.action === 'list';

    if (!isList && msg.boundary && !msg.changed) {
      var bMsg =
        msg.boundaryMessage ||
        (msg.boundary === 'end'
          ? 'Fim da lista. Use Anterior ou Listagem.'
          : 'Você já está no início da lista.');
      var boundaryBinding = Object.assign({}, binding || {}, {
        sessionId: msg.sessionId || (binding && binding.sessionId) || null,
        profileDirectory: msg.profileDirectory || (binding && binding.profileDirectory) || 'Default',
        sessionSnapshot: msg.session || (binding && binding.sessionSnapshot) || null,
        lastError: bMsg,
        pendingNav: null,
      });
      await saveBinding(boundaryBinding);
      return { ok: true, handled: true, boundary: msg.boundary, lastError: bMsg };
    }

    var tab = await targetTab(binding, sender);
    var navToken = isList || !msg.pwaId ? null : createNavToken();

    var nextBinding = Object.assign({}, binding || {}, {
      sessionId: msg.sessionId || (binding && binding.sessionId) || null,
      windowId: tab.windowId,
      tabId: tab.id,
      profileDirectory: msg.profileDirectory || (binding && binding.profileDirectory) || 'Default',
      sessionSnapshot: msg.session || (binding && binding.sessionSnapshot) || null,
      lastError: '',
      pendingNav:
        isList || !msg.pwaId
          ? null
          : {
              pwaId: msg.pwaId,
              index: typeof msg.index === 'number' ? msg.index : 0,
              targetUrl: msg.url,
              navToken: navToken,
              requestedAt: Date.now(),
              committed: false,
              committedUrl: '',
              completed: false,
            },
    });

    await saveBinding(nextBinding);

    try {
      await chrome.tabs.update(tab.id, { url: msg.url, active: true });
      if (tab.windowId) {
        chrome.windows.update(tab.windowId, { focused: true }).catch(function () {});
      }
    } catch (navErr) {
      var errText = 'Não foi possível navegar: ' + (navErr && navErr.message ? navErr.message : String(navErr));
      nextBinding.lastError = errText;
      nextBinding.pendingNav = null;
      await saveBinding(nextBinding);
      if (!isList && msg.pwaId && nextBinding.sessionId) {
        await recordAccessImmediateInHub(nextBinding, {
          pwaId: msg.pwaId,
          index: typeof msg.index === 'number' ? msg.index : 0,
          navToken: navToken,
          ok: false,
          finalUrl: msg.url,
          errorMessage: errText,
        });
      }
      throw navErr;
    }

    return { ok: true, handled: true, tabId: tab.id, windowId: tab.windowId, navToken: navToken };
  }

  async function endBoundSession(sessionId) {
    var res = await hubFetch('/api/work-sessions/' + encodeURIComponent(sessionId) + '/end', {
      method: 'POST',
      body: JSON.stringify({ keepPageOpen: true }),
    });
    stopHubSseStream();
    await saveBinding(null);
    chrome.tabs.query({}, function (tabs) {
      (tabs || []).forEach(function (t) {
        if (t.id) {
          chrome.tabs.sendMessage(t.id, { type: 'HUBPWA_SESSION_ENDED', sessionId: sessionId }, function () {
            void chrome.runtime.lastError;
          });
        }
      });
    });
    return res;
  }

  // Strictly match inside the active session (preserving identity + profileDirectory)
  function findMatchingSessionItem(session, loadedUrl) {
    if (!session || !Array.isArray(session.items) || session.items.length === 0) return null;
    var normalized = normalizeVisitUrl(loadedUrl);
    if (!normalized) return null;

    var sessionProf = String(session.profileDirectory || 'Default').trim().toLowerCase();
    var scopedItems = [];
    for (var i = 0; i < session.items.length; i++) {
      var item = session.items[i];
      if (!item || !item.pwaId || !item.url) continue;
      var itemProf = String(item.profileDirectory || session.profileDirectory || 'Default')
        .trim()
        .toLowerCase();
      if (itemProf !== sessionProf) continue;
      scopedItems.push({ item: item, index: i, normalizedUrl: normalizeVisitUrl(item.url) });
    }

    var exact = scopedItems.find(function (entry) {
      return entry.normalizedUrl === normalized;
    });
    if (exact) return exact;

    try {
      var targetUrlObj = new URL(normalized);
      var targetHost = normalizeHostname(targetUrlObj.hostname);
      var sameOrigin = scopedItems.filter(function (entry) {
        if (!entry.normalizedUrl) return false;
        try {
          var cand = new URL(entry.normalizedUrl);
          return cand.port === targetUrlObj.port && normalizeHostname(cand.hostname) === targetHost;
        } catch (_e) {
          return false;
        }
      });
      return sameOrigin.length === 1 ? sameOrigin[0] : null;
    } catch (_e) {
      return null;
    }
  }

  function urlsShareHostname(urlA, urlB) {
    try {
      var a = new URL(urlA);
      var b = new URL(urlB);
      return normalizeHostname(a.hostname) === normalizeHostname(b.hostname);
    } catch (_e) {
      return false;
    }
  }

  async function handleNavCommitted(details) {
    if (!details || details.frameId !== 0 || details.documentLifecycle === 'prerender') return;

    var binding = await loadSavedBinding();
    if (!binding || !binding.sessionId || binding.tabId !== details.tabId) return;

    if (details.url && details.url.indexOf('chrome-error://') === 0) {
      if (binding.pendingNav && !binding.pendingNav.completed && binding.lastConfirmedNavToken !== binding.pendingNav.navToken) {
        var failedPending = binding.pendingNav;
        binding.pendingNav = null;
        binding.lastConfirmedNavToken = failedPending.navToken;
        binding.lastError = 'Falha ao carregar página (' + details.url + ')';
        await saveBinding(binding);
        await recordAccessImmediateInHub(binding, {
          pwaId: failedPending.pwaId,
          index: failedPending.index,
          navToken: failedPending.navToken,
          ok: false,
          finalUrl: failedPending.targetUrl || details.url,
          errorMessage: binding.lastError,
        });
      }
      return;
    }

    if (!normalizeVisitUrl(details.url) || isHubInternalUrl(details.url)) return;

    if (binding.pendingNav && !binding.pendingNav.completed) {
      binding.pendingNav.committed = true;
      binding.pendingNav.committedUrl = details.url;
      await saveBinding(binding);
    }
  }

  async function handleNavCompleted(tabId, rawUrl, source) {
    var normalized = normalizeVisitUrl(rawUrl);
    if (!normalized || rawUrl.indexOf('chrome-error://') === 0 || isHubInternalUrl(normalized)) return;

    var binding = await loadSavedBinding();
    if (!binding || !binding.sessionId || binding.tabId !== tabId) return;
    var session = binding.sessionSnapshot;
    if (!session || session.status !== 'active') return;

    var pending = binding.pendingNav;
    if (pending && !pending.completed) {
      // If tabs.onUpdated fires before onCommitted for a stale page, wait unless host matches or webNavigation fired
      if (
        source === 'tabs_updated' &&
        !pending.committed &&
        !urlsShareHostname(normalized, pending.targetUrl)
      ) {
        return;
      }
      if (binding.lastConfirmedNavToken === pending.navToken) {
        binding.pendingNav = null;
        await saveBinding(binding);
        return;
      }

      binding.pendingNav = null;
      binding.lastConfirmedNavToken = pending.navToken;
      binding.lastConfirmedAt = Date.now();
      binding.lastConfirmedPwaId = pending.pwaId;
      await saveBinding(binding);

      await recordAccessImmediateInHub(binding, {
        pwaId: pending.pwaId,
        index: pending.index,
        navToken: pending.navToken,
        ok: true,
        finalUrl: normalized,
      });
      return;
    }

    // Manual navigation or SPA route completion inside the bound session tab (without pendingNav)
    var match = findMatchingSessionItem(session, normalized);
    if (!match) return;

    var nowMs = Date.now();
    if (
      binding.lastConfirmedPwaId === match.item.pwaId &&
      binding.lastConfirmedAt &&
      nowMs - binding.lastConfirmedAt < 1800
    ) {
      return;
    }

    var manualToken =
      'manual_' + tabId + '_' + match.item.pwaId + '_' + Math.floor(nowMs / 3000);
    if (binding.lastConfirmedNavToken === manualToken) return;

    binding.lastConfirmedNavToken = manualToken;
    binding.lastConfirmedAt = nowMs;
    binding.lastConfirmedPwaId = match.item.pwaId;
    await saveBinding(binding);

    await recordAccessImmediateInHub(binding, {
      pwaId: match.item.pwaId,
      index: match.index,
      navToken: manualToken,
      ok: true,
      finalUrl: normalized,
    });
  }

  async function handleNavError(details) {
    if (!details || details.frameId !== 0 || details.documentLifecycle === 'prerender') return;
    // Chrome emits net::ERR_ABORTED routinely on redirects or rapid Next/Prev tab reuse — never treat as failure
    if (details.error === 'net::ERR_ABORTED') return;

    var binding = await loadSavedBinding();
    if (!binding || !binding.sessionId || binding.tabId !== details.tabId) return;

    if (binding.pendingNav && !binding.pendingNav.completed && binding.lastConfirmedNavToken !== binding.pendingNav.navToken) {
      var pending = binding.pendingNav;
      binding.pendingNav = null;
      binding.lastConfirmedNavToken = pending.navToken;
      binding.lastError = 'Falha ao carregar: ' + (details.error || 'Erro de rede');
      await saveBinding(binding);

      await recordAccessImmediateInHub(binding, {
        pwaId: pending.pwaId,
        index: pending.index,
        navToken: pending.navToken,
        ok: false,
        finalUrl: details.url || pending.targetUrl,
        errorMessage: details.error || 'Falha ao carregar página',
      });
    }
  }

  if (chrome.webNavigation) {
    if (chrome.webNavigation.onCommitted) {
      chrome.webNavigation.onCommitted.addListener(function (details) {
        serialize(function () {
          return handleNavCommitted(details);
        }).catch(function () {});
      });
    }
    if (chrome.webNavigation.onCompleted) {
      chrome.webNavigation.onCompleted.addListener(function (details) {
        if (!details || details.frameId !== 0 || details.documentLifecycle === 'prerender') return;
        serialize(function () {
          return handleNavCompleted(details.tabId, details.url, 'web_nav_completed');
        }).catch(function () {});
      });
    }
    if (chrome.webNavigation.onHistoryStateUpdated) {
      chrome.webNavigation.onHistoryStateUpdated.addListener(function (details) {
        if (!details || details.frameId !== 0 || details.documentLifecycle === 'prerender') return;
        serialize(function () {
          return handleNavCompleted(details.tabId, details.url, 'history_state');
        }).catch(function () {});
      });
    }
    if (chrome.webNavigation.onErrorOccurred) {
      chrome.webNavigation.onErrorOccurred.addListener(function (details) {
        serialize(function () {
          return handleNavError(details);
        }).catch(function () {});
      });
    }
  }

  if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
      if (!changeInfo || changeInfo.status !== 'complete') return;
      var targetUrl = (tab && tab.url) || changeInfo.url || '';
      if (!targetUrl) return;
      serialize(function () {
        return handleNavCompleted(tabId, targetUrl, 'tabs_updated');
      }).catch(function () {});
    });
  }

  chrome.tabs.onRemoved.addListener(function (tabId) {
    orientationMachine.removeTab(tabId);
    serialize(async function () {
      var binding = await loadSavedBinding();
      if (binding && binding.tabId === tabId) {
        stopHubSseStream();
        await saveBinding(null);
      }
    }).catch(function () {});
  });

  chrome.commands.onCommand.addListener(function (command) {
    serialize(async function () {
      var binding = await loadSavedBinding();
      if (command === 'hubpwa-next-url' && binding && binding.sessionId) {
        await navigateSessionInBoundTab(binding.sessionId, 'next', undefined, { fromShortcut: true });
        return;
      }
      if (command === 'hubpwa-prev-url' && binding && binding.sessionId) {
        await navigateSessionInBoundTab(binding.sessionId, 'prev', undefined, { fromShortcut: true });
        return;
      }
      if (command === 'hubpwa-toggle-panel') {
        var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        var activeTab = tabs && tabs[0];
        if (activeTab && activeTab.id) {
          chrome.tabs.sendMessage(activeTab.id, { type: 'HUBPWA_TOGGLE_PANEL' }, function () {
            void chrome.runtime.lastError;
          });
        }
      }
    }).catch(function () {});
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return false;
    var tabId = sender && sender.tab && sender.tab.id;

    serialize(async function () {
      if (msg.type === 'HUBPWA_PING') {
        return {
          ok: true,
          version: '1.2.0',
          tabId: tabId || null,
          windowId: sender && sender.tab ? sender.tab.windowId : null,
        };
      }

      if (msg.type === 'HUBPWA_REGISTER_ORIGIN' && msg.origin) {
        var clean = normalizeOrigin(msg.origin);
        if (clean) {
          cachedHubOrigin = clean;
          await storageSet({ [STORAGE_HUB_ORIGIN_KEY]: clean });
        }
        return { ok: true, origin: cachedHubOrigin };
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
          lastError: '',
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

          // Direct launch onto the 1st URL when Chrome opens ?workSession=...&autostart=1
          if (msg.autostart && nextBinding.tabId && nextBinding.autostartedSessionId !== sessionId) {
            var sess = nextBinding.sessionSnapshot;
            if (!sess || !Array.isArray(sess.items) || sess.items.length === 0) {
              try {
                var fetched = await hubFetch('/api/work-sessions/' + encodeURIComponent(sessionId));
                if (fetched && fetched.session) sess = fetched.session;
              } catch (_e) {}
            }
            if (sess && sess.status === 'active' && Array.isArray(sess.items) && sess.items.length > 0) {
              var startIdx =
                sess.currentIndex >= 0 && sess.currentIndex < sess.items.length ? sess.currentIndex : 0;
              var firstItem = sess.items[startIdx];
              if (firstItem && firstItem.url) {
                var autoToken = createNavToken();
                nextBinding.sessionSnapshot = sess;
                nextBinding.profileDirectory = sess.profileDirectory || nextBinding.profileDirectory;
                nextBinding.autostartedSessionId = sessionId;
                nextBinding.pendingNav = {
                  pwaId: firstItem.pwaId,
                  index: startIdx,
                  targetUrl: firstItem.url,
                  navToken: autoToken,
                  requestedAt: Date.now(),
                  committed: false,
                  committedUrl: '',
                  completed: false,
                };
                await saveBinding(nextBinding);
                try {
                  await chrome.tabs.update(nextBinding.tabId, { url: firstItem.url, active: true });
                } catch (errAuto) {
                  nextBinding.pendingNav = null;
                  nextBinding.lastError = 'Não foi possível abrir URL inicial: ' + (errAuto && errAuto.message ? errAuto.message : String(errAuto));
                  await saveBinding(nextBinding);
                  await recordAccessImmediateInHub(nextBinding, {
                    pwaId: firstItem.pwaId,
                    index: startIdx,
                    navToken: autoToken,
                    ok: false,
                    finalUrl: firstItem.url,
                    errorMessage: nextBinding.lastError,
                  });
                }
              }
            }
          }
        }
        return { ok: true, binding: nextBinding };
      }

      if (msg.type === 'HUBPWA_NAVIGATE_TAB_TO_URL' && (msg.url || msg.boundary)) {
        return navigateTabDirectlyToUrl(msg, sender);
      }

      if (msg.type === 'HUBPWA_SET_PENDING_NAV') {
        var existing = await loadSavedBinding();
        if (existing && msg.sessionId === existing.sessionId) {
          existing.pendingNav = {
            pwaId: msg.pwaId,
            index: msg.index,
            targetUrl: msg.url,
            navToken: msg.navToken || createNavToken(),
            requestedAt: Date.now(),
            committed: false,
            committedUrl: '',
            completed: false,
          };
          await saveBinding(existing);
        }
        return { ok: true };
      }

      if (msg.type === 'HUBPWA_REORDER_SESSION' && msg.sessionId) {
        var reBinding = await loadSavedBinding();
        var reRes = await hubFetch(
          '/api/work-sessions/' + encodeURIComponent(msg.sessionId) + '/reorder',
          {
            method: 'POST',
            body: JSON.stringify({
              fromIndex: msg.fromIndex,
              toIndex: msg.toIndex,
              orderedPwaIds: msg.orderedPwaIds,
            }),
          }
        );
        if (reRes && reRes.session && reBinding && reBinding.sessionId === msg.sessionId) {
          reBinding.sessionSnapshot = reRes.session;
          await saveBinding(reBinding);
          if (reBinding.tabId) {
            chrome.tabs.sendMessage(
              reBinding.tabId,
              { type: 'HUBPWA_SESSION_UPDATED', session: reRes.session },
              function () {
                void chrome.runtime.lastError;
              }
            );
          }
        }
        return { ok: true, session: reRes && reRes.session ? reRes.session : null };
      }

      if (msg.type === 'HUBPWA_MARK_FAILURE' && msg.sessionId && msg.pwaId) {
        var failBinding = await loadSavedBinding();
        if (!failBinding || failBinding.sessionId !== msg.sessionId) {
          failBinding = {
            sessionId: msg.sessionId,
            tabId: tabId || null,
            profileDirectory: msg.profileDirectory || 'Default',
          };
        }
        var failRes = await recordAccessImmediateInHub(failBinding, {
          pwaId: msg.pwaId,
          index: typeof msg.index === 'number' ? msg.index : undefined,
          navToken: createNavToken(),
          ok: false,
          forceFailure: true,
          finalUrl: msg.finalUrl || '',
          errorMessage: msg.errorMessage || 'Falha manual',
        });
        return { ok: Boolean(failRes), data: failRes };
      }

      if (msg.type === 'HUBPWA_GET_COUNTER') {
        var bCounter = await loadSavedBinding();
        var sCounter = bCounter && bCounter.sessionSnapshot;
        var totalCounter = sCounter && Array.isArray(sCounter.items) ? sCounter.items.length : 0;
        var posCounter =
          sCounter && sCounter.currentIndex >= 0 && sCounter.currentIndex < totalCounter
            ? sCounter.currentIndex + 1
            : 0;
        return {
          ok: true,
          visible:
            Boolean(bCounter && sCounter && sCounter.status === 'active') &&
            Number.isInteger(tabId) &&
            tabId === bCounter.tabId &&
            posCounter > 0,
          index: posCounter,
          total: totalCounter,
          lastError: (bCounter && bCounter.lastError) || '',
        };
      }

      if (msg.type === 'HUBPWA_SET_HUD_EXPANDED') {
        var expanded = Boolean(msg.expanded);
        await storageSet({ [STORAGE_HUD_EXPANDED_KEY]: expanded });
        return { ok: true, hudExpanded: expanded };
      }

      if (msg.type === 'HUBPWA_SET_HUD_POSITION') {
        var pos = msg.position && typeof msg.position.x === 'number' && typeof msg.position.y === 'number'
          ? { x: Math.round(msg.position.x), y: Math.round(msg.position.y) }
          : null;
        if (pos) {
          await storageSet({ [STORAGE_HUD_POSITION_KEY]: pos });
        }
        return { ok: true, hudPosition: pos };
      }

      if (msg.type === 'HUBPWA_GET_BOOTSTRAP') {
        var config = await migrateLegacyStorageIfNeeded();
        var binding = await loadSavedBinding();
        var rawHud = await storageGet([STORAGE_HUD_EXPANDED_KEY, STORAGE_HUD_POSITION_KEY]);
        var hudExpanded = Boolean(rawHud[STORAGE_HUD_EXPANDED_KEY]);
        var hudPosition = rawHud[STORAGE_HUD_POSITION_KEY] || null;

        var isControlledTab = Boolean(
          binding &&
            binding.sessionId &&
            (!Number.isInteger(binding.tabId) || !Number.isInteger(tabId) || binding.tabId === tabId)
        );
        var session =
          isControlledTab && binding.sessionSnapshot && binding.sessionSnapshot.status === 'active'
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

        if (isControlledTab && binding.sessionId) {
          pushAsyncSessionMetadata(tabId, binding.sessionId).catch(function () {});
          ensureHubSseStream(binding.sessionId);
        }
        syncExtensionConfigWithHub().catch(function () {});

        return {
          ok: true,
          tabId: tabId || null,
          isControlledTab: isControlledTab,
          hudExpanded: hudExpanded,
          hudPosition: hudPosition,
          hubOrigin: cachedHubOrigin || DEFAULT_HUB_ORIGINS[0],
          config: config,
          binding: binding,
          session: session,
          lastError: (isControlledTab && binding && binding.lastError) || '',
          hubState: null,
          profiles: [],
          iconDataUrl: '',
          tabOrientation: tabEval.state,
        };
      }

      if (msg.type === 'HUBPWA_FETCH_ICON' && msg.iconUrl) {
        var fetchedIcon = await resolveIconDataUrl(msg.iconUrl);
        return { ok: true, iconDataUrl: fetchedIcon };
      }

      if (msg.type === 'HUBPWA_NAVIGATE_SESSION') {
        var navRes = await navigateSessionInBoundTab(msg.sessionId, msg.action, msg.index, {
          sender: sender,
        });
        return { ok: true, data: navRes };
      }

      if (msg.type === 'HUBPWA_END_SESSION') {
        var endRes = await endBoundSession(msg.sessionId);
        return { ok: true, data: endRes };
      }

      if (msg.type === 'HUBPWA_SET_TAB_ORIENTATION' && tabId) {
        var updatedState = orientationMachine.setTabMode(tabId, msg.mode, msg.touchEmulation);
        var bounds = orientationMachine.config.resizeWindow
          ? HubPWAOrientationCore.computeWindowBoundsForMode(
              updatedState.effectiveMode,
              orientationMachine.config
            )
          : null;
        await applyTabOrientationEffects(tabId, { state: updatedState, targetBounds: bounds });
        return { ok: true, tabOrientation: updatedState };
      }

      if (msg.type === 'HUBPWA_SET_TAB_TOUCH' && tabId) {
        var tState = orientationMachine.setTabTouchEmulation(tabId, msg.enabled);
        await applyTouchEmulationToMainWorld(tabId, tState.touchEmulation && tState.effectiveMode !== 'normal');
        return { ok: true, tabOrientation: tState };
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
        return { ok: true, tabOrientation: scanEval.state };
      }

      if (msg.type === 'HUBPWA_API_FETCH') {
        var apiData = await hubFetch(msg.path, msg.options);
        return { ok: true, data: apiData };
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
        return { ok: true, config: (savedRes && savedRes.config) || msg.config };
      }

      throw new Error('Unsupported message type');
    })
      .then(function (resp) {
        sendResponse(resp);
      })
      .catch(function (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Erro interno' });
      });

    return true;
  });

  chrome.runtime.onInstalled.addListener(function () {
    syncExtensionConfigWithHub().catch(function () {});
  });
})();

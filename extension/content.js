/* global chrome, HubPWAOrientationCore, HubPWAAntiPopupCore */
(function () {
  'use strict';

  var STORAGE_SESSION_KEY = 'hubpwa_active_work_session_v1';
  var STORAGE_HUD_EXPANDED_KEY = 'hubpwa_hud_expanded_v1';
  var STORAGE_CONFIG_KEY = 'hubpwa_extension_config_v1';

  // Bridge HubPWA web app <-> extension background service worker
  var isLocalHubHost =
    location.hostname === '127.0.0.1' ||
    location.hostname === 'localhost' ||
    location.hostname === '::1';
  var urlParams = new URLSearchParams(location.search);
  var wsParam = urlParams.get('workSession');
  var isHubAppPage =
    (isLocalHubHost &&
      (location.port === '3000' ||
        location.port === '3030' ||
        Boolean(wsParam) ||
        Boolean(document.getElementById('root')))) ||
    Boolean(document.querySelector('[data-testid="control-toolbar"], [data-testid="work-session-page"]'));

  if (isHubAppPage) {
    try {
      window.postMessage(
        {
          source: 'hubpwa-extension',
          payload: { type: 'HUBPWA_EXTENSION_READY', version: '1.1.0' },
        },
        '*'
      );
      chrome.runtime.sendMessage(
        {
          type: 'HUBPWA_REGISTER_ORIGIN',
          origin: location.origin,
        },
        function () {
          void chrome.runtime.lastError;
        }
      );
      if (wsParam) {
        chrome.runtime.sendMessage(
          {
            type: 'HUBPWA_BIND_WORK_TAB',
            sessionId: wsParam,
          },
          function () {
            void chrome.runtime.lastError;
          }
        );
      }
    } catch (_e) {}

    window.addEventListener('message', function (event) {
      if (event.source !== window || !event.data || event.data.source !== 'hubpwa-app') return;
      var msg = event.data;
      try {
        chrome.runtime.sendMessage(msg.payload, function (resp) {
          var err = chrome.runtime.lastError;
          window.postMessage(
            {
              source: 'hubpwa-extension',
              requestId: msg.requestId,
              response: err ? { ok: false, error: err.message } : resp || null,
            },
            '*'
          );
        });
      } catch (err) {
        window.postMessage(
          {
            source: 'hubpwa-extension',
            requestId: msg.requestId,
            response: { ok: false, error: err && err.message ? err.message : 'Extension context invalidated' },
          },
          '*'
        );
      }
    });
    return;
  }

  // External site execution: Orientation + Antipopup + Auto-reinjected Collapsible HUD (evolved from counter_overlay.js)
  var HOST_ID = 'hubpwa-ext-shadow-host';
  if (document.getElementById(HOST_ID)) return;

  var state = {
    tabId: null,
    isControlledTab: false,
    hudExpanded: false,
    hubOrigin: 'http://127.0.0.1:3030',
    config: null,
    session: null,
    lastError: '',
    tabOrientation: { effectiveMode: 'normal', touchEmulation: true, autoRestoredForPG: false, providerFamily: 'lobby' },
    pwasMap: {},
    folders: [],
    groups: [],
    profiles: [],
    iconDataUrl: '',
    menuExpanded: false,
    drawerSection: 'edit', // 'edit' | 'folders' | 'org' | 'access' | 'ext'
    panelVisible: false,
    panelSection: null, // 'orientation' | 'antipopup' | null
    pickerActive: false,
    blockedCount: 0,
    recentThumbnails: [],
    saveFeedback: '',
  };

  var renderGeneration = 0;
  var undoStack = HubPWAAntiPopupCore.createUndoStack(30);
  var hiddenNodesByUndoId = new Map();
  var mutationTimer = null;
  var observer = null;

  var shadowHost = document.createElement('div');
  shadowHost.id = HOST_ID;
  shadowHost.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  var shadow = shadowHost.attachShadow({ mode: 'open' });

  var styleEl = document.createElement('style');
  styleEl.textContent = [
    ':host { all: initial; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #f5f5f5; }',
    '* { box-sizing: border-box; }',
    '.hp-capsule-wrap { position: fixed; right: 14px; bottom: 14px; pointer-events: none; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }',
    '.hp-capsule { pointer-events: auto; display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 12px; background: rgba(15, 18, 25, 0.92); backdrop-filter: blur(10px); border: 1px solid rgba(255,255,255,0.18); box-shadow: 0 6px 22px rgba(0,0,0,0.45); color: #f9fafb; font-size: 12px; user-select: none; }',
    '.hp-status-dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; }',
    '.hp-dot-accessed { background: #34d399; box-shadow: 0 0 8px rgba(52,211,153,0.6); }',
    '.hp-dot-pending { background: #fb7185; }',
    '.hp-dot-failed { background: #fbbf24; }',
    '.hp-capsule-name { font-weight: 600; max-width: 145px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #ffffff; }',
    '.hp-counter-badge { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700; font-variant-numeric: tabular-nums; font-size: 12px; padding: 2px 7px; border-radius: 7px; background: rgba(16,185,129,0.16); border: 1px solid rgba(52,211,153,0.35); color: #6ee7b7; white-space: nowrap; }',
    '.hp-toast-notice { pointer-events: auto; padding: 6px 10px; border-radius: 8px; background: rgba(17, 20, 28, 0.96); border: 1px solid rgba(251, 191, 36, 0.45); color: #fde68a; font-size: 11px; font-weight: 600; box-shadow: 0 8px 20px rgba(0,0,0,0.5); max-width: 320px; }',
    '.hp-topbar { position: fixed; top: 0; left: 0; right: 0; height: 44px; pointer-events: auto; background: rgba(13, 14, 18, 0.96); backdrop-filter: blur(10px); border-bottom: 1px solid rgba(255,255,255,0.12); box-shadow: 0 6px 24px rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 12px; font-size: 12px; color: #f3f4f6; }',
    '.hp-top-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }',
    '.hp-top-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }',
    '.hp-icon-box { width: 26px; height: 26px; border-radius: 7px; background: #181b24; border: 1px solid rgba(255,255,255,0.12); display: flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0; font-weight: 700; font-size: 11px; color: #34d399; }',
    '.hp-icon-box img { width: 100%; height: 100%; object-fit: cover; display: block; }',
    '.hp-title-wrap { min-width: 0; display: flex; flex-direction: column; line-height: 1.15; }',
    '.hp-title { font-weight: 700; font-size: 12px; color: #ffffff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 200px; }',
    '.hp-domain { font-size: 10px; color: #9ca3af; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 200px; }',
    '.hp-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 5px; font-size: 11px; font-weight: 600; white-space: nowrap; border: 1px solid transparent; }',
    '.hp-pill-profile { background: rgba(14,165,233,0.14); border-color: rgba(56,189,248,0.35); color: #7dd3fc; }',
    '.hp-pill-counter { background: rgba(16,185,129,0.12); border-color: rgba(52,211,153,0.35); color: #6ee7b7; font-family: ui-monospace, monospace; font-weight: 700; font-variant-numeric: tabular-nums; }',
    '.hp-pill-accessed { background: rgba(16,185,129,0.15); border-color: rgba(52,211,153,0.35); color: #6ee7b7; }',
    '.hp-pill-pending { background: rgba(244,63,94,0.15); border-color: rgba(251,113,133,0.35); color: #fda4af; }',
    '.hp-pill-failed { background: rgba(245,158,11,0.15); border-color: rgba(251,191,36,0.35); color: #fcd34d; }',
    '.hp-last-access { font-size: 10.5px; color: #9ca3af; white-space: nowrap; font-family: ui-monospace, monospace; }',
    '.hp-btn { background: #1a1e28; border: 1px solid rgba(255,255,255,0.14); color: #e5e7eb; border-radius: 6px; padding: 0 9px; height: 28px; font-size: 11px; cursor: pointer; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }',
    '.hp-btn:hover { background: #262c3a; color: #fff; }',
    '.hp-btn-primary { background: #34d399; color: #090b0f; border-color: #34d399; font-weight: 700; }',
    '.hp-btn-primary:hover { background: #6ee7b7; color: #090b0f; }',
    '.hp-btn-sky { background: rgba(14,165,233,0.16); border-color: rgba(56,189,248,0.38); color: #7dd3fc; }',
    '.hp-btn-sky:hover { background: rgba(14,165,233,0.28); color: #e0f2fe; }',
    '.hp-btn-danger { background: rgba(244,63,94,0.15); border-color: rgba(244,63,94,0.42); color: #fda4af; }',
    '.hp-btn-danger:hover { background: rgba(244,63,94,0.28); color: #fff; }',
    '.hp-btn-sm { height: 24px; padding: 0 7px; font-size: 10.5px; }',
    '.hp-btn-icon { width: 24px; height: 24px; padding: 0; justify-content: center; }',
    '.hp-top-notice { position: fixed; top: 50px; right: 14px; pointer-events: auto; padding: 6px 10px; border-radius: 8px; background: rgba(17, 20, 28, 0.96); border: 1px solid rgba(251, 191, 36, 0.45); color: #fde68a; font-size: 11px; font-weight: 600; box-shadow: 0 8px 20px rgba(0,0,0,0.5); }',
    '.hp-drawer { position: fixed; top: 48px; right: 12px; pointer-events: auto; width: 356px; max-width: calc(100vw - 24px); max-height: calc(100vh - 60px); overflow-y: auto; background: #121318; border: 1px solid rgba(255,255,255,0.14); border-radius: 12px; box-shadow: 0 20px 50px rgba(0,0,0,0.8); padding: 6px 0; font-size: 12px; color: #e5e5e5; }',
    '.hp-panel { position: fixed; right: 16px; bottom: 64px; pointer-events: auto; width: 300px; max-width: calc(100vw - 24px); background: #121318; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; box-shadow: 0 18px 45px rgba(0,0,0,0.75); padding: 6px 0; font-size: 12px; color: #e5e5e5; }',
    '.hp-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 12px 8px; border-bottom: 1px solid rgba(255,255,255,0.08); }',
    '.hp-acc-btn { width: 100%; background: transparent; border: none; border-bottom: 1px solid rgba(255,255,255,0.06); color: #f5f5f5; padding: 8px 12px; font-size: 12px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; cursor: pointer; text-align: left; }',
    '.hp-acc-btn:hover { background: rgba(255,255,255,0.05); }',
    '.hp-acc-body { padding: 8px 12px 10px; background: rgba(12,13,17,0.72); border-bottom: 1px solid rgba(255,255,255,0.06); }',
    '.hp-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }',
    '.hp-row:last-child { margin-bottom: 0; }',
    '.hp-input, .hp-select, .hp-textarea { width: 100%; background: #0a0b0f; border: 1px solid rgba(255,255,255,0.12); color: #f5f5f5; border-radius: 6px; padding: 5px 8px; font-size: 11px; margin-top: 3px; }',
    '.hp-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: #9ca3af; font-weight: 700; display: block; margin-top: 6px; }',
    '.hp-feedback { margin: 6px 12px; padding: 5px 8px; border-radius: 6px; background: rgba(16,185,129,0.15); border: 1px solid rgba(52,211,153,0.35); color: #6ee7b7; font-size: 11px; }',
    '.hp-thumbs { position: fixed; left: 16px; bottom: 16px; pointer-events: auto; display: flex; flex-direction: column; gap: 6px; max-width: 260px; }',
    '.hp-thumb { background: rgba(17,19,25,0.95); border: 1px solid rgba(244,63,94,0.45); border-radius: 8px; padding: 7px 9px; font-size: 11px; display: flex; align-items: center; justify-content: space-between; gap: 8px; box-shadow: 0 8px 20px rgba(0,0,0,0.55); }',
    '@media (max-width: 960px) { .hp-last-access { display: none; } .hp-title { max-width: 110px; } .hp-domain { max-width: 110px; } }',
  ].join('\n');
  shadow.appendChild(styleEl);

  var uiRoot = document.createElement('div');
  shadow.appendChild(uiRoot);

  function ensureShadowHostMounted() {
    if (!document.documentElement) return false;
    if (!shadowHost.isConnected) {
      document.documentElement.appendChild(shadowHost);
    }
    return true;
  }
  ensureShadowHostMounted();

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

  function escapeHtml(val) {
    return String(val || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getTodayLocalStr() {
    var d = new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function isAccessedDateToday(dateStr) {
    if (!dateStr) return false;
    var clean = String(dateStr).trim();
    if (!clean || clean === 'null' || clean === 'undefined') return false;
    var today = getTodayLocalStr();
    if (clean.indexOf(today) === 0) return true;
    var parsed = new Date(clean);
    if (!isNaN(parsed.getTime())) {
      var local =
        parsed.getFullYear() +
        '-' +
        String(parsed.getMonth() + 1).padStart(2, '0') +
        '-' +
        String(parsed.getDate()).padStart(2, '0');
      if (local === today) return true;
    }
    return false;
  }

  function formatLastAccessDash(dateInput) {
    if (!dateInput || !String(dateInput).trim()) return '- Sem registro -';
    var raw = String(dateInput).trim();
    var m = '';
    var d = '';
    var hh = '00';
    var mm = '00';
    if (raw.indexOf('T') !== -1) {
      var parts = raw.split('T');
      var dPieces = (parts[0] || '').split('-');
      if (dPieces.length === 3) {
        m = dPieces[1];
        d = dPieces[2];
      }
      var cleanT = (parts[1] || '').replace(/Z|[-+].*$/, '');
      var tPieces = cleanT.split(':');
      if (tPieces.length >= 2) {
        hh = tPieces[0].padStart(2, '0');
        mm = tPieces[1].padStart(2, '0');
      }
    }
    if (!d || !m) {
      var parsed = new Date(raw);
      if (!isNaN(parsed.getTime())) {
        m = String(parsed.getMonth() + 1).padStart(2, '0');
        d = String(parsed.getDate()).padStart(2, '0');
        hh = String(parsed.getHours()).padStart(2, '0');
        mm = String(parsed.getMinutes()).padStart(2, '0');
      }
    }
    if (!d || !m) return '- Sem registro -';
    return d + '/' + m + ' - ' + hh + ':' + mm;
  }

  function getCleanDomainStr(rawUrl) {
    try {
      var u = new URL(String(rawUrl || '').indexOf('http') === 0 ? rawUrl : 'https://' + rawUrl);
      return u.hostname.replace(/^www\./, '');
    } catch (_e) {
      return String(rawUrl || '');
    }
  }

  function formatProfileBadge(dir) {
    if (!dir) return 'Default';
    var m = /^Profile\s+(\d+)$/i.exec(String(dir).trim());
    if (m) return 'Perfil ' + m[1];
    return String(dir);
  }

  function getDailyFlagState(pwa, key) {
    var flags = (pwa && pwa.flags) || {};
    var today = getTodayLocalStr();
    var dateField = key === 'com' ? 'comDate' : key === 'rb' ? 'rbDate' : 'bonDate';
    var stateField = key === 'com' ? 'comState' : key === 'rb' ? 'rbState' : 'bonState';
    if (flags[dateField] !== today) return null;
    if (flags[stateField] === 'check' || flags[stateField] === 'x') return flags[stateField];
    return null;
  }

  function normalizeMoneyDateInput(raw) {
    var clean = String(raw || '').trim();
    if (!clean) return '';
    var parts = clean.split('/');
    if (parts.length === 2) {
      var dd = parts[0].replace(/\D/g, '').slice(0, 2);
      var mm = parts[1].replace(/\D/g, '').slice(0, 2);
      if (dd && mm) {
        return dd.padStart(2, '0') + '/' + mm.padStart(2, '0');
      }
    }
    var digits = clean.replace(/\D/g, '').slice(0, 4);
    if (digits.length === 4) {
      return digits.slice(0, 2) + '/' + digits.slice(2, 4);
    }
    return clean.slice(0, 5);
  }

  function sendBg(payload) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(payload, function (res) {
          void chrome.runtime.lastError;
          resolve(res || { ok: false });
        });
      } catch (_err) {
        resolve({ ok: false });
      }
    });
  }

  function applyHubStatePayload(data) {
    if (!data) return;
    if (Array.isArray(data.pwas)) {
      var map = {};
      data.pwas.forEach(function (it) {
        if (it && it.id) map[it.id] = it;
      });
      state.pwasMap = map;
    }
    if (Array.isArray(data.folders)) state.folders = data.folders;
    if (Array.isArray(data.groups)) state.groups = data.groups;
  }

  function getCurrentSessionItem() {
    if (!state.session || !Array.isArray(state.session.items)) return null;
    var idx = state.session.currentIndex;
    if (idx < 0 || idx >= state.session.items.length) return null;
    return state.session.items[idx];
  }

  async function refreshHubMetadata() {
    var curBefore = getCurrentSessionItem();
    if (state.session && state.session.id) {
      var wsRes = await sendBg({
        type: 'HUBPWA_API_FETCH',
        path: '/api/work-sessions/' + encodeURIComponent(state.session.id) + '?includeMeta=1',
      });
      if (wsRes && wsRes.ok && wsRes.data) {
        var d = wsRes.data;
        if (d.session) state.session = d.session;
        if (d.itemsMeta && typeof d.itemsMeta === 'object') {
          state.pwasMap = Object.assign({}, state.pwasMap, d.itemsMeta);
        }
        if (Array.isArray(d.folders)) state.folders = d.folders;
        if (Array.isArray(d.groups)) state.groups = d.groups;
        if (Array.isArray(d.chromeProfiles)) state.profiles = d.chromeProfiles;
      }
    } else {
      var fallback = await sendBg({ type: 'HUBPWA_API_FETCH', path: '/api/state' });
      if (fallback && fallback.ok && fallback.data) applyHubStatePayload(fallback.data);
    }
    var curAfter = getCurrentSessionItem();
    var pwaAfter = curAfter ? state.pwasMap[curAfter.pwaId] || curAfter : null;
    if (pwaAfter && pwaAfter.icon && (!curBefore || curAfter.pwaId !== curBefore.pwaId || !state.iconDataUrl)) {
      var iconRes = await sendBg({ type: 'HUBPWA_FETCH_ICON', iconUrl: pwaAfter.icon });
      if (iconRes && iconRes.ok && iconRes.iconDataUrl) {
        state.iconDataUrl = iconRes.iconDataUrl;
      }
    }
    renderUI();
  }

  function collectElementDescriptor(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id === HOST_ID || shadowHost.contains(el)) {
      return { isHubPwaElement: true };
    }
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    var zIndex = cs ? parseInt(cs.zIndex, 10) || 0 : 0;
    var position = cs ? cs.position : '';
    var tagName = el.tagName ? el.tagName.toLowerCase() : '';
    var className = typeof el.className === 'string' ? el.className : '';
    var text = (el.innerText || el.textContent || '').slice(0, 600);
    var iframeEl = tagName === 'iframe' ? el : el.querySelector && el.querySelector('iframe');
    var iframeSrc = iframeEl ? iframeEl.getAttribute('src') || '' : '';
    var hasPassword = Boolean(el.querySelector && el.querySelector('input[type="password"]'));
    var inputCount = el.querySelectorAll ? el.querySelectorAll('input, textarea, select').length : 0;
    var hasForm = tagName === 'form' || Boolean(el.querySelector && el.querySelector('form'));
    var hasCloseButton = Boolean(
      el.querySelector &&
        el.querySelector('[class*="close"], [aria-label*="close" i], [aria-label*="fechar" i], .van-popup__close-icon, .el-dialog__close')
    );
    var hasImageBanner = Boolean(el.querySelector && el.querySelector('img'));
    var hasVueAttr = Array.prototype.some.call(el.attributes || [], function (attr) {
      return attr.name.indexOf('data-v-') === 0;
    });

    var matchedSelectors = [];
    var rules = (state.config && state.config.antipopup && state.config.antipopup.domainRules) || [];
    for (var i = 0; i < rules.length; i++) {
      try {
        if (rules[i].selector && el.matches && el.matches(rules[i].selector)) {
          matchedSelectors.push(rules[i].selector);
        }
      } catch (_e) {}
    }

    return {
      tagName: tagName,
      id: el.id || '',
      className: className,
      text: text,
      ariaLabel: el.getAttribute('aria-label') || '',
      role: el.getAttribute('role') || '',
      iframeSrc: iframeSrc,
      containsGameIframe: Boolean(iframeEl),
      isGameIframe: tagName === 'iframe',
      width: rect.width,
      height: rect.height,
      zIndex: zIndex,
      isFixedOrSticky: position === 'fixed' || position === 'sticky',
      isBackdrop: /(?:overlay|backdrop|mask)/i.test(className) || tagName === 'ion-backdrop',
      hasForm: hasForm,
      hasPasswordInput: hasPassword,
      inputCount: inputCount,
      hasCloseButton: hasCloseButton,
      hasImageBanner: hasImageBanner,
      hasVueAttr: hasVueAttr,
      matchedSelectors: matchedSelectors,
    };
  }

  function hideAdNodeWithUndo(el, decision) {
    if (!el || el.getAttribute('data-hubpwa-blocked') === '1') return;
    var prevDisplay = el.style.display;
    el.setAttribute('data-hubpwa-blocked', '1');
    el.style.setProperty('display', 'none', 'important');

    var relatedNodes = [el];
    if (decision.removeAssociatedBackdrop && el.previousElementSibling) {
      var prevDesc = collectElementDescriptor(el.previousElementSibling);
      if (prevDesc && prevDesc.isBackdrop && !HubPWAAntiPopupCore.shouldProtectElement(prevDesc, state.config)) {
        el.previousElementSibling.setAttribute('data-hubpwa-blocked', '1');
        relatedNodes.push(el.previousElementSibling);
        el.previousElementSibling.style.setProperty('display', 'none', 'important');
      }
    }

    var undoId = 'undo_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    var previewImg = el.querySelector && el.querySelector('img');
    var entry = {
      id: undoId,
      reason: decision.reason,
      framework: decision.framework,
      label: (el.innerText || el.className || el.tagName || 'Anúncio').trim().slice(0, 46),
      thumbnailSrc: previewImg ? previewImg.src : '',
      createdAt: Date.now(),
    };

    hiddenNodesByUndoId.set(
      undoId,
      relatedNodes.map(function (node) {
        return { node: node, prevDisplay: node === el ? prevDisplay : '' };
      })
    );
    undoStack.push(entry);
    state.blockedCount += 1;

    if (!state.config || !state.config.antipopup || state.config.antipopup.showBlockedThumbnail !== false) {
      state.recentThumbnails.unshift(entry);
      if (state.recentThumbnails.length > 3) state.recentThumbnails.length = 3;
      var duration = (state.config && state.config.antipopup && state.config.antipopup.thumbnailDurationMs) || 4500;
      setTimeout(function () {
        state.recentThumbnails = state.recentThumbnails.filter(function (t) {
          return t.id !== undoId;
        });
        renderUI();
      }, duration);
    }
    renderUI();
  }

  function restoreBlockedAd(undoId) {
    var entry = undoId ? undoStack.popById(undoId) : undoStack.pop();
    if (!entry) return;
    var records = hiddenNodesByUndoId.get(entry.id) || [];
    records.forEach(function (rec) {
      if (rec.node && rec.node.isConnected) {
        rec.node.removeAttribute('data-hubpwa-blocked');
        if (rec.prevDisplay) rec.node.style.display = rec.prevDisplay;
        else rec.node.style.removeProperty('display');
      }
    });
    hiddenNodesByUndoId.delete(entry.id);
    state.recentThumbnails = state.recentThumbnails.filter(function (t) {
      return t.id !== entry.id;
    });
    renderUI();
  }

  function scanAndFilterPopups() {
    if (!state.config || !document.body) return;
    var domain = location.hostname;
    if (HubPWAAntiPopupCore.isDomainPaused(domain, state.config)) return;

    var selectors = [
      '.van-popup',
      '.van-overlay',
      '.van-dialog',
      '.v-dialog__content',
      '.v-overlay',
      '.el-dialog__wrapper',
      '.el-overlay',
      '.q-dialog',
      'ion-modal',
      'ion-alert',
      'ion-backdrop',
      '[role="dialog"]',
      '[class*="popup"]',
      '[class*="modal"]',
      '[class*="overlay"]',
    ];
    var rules = (state.config.antipopup && state.config.antipopup.domainRules) || [];
    for (var r = 0; r < rules.length; r++) {
      if (rules[r].enabled !== false && HubPWAAntiPopupCore.normalizeDomain(rules[r].domain) === HubPWAAntiPopupCore.normalizeDomain(domain)) {
        selectors.push(rules[r].selector);
      }
    }

    var seen = new Set();
    selectors.forEach(function (sel) {
      try {
        var found = document.querySelectorAll(sel);
        for (var i = 0; i < found.length; i++) {
          var el = found[i];
          if (seen.has(el) || el.getAttribute('data-hubpwa-blocked') === '1') continue;
          seen.add(el);
          var desc = collectElementDescriptor(el);
          var decision = HubPWAAntiPopupCore.classifyPopupCandidate(desc, domain, state.config);
          if (decision.block) {
            hideAdNodeWithUndo(el, decision);
          }
        }
      } catch (_e) {}
    });
  }

  var lastContextSignature = '';

  function reportProviderContext() {
    var iframes = Array.prototype.map.call(document.querySelectorAll('iframe'), function (f) {
      return f.getAttribute('src') || '';
    });
    var sig = location.href + '::' + document.title + '::' + iframes.join('|');
    if (sig === lastContextSignature) return;
    lastContextSignature = sig;
    sendBg({
      type: 'HUBPWA_PG_SCAN',
      url: location.href,
      title: document.title,
      iframeUrls: iframes,
    }).then(function (res) {
      if (res && res.tabOrientation) {
        state.tabOrientation = res.tabOrientation;
        renderUI();
      }
    });
  }

  function startPickerMode() {
    state.pickerActive = true;
    renderUI();
    function onClick(e) {
      if (shadowHost.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      document.removeEventListener('click', onClick, true);
      state.pickerActive = false;

      var desc = collectElementDescriptor(e.target);
      if (desc && !HubPWAAntiPopupCore.shouldProtectElement(desc, state.config)) {
        var selector = HubPWAAntiPopupCore.buildCssSelectorForElement(desc);
        var domain = HubPWAAntiPopupCore.normalizeDomain(location.hostname);
        if (selector && domain && state.config) {
          var nextRules = (state.config.antipopup.domainRules || []).concat([
            {
              id: 'rule_' + Date.now(),
              domain: domain,
              selector: selector,
              label: desc.text ? desc.text.slice(0, 28) : selector,
              enabled: true,
              createdAt: new Date().toISOString(),
            },
          ]);
          state.config = Object.assign({}, state.config, {
            antipopup: Object.assign({}, state.config.antipopup, { domainRules: nextRules }),
          });
          sendBg({ type: 'HUBPWA_SAVE_CONFIG', config: state.config });
          hideAdNodeWithUndo(e.target, {
            block: true,
            reason: 'manual:' + selector,
            framework: 'rule',
            removeAssociatedBackdrop: true,
          });
        }
      }
      renderUI();
    }
    document.addEventListener('click', onClick, true);
  }

  function showSaveMessage(msg) {
    state.saveFeedback = msg;
    renderUI();
    setTimeout(function () {
      if (state.saveFeedback === msg) {
        state.saveFeedback = '';
        renderUI();
      }
    }, 2400);
  }

  function showTransientError(msg) {
    state.lastError = msg || '';
    renderUI();
    if (!msg) return;
    setTimeout(function () {
      if (state.lastError === msg) {
        state.lastError = '';
        renderUI();
      }
    }, 3200);
  }

  async function patchCurrentPWA(patch, feedbackText) {
    var cur = getCurrentSessionItem();
    if (!cur) return;
    var res = await sendBg({
      type: 'HUBPWA_API_FETCH',
      path: '/api/pwas/' + encodeURIComponent(cur.pwaId),
      options: {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
    });
    if (res && res.ok && res.data && res.data.item) {
      state.pwasMap[cur.pwaId] = res.data.item;
      if (patch.name) cur.name = res.data.item.name;
      if (patch.url) cur.url = res.data.item.url;
      if (patch.group && state.groups.indexOf(patch.group) === -1) {
        state.groups.push(patch.group);
      }
      if (feedbackText) showSaveMessage(feedbackText);
      else renderUI();
    }
  }

  function handleNavAction(action) {
    if (!state.session || !state.session.id) return;
    sendBg({ type: 'HUBPWA_NAVIGATE_SESSION', sessionId: state.session.id, action: action }).then(function (res) {
      var data = (res && res.data) || {};
      if (data.session) {
        state.session = data.session;
      }
      if (data.lastError) {
        showTransientError(data.lastError);
      } else if (res && res.error) {
        showTransientError(res.error);
      } else {
        renderUI();
      }
    });
  }

  function toggleHudExpanded(desired) {
    var nextVal = typeof desired === 'boolean' ? desired : !state.hudExpanded;
    state.hudExpanded = nextVal;
    if (!nextVal) {
      state.menuExpanded = false;
    }
    sendBg({ type: 'HUBPWA_SET_HUD_EXPANDED', expanded: nextVal });
    renderUI();
  }

  function renderUI() {
    if (!ensureShadowHostMounted()) return;
    uiRoot.innerHTML = '';

    var hasActiveSession = Boolean(
      state.isControlledTab && state.session && state.session.status === 'active'
    );

    if (hasActiveSession && !document.fullscreenElement) {
      var curItem = getCurrentSessionItem();
      var pwaData = curItem ? state.pwasMap[curItem.pwaId] || curItem : null;
      var totalItems = state.session.items.length;
      var posIdx = state.session.currentIndex >= 0 ? state.session.currentIndex + 1 : 0;
      var displayName = (pwaData && pwaData.name) || (curItem && curItem.name) || 'Sessão de Trabalho';
      var displayUrl = (pwaData && pwaData.url) || (curItem && curItem.url) || location.href;
      var domainText = getCleanDomainStr(displayUrl);
      var profileText = formatProfileBadge(state.session.profileDirectory);
      var accessedToday = Boolean(
        (pwaData && isAccessedDateToday(pwaData.lastAccessedDate)) ||
          (curItem && curItem.status === 'accessed')
      );
      var dotCls = accessedToday
        ? 'hp-status-dot hp-dot-accessed'
        : curItem && curItem.status === 'failed'
        ? 'hp-status-dot hp-dot-failed'
        : 'hp-status-dot hp-dot-pending';
      var statusCls = accessedToday
        ? 'hp-pill hp-pill-accessed'
        : curItem && curItem.status === 'failed'
        ? 'hp-pill hp-pill-failed'
        : 'hp-pill hp-pill-pending';
      var statusLabel = accessedToday
        ? 'Acessada'
        : curItem && curItem.status === 'failed'
        ? 'Falhou'
        : 'Pendente';
      var effectiveLastAccess =
        pwaData && pwaData.lastAccessedDate !== undefined
          ? pwaData.lastAccessedDate
          : curItem && curItem.status === 'accessed'
          ? curItem.lastVisitedAt || null
          : null;
      var lastAccessStr = formatLastAccessDash(effectiveLastAccess);
      var initials = String(displayName || 'P').trim().slice(0, 2).toUpperCase();
      var iconHtml = state.iconDataUrl
        ? '<img src="' + escapeHtml(state.iconDataUrl) + '" alt="" />'
        : escapeHtml(initials);
      var activeNotice = state.lastError || state.saveFeedback || '';

      if (!state.hudExpanded) {
        // Collapsed HUD Capsule (evolved directly from reference counter_overlay.js)
        var capWrap = document.createElement('div');
        capWrap.className = 'hp-capsule-wrap';
        capWrap.setAttribute('data-testid', 'work-session-hud-collapsed');
        capWrap.innerHTML =
          (activeNotice ? '<div class="hp-toast-notice">' + escapeHtml(activeNotice) + '</div>' : '') +
          '<div class="hp-capsule">' +
          '<span class="' + dotCls + '" title="' + escapeHtml(statusLabel) + '"></span>' +
          '<span class="hp-capsule-name" title="' + escapeHtml(displayName + ' · ' + domainText) + '">' + escapeHtml(displayName) + '</span>' +
          '<span class="hp-counter-badge" data-testid="work-session-counter" title="URL ' + posIdx + ' de ' + totalItems + '">' + posIdx + ' / ' + totalItems + '</span>' +
          '<button type="button" class="hp-btn hp-btn-icon" data-act="prev" title="Anterior (Alt+Shift+←)">◀</button>' +
          '<button type="button" class="hp-btn hp-btn-primary hp-btn-icon" data-act="next" title="Próximo (Alt+Shift+→)">▶</button>' +
          '<button type="button" class="hp-btn hp-btn-sm" data-act="expand" title="Expandir HUD">HUD ▴</button>' +
          '</div>';

        capWrap.addEventListener('click', function (ev) {
          var btn = ev.target && ev.target.closest('button');
          if (!btn) return;
          var act = btn.getAttribute('data-act');
          if (act === 'prev') handleNavAction('prev');
          else if (act === 'next') handleNavAction('next');
          else if (act === 'expand') toggleHudExpanded(true);
        });

        uiRoot.appendChild(capWrap);
      } else {
        // Expanded HUD Top Bar + Collapsible Control + Edit Drawer
        var topbar = document.createElement('header');
        topbar.className = 'hp-topbar';
        topbar.setAttribute('data-testid', 'work-session-persistent-topbar');
        topbar.innerHTML =
          '<div class="hp-top-left">' +
          '<div class="hp-icon-box">' + iconHtml + '</div>' +
          '<div class="hp-title-wrap">' +
          '<span class="hp-title">' + escapeHtml(displayName) + '</span>' +
          '<span class="hp-domain">' + escapeHtml(domainText) + '</span>' +
          '</div>' +
          '<span class="hp-pill hp-pill-profile">' + escapeHtml(profileText) + '</span>' +
          '<span class="hp-pill hp-pill-counter" data-testid="work-session-counter">' + posIdx + '/' + totalItems + '</span>' +
          '<span class="' + statusCls + '">' + escapeHtml(statusLabel) + '</span>' +
          '<span class="hp-last-access">Último: ' + escapeHtml(lastAccessStr) + '</span>' +
          '</div>' +
          '<div class="hp-top-right">' +
          '<button type="button" class="hp-btn" data-act="prev" title="Anterior (Alt+Shift+←)">◀ Anterior</button>' +
          '<button type="button" class="hp-btn hp-btn-primary" data-act="next" title="Próximo (Alt+Shift+→)">Próximo ▶</button>' +
          '<button type="button" class="hp-btn hp-btn-sky" data-act="list">Listagem</button>' +
          '<button type="button" class="hp-btn hp-btn-danger" data-act="end">Encerrar</button>' +
          '<button type="button" class="hp-btn" data-act="toggle-menu" aria-expanded="' + String(state.menuExpanded) + '">Editar &amp; Organizar ' + (state.menuExpanded ? '▴' : '▾') + '</button>' +
          '<button type="button" class="hp-btn hp-btn-sm" data-act="collapse" title="Recolher HUD para contador compacto">Recolher ▾</button>' +
          '</div>';

        topbar.addEventListener('click', function (ev) {
          var btn = ev.target && ev.target.closest('button');
          if (!btn) return;
          var act = btn.getAttribute('data-act');
          if (act === 'prev') handleNavAction('prev');
          else if (act === 'next') handleNavAction('next');
          else if (act === 'list') handleNavAction('list');
          else if (act === 'end') {
            sendBg({ type: 'HUBPWA_END_SESSION', sessionId: state.session.id }).then(function () {
              state.session = null;
              state.menuExpanded = false;
              state.lastError = '';
              renderUI();
            });
          } else if (act === 'toggle-menu') {
            state.menuExpanded = !state.menuExpanded;
            if (state.menuExpanded) {
              void refreshHubMetadata();
            }
            renderUI();
          } else if (act === 'collapse') {
            toggleHudExpanded(false);
          }
        });

        uiRoot.appendChild(topbar);

        if (activeNotice && !state.menuExpanded) {
          var noticeEl = document.createElement('div');
          noticeEl.className = 'hp-top-notice';
          noticeEl.textContent = activeNotice;
          uiRoot.appendChild(noticeEl);
        }

        // Expandable Edit & Organization Drawer
        if (state.menuExpanded) {
          var drawer = document.createElement('div');
          drawer.className = 'hp-drawer';
          var paused = Boolean(state.config && state.config.antipopup && state.config.antipopup.paused);
          var autoPG = Boolean(state.config && state.config.orientation && state.config.orientation.autoDetectPG);
          var orientMode = (state.tabOrientation && state.tabOrientation.effectiveMode) || 'normal';
          var flags = (pwaData && pwaData.flags) || {};
          var moneyDate = flags.moneyDate || '';

          var folderOptions =
            '<option value="">Sem Pasta (Raiz)</option>' +
            state.folders
              .map(function (f) {
                return (
                  '<option value="' +
                  escapeHtml(f.id) +
                  '"' +
                  (pwaData && pwaData.folderId === f.id ? ' selected' : '') +
                  '>' +
                  escapeHtml(f.name) +
                  '</option>'
                );
              })
              .join('');

          var groupListOptions = state.groups
            .map(function (g) {
              return '<option value="' + escapeHtml(g) + '"></option>';
            })
            .join('');

          var profileOptions =
            '<option value="">Sem perfil</option>' +
            state.profiles
              .map(function (p) {
                return (
                  '<option value="' +
                  escapeHtml(p.directory) +
                  '"' +
                  (pwaData && pwaData.profileDirectory === p.directory ? ' selected' : '') +
                  '>' +
                  escapeHtml(formatProfileBadge(p.directory) + (p.displayName ? ' (' + p.displayName + ')' : '')) +
                  '</option>'
                );
              })
              .join('');

          drawer.innerHTML =
            '<div class="hp-head"><div><strong>' +
            escapeHtml(displayName) +
            '</strong><div style="font-size:10px;color:#9ca3af;">Edição &amp; Organização · Sincronia imediata com Hub</div></div>' +
            '<button type="button" class="hp-btn hp-btn-sm" data-act="close-menu">✕</button></div>' +
            (state.saveFeedback ? '<div class="hp-feedback">' + escapeHtml(state.saveFeedback) + '</div>' : '') +
            (pwaData
              ? '<button type="button" class="hp-acc-btn" data-sec="edit"><span>Editar Dados, Grupo e Notas</span><span>' +
                (state.drawerSection === 'edit' ? '▾' : '▸') +
                '</span></button>' +
                (state.drawerSection === 'edit'
                  ? '<div class="hp-acc-body">' +
                    '<label class="hp-label">Nome<input class="hp-input" data-field="name" value="' + escapeHtml(pwaData.name) + '" /></label>' +
                    '<div class="hp-row" style="gap:6px;">' +
                    '<label class="hp-label" style="flex:1;">Grupo<input class="hp-input" list="hp-ext-groups" data-field="group" value="' + escapeHtml(pwaData.group || pwaData.category || 'Geral') + '" /><datalist id="hp-ext-groups">' + groupListOptions + '</datalist></label>' +
                    '<label class="hp-label" style="flex:1;">URL<input class="hp-input" data-field="url" value="' + escapeHtml(pwaData.url) + '" /></label>' +
                    '</div>' +
                    '<label class="hp-label">Anotações<textarea class="hp-textarea" rows="2" data-field="notes">' + escapeHtml(pwaData.notes) + '</textarea></label>' +
                    '<div class="hp-row" style="margin-top:8px;">' +
                    '<button type="button" class="hp-btn hp-btn-sm" data-act="toggle-pin">' + (pwaData.pinned ? '★ Fixada' : '☆ Fixar') + '</button>' +
                    '<button type="button" class="hp-btn hp-btn-sm" data-act="refresh-icon">Atualizar Ícone</button>' +
                    '<button type="button" class="hp-btn hp-btn-primary hp-btn-sm" data-act="save-pwa">Salvar Dados</button>' +
                    '</div></div>'
                  : '') +
                '<button type="button" class="hp-acc-btn" data-sec="folders"><span>Pastas</span><span>' +
                (state.drawerSection === 'folders' ? '▾' : '▸') +
                '</span></button>' +
                (state.drawerSection === 'folders'
                  ? '<div class="hp-acc-body">' +
                    '<div class="hp-row"><select class="hp-select" style="margin-top:0;flex:1;" data-field="folderId">' + folderOptions + '</select>' +
                    (pwaData.folderId ? '<button type="button" class="hp-btn hp-btn-danger hp-btn-sm" data-act="delete-folder">Excluir</button>' : '') +
                    '</div>' +
                    '<div class="hp-row" style="margin-top:6px;"><input class="hp-input" style="margin-top:0" placeholder="Nova pasta..." data-field="newFolder" />' +
                    '<button type="button" class="hp-btn hp-btn-sm" data-act="create-folder">Criar</button></div></div>'
                  : '') +
                '<button type="button" class="hp-acc-btn" data-sec="org"><span>Classificação, Temp. e Perfil</span><span>' +
                (state.drawerSection === 'org' ? '▾' : '▸') +
                '</span></button>' +
                (state.drawerSection === 'org'
                  ? '<div class="hp-acc-body">' +
                    '<label class="hp-label">Classificação (Estrelas)</label>' +
                    '<div class="hp-row" style="margin-top:4px;">' +
                    [0, 1, 2, 3, 4, 5]
                      .map(function (n) {
                        var active = Number(pwaData.rating || 0) === n;
                        return (
                          '<button type="button" class="hp-btn hp-btn-sm ' +
                          (active ? 'hp-btn-primary' : '') +
                          '" style="flex:1;justify-content:center;" data-rating="' +
                          n +
                          '">' +
                          n +
                          '★</button>'
                        );
                      })
                      .join('') +
                    '</div>' +
                    '<label class="hp-label">Temperatura</label>' +
                    '<div class="hp-row" style="margin-top:4px;">' +
                    [
                      { key: 'hot', label: 'Quente' },
                      { key: 'warm', label: 'Morno' },
                      { key: 'cold', label: 'Frio' },
                    ]
                      .map(function (t) {
                        var active = pwaData.temperature === t.key;
                        return (
                          '<button type="button" class="hp-btn hp-btn-sm ' +
                          (active ? 'hp-btn-primary' : '') +
                          '" style="flex:1;justify-content:center;" data-temp="' +
                          t.key +
                          '">' +
                          t.label +
                          '</button>'
                        );
                      })
                      .join('') +
                    '</div>' +
                    '<label class="hp-label">Perfil (não altera janela atual)<select class="hp-select" data-field="profileDirectory">' +
                    profileOptions +
                    '</select></label></div>'
                  : '') +
                '<button type="button" class="hp-acc-btn" data-sec="access"><span>Acesso e Marcações (COM, RB, BON, $)</span><span>' +
                (state.drawerSection === 'access' ? '▾' : '▸') +
                '</span></button>' +
                (state.drawerSection === 'access'
                  ? '<div class="hp-acc-body">' +
                    '<div class="hp-row"><span>Total de acessos: <strong>' + (pwaData.accessCount || 0) + '</strong></span>' +
                    '<button type="button" class="hp-btn hp-btn-sm" data-act="toggle-access">' + (accessedToday ? 'Marcar Pendente' : 'Marcar Acessada') + '</button></div>' +
                    '<div class="hp-row" style="margin-top:4px;gap:6px;">' +
                    '<button type="button" class="hp-btn hp-btn-primary hp-btn-sm" style="flex:1;justify-content:center;" data-act="confirm-nav">Confirmar Acesso</button>' +
                    '<button type="button" class="hp-btn hp-btn-danger hp-btn-sm" style="flex:1;justify-content:center;" data-act="fail-nav">Marcar Falha</button></div>' +
                    '<label class="hp-label">$ Data (DD/MM)</label>' +
                    '<div class="hp-row" style="margin-top:4px;"><input class="hp-input" style="margin-top:0;flex:1;" maxlength="5" placeholder="DD/MM" data-field="moneyDate" value="' + escapeHtml(moneyDate) + '" />' +
                    '<button type="button" class="hp-btn hp-btn-sm" data-act="save-money-date">Aplicar $</button></div>' +
                    '<label class="hp-label">Marcações Diárias</label>' +
                    '<div style="display:flex;flex-direction:column;gap:4px;margin-top:4px;">' +
                    ['com', 'rb', 'bon']
                      .map(function (fk) {
                        var st = getDailyFlagState(pwaData, fk);
                        return (
                          '<div class="hp-row" style="margin-bottom:0;">' +
                          '<strong style="width:40px;text-transform:uppercase;">' + fk + '</strong>' +
                          '<div style="display:flex;gap:4px;">' +
                          '<button type="button" class="hp-btn hp-btn-sm ' + (st === 'check' ? 'hp-btn-primary' : '') + '" data-flag-key="' + fk + '" data-flag-val="check">✓</button>' +
                          '<button type="button" class="hp-btn hp-btn-sm ' + (st === 'x' ? 'hp-btn-danger' : '') + '" data-flag-key="' + fk + '" data-flag-val="x">✕</button>' +
                          '<button type="button" class="hp-btn hp-btn-sm" data-flag-key="' + fk + '" data-flag-val="clear">Limpar</button>' +
                          '</div></div>'
                        );
                      })
                      .join('') +
                    '</div></div>'
                  : '')
              : '') +
            '<button type="button" class="hp-acc-btn" data-sec="ext"><span>Orientação &amp; Antipopup (' + escapeHtml(orientMode) + ')</span><span>' +
            (state.drawerSection === 'ext' ? '▾' : '▸') +
            '</span></button>' +
            (state.drawerSection === 'ext'
              ? '<div class="hp-acc-body"><div class="hp-row">' +
                '<button type="button" class="hp-btn hp-btn-sm ' + (orientMode === 'normal' ? 'hp-btn-primary' : '') + '" style="flex:1;justify-content:center;" data-orient="normal">Normal</button>' +
                '<button type="button" class="hp-btn hp-btn-sm ' + (orientMode === 'portrait' ? 'hp-btn-primary' : '') + '" style="flex:1;justify-content:center;" data-orient="portrait">Retrato</button>' +
                '<button type="button" class="hp-btn hp-btn-sm ' + (orientMode === 'landscape' ? 'hp-btn-primary' : '') + '" style="flex:1;justify-content:center;" data-orient="landscape">Paisagem</button>' +
                '</div><div class="hp-row">' +
                '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-act="toggle-touch">' + (state.tabOrientation.touchEmulation ? 'Toque: Sim' : 'Toque: Não') + '</button>' +
                '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-act="toggle-autopg">' + (autoPG ? 'Auto PG: Sim' : 'Auto PG: Não') + '</button>' +
                '</div><div class="hp-row">' +
                '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-act="toggle-pause">' + (paused ? 'Retomar Antipopup' : 'Pausar Antipopup') + '</button>' +
                '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-act="toggle-panel">Painel In-Page</button>' +
                '</div><div class="hp-row">' +
                '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-act="undo-ad">Desfazer (' + undoStack.size() + ')</button>' +
                '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-act="pick-ad">' + (state.pickerActive ? 'Clique no anúncio...' : 'Bloquear anúncio') + '</button>' +
                '</div></div>'
              : '');

          drawer.addEventListener('click', function (ev) {
            var btn = ev.target && ev.target.closest('button');
            if (!btn) return;
            var sec = btn.getAttribute('data-sec');
            var act = btn.getAttribute('data-act');
            var orient = btn.getAttribute('data-orient');
            var ratingVal = btn.getAttribute('data-rating');
            var tempVal = btn.getAttribute('data-temp');
            var flagKey = btn.getAttribute('data-flag-key');
            var flagVal = btn.getAttribute('data-flag-val');

            if (sec) {
              state.drawerSection = state.drawerSection === sec ? null : sec;
              renderUI();
            } else if (act === 'close-menu') {
              state.menuExpanded = false;
              renderUI();
            } else if (act === 'save-pwa') {
              var nameInput = drawer.querySelector('[data-field="name"]');
              var groupInput = drawer.querySelector('[data-field="group"]');
              var urlInput = drawer.querySelector('[data-field="url"]');
              var notesInput = drawer.querySelector('[data-field="notes"]');
              void patchCurrentPWA(
                {
                  name: nameInput ? nameInput.value.trim() : undefined,
                  group: groupInput ? groupInput.value.trim() : undefined,
                  category: groupInput ? groupInput.value.trim() : undefined,
                  url: urlInput ? urlInput.value.trim() : undefined,
                  notes: notesInput ? notesInput.value : undefined,
                },
                'Dados salvos no Hub.'
              );
            } else if (act === 'toggle-pin' && pwaData) {
              void patchCurrentPWA({ pinned: !pwaData.pinned }, !pwaData.pinned ? 'PWA fixada.' : 'PWA desafixada.');
            } else if (act === 'refresh-icon' && pwaData) {
              sendBg({
                type: 'HUBPWA_API_FETCH',
                path: '/api/pwas/refresh-icons',
                options: {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ ids: [pwaData.id] }),
                },
              }).then(function () {
                state.iconDataUrl = '';
                void refreshHubMetadata();
                showSaveMessage('Ícone atualizado.');
              });
            } else if (act === 'create-folder') {
              var nf = drawer.querySelector('[data-field="newFolder"]');
              if (nf && nf.value.trim()) {
                sendBg({
                  type: 'HUBPWA_API_FETCH',
                  path: '/api/folders',
                  options: {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: nf.value.trim() }),
                  },
                }).then(function (r) {
                  if (r && r.ok && r.data && r.data.folder) {
                    state.folders.push(r.data.folder);
                    void patchCurrentPWA({ folderId: r.data.folder.id }, 'Pasta criada e atribuída.');
                  }
                });
              }
            } else if (act === 'delete-folder' && pwaData && pwaData.folderId) {
              var delId = pwaData.folderId;
              sendBg({
                type: 'HUBPWA_API_FETCH',
                path: '/api/folders/' + encodeURIComponent(delId),
                options: { method: 'DELETE' },
              }).then(function () {
                state.folders = state.folders.filter(function (f) { return f.id !== delId; });
                if (pwaData) pwaData.folderId = null;
                showSaveMessage('Pasta excluída.');
              });
            } else if (ratingVal !== null) {
              void patchCurrentPWA({ rating: Number(ratingVal) }, 'Classificação atualizada.');
            } else if (tempVal && pwaData) {
              var nextTemp = pwaData.temperature === tempVal ? null : tempVal;
              void patchCurrentPWA({ temperature: nextTemp }, 'Temperatura atualizada.');
            } else if (act === 'toggle-access') {
              void patchCurrentPWA({ toggleAccessedToday: true }, 'Status atualizado.');
            } else if ((act === 'confirm-nav' || act === 'fail-nav') && state.session && curItem) {
              var isOkNav = act === 'confirm-nav';
              sendBg({
                type: 'HUBPWA_API_FETCH',
                path: '/api/work-sessions/' + encodeURIComponent(state.session.id) + '/record-navigation',
                options: {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    pwaId: curItem.pwaId,
                    index: state.session.currentIndex,
                    profileDirectory: state.session.profileDirectory,
                    ok: isOkNav,
                    finalUrl: location.href,
                    errorMessage: isOkNav ? undefined : 'Falha manual',
                  }),
                },
              }).then(function (r) {
                if (r && r.ok && r.data) {
                  if (r.data.session) state.session = r.data.session;
                  if (r.data.item && r.data.item.id) state.pwasMap[r.data.item.id] = r.data.item;
                  showSaveMessage(isOkNav ? 'Acesso confirmado.' : 'Falha registrada.');
                }
              });
            } else if (act === 'save-money-date' && pwaData) {
              var mdInput = drawer.querySelector('[data-field="moneyDate"]');
              var val = normalizeMoneyDateInput(mdInput ? mdInput.value : '');
              if (mdInput) mdInput.value = val;
              void patchCurrentPWA(
                { flags: Object.assign({}, pwaData.flags || {}, { moneyDate: val }) },
                'Data ($) atualizada.'
              );
            } else if (flagKey && flagVal && pwaData) {
              var dField = flagKey === 'com' ? 'comDate' : flagKey === 'rb' ? 'rbDate' : 'bonDate';
              var sField = flagKey === 'com' ? 'comState' : flagKey === 'rb' ? 'rbState' : 'bonState';
              var today = getTodayLocalStr();
              var patchFlags = Object.assign({}, pwaData.flags || {});
              patchFlags[dField] = flagVal === 'clear' ? null : today;
              patchFlags[sField] = flagVal === 'clear' ? null : flagVal;
              void patchCurrentPWA({ flags: patchFlags }, 'Marcação atualizada.');
            } else if (act === 'toggle-pause' && state.config) {
              state.config.antipopup.paused = !state.config.antipopup.paused;
              sendBg({ type: 'HUBPWA_SAVE_CONFIG', config: state.config }).then(function () {
                if (!state.config.antipopup.paused) scanAndFilterPopups();
                renderUI();
              });
            } else if (act === 'toggle-autopg' && state.config) {
              state.config.orientation.autoDetectPG = !state.config.orientation.autoDetectPG;
              sendBg({ type: 'HUBPWA_SAVE_CONFIG', config: state.config }).then(function () {
                renderUI();
              });
            } else if (act === 'toggle-touch') {
              sendBg({ type: 'HUBPWA_SET_TAB_TOUCH', enabled: !state.tabOrientation.touchEmulation }).then(function (r) {
                if (r && r.tabOrientation) {
                  state.tabOrientation = r.tabOrientation;
                  renderUI();
                }
              });
            } else if (act === 'toggle-panel') {
              state.panelVisible = !state.panelVisible;
              renderUI();
            } else if (act === 'undo-ad') {
              restoreBlockedAd();
            } else if (act === 'pick-ad') {
              startPickerMode();
            } else if (orient) {
              sendBg({ type: 'HUBPWA_SET_TAB_ORIENTATION', mode: orient }).then(function (r) {
                if (r && r.tabOrientation) {
                  state.tabOrientation = r.tabOrientation;
                  renderUI();
                }
              });
            }
          });

          drawer.addEventListener('change', function (ev) {
            var sel = ev.target;
            if (!sel) return;
            var field = sel.getAttribute('data-field');
            if (field === 'folderId') {
              void patchCurrentPWA({ folderId: sel.value || null }, 'Pasta atualizada.');
            } else if (field === 'profileDirectory') {
              void patchCurrentPWA({ profileDirectory: sel.value || null }, 'Perfil da PWA atualizado.');
            }
          });

          uiRoot.appendChild(drawer);
        }
      }
    }

    // In-page Orientation & Antipopup Panel (Alt+Shift+O)
    if (state.panelVisible) {
      var panel = document.createElement('div');
      panel.className = 'hp-panel';
      var isPaused = Boolean(state.config && state.config.antipopup && state.config.antipopup.paused);
      panel.innerHTML =
        '<div class="hp-head"><strong>Orientação &amp; Antipopup</strong>' +
        '<button type="button" class="hp-btn hp-btn-sm" data-p="close">Ocultar</button></div>' +
        '<button type="button" class="hp-acc-btn" data-psec="orientation"><span>Orientação (' + escapeHtml(state.tabOrientation.effectiveMode) + ')</span><span>' + (state.panelSection === 'orientation' ? '▾' : '▸') + '</span></button>' +
        (state.panelSection === 'orientation'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-po="normal">Normal</button>' +
            '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-po="portrait">Retrato</button>' +
            '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-po="landscape">Paisagem</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn hp-btn-sm" style="width:100%;justify-content:center;" data-p="touch">' +
            (state.tabOrientation.touchEmulation ? 'Toque: Ativo' : 'Toque: Desativado') + '</button>' +
            '</div></div>'
          : '') +
        '<button type="button" class="hp-acc-btn" data-psec="antipopup"><span>Antipopup (' + (isPaused ? 'Pausado' : 'Ativo') + ')</span><span>' + (state.panelSection === 'antipopup' ? '▾' : '▸') + '</span></button>' +
        (state.panelSection === 'antipopup'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-p="pause">' + (isPaused ? 'Retomar' : 'Pausar') + '</button>' +
            '<button type="button" class="hp-btn hp-btn-sm" style="flex:1;justify-content:center;" data-p="undo">Desfazer (' + undoStack.size() + ')</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn hp-btn-sm" style="width:100%;justify-content:center;" data-p="pick">' +
            (state.pickerActive ? 'Clique no anúncio na página...' : 'Selecionar anúncio manualmente') + '</button>' +
            '</div></div>'
          : '');

      panel.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest('button');
        if (!btn) return;
        var psec = btn.getAttribute('data-psec');
        var pAct = btn.getAttribute('data-p');
        var pOrient = btn.getAttribute('data-po');
        if (psec) {
          state.panelSection = state.panelSection === psec ? null : psec;
          renderUI();
        } else if (pAct === 'close') {
          state.panelVisible = false;
          renderUI();
        } else if (pOrient) {
          sendBg({ type: 'HUBPWA_SET_TAB_ORIENTATION', mode: pOrient }).then(function (r) {
            if (r && r.tabOrientation) {
              state.tabOrientation = r.tabOrientation;
              renderUI();
            }
          });
        } else if (pAct === 'touch') {
          sendBg({ type: 'HUBPWA_SET_TAB_TOUCH', enabled: !state.tabOrientation.touchEmulation }).then(function (r) {
            if (r && r.tabOrientation) {
              state.tabOrientation = r.tabOrientation;
              renderUI();
            }
          });
        } else if (pAct === 'pause' && state.config) {
          state.config.antipopup.paused = !state.config.antipopup.paused;
          sendBg({ type: 'HUBPWA_SAVE_CONFIG', config: state.config }).then(function () {
            if (!state.config.antipopup.paused) scanAndFilterPopups();
            renderUI();
          });
        } else if (pAct === 'pick') {
          startPickerMode();
        } else if (pAct === 'undo') {
          restoreBlockedAd();
        }
      });

      uiRoot.appendChild(panel);
    }

    // Temporary Blocked-Ad Thumbnails with Restore button
    if (state.recentThumbnails.length > 0) {
      var thumbs = document.createElement('div');
      thumbs.className = 'hp-thumbs';
      state.recentThumbnails.forEach(function (entry) {
        var item = document.createElement('div');
        item.className = 'hp-thumb';
        item.innerHTML =
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Bloqueado: ' +
          escapeHtml(entry.label) +
          '</span>';
        var rBtn = document.createElement('button');
        rBtn.type = 'button';
        rBtn.className = 'hp-btn hp-btn-primary hp-btn-sm';
        rBtn.textContent = 'Restaurar';
        rBtn.addEventListener('click', function () {
          restoreBlockedAd(entry.id);
        });
        item.appendChild(rBtn);
        thumbs.appendChild(item);
      });
      uiRoot.appendChild(thumbs);
    }
  }

  async function refreshBootstrap() {
    var ticket = ++renderGeneration;
    var res = await sendBg({
      type: 'HUBPWA_GET_BOOTSTRAP',
      url: location.href,
      title: document.title,
      iframeUrls: Array.prototype.map.call(document.querySelectorAll('iframe'), function (f) {
        return f.getAttribute('src') || '';
      }),
    });
    if (ticket !== renderGeneration) return;
    if (res && res.ok) {
      state.tabId = res.tabId || state.tabId;
      state.isControlledTab = Boolean(res.isControlledTab);
      if (typeof res.hudExpanded === 'boolean') state.hudExpanded = res.hudExpanded;
      state.hubOrigin = res.hubOrigin || state.hubOrigin;
      state.config = res.config || null;
      state.session = res.session || null;
      if (res.lastError) showTransientError(res.lastError);
      if (res.hubState) applyHubStatePayload(res.hubState);
      if (Array.isArray(res.profiles) && res.profiles.length > 0) state.profiles = res.profiles;
      if (res.iconDataUrl) state.iconDataUrl = res.iconDataUrl;
      state.panelVisible = Boolean(res.config && res.config.panelVisible);
      if (res.tabOrientation) state.tabOrientation = res.tabOrientation;
    }
    renderUI();
    scanAndFilterPopups();
  }

  document.addEventListener('fullscreenchange', function () {
    renderUI();
  });

  // Keyboard shortcuts fallback inside content pages (skipping when user is typing in any input)
  window.addEventListener('keydown', function (e) {
    if (!e.altKey || !e.shiftKey) return;
    if (isTypingInPage()) return;
    if (e.key === 'O' || e.key === 'o') {
      e.preventDefault();
      state.panelVisible = !state.panelVisible;
      renderUI();
    } else if (e.key === 'ArrowRight' && state.session && state.isControlledTab) {
      e.preventDefault();
      handleNavAction('next');
    } else if (e.key === 'ArrowLeft' && state.session && state.isControlledTab) {
      e.preventDefault();
      handleNavAction('prev');
    }
  });

  // Reactive storage listener (same mechanism as counter_overlay.js)
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (changes[STORAGE_HUD_EXPANDED_KEY]) {
        state.hudExpanded = Boolean(changes[STORAGE_HUD_EXPANDED_KEY].newValue);
        renderUI();
      }
      if (changes[STORAGE_CONFIG_KEY] && changes[STORAGE_CONFIG_KEY].newValue) {
        state.config = changes[STORAGE_CONFIG_KEY].newValue;
        renderUI();
      }
      if (changes[STORAGE_SESSION_KEY]) {
        var nextBinding = changes[STORAGE_SESSION_KEY].newValue;
        if (!nextBinding) {
          state.session = null;
          state.isControlledTab = false;
          state.menuExpanded = false;
          state.lastError = '';
          renderUI();
        } else {
          state.isControlledTab = Boolean(
            !nextBinding.tabId || !state.tabId || nextBinding.tabId === state.tabId
          );
          if (state.isControlledTab && nextBinding.sessionSnapshot) {
            state.session = nextBinding.sessionSnapshot;
          }
          if (state.isControlledTab && nextBinding.lastError) {
            showTransientError(nextBinding.lastError);
          } else {
            renderUI();
          }
        }
      }
    });
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'HUBPWA_TOGGLE_PANEL') {
      state.panelVisible = !state.panelVisible;
      renderUI();
    } else if (msg.type === 'HUBPWA_ORIENTATION_UPDATED' && msg.tabState) {
      state.tabOrientation = msg.tabState;
      renderUI();
    } else if (msg.type === 'HUBPWA_METADATA_READY') {
      if (msg.session) state.session = msg.session;
      if (msg.itemsMeta && typeof msg.itemsMeta === 'object') {
        state.pwasMap = Object.assign({}, state.pwasMap, msg.itemsMeta);
      }
      if (Array.isArray(msg.folders)) state.folders = msg.folders;
      if (Array.isArray(msg.groups)) state.groups = msg.groups;
      if (Array.isArray(msg.profiles)) state.profiles = msg.profiles;
      if (msg.iconDataUrl) state.iconDataUrl = msg.iconDataUrl;
      renderUI();
    } else if (msg.type === 'HUBPWA_HUB_SYNC_EVENT') {
      void refreshHubMetadata();
    } else if (msg.type === 'HUBPWA_SESSION_UPDATED') {
      if (msg.session) state.session = msg.session;
      if (msg.updatedPwa && msg.updatedPwa.id) {
        state.pwasMap[msg.updatedPwa.id] = msg.updatedPwa;
      }
      renderUI();
    } else if (msg.type === 'HUBPWA_SESSION_ENDED') {
      state.session = null;
      state.isControlledTab = false;
      state.menuExpanded = false;
      state.lastError = '';
      renderUI();
    }
  });

  // Initial bootstrap + auto-recheck on DOMContentLoaded / SPA mutations
  void refreshBootstrap();

  observer = new MutationObserver(function () {
    if (!shadowHost.isConnected) {
      ensureShadowHostMounted();
      renderUI();
    }
    if (mutationTimer) clearTimeout(mutationTimer);
    mutationTimer = setTimeout(function () {
      scanAndFilterPopups();
      reportProviderContext();
    }, 220);
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      ensureShadowHostMounted();
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
        scanAndFilterPopups();
      }
      renderUI();
    });
  }
})();

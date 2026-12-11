/* global chrome, HubPWAOrientationCore, HubPWAAntiPopupCore */
(function () {
  'use strict';

  // Skip duplicating UI inside the HubPWA web app itself (which renders the full React WorkPage & FloatingWorkMenu)
  var isHubAppPage =
    Boolean(document.getElementById('root')) &&
    (location.hostname === '127.0.0.1' ||
      location.hostname === 'localhost' ||
      Boolean(document.querySelector('[data-testid="control-toolbar"], [data-testid="work-session-page"]')));

  if (isHubAppPage) {
    // Bridge HubPWA window <-> extension background service worker
    try {
      chrome.runtime.sendMessage(
        {
          type: 'HUBPWA_REGISTER_ORIGIN',
          origin: location.origin,
        },
        function () {
          void chrome.runtime.lastError;
        }
      );
      var params = new URLSearchParams(location.search);
      var wsId = params.get('workSession');
      if (wsId) {
        chrome.runtime.sendMessage(
          {
            type: 'HUBPWA_BIND_WORK_TAB',
            sessionId: wsId,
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

  // External site execution: Orientation + Antipopup + Persistent Floating Menu & Alt+Shift+O Panel
  var HOST_ID = 'hubpwa-ext-shadow-host';
  if (document.getElementById(HOST_ID)) return;

  var state = {
    hubOrigin: 'http://127.0.0.1:3030',
    config: null,
    session: null,
    tabOrientation: { effectiveMode: 'normal', touchEmulation: true, autoRestoredForPG: false, providerFamily: 'lobby' },
    pwasMap: {},
    folders: [],
    profiles: [],
    menuExpanded: false,
    drawerSection: null, // 'nav' | 'access' | 'edit' | 'folders' | 'org' | 'ext' | null
    panelVisible: false,
    panelSection: null, // 'orientation' | 'antipopup' | 'actions' | null
    pickerActive: false,
    blockedCount: 0,
    recentThumbnails: [],
  };

  var undoStack = HubPWAAntiPopupCore.createUndoStack(30);
  var hiddenNodesByUndoId = new Map();
  var mutationTimer = null;
  var observer = null;

  var shadowHost = document.createElement('div');
  shadowHost.id = HOST_ID;
  shadowHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  document.documentElement.appendChild(shadowHost);
  var shadow = shadowHost.attachShadow({ mode: 'open' });

  var styleEl = document.createElement('style');
  styleEl.textContent = [
    ':host { all: initial; font-family: system-ui, -apple-system, sans-serif; color: #f5f5f5; }',
    '* { box-sizing: border-box; }',
    '.hp-fab { position: fixed; pointer-events: auto; height: 40px; padding: 0 12px; border-radius: 12px; background: #12151c; border: 1.5px solid rgba(52,211,153,0.65); color: #34d399; display: flex; align-items: center; gap: 6px; cursor: grab; box-shadow: 0 10px 28px rgba(0,0,0,0.55); font-weight: 700; font-size: 12px; user-select: none; }',
    '.hp-fab:hover { border-color: #34d399; background: #171c26; }',
    '.hp-drawer { position: fixed; pointer-events: auto; width: 320px; max-width: calc(100vw - 24px); max-height: 78vh; overflow-y: auto; background: #121318; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; box-shadow: 0 20px 50px rgba(0,0,0,0.75); padding: 6px 0; font-size: 12px; color: #e5e5e5; }',
    '.hp-panel { position: fixed; right: 16px; bottom: 16px; pointer-events: auto; width: 300px; max-width: calc(100vw - 24px); background: #121318; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; box-shadow: 0 18px 45px rgba(0,0,0,0.75); padding: 6px 0; font-size: 12px; color: #e5e5e5; }',
    '.hp-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 12px 8px; border-bottom: 1px solid rgba(255,255,255,0.08); }',
    '.hp-acc-btn { width: 100%; background: transparent; border: none; border-bottom: 1px solid rgba(255,255,255,0.06); color: #f5f5f5; padding: 8px 12px; font-size: 12px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; cursor: pointer; text-align: left; }',
    '.hp-acc-btn:hover { background: rgba(255,255,255,0.05); }',
    '.hp-acc-body { padding: 8px 12px 10px; background: rgba(12,13,17,0.7); border-bottom: 1px solid rgba(255,255,255,0.06); }',
    '.hp-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }',
    '.hp-row:last-child { margin-bottom: 0; }',
    '.hp-btn { background: #1b1f29; border: 1px solid rgba(255,255,255,0.12); color: #e5e5e5; border-radius: 6px; padding: 5px 8px; font-size: 11px; cursor: pointer; font-weight: 600; }',
    '.hp-btn:hover { background: #262b38; color: #fff; }',
    '.hp-btn-primary { background: #34d399; color: #090b0f; border-color: #34d399; }',
    '.hp-btn-primary:hover { background: #6ee7b7; }',
    '.hp-btn-danger { background: rgba(244,63,94,0.14); border-color: rgba(244,63,94,0.45); color: #fda4af; }',
    '.hp-input, .hp-select, .hp-textarea { width: 100%; background: #0a0b0f; border: 1px solid rgba(255,255,255,0.12); color: #f5f5f5; border-radius: 6px; padding: 5px 8px; font-size: 11px; margin-top: 3px; }',
    '.hp-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: #9ca3af; font-weight: 700; display: block; margin-top: 6px; }',
    '.hp-thumbs { position: fixed; left: 16px; bottom: 16px; pointer-events: auto; display: flex; flex-direction: column; gap: 6px; max-width: 260px; }',
    '.hp-thumb { background: rgba(17,19,25,0.95); border: 1px solid rgba(244,63,94,0.45); border-radius: 8px; padding: 7px 9px; font-size: 11px; display: flex; align-items: center; justify-content: space-between; gap: 8px; box-shadow: 0 8px 20px rgba(0,0,0,0.55); }',
  ].join('\n');
  shadow.appendChild(styleEl);

  var uiRoot = document.createElement('div');
  shadow.appendChild(uiRoot);

  function escapeHtml(val) {
    return String(val || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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

  async function refreshHubMetadata() {
    var stRes = await sendBg({ type: 'HUBPWA_API_FETCH', path: '/api/state' });
    if (stRes && stRes.ok && stRes.data) {
      if (Array.isArray(stRes.data.pwas)) {
        var map = {};
        stRes.data.pwas.forEach(function (it) {
          if (it && it.id) map[it.id] = it;
        });
        state.pwasMap = map;
      }
      if (Array.isArray(stRes.data.folders)) {
        state.folders = stRes.data.folders;
      }
    }
    var profRes = await sendBg({ type: 'HUBPWA_API_FETCH', path: '/api/chrome-profiles' });
    if (profRes && profRes.ok && profRes.data && Array.isArray(profRes.data.profiles)) {
      state.profiles = profRes.data.profiles;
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

  function getCurrentSessionItem() {
    if (!state.session || !Array.isArray(state.session.items)) return null;
    var idx = state.session.currentIndex;
    if (idx < 0 || idx >= state.session.items.length) return null;
    return state.session.items[idx];
  }

  async function patchCurrentPWA(patch) {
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
      renderUI();
    }
  }

  function renderUI() {
    uiRoot.innerHTML = '';
    var pos = (state.config && state.config.floatingMenuPosition) || { x: 24, y: 84 };
    var leftPx = Math.max(8, Math.min(window.innerWidth - 64, Number(pos.x) || 24));
    var topPx = Math.max(8, Math.min(window.innerHeight - 64, Number(pos.y) || 84));

    // 1. Minimalist Collapsed Floating Trigger
    var fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'hp-fab';
    fab.title = 'Menu flutuante HubPWA (arraste ou clique para expandir)';
    fab.style.left = leftPx + 'px';
    fab.style.top = topPx + 'px';
    var counterStr = state.session
      ? String((state.session.currentIndex >= 0 ? state.session.currentIndex + 1 : 0)) + '/' + String(state.session.items.length)
      : 'Hub';
    fab.innerHTML = '<span>' + escapeHtml(counterStr) + '</span><span>▾</span>';

    var dragState = { active: false, moved: false, startX: 0, startY: 0, origX: leftPx, origY: topPx };
    fab.addEventListener('mousedown', function (e) {
      dragState = { active: true, moved: false, startX: e.clientX, startY: e.clientY, origX: leftPx, origY: topPx };
      function onMove(ev) {
        if (!dragState.active) return;
        var dx = ev.clientX - dragState.startX;
        var dy = ev.clientY - dragState.startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragState.moved = true;
        var nx = Math.max(8, Math.min(window.innerWidth - 64, dragState.origX + dx));
        var ny = Math.max(8, Math.min(window.innerHeight - 64, dragState.origY + dy));
        fab.style.left = nx + 'px';
        fab.style.top = ny + 'px';
      }
      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        dragState.active = false;
        if (dragState.moved && state.config) {
          state.config.floatingMenuPosition = {
            x: parseInt(fab.style.left, 10) || 24,
            y: parseInt(fab.style.top, 10) || 84,
          };
          sendBg({ type: 'HUBPWA_SAVE_CONFIG', config: state.config });
        } else {
          state.menuExpanded = !state.menuExpanded;
          if (state.menuExpanded) {
            void refreshHubMetadata();
          }
          renderUI();
        }
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    uiRoot.appendChild(fab);

    // 2. Expanded Floating Drawer with Expandable Menus (all collapsed by default)
    if (state.menuExpanded) {
      var drawer = document.createElement('div');
      drawer.className = 'hp-drawer';
      drawer.style.left = Math.min(leftPx, Math.max(12, window.innerWidth - 336)) + 'px';
      drawer.style.top = Math.min(topPx + 48, Math.max(12, window.innerHeight - 440)) + 'px';

      var curItem = getCurrentSessionItem();
      var pwaData = curItem ? state.pwasMap[curItem.pwaId] || curItem : null;
      var totalItems = state.session ? state.session.items.length : 0;
      var posIdx = state.session && state.session.currentIndex >= 0 ? state.session.currentIndex + 1 : 0;
      var paused = Boolean(state.config && state.config.antipopup && state.config.antipopup.paused);

      var folderOptions = '<option value="">Sem Pasta (Raiz)</option>' +
        state.folders.map(function (f) {
          return '<option value="' + escapeHtml(f.id) + '"' + (pwaData && pwaData.folderId === f.id ? ' selected' : '') + '>' + escapeHtml(f.name) + '</option>';
        }).join('');

      var profileOptions = '<option value="">Sem perfil</option>' +
        state.profiles.map(function (p) {
          return '<option value="' + escapeHtml(p.directory) + '"' + (pwaData && pwaData.profileDirectory === p.directory ? ' selected' : '') + '>' + escapeHtml(p.displayName || p.directory) + '</option>';
        }).join('');

      drawer.innerHTML =
        '<div class="hp-head"><div><strong>' + escapeHtml(pwaData ? pwaData.name : 'Menu HubPWA') + '</strong>' +
        '<div style="font-size:10px;color:#9ca3af;">' + (state.session ? escapeHtml(state.session.profileDirectory) + ' · ' + posIdx + '/' + totalItems : 'Página avulsa') + '</div></div>' +
        '<button type="button" class="hp-btn" data-act="close-menu">✕</button></div>' +

        (state.session
          ? '<button type="button" class="hp-acc-btn" data-sec="nav"><span>Navegação da Fila (' + posIdx + '/' + totalItems + ')</span><span>' + (state.drawerSection === 'nav' ? '▾' : '▸') + '</span></button>' +
            (state.drawerSection === 'nav'
              ? '<div class="hp-acc-body"><div class="hp-row">' +
                '<button type="button" class="hp-btn" style="flex:1" data-act="prev">Anterior</button>' +
                '<button type="button" class="hp-btn hp-btn-primary" style="flex:1" data-act="next">Próximo</button>' +
                '</div><div class="hp-row">' +
                '<button type="button" class="hp-btn" style="flex:1" data-act="list">Listagem</button>' +
                '<button type="button" class="hp-btn hp-btn-danger" style="flex:1" data-act="end">Encerrar</button>' +
                '</div></div>'
              : '')
          : '') +

        (pwaData
          ? '<button type="button" class="hp-acc-btn" data-sec="access"><span>Acesso e Marcações</span><span>' + (state.drawerSection === 'access' ? '▾' : '▸') + '</span></button>' +
            (state.drawerSection === 'access'
              ? '<div class="hp-acc-body"><div class="hp-row"><span>Total: ' + (pwaData.accessCount || 0) + '</span>' +
                '<button type="button" class="hp-btn" data-act="toggle-access">Alternar Acesso</button></div></div>'
              : '') +

            '<button type="button" class="hp-acc-btn" data-sec="edit"><span>Editar Dados e Notas</span><span>' + (state.drawerSection === 'edit' ? '▾' : '▸') + '</span></button>' +
            (state.drawerSection === 'edit'
              ? '<div class="hp-acc-body">' +
                '<label class="hp-label">Nome<input class="hp-input" data-field="name" value="' + escapeHtml(pwaData.name) + '" /></label>' +
                '<label class="hp-label">Anotações<textarea class="hp-textarea" rows="2" data-field="notes">' + escapeHtml(pwaData.notes) + '</textarea></label>' +
                '<div class="hp-row" style="margin-top:8px;"><button type="button" class="hp-btn hp-btn-primary" style="width:100%" data-act="save-pwa">Salvar Alterações</button></div></div>'
              : '') +

            '<button type="button" class="hp-acc-btn" data-sec="folders"><span>Pastas</span><span>' + (state.drawerSection === 'folders' ? '▾' : '▸') + '</span></button>' +
            (state.drawerSection === 'folders'
              ? '<div class="hp-acc-body">' +
                '<select class="hp-select" data-field="folderId">' + folderOptions + '</select>' +
                '<div class="hp-row" style="margin-top:6px;"><input class="hp-input" style="margin-top:0" placeholder="Nova pasta..." data-field="newFolder" />' +
                '<button type="button" class="hp-btn" data-act="create-folder">Criar</button></div></div>'
              : '') +

            '<button type="button" class="hp-acc-btn" data-sec="org"><span>Classificação, Temp. e Perfil</span><span>' + (state.drawerSection === 'org' ? '▾' : '▸') + '</span></button>' +
            (state.drawerSection === 'org'
              ? '<div class="hp-acc-body">' +
                '<label class="hp-label">Temperatura<select class="hp-select" data-field="temperature">' +
                '<option value="">Sem temperatura</option>' +
                '<option value="hot"' + (pwaData.temperature === 'hot' ? ' selected' : '') + '>Quente</option>' +
                '<option value="warm"' + (pwaData.temperature === 'warm' ? ' selected' : '') + '>Morno</option>' +
                '<option value="cold"' + (pwaData.temperature === 'cold' ? ' selected' : '') + '>Frio</option>' +
                '</select></label>' +
                '<label class="hp-label">Estrelas<select class="hp-select" data-field="rating">' +
                [0, 1, 2, 3, 4, 5].map(function (n) {
                  return '<option value="' + n + '"' + (Number(pwaData.rating || 0) === n ? ' selected' : '') + '>' + n + '★</option>';
                }).join('') +
                '</select></label>' +
                '<label class="hp-label">Perfil (não muda janela)<select class="hp-select" data-field="profileDirectory">' + profileOptions + '</select></label>' +
                '<div class="hp-row" style="margin-top:8px;"><button type="button" class="hp-btn hp-btn-primary" style="width:100%" data-act="save-org">Aplicar Organização</button></div></div>'
              : '')
          : '') +

        '<button type="button" class="hp-acc-btn" data-sec="ext"><span>Orientação e Antipopup (Alt+Shift+O)</span><span>' + (state.drawerSection === 'ext' ? '▾' : '▸') + '</span></button>' +
        (state.drawerSection === 'ext'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="flex:1" data-orient="normal">Normal</button>' +
            '<button type="button" class="hp-btn" style="flex:1" data-orient="portrait">Retrato</button>' +
            '<button type="button" class="hp-btn" style="flex:1" data-orient="landscape">Paisagem</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="flex:1" data-act="toggle-pause">' + (paused ? 'Retomar Antipopup' : 'Pausar Antipopup') + '</button>' +
            '<button type="button" class="hp-btn" style="flex:1" data-act="toggle-panel">Painel In-Page</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="width:100%" data-act="undo-ad">Desfazer Bloqueio (' + undoStack.size() + ')</button>' +
            '</div></div>'
          : '');

      drawer.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest('button');
        if (!btn) return;
        var sec = btn.getAttribute('data-sec');
        var act = btn.getAttribute('data-act');
        var orient = btn.getAttribute('data-orient');
        if (sec) {
          state.drawerSection = state.drawerSection === sec ? null : sec;
          renderUI();
        } else if (act === 'close-menu') {
          state.menuExpanded = false;
          renderUI();
        } else if (act === 'prev' && state.session) {
          sendBg({ type: 'HUBPWA_NAVIGATE_SESSION', sessionId: state.session.id, action: 'prev' }).then(function (r) {
            if (r && r.data && r.data.session) {
              state.session = r.data.session;
              renderUI();
            }
          });
        } else if (act === 'next' && state.session) {
          sendBg({ type: 'HUBPWA_NAVIGATE_SESSION', sessionId: state.session.id, action: 'next' }).then(function (r) {
            if (r && r.data && r.data.session) {
              state.session = r.data.session;
              renderUI();
            }
          });
        } else if (act === 'list' && state.session) {
          sendBg({ type: 'HUBPWA_NAVIGATE_SESSION', sessionId: state.session.id, action: 'list' });
        } else if (act === 'end' && state.session) {
          sendBg({ type: 'HUBPWA_END_SESSION', sessionId: state.session.id }).then(function () {
            state.session = null;
            renderUI();
          });
        } else if (act === 'save-pwa') {
          var nameInput = drawer.querySelector('[data-field="name"]');
          var notesInput = drawer.querySelector('[data-field="notes"]');
          patchCurrentPWA({
            name: nameInput ? nameInput.value : undefined,
            notes: notesInput ? notesInput.value : undefined,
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
                void patchCurrentPWA({ folderId: r.data.folder.id });
              }
            });
          }
        } else if (act === 'save-org') {
          var tempInput = drawer.querySelector('[data-field="temperature"]');
          var ratingInput = drawer.querySelector('[data-field="rating"]');
          var profInput = drawer.querySelector('[data-field="profileDirectory"]');
          patchCurrentPWA({
            temperature: tempInput && tempInput.value ? tempInput.value : null,
            rating: ratingInput ? Number(ratingInput.value) : undefined,
            profileDirectory: profInput && profInput.value ? profInput.value : null,
          });
        } else if (act === 'toggle-access') {
          patchCurrentPWA({ toggleAccessedToday: true });
        } else if (act === 'toggle-pause' && state.config) {
          state.config.antipopup.paused = !state.config.antipopup.paused;
          sendBg({ type: 'HUBPWA_SAVE_CONFIG', config: state.config }).then(function () {
            if (!state.config.antipopup.paused) scanAndFilterPopups();
            renderUI();
          });
        } else if (act === 'toggle-panel') {
          state.panelVisible = !state.panelVisible;
          renderUI();
        } else if (act === 'undo-ad') {
          restoreBlockedAd();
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
        if (!sel || sel.getAttribute('data-field') !== 'folderId') return;
        void patchCurrentPWA({ folderId: sel.value || null });
      });

      uiRoot.appendChild(drawer);
    }

    // 3. In-page Orientation & Antipopup Panel (Alt+Shift+O) with Expandable Menus
    if (state.panelVisible) {
      var panel = document.createElement('div');
      panel.className = 'hp-panel';
      var isPaused = Boolean(state.config && state.config.antipopup && state.config.antipopup.paused);
      panel.innerHTML =
        '<div class="hp-head"><strong>Orientação & Antipopup</strong>' +
        '<button type="button" class="hp-btn" data-p="close">Ocultar</button></div>' +

        '<button type="button" class="hp-acc-btn" data-psec="orientation"><span>Orientação (' + escapeHtml(state.tabOrientation.effectiveMode) + ')</span><span>' + (state.panelSection === 'orientation' ? '▾' : '▸') + '</span></button>' +
        (state.panelSection === 'orientation'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="flex:1" data-po="normal">Normal</button>' +
            '<button type="button" class="hp-btn" style="flex:1" data-po="portrait">Retrato</button>' +
            '<button type="button" class="hp-btn" style="flex:1" data-po="landscape">Paisagem</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="width:100%" data-p="touch">' +
            (state.tabOrientation.touchEmulation ? 'Toque: Ativo' : 'Toque: Desativado') + '</button>' +
            '</div></div>'
          : '') +

        '<button type="button" class="hp-acc-btn" data-psec="antipopup"><span>Antipopup (' + (isPaused ? 'Pausado' : 'Ativo') + ')</span><span>' + (state.panelSection === 'antipopup' ? '▾' : '▸') + '</span></button>' +
        (state.panelSection === 'antipopup'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="flex:1" data-p="pause">' + (isPaused ? 'Retomar' : 'Pausar') + '</button>' +
            '<button type="button" class="hp-btn" style="flex:1" data-p="undo">Desfazer (' + undoStack.size() + ')</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="width:100%" data-p="pick">' +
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

    // 4. Temporary Blocked-Ad Thumbnails with Restore button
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
        rBtn.className = 'hp-btn hp-btn-primary';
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

  // Keyboard shortcuts fallback inside content pages
  window.addEventListener('keydown', function (e) {
    if (!e.altKey || !e.shiftKey) return;
    if (e.key === 'O' || e.key === 'o') {
      e.preventDefault();
      state.panelVisible = !state.panelVisible;
      renderUI();
    } else if (e.key === 'ArrowRight' && state.session) {
      e.preventDefault();
      sendBg({ type: 'HUBPWA_NAVIGATE_SESSION', sessionId: state.session.id, action: 'next' });
    } else if (e.key === 'ArrowLeft' && state.session) {
      e.preventDefault();
      sendBg({ type: 'HUBPWA_NAVIGATE_SESSION', sessionId: state.session.id, action: 'prev' });
    }
  });

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'HUBPWA_TOGGLE_PANEL') {
      state.panelVisible = !state.panelVisible;
      renderUI();
    } else if (msg.type === 'HUBPWA_ORIENTATION_UPDATED' && msg.tabState) {
      state.tabOrientation = msg.tabState;
      renderUI();
    } else if (msg.type === 'HUBPWA_SESSION_ENDED') {
      state.session = null;
      renderUI();
    }
  });

  // Bootstrap config, session, initial PG scan, and MutationObserver
  sendBg({
    type: 'HUBPWA_GET_BOOTSTRAP',
    url: location.href,
    title: document.title,
    iframeUrls: Array.prototype.map.call(document.querySelectorAll('iframe'), function (f) {
      return f.getAttribute('src') || '';
    }),
  }).then(function (res) {
    if (res && res.ok) {
      state.hubOrigin = res.hubOrigin || state.hubOrigin;
      state.config = res.config || null;
      state.session = res.session || null;
      state.panelVisible = Boolean(res.config && res.config.panelVisible);
      if (res.tabOrientation) state.tabOrientation = res.tabOrientation;
    }
    renderUI();
    scanAndFilterPopups();
  });

  observer = new MutationObserver(function () {
    if (mutationTimer) clearTimeout(mutationTimer);
    mutationTimer = setTimeout(function () {
      scanAndFilterPopups();
      reportProviderContext();
    }, 220);
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
})();

/* global chrome, HubPWAOrientationCore, HubPWAAntiPopupCore */
(function () {
  'use strict';

  var STORAGE_SESSION_KEY = 'hubpwa_active_work_session_v1';
  var STORAGE_HUD_EXPANDED_KEY = 'hubpwa_hud_expanded_v1';
  var STORAGE_HUD_POSITION_KEY = 'hubpwa_hud_position_v1';
  var STORAGE_CONFIG_KEY = 'hubpwa_extension_config_v1';

  // Bridge HubPWA web app <-> extension background service worker
  var isLocalHubHost =
    location.hostname === '127.0.0.1' ||
    location.hostname === 'localhost' ||
    location.hostname === '::1';
  var urlParams = new URLSearchParams(location.search);
  var wsParam = urlParams.get('workSession');
  var autostartParam = urlParams.get('autostart') === '1';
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
          payload: { type: 'HUBPWA_EXTENSION_READY', version: '1.2.0' },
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
            autostart: autostartParam,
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

  // External site execution: Orientation + Antipopup + Auto-reinjected Futuristic Draggable/Collapsible HUD
  var HOST_ID = 'hubpwa-ext-shadow-host';
  if (document.getElementById(HOST_ID)) return;

  var state = {
    tabId: null,
    isControlledTab: false,
    hudExpanded: false,
    hudPosition: null, // { x, y } persisted in chrome.storage.local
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
    iconCache: {}, // rawIconUrl -> dataUrl
    menuExpanded: false,
    queueOpen: false,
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
  var isDraggingHud = false;
  var isDraggingQueue = false;

  var shadowHost = document.createElement('div');
  shadowHost.id = HOST_ID;
  shadowHost.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  var shadow = shadowHost.attachShadow({ mode: 'open' });

  // Inline SVG Icons
  var SVG_LAYERS =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#2dd4bf" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>';
  var SVG_EXT =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
  var SVG_CLOCK =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>';
  var SVG_PLAY =
    '<svg viewBox="0 0 24 24" width="11" height="11" fill="#2dd4bf"><polygon points="5 3 19 12 5 21 5 3"/></svg>';
  var SVG_NEXT_DBL =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>';
  var SVG_PENCIL =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#2dd4bf" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  var SVG_CAL =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#94a3b8" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
  var SVG_FOLDER =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#2dd4bf" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>';
  var SVG_USERS =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#2dd4bf" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
  var SVG_USER =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#2dd4bf" stroke-width="2"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
  var SVG_TAG =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#2dd4bf" stroke-width="2"><path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/></svg>';
  var SVG_TEMP =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#2dd4bf" stroke-width="2"><path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/></svg>';
  var SVG_POWER =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="#2dd4bf" stroke-width="2"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>';
  var SVG_QUEUE =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';
  var SVG_FLAG =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>';
  var SVG_LINK =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
  var SVG_COPY =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  var SVG_STAR_OUTLINE =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  var SVG_STAR_FILLED =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="#facc15" stroke="#facc15" stroke-width="1.5"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  var SVG_SIX_DOTS_H =
    '<svg viewBox="0 0 28 10" width="28" height="8" fill="#2dd4bf"><circle cx="3" cy="5" r="1.5"/><circle cx="7.5" cy="5" r="1.5"/><circle cx="12" cy="5" r="1.5"/><circle cx="16.5" cy="5" r="1.5"/><circle cx="21" cy="5" r="1.5"/><circle cx="25.5" cy="5" r="1.5"/></svg>';
  var SVG_SIX_DOTS_V =
    '<svg viewBox="0 0 14 20" width="13" height="17" fill="#64748b"><circle cx="4" cy="4" r="1.4"/><circle cx="10" cy="4" r="1.4"/><circle cx="4" cy="10" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="4" cy="16" r="1.4"/><circle cx="10" cy="16" r="1.4"/></svg>';

  var styleEl = document.createElement('style');
  styleEl.textContent = [
    ':host { all: initial; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #f1f5f9; }',
    '* { box-sizing: border-box; }',
    '.hp-hud-shell { position: fixed; pointer-events: auto; user-select: none; z-index: 2147483647; }',
    /* Expanded Futuristic Obsidian-Teal Vertical Dock with Top-Left Folder Notch */
    '.hp-card-wrap { position: relative; width: 292px; max-width: calc(100vw - 16px); }',
    '.hp-notch-row { display: flex; align-items: flex-end; justify-content: space-between; padding-right: 6px; height: 26px; position: relative; z-index: 2; }',
    '.hp-brand-tab { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 13px 0 10px; background: linear-gradient(180deg, rgba(10, 26, 28, 0.96), rgba(8, 18, 21, 0.96)); border: 1.5px solid rgba(45, 212, 191, 0.65); border-bottom: none; border-radius: 11px 12px 0 0; font-weight: 700; font-size: 12px; color: #f8fafc; letter-spacing: 0.01em; cursor: grab; box-shadow: 0 -4px 16px rgba(20, 184, 166, 0.16); }',
    '.hp-brand-tab:active { cursor: grabbing; }',
    '.hp-drag-dots { display: inline-flex; align-items: center; justify-content: center; height: 22px; padding: 0 8px; cursor: grab; opacity: 0.85; }',
    '.hp-drag-dots:active { cursor: grabbing; }',
    '.hp-win-ctrls { display: inline-flex; align-items: center; gap: 5px; padding-bottom: 3px; }',
    '.hp-win-btn { width: 24px; height: 19px; border-radius: 6px; background: rgba(11, 20, 24, 0.9); border: 1px solid rgba(45, 212, 191, 0.35); color: #cbd5e1; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; line-height: 1; }',
    '.hp-win-btn:hover { border-color: #2dd4bf; color: #ffffff; background: rgba(20, 42, 46, 0.95); }',
    '.hp-card-body { position: relative; margin-top: -1px; padding: 9px 10px 10px; border-radius: 0 14px 14px 14px; background: radial-gradient(circle at 20% 0%, rgba(20, 184, 166, 0.12), transparent 55%), linear-gradient(170deg, rgba(8, 18, 21, 0.94), rgba(5, 11, 15, 0.96)); backdrop-filter: blur(14px); border: 1.5px solid rgba(45, 212, 191, 0.65); box-shadow: 0 0 26px rgba(20, 184, 166, 0.2), 0 20px 50px rgba(0, 0, 0, 0.82); display: flex; flex-direction: column; gap: 7px; max-height: calc(100vh - 46px); overflow-y: auto; }',
    /* Vertical Section 1: Current PWA + Counter + Prev/Next */
    '.hp-head-stack { display: flex; flex-direction: column; gap: 6px; }',
    '.hp-cur-row { display: flex; align-items: center; gap: 6px; min-width: 0; }',
    '.hp-nav-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }',
    '.hp-pill-btn { height: 27px; padding: 0 9px; border-radius: 999px; background: rgba(11, 22, 26, 0.88); border: 1px solid rgba(45, 212, 191, 0.34); color: #e2e8f0; font-size: 11px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; white-space: nowrap; transition: border-color 0.14s, background 0.14s; }',
    '.hp-pill-btn:hover:not(:disabled) { border-color: rgba(45, 212, 191, 0.85); background: rgba(18, 38, 44, 0.94); color: #fff; }',
    '.hp-pill-btn:disabled { opacity: 0.4; cursor: default; }',
    '.hp-cur-pill { flex: 1; min-width: 0; height: 29px; padding: 0 9px; border-radius: 999px; background: rgba(11, 22, 26, 0.88); border: 1px solid rgba(45, 212, 191, 0.34); display: flex; align-items: center; justify-content: flex-start; gap: 6px; color: #f8fafc; font-size: 11.5px; font-weight: 700; cursor: pointer; }',
    '.hp-cur-pill:hover { border-color: rgba(45, 212, 191, 0.78); }',
    '.hp-cur-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; text-align: left; }',
    '.hp-counter-pill { height: 29px; padding: 0 9px; border-radius: 999px; background: rgba(13, 42, 42, 0.72); border: 1px solid rgba(45, 212, 191, 0.55); color: #2dd4bf; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; font-weight: 700; font-variant-numeric: tabular-nums; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; flex-shrink: 0; }',
    /* Vertical Section 2: 3-Item Context Preview + Stars/Date + Flags */
    '.hp-mid-grid { display: flex; flex-direction: column; gap: 7px; }',
    '.hp-preview-box { background: rgba(8, 16, 20, 0.88); border: 1px solid rgba(45, 212, 191, 0.25); border-radius: 10px; padding: 4px 5px; display: flex; flex-direction: column; justify-content: center; gap: 2px; min-width: 0; }',
    '.hp-prev-row { display: flex; align-items: center; gap: 6px; padding: 3px 6px; border-radius: 7px; font-size: 11px; color: #94a3b8; cursor: pointer; min-width: 0; border: 1px solid transparent; }',
    '.hp-prev-row:hover { background: rgba(255,255,255,0.04); color: #e2e8f0; }',
    '.hp-prev-row.is-active { background: linear-gradient(90deg, rgba(20, 184, 166, 0.2), rgba(11, 28, 32, 0.88)); border-color: rgba(45, 212, 191, 0.52); color: #ffffff; font-weight: 700; cursor: default; }',
    '.hp-prev-lbl { width: 52px; flex-shrink: 0; font-size: 10px; }',
    '.hp-prev-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }',
    '.hp-meta-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }',
    '.hp-meta-top { display: grid; grid-template-columns: 1.2fr 0.95fr; gap: 6px; }',
    '.hp-sub-pill { height: 29px; padding: 0 7px; border-radius: 999px; background: rgba(9, 19, 23, 0.9); border: 1px solid rgba(45, 212, 191, 0.3); display: flex; align-items: center; justify-content: space-between; gap: 3px; min-width: 0; }',
    '.hp-stars { display: inline-flex; align-items: center; gap: 1px; }',
    '.hp-star-btn { background: transparent; border: none; padding: 0.5px; cursor: pointer; display: inline-flex; align-items: center; color: #64748b; }',
    '.hp-star-btn:hover { transform: scale(1.1); }',
    '.hp-date-input { width: 42px; background: transparent; border: none; outline: none; color: #f8fafc; font-family: ui-monospace, monospace; font-size: 11px; font-weight: 600; text-align: center; }',
    '.hp-date-input::placeholder { color: #64748b; }',
    '.hp-mini-icon-btn { background: transparent; border: none; padding: 2px; cursor: pointer; display: inline-flex; align-items: center; color: #2dd4bf; }',
    '.hp-flags-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; }',
    '.hp-flag-pill { height: 28px; padding: 0 6px; border-radius: 999px; background: rgba(9, 19, 23, 0.9); border: 1px solid rgba(45, 212, 191, 0.3); display: flex; align-items: center; justify-content: space-between; gap: 3px; font-size: 10px; font-weight: 700; color: #cbd5e1; cursor: pointer; }',
    '.hp-flag-pill:hover { border-color: rgba(45, 212, 191, 0.72); }',
    '.hp-flag-badge { width: 15px; height: 15px; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; font-size: 9.5px; font-weight: 800; }',
    '.hp-flag-check { background: #10b981; color: #052e16; }',
    '.hp-flag-x { background: #f43f5e; color: #ffffff; }',
    '.hp-flag-null { background: rgba(148,163,184,0.16); color: #64748b; }',
    /* Vertical Section 3: Single-Column Property Selectors */
    '.hp-props-grid { display: flex; flex-direction: column; gap: 5px; }',
    '.hp-prop-row { height: 27px; padding: 0 4px 0 8px; border-radius: 8px; background: rgba(9, 19, 23, 0.9); border: 1px solid rgba(45, 212, 191, 0.28); display: flex; align-items: center; gap: 7px; min-width: 0; }',
    '.hp-prop-lbl { display: inline-flex; align-items: center; gap: 5px; width: 76px; flex-shrink: 0; font-size: 10.5px; color: #94a3b8; font-weight: 500; }',
    '.hp-prop-sel { flex: 1; min-width: 0; height: 21px; background: rgba(13, 25, 30, 0.92); border: 1px solid rgba(45, 212, 191, 0.22); border-radius: 5px; color: #f1f5f9; font-size: 11px; font-weight: 600; padding: 0 5px; outline: none; cursor: pointer; }',
    '.hp-prop-sel:focus { border-color: #2dd4bf; }',
    '.hp-status-btn { flex: 1; min-width: 0; height: 21px; border-radius: 5px; background: rgba(13, 25, 30, 0.92); border: 1px solid rgba(45, 212, 191, 0.22); font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 5px; cursor: pointer; }',
    '.hp-status-accessed { color: #34d399; border-color: rgba(52, 211, 153, 0.45); }',
    '.hp-status-pending { color: #fda4af; border-color: rgba(251, 113, 133, 0.45); }',
    '.hp-status-failed { color: #fbbf24; border-color: rgba(251, 191, 36, 0.45); }',
    /* Vertical Section 4: Expandable Editar e Organizar Bar */
    '.hp-edit-toggle { width: 100%; height: 29px; padding: 0 10px; border-radius: 9px; background: rgba(9, 22, 26, 0.92); border: 1px solid rgba(45, 212, 191, 0.34); color: #f1f5f9; font-size: 11.5px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; cursor: pointer; }',
    '.hp-edit-toggle:hover { border-color: rgba(45, 212, 191, 0.78); }',
    '.hp-inline-drawer { flex-shrink: 0; padding: 8px; border-radius: 9px; background: rgba(6, 13, 16, 0.94); border: 1px solid rgba(45, 212, 191, 0.3); max-height: 240px; overflow-y: auto; overflow-x: hidden; display: flex; flex-direction: column; gap: 6px; font-size: 11px; }',
    '.hp-inline-drawer .hp-row { width: 100%; max-width: 100%; min-width: 0; flex-wrap: wrap; justify-content: flex-start; gap: 5px; margin-bottom: 0; }',
    '.hp-in-grid2 { display: flex; flex-direction: column; gap: 5px; }',
    '.hp-in-lbl { display: flex; flex-direction: column; gap: 2px; color: #94a3b8; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; }',
    '.hp-in-field { width: 100%; background: rgba(11, 20, 24, 0.95); border: 1px solid rgba(45, 212, 191, 0.25); color: #f8fafc; border-radius: 6px; padding: 4px 7px; font-size: 11px; outline: none; }',
    '.hp-in-field:focus { border-color: #2dd4bf; }',
    /* Vertical Section 5: Bottom Action Columns */
    '.hp-bottom-col { display: flex; flex-direction: column; gap: 6px; padding-top: 2px; }',
    '.hp-icon-tools { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; }',
    '.hp-sq-btn { width: 100%; height: 28px; border-radius: 8px; background: rgba(11, 22, 26, 0.88); border: 1px solid rgba(45, 212, 191, 0.28); color: #cbd5e1; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-size: 13px; font-weight: 700; }',
    '.hp-sq-btn:hover { border-color: #2dd4bf; color: #fff; background: rgba(18, 38, 44, 0.95); }',
    '.hp-sq-btn.is-active { border-color: #2dd4bf; color: #2dd4bf; background: rgba(20, 184, 166, 0.16); }',
    '.hp-state-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }',
    '.hp-fail-btn { height: 29px; padding: 0 8px; border-radius: 8px; background: rgba(120, 82, 12, 0.35); border: 1px solid rgba(251, 191, 36, 0.6); color: #fde68a; font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; white-space: nowrap; }',
    '.hp-fail-btn:hover { background: rgba(180, 118, 12, 0.48); color: #fff; }',
    '.hp-end-btn { height: 29px; padding: 0 8px; border-radius: 8px; background: rgba(127, 29, 29, 0.4); border: 1px solid rgba(244, 63, 94, 0.65); color: #fecdd3; font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; gap: 4px; cursor: pointer; white-space: nowrap; }',
    '.hp-end-btn:hover { background: rgba(185, 28, 28, 0.55); color: #fff; }',
    /* Collapsed Compact Vertical Side Rail */
    '.hp-capsule { width: 66px; padding: 8px 6px; border-radius: 18px; background: linear-gradient(180deg, rgba(8, 22, 25, 0.95), rgba(6, 13, 17, 0.96)); backdrop-filter: blur(14px); border: 1.5px solid rgba(45, 212, 191, 0.7); box-shadow: 0 0 22px rgba(20, 184, 166, 0.28), 0 10px 30px rgba(0,0,0,0.75); display: flex; flex-direction: column; align-items: center; gap: 6px; max-height: calc(100vh - 20px); overflow-y: auto; }',
    '.hp-cap-brand { display: flex; flex-direction: column; align-items: center; gap: 3px; font-weight: 700; font-size: 9px; letter-spacing: 0.03em; color: #f8fafc; cursor: grab; width: 100%; }',
    '.hp-cap-brand:active { cursor: grabbing; }',
    '.hp-cap-sep { width: 78%; height: 1px; background: rgba(45, 212, 191, 0.25); flex-shrink: 0; }',
    '.hp-cap-pwa { display: flex; flex-direction: column; align-items: center; gap: 3px; width: 100%; min-width: 0; }',
    '.hp-cap-pwa-name { font-size: 9.5px; font-weight: 600; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 54px; text-align: center; }',
    '.hp-cap-counter { font-family: ui-monospace, monospace; font-size: 11px; font-weight: 700; color: #2dd4bf; font-variant-numeric: tabular-nums; white-space: nowrap; padding: 2px 6px; border-radius: 999px; background: rgba(13, 42, 42, 0.72); border: 1px solid rgba(45, 212, 191, 0.42); }',
    '.hp-cap-flags-v { display: flex; flex-direction: column; gap: 4px; width: 100%; }',
    '.hp-cap-flag { width: 100%; height: 21px; padding: 0 4px; border-radius: 7px; background: rgba(11, 24, 28, 0.9); border: 1px solid rgba(45, 212, 191, 0.34); color: #e2e8f0; font-size: 9px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 2px; cursor: pointer; white-space: nowrap; }',
    '.hp-cap-flag:hover { border-color: #2dd4bf; }',
    '.hp-cap-nav-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; width: 100%; }',
    '.hp-cap-tools-v { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; width: 100%; }',
    '.hp-cap-icon-btn { width: 100%; height: 24px; border-radius: 7px; background: rgba(11, 24, 28, 0.75); border: 1px solid rgba(45, 212, 191, 0.22); color: #cbd5e1; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-size: 13px; }',
    '.hp-cap-icon-btn:hover:not(:disabled) { background: rgba(45, 212, 191, 0.14); border-color: rgba(45, 212, 191, 0.55); color: #fff; }',
    '.hp-cap-icon-btn:disabled { opacity: 0.35; cursor: default; }',
    '.hp-cap-icon-btn.is-active { background: rgba(20, 184, 166, 0.18); border-color: #2dd4bf; color: #2dd4bf; }',
    '.hp-cap-icon-btn.is-danger { border-color: rgba(244, 63, 94, 0.45); color: #fda4af; }',
    '.hp-cap-icon-btn.is-danger:hover { background: rgba(185, 28, 28, 0.42); border-color: rgba(244, 63, 94, 0.8); color: #fff; }',
    /* PWA Icon Box */
    '.hp-pwa-ico { width: 18px; height: 18px; border-radius: 5px; background: #0f172a; border: 1px solid rgba(45,212,191,0.3); display: inline-flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0; font-size: 9px; font-weight: 800; color: #5eead4; }',
    '.hp-pwa-ico img { width: 100%; height: 100%; object-fit: cover; display: block; }',
    /* Reorderable Execution Queue Drawer */
    '.hp-queue-drawer { position: absolute; width: 290px; max-width: calc(100vw - 24px); max-height: min(320px, calc(100vh - 40px)); border-radius: 12px; background: rgba(7, 15, 18, 0.96); backdrop-filter: blur(14px); border: 1.5px solid rgba(45, 212, 191, 0.58); box-shadow: 0 18px 46px rgba(0, 0, 0, 0.85); display: flex; flex-direction: column; overflow: hidden; z-index: 2; }',
    '.hp-queue-head { padding: 7px 10px; border-bottom: 1px solid rgba(45, 212, 191, 0.22); display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; font-weight: 700; color: #5eead4; }',
    '.hp-queue-list { overflow-y: auto; padding: 5px; display: flex; flex-direction: column; gap: 3px; }',
    '.hp-q-row { height: 30px; padding: 0 6px 0 8px; border-radius: 7px; background: rgba(11, 22, 26, 0.72); border: 1px solid rgba(255,255,255,0.06); display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: #e2e8f0; transition: background 0.1s, border-color 0.1s; }',
    '.hp-q-row.is-active { background: rgba(20, 184, 166, 0.16); border-color: rgba(45, 212, 191, 0.52); color: #ffffff; font-weight: 700; }',
    '.hp-q-row.is-dragging { opacity: 0.45; border-style: dashed; border-color: #2dd4bf; }',
    '.hp-q-row.is-drop-target { border-color: #5eead4; box-shadow: inset 0 2px 0 #2dd4bf; }',
    '.hp-q-left { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1; }',
    '.hp-q-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.hp-q-handle { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; cursor: grab; flex-shrink: 0; border-radius: 5px; touch-action: none; }',
    '.hp-q-handle:hover { background: rgba(45, 212, 191, 0.14); }',
    '.hp-q-handle:active { cursor: grabbing; }',
    /* Feedback toast inside HUD */
    '.hp-hud-toast { margin-bottom: 5px; max-width: 292px; padding: 5px 10px; border-radius: 8px; background: rgba(8, 22, 24, 0.96); border: 1px solid rgba(45, 212, 191, 0.55); color: #99f6e4; font-size: 11px; font-weight: 600; box-shadow: 0 8px 20px rgba(0,0,0,0.6); }',
    '.hp-hud-toast.is-err { border-color: rgba(251, 191, 36, 0.6); color: #fde68a; }',
    /* Orientation & Antipopup Panels + Thumbnails */
    '.hp-panel { position: fixed; right: 16px; bottom: 20px; z-index: 2147483647; pointer-events: auto; width: 288px; max-width: calc(100vw - 24px); background: rgba(8, 16, 20, 0.96); backdrop-filter: blur(14px); border: 1.5px solid rgba(45, 212, 191, 0.55); border-radius: 12px; box-shadow: 0 18px 45px rgba(0,0,0,0.85); padding: 6px 0; font-size: 12px; color: #e5e5e5; }',
    '.hp-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 12px 8px; border-bottom: 1px solid rgba(255,255,255,0.08); }',
    '.hp-acc-btn { width: 100%; background: transparent; border: none; border-bottom: 1px solid rgba(255,255,255,0.06); color: #f5f5f5; padding: 8px 12px; font-size: 12px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; cursor: pointer; text-align: left; }',
    '.hp-acc-btn:hover { background: rgba(255,255,255,0.05); }',
    '.hp-acc-body { padding: 8px 12px 10px; background: rgba(12,13,17,0.72); border-bottom: 1px solid rgba(255,255,255,0.06); }',
    '.hp-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }',
    '.hp-row:last-child { margin-bottom: 0; }',
    '.hp-btn { background: #132126; border: 1px solid rgba(45,212,191,0.3); color: #e2e8f0; border-radius: 6px; padding: 0 9px; height: 26px; font-size: 11px; cursor: pointer; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }',
    '.hp-btn:hover { background: #1a3038; color: #fff; border-color: #2dd4bf; }',
    '.hp-btn-primary { background: #2dd4bf; color: #042f2e; border-color: #2dd4bf; font-weight: 700; }',
    '.hp-btn-danger { background: rgba(244,63,94,0.16); border-color: rgba(244,63,94,0.42); color: #fda4af; }',
    '.hp-thumbs { position: fixed; left: 16px; bottom: 16px; pointer-events: auto; display: flex; flex-direction: column; gap: 6px; max-width: 260px; }',
    '.hp-thumb { background: rgba(17,19,25,0.95); border: 1px solid rgba(244,63,94,0.45); border-radius: 8px; padding: 7px 9px; font-size: 11px; display: flex; align-items: center; justify-content: space-between; gap: 8px; box-shadow: 0 8px 20px rgba(0,0,0,0.55); }',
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

  function resolvePwaIconHtml(itemOrPwa, fallbackName) {
    var rawIcon = (itemOrPwa && itemOrPwa.icon) || '';
    var dataUrl = (rawIcon && state.iconCache[rawIcon]) || '';
    if (!dataUrl && itemOrPwa && state.session) {
      var cur = getCurrentSessionItem();
      if (cur && cur.pwaId === (itemOrPwa.id || itemOrPwa.pwaId) && state.iconDataUrl) {
        dataUrl = state.iconDataUrl;
      }
    }
    if (dataUrl) {
      return '<span class="hp-pwa-ico"><img src="' + escapeHtml(dataUrl) + '" alt="" /></span>';
    }
    var initials = String((itemOrPwa && itemOrPwa.name) || fallbackName || 'P')
      .trim()
      .slice(0, 2)
      .toUpperCase();
    return '<span class="hp-pwa-ico">' + escapeHtml(initials) + '</span>';
  }

  function prefetchNeighborAndQueueIcons() {
    if (!state.session || !Array.isArray(state.session.items)) return;
    state.session.items.forEach(function (entry) {
      var pwa = state.pwasMap[entry.pwaId] || entry;
      var rawIcon = (pwa && pwa.icon) || entry.icon || '';
      if (rawIcon && !state.iconCache[rawIcon]) {
        state.iconCache[rawIcon] = ''; // mark in flight
        sendBg({ type: 'HUBPWA_FETCH_ICON', iconUrl: rawIcon }).then(function (r) {
          if (r && r.ok && r.iconDataUrl) {
            state.iconCache[rawIcon] = r.iconDataUrl;
            var cur = getCurrentSessionItem();
            if (cur && cur.pwaId === entry.pwaId) {
              state.iconDataUrl = r.iconDataUrl;
            }
            if (!isDraggingHud && !isDraggingQueue) renderUI();
          }
        });
      }
    });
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
        state.iconCache[pwaAfter.icon] = iconRes.iconDataUrl;
      }
    }
    prefetchNeighborAndQueueIcons();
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
        if (!isDraggingHud && !isDraggingQueue) renderUI();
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
      if (patch.category && state.groups.indexOf(patch.category) === -1) {
        state.groups.push(patch.category);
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

  function toggleHudExpanded(desired, openInlineEdit) {
    var nextVal = typeof desired === 'boolean' ? desired : !state.hudExpanded;
    state.hudExpanded = nextVal;
    if (!nextVal) {
      state.menuExpanded = false;
    } else if (openInlineEdit) {
      state.menuExpanded = true;
      void refreshHubMetadata();
    }
    sendBg({ type: 'HUBPWA_SET_HUD_EXPANDED', expanded: nextVal });
    renderUI();
  }

  function cycleDailyFlag(pwaData, fk) {
    if (!pwaData) return;
    var curState = getDailyFlagState(pwaData, fk);
    var nextVal = curState === null ? 'check' : curState === 'check' ? 'x' : 'clear';
    var dField = fk === 'com' ? 'comDate' : fk === 'rb' ? 'rbDate' : 'bonDate';
    var sField = fk === 'com' ? 'comState' : fk === 'rb' ? 'rbState' : 'bonState';
    var today = getTodayLocalStr();
    var patchFlags = Object.assign({}, pwaData.flags || {});
    patchFlags[dField] = nextVal === 'clear' ? null : today;
    patchFlags[sField] = nextVal === 'clear' ? null : nextVal;
    void patchCurrentPWA({ flags: patchFlags }, fk.toUpperCase() + ' atualizado.');
  }

  function clampHudPosition(pos, elWidth, elHeight, isExpanded) {
    var vw = window.innerWidth || 1200;
    var vh = window.innerHeight || 800;
    var w = elWidth || (isExpanded ? 292 : 66);
    var h = elHeight || (isExpanded ? 540 : 340);
    // Default lateral dock anchored cleanly on the right edge, vertically centered
    var defaultX = Math.max(8, vw - w - 12);
    var defaultY = Math.max(12, Math.round((vh - Math.min(h, vh - 24)) / 2));
    var x = pos && typeof pos.x === 'number' ? pos.x : defaultX;
    var y = pos && typeof pos.y === 'number' ? pos.y : defaultY;
    var maxX = Math.max(8, vw - w - 8);
    var maxY = Math.max(8, vh - h - 8);
    return {
      x: Math.min(Math.max(8, Math.round(x)), maxX),
      y: Math.min(Math.max(8, Math.round(y)), maxY),
    };
  }

  function attachHudDragBehavior(shellEl) {
    var grips = shellEl.querySelectorAll('[data-drag-hud]');
    grips.forEach(function (grip) {
      grip.addEventListener('pointerdown', function (ev) {
        if (ev.button !== 0) return;
        if (ev.target && ev.target.closest('button, input, select')) return;
        ev.preventDefault();
        var anchorEl = shellEl.querySelector('.hp-card-wrap, .hp-capsule') || shellEl;
        var rect = anchorEl.getBoundingClientRect();
        var startX = ev.clientX;
        var startY = ev.clientY;
        var origX = rect.left;
        var origY = rect.top;
        var moved = false;
        isDraggingHud = true;

        function onMove(mv) {
          var dx = mv.clientX - startX;
          var dy = mv.clientY - startY;
          if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
          moved = true;
          var clamped = clampHudPosition(
            { x: origX + dx, y: origY + dy },
            rect.width,
            rect.height,
            state.hudExpanded
          );
          shellEl.style.left = clamped.x + 'px';
          shellEl.style.top = clamped.y + 'px';
        }

        function onUp(up) {
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', onUp, true);
          isDraggingHud = false;
          if (moved) {
            var dx = up.clientX - startX;
            var dy = up.clientY - startY;
            var finalPos = clampHudPosition(
              { x: origX + dx, y: origY + dy },
              rect.width,
              rect.height,
              state.hudExpanded
            );
            state.hudPosition = finalPos;
            sendBg({ type: 'HUBPWA_SET_HUD_POSITION', position: finalPos });
            renderUI();
          }
        }

        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
      });
    });
  }

  function attachQueueDragBehavior(queueListEl) {
    var handles = queueListEl.querySelectorAll('[data-queue-drag]');
    handles.forEach(function (handle) {
      handle.addEventListener('pointerdown', function (ev) {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        var fromIdx = Number(handle.getAttribute('data-queue-drag'));
        if (!Number.isInteger(fromIdx) || fromIdx < 0) return;

        isDraggingQueue = true;
        var toIdx = fromIdx;
        var rows = Array.prototype.slice.call(queueListEl.querySelectorAll('.hp-q-row'));
        if (rows[fromIdx]) rows[fromIdx].classList.add('is-dragging');

        function clearTargets() {
          rows.forEach(function (r) {
            r.classList.remove('is-drop-target');
          });
        }

        function onMove(mv) {
          clearTargets();
          var targetRowIdx = fromIdx;
          for (var i = 0; i < rows.length; i++) {
            var rRect = rows[i].getBoundingClientRect();
            var midY = rRect.top + rRect.height / 2;
            if (mv.clientY >= rRect.top && mv.clientY <= rRect.bottom) {
              targetRowIdx = mv.clientY > midY && i < rows.length - 1 ? i : i;
              break;
            }
            if (mv.clientY < rRect.top && i === 0) {
              targetRowIdx = 0;
              break;
            }
            if (mv.clientY > rRect.bottom && i === rows.length - 1) {
              targetRowIdx = rows.length - 1;
              break;
            }
          }
          toIdx = targetRowIdx;
          if (rows[toIdx] && toIdx !== fromIdx) {
            rows[toIdx].classList.add('is-drop-target');
          }
        }

        function onUp() {
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', onUp, true);
          clearTargets();
          if (rows[fromIdx]) rows[fromIdx].classList.remove('is-dragging');
          isDraggingQueue = false;

          if (toIdx !== fromIdx && state.session && state.session.id) {
            // Apply optimistically preserving current PWA identity before async roundtrip
            var items = state.session.items.slice();
            var activeId =
              state.session.currentIndex >= 0 && state.session.currentIndex < items.length
                ? items[state.session.currentIndex].pwaId
                : null;
            var moved = items.splice(fromIdx, 1)[0];
            items.splice(toIdx, 0, moved);
            var nextCurIdx = activeId
              ? items.findIndex(function (it) { return it.pwaId === activeId; })
              : state.session.currentIndex;
            state.session = Object.assign({}, state.session, {
              items: items,
              currentIndex: nextCurIdx,
            });
            renderUI();

            sendBg({
              type: 'HUBPWA_REORDER_SESSION',
              sessionId: state.session.id,
              fromIndex: fromIdx,
              toIndex: toIdx,
            }).then(function (r) {
              if (r && r.ok && r.session) {
                state.session = r.session;
                renderUI();
              }
            });
          }
        }

        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
      });
    });
  }

  function renderFlagBadgeHtml(flagState) {
    if (flagState === 'check') return '<span class="hp-flag-badge hp-flag-check">✓</span>';
    if (flagState === 'x') return '<span class="hp-flag-badge hp-flag-x">✕</span>';
    return '<span class="hp-flag-badge hp-flag-null">–</span>';
  }

  function renderQueueDrawerEl(curItem) {
    if (!state.queueOpen || !state.session || !Array.isArray(state.session.items)) return null;
    var total = state.session.items.length;
    var pos = state.session.currentIndex >= 0 ? state.session.currentIndex + 1 : 0;

    var drawer = document.createElement('div');
    drawer.className = 'hp-queue-drawer';
    drawer.setAttribute('data-testid', 'work-session-queue-drawer');
    drawer.innerHTML =
      '<div class="hp-queue-head">' +
      '<span>Fila de Execução (' + pos + '/' + total + ')</span>' +
      '<button type="button" class="hp-win-btn" data-qact="close-queue" title="Fechar fila">×</button>' +
      '</div>' +
      '<div class="hp-queue-list">' +
      state.session.items
        .map(function (entry, idx) {
          var live = state.pwasMap[entry.pwaId] || entry;
          var isCur = curItem && entry.pwaId === curItem.pwaId;
          var ico = resolvePwaIconHtml(live, entry.name);
          return (
            '<div class="hp-q-row' +
            (isCur ? ' is-active' : '') +
            '" data-qidx="' +
            idx +
            '" data-pwa-id="' +
            escapeHtml(entry.pwaId) +
            '">' +
            '<div class="hp-q-left">' +
            ico +
            '<span class="hp-q-name" title="' +
            escapeHtml(live.name || entry.name) +
            '">' +
            escapeHtml(live.name || entry.name) +
            '</span>' +
            '</div>' +
            '<div class="hp-q-handle" data-queue-drag="' +
            idx +
            '" title="Arrastar para reordenar">' +
            SVG_SIX_DOTS_V +
            '</div>' +
            '</div>'
          );
        })
        .join('') +
      '</div>';

    drawer.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest('button');
      if (btn && btn.getAttribute('data-qact') === 'close-queue') {
        state.queueOpen = false;
        renderUI();
      }
    });

    var listEl = drawer.querySelector('.hp-queue-list');
    if (listEl) attachQueueDragBehavior(listEl);
    return drawer;
  }

  function renderUI() {
    if (!ensureShadowHostMounted()) return;
    if (isDraggingHud || isDraggingQueue) return;
    uiRoot.innerHTML = '';

    var hasActiveSession = Boolean(
      state.isControlledTab && state.session && state.session.status === 'active'
    );

    if (hasActiveSession && !document.fullscreenElement) {
      var curItem = getCurrentSessionItem();
      var pwaData = curItem ? state.pwasMap[curItem.pwaId] || curItem : null;
      var items = state.session.items || [];
      var totalItems = items.length;
      var curIdx = state.session.currentIndex;
      var posIdx = curIdx >= 0 ? curIdx + 1 : 0;
      var displayName = (pwaData && pwaData.name) || (curItem && curItem.name) || 'HubPWA';
      var displayUrl = (pwaData && pwaData.url) || (curItem && curItem.url) || location.href;
      var accessedToday = Boolean(
        (pwaData && isAccessedDateToday(pwaData.lastAccessedDate)) ||
          (curItem && curItem.status === 'accessed')
      );
      var statusCls = accessedToday
        ? 'hp-status-btn hp-status-accessed'
        : curItem && curItem.status === 'failed'
        ? 'hp-status-btn hp-status-failed'
        : 'hp-status-btn hp-status-pending';
      var statusLabel = accessedToday
        ? '✓ Acessada'
        : curItem && curItem.status === 'failed'
        ? '⚠ Falhou'
        : '○ Pendente';
      var activeNotice = state.lastError || state.saveFeedback || '';
      var isErrNotice = Boolean(state.lastError);

      var shell = document.createElement('div');
      shell.className = 'hp-hud-shell';
      var clampedPos = clampHudPosition(state.hudPosition, null, null, state.hudExpanded);
      shell.style.left = clampedPos.x + 'px';
      shell.style.top = clampedPos.y + 'px';

      if (activeNotice) {
        var toastEl = document.createElement('div');
        toastEl.className = 'hp-hud-toast' + (isErrNotice ? ' is-err' : '');
        toastEl.textContent = activeNotice;
        shell.appendChild(toastEl);
      }

      if (!state.hudExpanded) {
        // COLLAPSED COMPACT VERTICAL SIDE RAIL
        var cap = document.createElement('div');
        cap.className = 'hp-capsule';
        cap.setAttribute('data-testid', 'work-session-hud-collapsed');
        cap.innerHTML =
          '<div class="hp-cap-brand" data-drag-hud="1" title="HubPWA — Arrastar HUD">' +
          SVG_LAYERS +
          '<span>HubPWA</span></div>' +
          '<span class="hp-cap-sep"></span>' +
          '<div class="hp-cap-pwa" title="' +
          escapeHtml(displayName) +
          '">' +
          resolvePwaIconHtml(pwaData || curItem, displayName) +
          '<span class="hp-cap-pwa-name">' +
          escapeHtml(displayName) +
          '</span></div>' +
          '<span class="hp-cap-counter" data-testid="work-session-counter">' +
          posIdx +
          '/' +
          totalItems +
          '</span>' +
          '<span class="hp-cap-sep"></span>' +
          '<div class="hp-cap-flags-v">' +
          ['com', 'rb', 'bon']
            .map(function (fk) {
              return (
                '<button type="button" class="hp-cap-flag" data-flag="' +
                fk +
                '" title="Alternar ' +
                fk.toUpperCase() +
                '"><span>' +
                fk.toUpperCase() +
                '</span>' +
                renderFlagBadgeHtml(getDailyFlagState(pwaData, fk)) +
                '</button>'
              );
            })
            .join('') +
          '</div>' +
          '<span class="hp-cap-sep"></span>' +
          '<div class="hp-cap-nav-pair">' +
          '<button type="button" class="hp-cap-icon-btn" data-act="prev"' +
          (curIdx <= 0 ? ' disabled' : '') +
          ' title="Anterior (Alt+Shift+←)">&lsaquo;</button>' +
          '<button type="button" class="hp-cap-icon-btn" data-act="next"' +
          (curIdx >= totalItems - 1 ? ' disabled' : '') +
          ' title="Próxima (Alt+Shift+→)">&rsaquo;</button>' +
          '</div>' +
          '<div class="hp-cap-tools-v">' +
          '<button type="button" class="hp-cap-icon-btn' +
          (state.queueOpen ? ' is-active' : '') +
          '" data-act="toggle-queue" title="Fila de Execução">' +
          SVG_QUEUE +
          '</button>' +
          '<button type="button" class="hp-cap-icon-btn" data-act="open-edit" title="Editar e Organizar">' +
          SVG_PENCIL +
          '</button>' +
          '<button type="button" class="hp-cap-icon-btn" data-act="expand" title="Expandir HUD">⤢</button>' +
          '<button type="button" class="hp-cap-icon-btn is-danger" data-act="end" title="Encerrar Sessão">' +
          SVG_POWER +
          '</button>' +
          '</div>';

        cap.addEventListener('click', function (ev) {
          var btn = ev.target && ev.target.closest('button');
          if (!btn) return;
          var act = btn.getAttribute('data-act');
          var fk = btn.getAttribute('data-flag');
          if (fk) cycleDailyFlag(pwaData, fk);
          else if (act === 'prev') handleNavAction('prev');
          else if (act === 'next') handleNavAction('next');
          else if (act === 'toggle-queue') {
            state.queueOpen = !state.queueOpen;
            renderUI();
          } else if (act === 'open-edit') {
            toggleHudExpanded(true, true);
          } else if (act === 'expand') {
            toggleHudExpanded(true, false);
          } else if (act === 'end' && state.session) {
            sendBg({ type: 'HUBPWA_END_SESSION', sessionId: state.session.id }).then(function () {
              state.session = null;
              state.menuExpanded = false;
              state.queueOpen = false;
              state.lastError = '';
              renderUI();
            });
          }
        });

        shell.appendChild(cap);
      } else {
        // EXPANDED FUTURISTIC HUD
        var prevItem = curIdx > 0 ? items[curIdx - 1] : null;
        var nextItem = curIdx >= 0 && curIdx + 1 < totalItems ? items[curIdx + 1] : null;
        var prevPwa = prevItem ? state.pwasMap[prevItem.pwaId] || prevItem : null;
        var nextPwa = nextItem ? state.pwasMap[nextItem.pwaId] || nextItem : null;

        var ratingVal = Number((pwaData && pwaData.rating) || 0);
        var flags = (pwaData && pwaData.flags) || {};
        var moneyDate = flags.moneyDate || '';

        var folderOptions =
          '<option value="">Sem Pasta</option>' +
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

        var curGroup = (pwaData && (pwaData.group || pwaData.category)) || 'Geral';
        var curCategory = (pwaData && (pwaData.category || pwaData.group)) || 'Geral';
        var groupPool = state.groups.slice();
        if (curGroup && groupPool.indexOf(curGroup) === -1) groupPool.unshift(curGroup);
        if (curCategory && groupPool.indexOf(curCategory) === -1) groupPool.push(curCategory);
        if (groupPool.indexOf('Geral') === -1) groupPool.push('Geral');

        var groupOptions = groupPool
          .map(function (g) {
            return (
              '<option value="' +
              escapeHtml(g) +
              '"' +
              (curGroup === g ? ' selected' : '') +
              '>' +
              escapeHtml(g) +
              '</option>'
            );
          })
          .join('');

        var categoryOptions = groupPool
          .map(function (c) {
            return (
              '<option value="' +
              escapeHtml(c) +
              '"' +
              (curCategory === c ? ' selected' : '') +
              '>' +
              escapeHtml(c) +
              '</option>'
            );
          })
          .join('');

        var profilePool = state.profiles.slice();
        var curProfDir = (pwaData && pwaData.profileDirectory) || state.session.profileDirectory || '';
        if (
          curProfDir &&
          !profilePool.some(function (p) {
            return p.directory === curProfDir;
          })
        ) {
          profilePool.unshift({ directory: curProfDir, name: curProfDir });
        }

        var profileOptions =
          '<option value="">Sem perfil</option>' +
          profilePool
            .map(function (p) {
              return (
                '<option value="' +
                escapeHtml(p.directory) +
                '"' +
                (curProfDir === p.directory ? ' selected' : '') +
                '>' +
                escapeHtml(formatProfileBadge(p.directory)) +
                '</option>'
              );
            })
            .join('');

        var curTemp = (pwaData && pwaData.temperature) || '';
        var tempOptions =
          '<option value=""' + (!curTemp ? ' selected' : '') + '>Sem temp.</option>' +
          '<option value="hot"' + (curTemp === 'hot' ? ' selected' : '') + '>Quente</option>' +
          '<option value="warm"' + (curTemp === 'warm' ? ' selected' : '') + '>Morno</option>' +
          '<option value="cold"' + (curTemp === 'cold' ? ' selected' : '') + '>Frio</option>';

        var starsHtml = '';
        for (var s = 1; s <= 5; s++) {
          starsHtml +=
            '<button type="button" class="hp-star-btn" data-rating="' +
            (s === ratingVal ? 0 : s) +
            '" title="' +
            s +
            ' estrelas">' +
            (s <= ratingVal ? SVG_STAR_FILLED : SVG_STAR_OUTLINE) +
            '</button>';
        }

        var previewRowsHtml = '';
        if (prevItem) {
          previewRowsHtml +=
            '<div class="hp-prev-row" data-act="prev" title="Ir para anterior">' +
            '<span class="hp-prev-lbl" style="display:inline-flex;align-items:center;gap:4px;">' +
            SVG_CLOCK +
            ' Anterior</span>' +
            resolvePwaIconHtml(prevPwa, prevItem.name) +
            '<span class="hp-prev-name">' +
            escapeHtml((prevPwa && prevPwa.name) || prevItem.name) +
            '</span></div>';
        }
        if (curItem) {
          previewRowsHtml +=
            '<div class="hp-prev-row is-active">' +
            '<span class="hp-prev-lbl" style="display:inline-flex;align-items:center;gap:4px;">' +
            SVG_PLAY +
            ' Atual</span>' +
            resolvePwaIconHtml(pwaData || curItem, displayName) +
            '<span class="hp-prev-name">' +
            escapeHtml(displayName) +
            '</span></div>';
        }
        if (nextItem) {
          previewRowsHtml +=
            '<div class="hp-prev-row" data-act="next" title="Ir para próxima">' +
            '<span class="hp-prev-lbl" style="display:inline-flex;align-items:center;gap:4px;">' +
            SVG_NEXT_DBL +
            ' Próxima</span>' +
            resolvePwaIconHtml(nextPwa, nextItem.name) +
            '<span class="hp-prev-name">' +
            escapeHtml((nextPwa && nextPwa.name) || nextItem.name) +
            '</span></div>';
        }

        var cardWrap = document.createElement('div');
        cardWrap.className = 'hp-card-wrap';
        cardWrap.setAttribute('data-testid', 'work-session-persistent-topbar');

        var paused = Boolean(state.config && state.config.antipopup && state.config.antipopup.paused);
        var autoPG = Boolean(state.config && state.config.orientation && state.config.orientation.autoDetectPG);
        var orientMode = (state.tabOrientation && state.tabOrientation.effectiveMode) || 'normal';

        cardWrap.innerHTML =
          '<div class="hp-notch-row">' +
          '<div class="hp-brand-tab" data-drag-hud="1" title="Arrastar HUD">' +
          SVG_LAYERS +
          '<span>HubPWA</span></div>' +
          '<div class="hp-drag-dots" data-drag-hud="1" title="Arrastar HUD">' +
          SVG_SIX_DOTS_H +
          '</div>' +
          '<div class="hp-win-ctrls">' +
          '<button type="button" class="hp-win-btn" data-act="collapse" title="Recolher HUD">—</button>' +
          '<button type="button" class="hp-win-btn" data-act="collapse" title="Minimizar HUD">×</button>' +
          '</div></div>' +
          '<div class="hp-card-body">' +
          /* Vertical Block 1: Current PWA + Counter + Prev/Next */
          '<div class="hp-head-stack">' +
          '<div class="hp-cur-row">' +
          '<button type="button" class="hp-cur-pill" data-act="copy-url" title="' +
          escapeHtml(displayUrl) +
          ' (clique para copiar URL)">' +
          resolvePwaIconHtml(pwaData || curItem, displayName) +
          '<span class="hp-cur-name">' +
          escapeHtml(displayName) +
          '</span>' +
          SVG_EXT +
          '</button>' +
          '<span class="hp-counter-pill" data-testid="work-session-counter">' +
          posIdx +
          '/' +
          totalItems +
          '</span>' +
          '</div>' +
          '<div class="hp-nav-row">' +
          '<button type="button" class="hp-pill-btn" data-act="prev"' +
          (curIdx <= 0 ? ' disabled' : '') +
          ' title="Anterior (Alt+Shift+←)">&lsaquo; Anterior</button>' +
          '<button type="button" class="hp-pill-btn" data-act="next"' +
          (curIdx >= totalItems - 1 ? ' disabled' : '') +
          ' title="Próxima (Alt+Shift+→)">Próxima &rsaquo;</button>' +
          '</div>' +
          '</div>' +
          /* Vertical Block 2: 3-Item Context Preview + Stars/Date + Flags */
          '<div class="hp-mid-grid">' +
          '<div class="hp-preview-box">' +
          previewRowsHtml +
          '</div>' +
          '<div class="hp-meta-col">' +
          '<div class="hp-meta-top">' +
          '<div class="hp-sub-pill"><div class="hp-stars">' +
          starsHtml +
          '</div><span class="hp-mini-icon-btn" title="Avaliação">' +
          SVG_PENCIL +
          '</span></div>' +
          '<div class="hp-sub-pill">' +
          SVG_CAL +
          '<input class="hp-date-input" maxlength="5" placeholder="DD/MM" data-field="moneyDate" value="' +
          escapeHtml(moneyDate) +
          '" />' +
          '<button type="button" class="hp-mini-icon-btn" data-act="save-money-date" title="Aplicar DD/MM">' +
          SVG_PENCIL +
          '</button></div>' +
          '</div>' +
          '<div class="hp-flags-row">' +
          ['com', 'rb', 'bon']
            .map(function (fk) {
              return (
                '<button type="button" class="hp-flag-pill" data-flag="' +
                fk +
                '" title="Alternar ' +
                fk.toUpperCase() +
                ' (✓ / ✕ / Limpar)"><span>' +
                fk.toUpperCase() +
                '</span>' +
                renderFlagBadgeHtml(getDailyFlagState(pwaData, fk)) +
                '<span style="opacity:.8;">' +
                SVG_PENCIL +
                '</span></button>'
              );
            })
            .join('') +
          '</div></div></div>' +
          /* Row 3 */
          '<div class="hp-props-grid">' +
          '<div class="hp-prop-row"><span class="hp-prop-lbl">' +
          SVG_FOLDER +
          '<span>Pasta</span></span><select class="hp-prop-sel" data-field="folderId">' +
          folderOptions +
          '</select></div>' +
          '<div class="hp-prop-row"><span class="hp-prop-lbl">' +
          SVG_USERS +
          '<span>Grupo</span></span><select class="hp-prop-sel" data-field="group">' +
          groupOptions +
          '</select></div>' +
          '<div class="hp-prop-row"><span class="hp-prop-lbl">' +
          SVG_USER +
          '<span>Perfil</span></span><select class="hp-prop-sel" data-field="profileDirectory" title="Não altera a janela atual do Chrome">' +
          profileOptions +
          '</select></div>' +
          '<div class="hp-prop-row"><span class="hp-prop-lbl">' +
          SVG_TEMP +
          '<span>Temp.</span></span><select class="hp-prop-sel" data-field="temperature">' +
          tempOptions +
          '</select></div>' +
          '<div class="hp-prop-row"><span class="hp-prop-lbl">' +
          SVG_TAG +
          '<span>Categoria</span></span><select class="hp-prop-sel" data-field="category">' +
          categoryOptions +
          '</select></div>' +
          '<div class="hp-prop-row"><span class="hp-prop-lbl">' +
          SVG_POWER +
          '<span>Status</span></span><button type="button" class="' +
          statusCls +
          '" data-act="toggle-access" title="Alternar status hoje">' +
          escapeHtml(statusLabel) +
          '</button></div>' +
          '</div>' +
          /* Row 4: Expandable Editar e Organizar */
          '<button type="button" class="hp-edit-toggle" data-act="toggle-menu" aria-expanded="' +
          String(state.menuExpanded) +
          '"><span style="display:inline-flex;align-items:center;gap:7px;">' +
          SVG_LAYERS +
          '<span>Editar e Organizar</span></span><span>' +
          (state.menuExpanded ? '⌃' : '⌄') +
          '</span></button>' +
          (state.menuExpanded && pwaData
            ? '<div class="hp-inline-drawer" data-testid="hud-inline-edit-drawer">' +
              '<div class="hp-in-grid2">' +
              '<label class="hp-in-lbl">Nome<input class="hp-in-field" data-field="name" value="' +
              escapeHtml(pwaData.name) +
              '" /></label>' +
              '<label class="hp-in-lbl">URL<input class="hp-in-field" data-field="url" value="' +
              escapeHtml(pwaData.url) +
              '" /></label>' +
              '<label class="hp-in-lbl">Grupo (novo/editar)<input class="hp-in-field" data-field="groupInput" value="' +
              escapeHtml(curGroup) +
              '" /></label>' +
              '<label class="hp-in-lbl">Categoria<input class="hp-in-field" data-field="categoryInput" value="' +
              escapeHtml(curCategory) +
              '" /></label>' +
              '</div>' +
              '<label class="hp-in-lbl">Anotações<textarea class="hp-in-field" rows="2" data-field="notes">' +
              escapeHtml(pwaData.notes) +
              '</textarea></label>' +
              '<div class="hp-row">' +
              '<input class="hp-in-field" style="flex:1 1 110px;min-width:90px;width:auto;" placeholder="Criar nova pasta..." data-field="newFolder" />' +
              '<button type="button" class="hp-btn" data-act="create-folder">Criar Pasta</button>' +
              (pwaData.folderId
                ? '<button type="button" class="hp-btn hp-btn-danger" data-act="delete-folder">Excluir Pasta</button>'
                : '') +
              '</div>' +
              '<div class="hp-row">' +
              '<button type="button" class="hp-btn" data-act="refresh-icon">Atualizar Ícone</button>' +
              '<button type="button" class="hp-btn" data-act="list">Listagem Completa</button>' +
              '<button type="button" class="hp-btn hp-btn-primary" data-act="save-pwa">Salvar Dados</button>' +
              '</div>' +
              '<div class="hp-row">' +
              '<button type="button" class="hp-btn ' +
              (orientMode === 'normal' ? 'hp-btn-primary' : '') +
              '" data-orient="normal">Normal</button>' +
              '<button type="button" class="hp-btn ' +
              (orientMode === 'portrait' ? 'hp-btn-primary' : '') +
              '" data-orient="portrait">Retrato</button>' +
              '<button type="button" class="hp-btn ' +
              (orientMode === 'landscape' ? 'hp-btn-primary' : '') +
              '" data-orient="landscape">Paisagem</button>' +
              '<button type="button" class="hp-btn" data-act="toggle-pause">' +
              (paused ? 'Retomar AntiPopup' : 'Pausar AntiPopup') +
              '</button>' +
              '<button type="button" class="hp-btn" data-act="toggle-autopg">' +
              (autoPG ? 'Auto PG ✓' : 'Auto PG') +
              '</button>' +
              '</div></div>'
            : '') +
          /* Vertical Block 5: Bottom Tools + Fail/End Columns */
          '<div class="hp-bottom-col">' +
          '<div class="hp-icon-tools">' +
          '<button type="button" class="hp-sq-btn' +
          (pwaData && pwaData.pinned ? ' is-active' : '') +
          '" data-act="toggle-pin" title="' +
          (pwaData && pwaData.pinned ? 'Desafixar PWA' : 'Fixar PWA') +
          '">' +
          (pwaData && pwaData.pinned ? SVG_STAR_FILLED : SVG_STAR_OUTLINE) +
          '</button>' +
          '<button type="button" class="hp-sq-btn" data-act="copy-summary" title="Copiar Nome e URL">' +
          SVG_COPY +
          '</button>' +
          '<button type="button" class="hp-sq-btn" data-act="copy-url" title="Copiar URL">' +
          SVG_LINK +
          '</button>' +
          '<button type="button" class="hp-sq-btn' +
          (state.queueOpen ? ' is-active' : '') +
          '" data-act="toggle-queue" title="Fila de Execução (reordenar)">' +
          SVG_QUEUE +
          '</button>' +
          '<button type="button" class="hp-sq-btn' +
          (state.panelVisible ? ' is-active' : '') +
          '" data-act="toggle-panel" title="Orientação e Antipopup (Alt+Shift+O)">•••</button>' +
          '</div>' +
          '<div class="hp-state-actions">' +
          '<button type="button" class="hp-fail-btn" data-act="fail-nav">' +
          SVG_FLAG +
          '<span>Marcar Falha</span></button>' +
          '<button type="button" class="hp-end-btn" data-act="end">' +
          SVG_POWER +
          '<span>Encerrar</span></button>' +
          '</div></div></div>';

        cardWrap.addEventListener('click', function (ev) {
          var prevRow = ev.target && ev.target.closest('.hp-prev-row[data-act]');
          if (prevRow) {
            handleNavAction(prevRow.getAttribute('data-act'));
            return;
          }
          var btn = ev.target && ev.target.closest('button');
          if (!btn) return;
          var act = btn.getAttribute('data-act');
          var fk = btn.getAttribute('data-flag');
          var ratingAttr = btn.getAttribute('data-rating');
          var orient = btn.getAttribute('data-orient');

          if (fk) {
            cycleDailyFlag(pwaData, fk);
          } else if (ratingAttr !== null) {
            void patchCurrentPWA({ rating: Number(ratingAttr) }, 'Classificação atualizada.');
          } else if (act === 'prev') {
            handleNavAction('prev');
          } else if (act === 'next') {
            handleNavAction('next');
          } else if (act === 'list') {
            handleNavAction('list');
          } else if (act === 'collapse') {
            toggleHudExpanded(false);
          } else if (act === 'toggle-menu') {
            state.menuExpanded = !state.menuExpanded;
            if (state.menuExpanded) void refreshHubMetadata();
            renderUI();
          } else if (act === 'toggle-queue') {
            state.queueOpen = !state.queueOpen;
            renderUI();
          } else if (act === 'toggle-panel') {
            state.panelVisible = !state.panelVisible;
            renderUI();
          } else if (act === 'toggle-access') {
            void patchCurrentPWA({ toggleAccessedToday: true }, 'Status atualizado.');
          } else if (act === 'toggle-pin' && pwaData) {
            void patchCurrentPWA({ pinned: !pwaData.pinned }, !pwaData.pinned ? 'PWA fixada.' : 'PWA desafixada.');
          } else if (act === 'copy-url') {
            if (navigator.clipboard && displayUrl) {
              navigator.clipboard.writeText(displayUrl).catch(function () {});
            }
            showSaveMessage('URL copiada.');
          } else if (act === 'copy-summary') {
            if (navigator.clipboard) {
              navigator.clipboard.writeText(displayName + ' - ' + displayUrl).catch(function () {});
            }
            showSaveMessage('Resumo copiado.');
          } else if (act === 'save-money-date' && pwaData) {
            var mdInput = cardWrap.querySelector('[data-field="moneyDate"]');
            var val = normalizeMoneyDateInput(mdInput ? mdInput.value : '');
            if (mdInput) mdInput.value = val;
            void patchCurrentPWA(
              { flags: Object.assign({}, pwaData.flags || {}, { moneyDate: val }) },
              'Data ($) atualizada.'
            );
          } else if (act === 'save-pwa') {
            var nEl = cardWrap.querySelector('[data-field="name"]');
            var uEl = cardWrap.querySelector('[data-field="url"]');
            var gEl = cardWrap.querySelector('[data-field="groupInput"]');
            var cEl = cardWrap.querySelector('[data-field="categoryInput"]');
            var notesEl = cardWrap.querySelector('[data-field="notes"]');
            void patchCurrentPWA(
              {
                name: nEl ? nEl.value.trim() : undefined,
                url: uEl ? uEl.value.trim() : undefined,
                group: gEl ? gEl.value.trim() : undefined,
                category: cEl ? cEl.value.trim() : undefined,
                notes: notesEl ? notesEl.value : undefined,
              },
              'Dados salvos no Hub.'
            );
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
              if (pwaData.icon) delete state.iconCache[pwaData.icon];
              void refreshHubMetadata();
              showSaveMessage('Ícone atualizado.');
            });
          } else if (act === 'create-folder') {
            var nf = cardWrap.querySelector('[data-field="newFolder"]');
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
          } else if (act === 'fail-nav' && state.session && curItem) {
            sendBg({
              type: 'HUBPWA_MARK_FAILURE',
              sessionId: state.session.id,
              pwaId: curItem.pwaId,
              index: curIdx,
              profileDirectory: state.session.profileDirectory,
              finalUrl: location.href,
              errorMessage: 'Falha manual',
            }).then(function (r) {
              if (r && r.ok && r.data && r.data.session) {
                state.session = r.data.session;
                if (r.data.item && r.data.item.id) state.pwasMap[r.data.item.id] = r.data.item;
                showSaveMessage('Falha registrada.');
              }
            });
          } else if (act === 'end') {
            sendBg({ type: 'HUBPWA_END_SESSION', sessionId: state.session.id }).then(function () {
              state.session = null;
              state.menuExpanded = false;
              state.queueOpen = false;
              state.lastError = '';
              renderUI();
            });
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
          } else if (orient) {
            sendBg({ type: 'HUBPWA_SET_TAB_ORIENTATION', mode: orient }).then(function (r) {
              if (r && r.tabOrientation) {
                state.tabOrientation = r.tabOrientation;
                renderUI();
              }
            });
          }
        });

        cardWrap.addEventListener('change', function (ev) {
          var el = ev.target;
          if (!el) return;
          var field = el.getAttribute('data-field');
          if (field === 'folderId') {
            void patchCurrentPWA({ folderId: el.value || null }, 'Pasta atualizada.');
          } else if (field === 'group') {
            void patchCurrentPWA({ group: el.value }, 'Grupo atualizado.');
          } else if (field === 'category') {
            void patchCurrentPWA({ category: el.value }, 'Categoria atualizada.');
          } else if (field === 'profileDirectory') {
            void patchCurrentPWA({ profileDirectory: el.value || null }, 'Perfil da PWA atualizado.');
          } else if (field === 'temperature') {
            void patchCurrentPWA({ temperature: el.value || null }, 'Temperatura atualizada.');
          } else if (field === 'moneyDate' && pwaData) {
            var val = normalizeMoneyDateInput(el.value);
            el.value = val;
            void patchCurrentPWA(
              { flags: Object.assign({}, pwaData.flags || {}, { moneyDate: val }) },
              'Data ($) atualizada.'
            );
          }
        });

        cardWrap.addEventListener('keydown', function (ev) {
          var el = ev.target;
          if (ev.key === 'Enter' && el && el.getAttribute('data-field') === 'moneyDate' && pwaData) {
            ev.preventDefault();
            var val = normalizeMoneyDateInput(el.value);
            el.value = val;
            void patchCurrentPWA(
              { flags: Object.assign({}, pwaData.flags || {}, { moneyDate: val }) },
              'Data ($) atualizada.'
            );
          }
        });

        shell.appendChild(cardWrap);
      }

      var queueEl = renderQueueDrawerEl(curItem);
      if (queueEl) {
        var vw = window.innerWidth || 1200;
        var vh = window.innerHeight || 800;
        var openLeft = clampedPos.x > vw * 0.45;
        if (openLeft) {
          queueEl.style.right = 'calc(100% + 8px)';
          queueEl.style.left = 'auto';
        } else {
          queueEl.style.left = 'calc(100% + 8px)';
          queueEl.style.right = 'auto';
        }
        if (clampedPos.y > vh * 0.58) {
          queueEl.style.bottom = '0px';
          queueEl.style.top = 'auto';
        } else {
          queueEl.style.top = '0px';
          queueEl.style.bottom = 'auto';
        }
        shell.appendChild(queueEl);
      }

      uiRoot.appendChild(shell);
      attachHudDragBehavior(shell);

      // Re-clamp against real measured bounding box once mounted (excluding floating queue drawer)
      var anchorEl = shell.querySelector('.hp-card-wrap, .hp-capsule') || shell;
      var measured = anchorEl.getBoundingClientRect();
      var postClamp = clampHudPosition(
        { x: parseFloat(shell.style.left), y: parseFloat(shell.style.top) },
        measured.width,
        measured.height,
        state.hudExpanded
      );
      shell.style.left = postClamp.x + 'px';
      shell.style.top = postClamp.y + 'px';
    }

    // In-page Orientation & Antipopup Panel (Alt+Shift+O or •••)
    if (state.panelVisible) {
      var panel = document.createElement('div');
      panel.className = 'hp-panel';
      if (state.session && state.isControlledTab) {
        var panelAnchor = uiRoot.querySelector('.hp-card-wrap, .hp-capsule') || uiRoot.querySelector('.hp-hud-shell');
        if (panelAnchor) {
          var hRect = panelAnchor.getBoundingClientRect();
          var pVw = window.innerWidth || 1200;
          var panelW = 288;
          var placeLeft = hRect.left > pVw * 0.42;
          var targetX = placeLeft
            ? Math.max(8, Math.round(hRect.left - panelW - 10))
            : Math.min(pVw - panelW - 8, Math.round(hRect.right + 10));
          panel.style.left = targetX + 'px';
          panel.style.right = 'auto';
          panel.style.bottom = '20px';
        }
      }
      var isPaused = Boolean(state.config && state.config.antipopup && state.config.antipopup.paused);
      panel.innerHTML =
        '<div class="hp-head"><strong>Orientação &amp; Antipopup</strong>' +
        '<button type="button" class="hp-btn" data-p="close">Ocultar</button></div>' +
        '<button type="button" class="hp-acc-btn" data-psec="orientation"><span>Orientação (' + escapeHtml(state.tabOrientation.effectiveMode) + ')</span><span>' + (state.panelSection === 'orientation' ? '▾' : '▸') + '</span></button>' +
        (state.panelSection === 'orientation'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="flex:1;justify-content:center;" data-po="normal">Normal</button>' +
            '<button type="button" class="hp-btn" style="flex:1;justify-content:center;" data-po="portrait">Retrato</button>' +
            '<button type="button" class="hp-btn" style="flex:1;justify-content:center;" data-po="landscape">Paisagem</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="width:100%;justify-content:center;" data-p="touch">' +
            (state.tabOrientation.touchEmulation ? 'Toque: Ativo' : 'Toque: Desativado') + '</button>' +
            '</div></div>'
          : '') +
        '<button type="button" class="hp-acc-btn" data-psec="antipopup"><span>Antipopup (' + (isPaused ? 'Pausado' : 'Ativo') + ')</span><span>' + (state.panelSection === 'antipopup' ? '▾' : '▸') + '</span></button>' +
        (state.panelSection === 'antipopup'
          ? '<div class="hp-acc-body"><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="flex:1;justify-content:center;" data-p="pause">' + (isPaused ? 'Retomar' : 'Pausar') + '</button>' +
            '<button type="button" class="hp-btn" style="flex:1;justify-content:center;" data-p="undo">Desfazer (' + undoStack.size() + ')</button>' +
            '</div><div class="hp-row">' +
            '<button type="button" class="hp-btn" style="width:100%;justify-content:center;" data-p="pick">' +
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
      if (res.hudPosition && typeof res.hudPosition.x === 'number') state.hudPosition = res.hudPosition;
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

  window.addEventListener('resize', function () {
    if (!isDraggingHud && !isDraggingQueue) renderUI();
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

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (changes[STORAGE_HUD_EXPANDED_KEY]) {
        state.hudExpanded = Boolean(changes[STORAGE_HUD_EXPANDED_KEY].newValue);
        renderUI();
      }
      if (changes[STORAGE_HUD_POSITION_KEY] && changes[STORAGE_HUD_POSITION_KEY].newValue) {
        state.hudPosition = changes[STORAGE_HUD_POSITION_KEY].newValue;
        if (!isDraggingHud) renderUI();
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
          state.queueOpen = false;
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
      if (msg.iconDataUrl) {
        state.iconDataUrl = msg.iconDataUrl;
        var cur = getCurrentSessionItem();
        var p = cur && state.pwasMap[cur.pwaId];
        if (p && p.icon) state.iconCache[p.icon] = msg.iconDataUrl;
      }
      prefetchNeighborAndQueueIcons();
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
      state.queueOpen = false;
      state.lastError = '';
      renderUI();
    }
  });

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

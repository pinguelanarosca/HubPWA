import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadUmdModule(relPath) {
  const code = fs.readFileSync(path.resolve(__dirname, relPath), 'utf-8');
  const mod = { exports: {} };
  const sandbox = { module: mod, exports: mod.exports, URL, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return mod.exports;
}

const orientationCore = loadUmdModule('../src/orientationCore.js');
const antipopupCore = loadUmdModule('../src/antipopupCore.js');

const { detectProviderFamily, computeWindowBoundsForMode, OrientationTabStateMachine } =
  orientationCore;
const {
  shouldProtectElement,
  detectFrameworkFamily,
  classifyPopupCandidate,
  buildCssSelectorForElement,
  createUndoStack,
} = antipopupCore;

test('Orientation: detects PG Soft vs Pragmatic/other providers and restores/resumes per tab cleanly', () => {
  assert.equal(detectProviderFamily('https://m.pg-nmga.com/fortune-tiger', 'Fortune Tiger'), 'pg');
  assert.equal(detectProviderFamily('https://site.com/lobby', 'Lobby', ['https://gs2c.pragmaticplay.net/game']), 'pragmatic');
  assert.equal(detectProviderFamily('https://site.com/lobby', 'Lobby', []), 'lobby');

  const sm = new OrientationTabStateMachine({
    defaultMode: 'portrait',
    touchEmulation: true,
    resizeWindow: true,
    autoDetectPG: true,
  });

  // Tab 10 enters portrait on lobby, Tab 20 is explicitly set to landscape (tab isolation)
  sm.setTabMode(10, 'portrait', true);
  sm.setTabMode(20, 'landscape', false);

  // Tab 10 navigates to PG game -> auto switches to normal while saving previous portrait mode
  const pgNav = sm.evaluateNavigation(10, {
    url: 'https://casino.com/play',
    iframeUrls: ['https://m.pgsoft-games.com/65/index.html'],
  });
  assert.equal(pgNav.state.effectiveMode, 'normal');
  assert.equal(pgNav.state.autoRestoredForPG, true);
  assert.equal(pgNav.state.previousModeBeforePG, 'portrait');
  assert.equal(pgNav.targetBounds, null);

  // Tab 20 remains completely isolated in landscape
  assert.equal(sm.getTabState(20).effectiveMode, 'landscape');
  assert.deepEqual({ ...computeWindowBoundsForMode('portrait') }, { width: 539, height: 993 });

  // Tab 10 switches to Pragmatic -> resumes previous portrait orientation
  const ppNav = sm.evaluateNavigation(10, {
    url: 'https://casino.com/play',
    iframeUrls: ['https://demogamesfree.pragmaticplay.net/gs2c/openGame.do'],
  });
  assert.equal(ppNav.state.effectiveMode, 'portrait');
  assert.equal(ppNav.state.autoRestoredForPG, false);
  assert.deepEqual({ ...ppNav.targetBounds }, { width: 539, height: 993 });
});

test('Antipopup: detects Vant/Vue/Ionic ad overlays with associated backdrop while protecting forms & game iframes', () => {
  const config = {
    antipopup: {
      enabled: true,
      paused: false,
      pausedDomains: [],
      preserveLegitimateModals: true,
      preserveGameIframes: true,
      blockFrameworks: { vant: true, vue: true, ionic: true, genericOverlays: true },
      domainRules: [
        { id: 'r_custom', domain: 'promo-site.com', selector: '.custom-ad-banner', enabled: true },
      ],
    },
  };

  // Vant promo popup -> blocked + associated backdrop
  const vantRes = classifyPopupCandidate(
    {
      tagName: 'div',
      className: 'van-popup van-popup--center',
      text: 'Bônus grátis de boas-vindas! Baixe o app',
      hasCloseButton: true,
      isFixedOrSticky: true,
      zIndex: 2001,
    },
    'https://cassino.example.com',
    config
  );
  assert.equal(vantRes.block, true);
  assert.equal(vantRes.framework, 'vant');
  assert.equal(vantRes.removeAssociatedBackdrop, true);

  // Vue & Ionic promo modals -> blocked
  assert.equal(detectFrameworkFamily({ tagName: 'div', className: 'v-dialog v-overlay--active' }), 'vue');
  assert.equal(detectFrameworkFamily({ tagName: 'ion-modal', className: 'ion-page' }), 'ionic');
  const ionicRes = classifyPopupCandidate(
    {
      tagName: 'ion-modal',
      className: 'promo-modal',
      hasImageBanner: true,
      hasCloseButton: true,
      isFixedOrSticky: true,
      zIndex: 1000,
    },
    'https://cassino.example.com',
    config
  );
  assert.equal(ionicRes.block, true);
  assert.equal(ionicRes.framework, 'ionic');

  // Custom domain rule -> blocked on matching domain only
  const ruleRes = classifyPopupCandidate(
    { tagName: 'div', className: 'custom-ad-banner', matchedSelectors: ['.custom-ad-banner'] },
    'https://www.promo-site.com/home',
    config
  );
  assert.equal(ruleRes.block, true);
  assert.equal(ruleRes.framework, 'rule');

  // Protected: Login / Register / Deposit / Withdraw / Confirmation / Forms
  assert.equal(
    shouldProtectElement({ tagName: 'div', className: 'van-popup', text: 'Entrar na conta', hasForm: true }, config),
    true
  );
  const depositModal = classifyPopupCandidate(
    {
      tagName: 'div',
      className: 'van-popup',
      text: 'Depósito via PIX - Recarregar saldo',
      inputCount: 1,
      isFixedOrSticky: true,
      zIndex: 2005,
    },
    'https://cassino.example.com',
    config
  );
  assert.equal(depositModal.block, false);
  assert.equal(depositModal.reason, 'protected');

  const withdrawConfirm = classifyPopupCandidate(
    {
      tagName: 'div',
      className: 'v-dialog',
      text: 'Confirmar saque para chave PIX?',
      isFixedOrSticky: true,
      zIndex: 2005,
    },
    'https://cassino.example.com',
    config
  );
  assert.equal(withdrawConfirm.block, false);

  // Protected: Game iframes and wrappers
  const gameIframe = classifyPopupCandidate(
    {
      tagName: 'iframe',
      iframeSrc: 'https://m.pg-nmga.com/fortune-tiger/index.html',
      isFixedOrSticky: true,
      zIndex: 9999,
      width: 480,
      height: 800,
    },
    'https://cassino.example.com',
    config
  );
  assert.equal(gameIframe.block, false);
  assert.equal(gameIframe.reason, 'protected');
});

test('Antipopup: CSS selector builder and undo/restore stack work reliably', () => {
  assert.equal(buildCssSelectorForElement({ id: 'promoBanner1', tagName: 'div' }), '#promoBanner1');
  assert.equal(
    buildCssSelectorForElement({ tagName: 'div', className: 'van-popup promo-box hubpwa-ignore' }),
    'div.van-popup.promo-box'
  );

  const stack = createUndoStack(5);
  stack.push({ id: 'b1', label: 'Ad 1' });
  stack.push({ id: 'b2', label: 'Ad 2' });
  assert.equal(stack.size(), 2);
  const restored = stack.popById('b1');
  assert.equal(restored.id, 'b1');
  assert.equal(stack.pop().id, 'b2');
  assert.equal(stack.size(), 0);
});

test('MV3 Manifest, background.js, content.js, and WorkSessionPage satisfy same-tab navigation, collapsible HUD, shortcuts, and zero Companion/window.open', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../manifest.json'), 'utf-8'));
  const bgSrc = fs.readFileSync(path.resolve(__dirname, '../background.js'), 'utf-8');
  const contentSrc = fs.readFileSync(path.resolve(__dirname, '../content.js'), 'utf-8');
  const workPageSrc = fs.readFileSync(path.resolve(__dirname, '../../src/components/WorkSessionPage.tsx'), 'utf-8');

  assert.equal(manifest.content_scripts[0].run_at, 'document_start');
  assert.equal(manifest.commands['hubpwa-next-url'].suggested_key.default, 'Alt+Shift+Right');
  assert.equal(manifest.commands['hubpwa-prev-url'].suggested_key.default, 'Alt+Shift+Left');

  assert.match(bgSrc, /HUBPWA_PING/);
  assert.match(bgSrc, /HUBPWA_METADATA_READY/);
  assert.match(bgSrc, /HUBPWA_HUB_SYNC_EVENT/);
  assert.match(bgSrc, /HUBPWA_REORDER_SESSION/);
  assert.match(bgSrc, /HUBPWA_MARK_FAILURE/);
  assert.match(bgSrc, /HUBPWA_SET_HUD_POSITION/);
  assert.match(bgSrc, /\?includeMeta=1/);
  assert.match(bgSrc, /navToken/);
  assert.match(bgSrc, /ensureHubSseStream/);
  assert.match(bgSrc, /function serialize\(/);
  assert.match(bgSrc, /isTypingInTab/);
  assert.match(bgSrc, /chrome\.tabs\.update/);
  assert.match(bgSrc, /webNavigation\.onCompleted/);
  assert.match(bgSrc, /webNavigation\.onErrorOccurred/);
  assert.match(bgSrc, /net::ERR_ABORTED/);
  assert.doesNotMatch(bgSrc, /chrome\.windows\.create/);

  assert.match(contentSrc, /HUBPWA_EXTENSION_READY/);
  assert.match(contentSrc, /work-session-hud-collapsed/);
  assert.match(contentSrc, /work-session-queue-drawer/);
  assert.match(contentSrc, /HUBPWA_REORDER_SESSION/);
  assert.match(contentSrc, /HUBPWA_SET_HUD_POSITION/);
  assert.match(contentSrc, /Recolher HUD/);
  assert.match(contentSrc, /chrome\.storage\.onChanged/);
  assert.match(contentSrc, /shadowHost\.isConnected/);
  assert.doesNotMatch(contentSrc, /confirm-nav/);
  assert.doesNotMatch(contentSrc, /Confirmar Acesso/i);
  assert.match(contentSrc, /fail-nav/);
  assert.match(contentSrc, /normalizeMoneyDateInput/);
  assert.match(contentSrc, /DOMContentLoaded/);
  assert.doesNotMatch(contentSrc, /marginTop\s*=/);

  assert.doesNotMatch(workPageSrc, /window\.open/);
  assert.doesNotMatch(workPageSrc, /companion/i);
  assert.doesNotMatch(workPageSrc, /work-session-confirm-btn/);
  assert.doesNotMatch(workPageSrc, /work-session-confirm-access-btn/);
  assert.doesNotMatch(workPageSrc, /Confirmar Acesso/i);
});

test('MV3 background.js runtime: autostart direct nav, technical completion recording, ERR_ABORTED ignore, SW restart recovery, and queue reorder', async () => {
  const orientationSrc = fs.readFileSync(path.resolve(__dirname, '../src/orientationCore.js'), 'utf-8');
  const bgSrc = fs.readFileSync(path.resolve(__dirname, '../background.js'), 'utf-8');

  const store = {};
  const tabsUpdated = [];
  const recordedPayloads = [];
  const windowsCreated = [];
  let commandListener = null;
  let messageListener = null;
  let committedListener = null;
  let completedListener = null;
  let historyStateListener = null;
  let errorOccurredListener = null;
  let tabUpdatedListener = null;
  let typingReturn = false;

  const sessionObj = {
    id: 'ws_sim_1',
    profileDirectory: 'Profile 5',
    status: 'active',
    viewMode: 'navigating',
    currentIndex: 0,
    items: [
      { pwaId: 'p1', name: 'Site 1', url: 'https://site1.example.com', profileDirectory: 'Profile 5', status: 'pending' },
      { pwaId: 'p2', name: 'Site 2', url: 'https://site2.example.com', profileDirectory: 'Profile 5', status: 'pending' },
      { pwaId: 'p3', name: 'Site 3', url: 'https://site3.example.com', profileDirectory: 'Profile 5', status: 'pending' },
    ],
  };

  function createSandbox() {
    const sb = {
      console,
      URL,
      Date,
      Math,
      Set,
      Map,
      Promise,
      Error,
      TextDecoder,
      AbortController,
      AbortSignal: undefined,
      FileReader: class {},
      setTimeout,
      clearTimeout,
      importScripts: () => {},
      fetch: async (url, opts) => {
        if (url.endsWith('/api/extension/status')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
        }
        if (url.includes('/navigate')) {
          const body = JSON.parse(opts.body);
          if (body.action === 'next') {
            if (sessionObj.currentIndex + 1 < sessionObj.items.length) {
              sessionObj.currentIndex += 1;
              sessionObj.viewMode = 'navigating';
              return {
                ok: true,
                status: 200,
                text: async () =>
                  JSON.stringify({
                    success: true,
                    session: structuredClone(sessionObj),
                    targetItem: sessionObj.items[sessionObj.currentIndex],
                    changed: true,
                    boundary: null,
                  }),
              };
            }
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  success: true,
                  session: structuredClone(sessionObj),
                  targetItem: sessionObj.items[sessionObj.currentIndex],
                  changed: false,
                  boundary: 'end',
                  boundaryMessage: 'Fim da lista. Use Anterior ou Listagem.',
                }),
            };
          }
        }
        if (url.includes('/reorder')) {
          const body = JSON.parse(opts.body);
          const activeId = sessionObj.items[sessionObj.currentIndex]?.pwaId;
          const [moved] = sessionObj.items.splice(body.fromIndex, 1);
          sessionObj.items.splice(body.toIndex, 0, moved);
          sessionObj.currentIndex = sessionObj.items.findIndex((it) => it.pwaId === activeId);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ success: true, changed: true, session: structuredClone(sessionObj) }),
          };
        }
        if (url.includes('/record-navigation')) {
          const body = JSON.parse(opts.body);
          recordedPayloads.push(body);
          const match = sessionObj.items.find((it) => it.pwaId === body.pwaId);
          if (match) {
            match.status = body.ok ? 'accessed' : 'failed';
          }
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                success: true,
                session: structuredClone(sessionObj),
                matchedItem: match || null,
                markedAccessed: Boolean(body.ok),
                item: match ? { id: match.pwaId, accessCount: body.ok ? 1 : 0 } : null,
              }),
          };
        }
        return { ok: true, status: 200, text: async () => '{}' };
      },
      chrome: {
        runtime: {
          lastError: null,
          onMessage: { addListener: (fn) => { messageListener = fn; } },
          onInstalled: { addListener: () => {} },
        },
        storage: {
          local: {
            get: (keys, cb) => cb({ ...store }),
            set: (obj, cb) => {
              Object.assign(store, obj);
              cb && cb();
            },
          },
        },
        tabs: {
          query: async () => [{ id: 77, windowId: 10, url: 'http://127.0.0.1:3000/?workSession=ws_sim_1' }],
          get: async (id) => ({ id, windowId: 10 }),
          update: async (id, props) => {
            tabsUpdated.push({ id, ...props });
            return { id, windowId: 10, url: props.url };
          },
          sendMessage: (_tabId, _msg, cb) => cb && cb(),
          onUpdated: { addListener: (fn) => { tabUpdatedListener = fn; } },
          onRemoved: { addListener: () => {} },
        },
        windows: {
          update: async () => ({}),
          create: async (opts) => {
            windowsCreated.push(opts);
            return { id: 99, tabs: [] };
          },
        },
        scripting: {
          executeScript: async () => [{ result: typingReturn }],
        },
        commands: {
          onCommand: { addListener: (fn) => { commandListener = fn; } },
        },
        webNavigation: {
          onCommitted: { addListener: (fn) => { committedListener = fn; } },
          onCompleted: { addListener: (fn) => { completedListener = fn; } },
          onHistoryStateUpdated: { addListener: (fn) => { historyStateListener = fn; } },
          onErrorOccurred: { addListener: (fn) => { errorOccurredListener = fn; } },
        },
      },
    };
    sb.globalThis = sb;
    vm.runInNewContext(orientationSrc + '\n' + bgSrc, sb);
  }

  createSandbox();

  const sendMsg = (msg, senderTab = { id: 77, windowId: 10 }) =>
    new Promise((resolve) => {
      messageListener(msg, { tab: senderTab }, resolve);
    });

  // 1. Bind active tab with autostart: true -> immediately calls chrome.tabs.update for p1 WITHOUT recording access yet
  const bindRes = await sendMsg({
    type: 'HUBPWA_BIND_WORK_TAB',
    sessionId: 'ws_sim_1',
    profileDirectory: 'Profile 5',
    autostart: true,
    session: structuredClone(sessionObj),
  });
  assert.equal(bindRes.ok, true);
  assert.equal(tabsUpdated.length, 1);
  assert.equal(tabsUpdated[0].url, 'https://site1.example.com');
  assert.equal(recordedPayloads.length, 0); // NOT prematurely recorded before load completion!
  assert.equal(windowsCreated.length, 0);

  // 2. net::ERR_ABORTED during redirect must be ignored
  errorOccurredListener({ tabId: 77, frameId: 0, error: 'net::ERR_ABORTED', url: 'https://site1.example.com' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(recordedPayloads.length, 0);

  // 3. Simulate Service Worker restart mid-navigation (reload background.js into same chrome.storage store),
  // then fire onCommitted + onCompleted + duplicate tabs.onUpdated -> records p1 ONCE with redirected URL!
  createSandbox();
  committedListener({ tabId: 77, frameId: 0, url: 'https://site1.example.com/lobby' });
  completedListener({ tabId: 77, frameId: 0, url: 'https://site1.example.com/lobby' });
  tabUpdatedListener(77, { status: 'complete' }, { id: 77, url: 'https://site1.example.com/lobby' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(recordedPayloads.length, 1);
  assert.equal(recordedPayloads[0].pwaId, 'p1');
  assert.equal(recordedPayloads[0].ok, true);
  assert.equal(recordedPayloads[0].finalUrl, 'https://site1.example.com/lobby');
  assert.equal(recordedPayloads[0].profileDirectory, 'Profile 5');

  // 4. Typing guard blocks Alt+Shift+Right shortcut when typingReturn is true
  typingReturn = true;
  commandListener('hubpwa-next-url');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(tabsUpdated.length, 1);

  // 5. Advance to p2 and simulate DNS error -> records ok: false, NEVER ok: true
  typingReturn = false;
  commandListener('hubpwa-next-url');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(tabsUpdated.length, 2);
  assert.equal(tabsUpdated[1].url, 'https://site2.example.com');
  errorOccurredListener({ tabId: 77, frameId: 0, error: 'net::ERR_NAME_NOT_RESOLVED', url: 'https://site2.example.com' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(recordedPayloads.length, 2);
  assert.equal(recordedPayloads[1].pwaId, 'p2');
  assert.equal(recordedPayloads[1].ok, false);
  assert.match(recordedPayloads[1].errorMessage, /ERR_NAME_NOT_RESOLVED/);

  // 6. Reorder p2 (index 1) -> index 2 via HUBPWA_REORDER_SESSION preserves p2 active identity & counter 3/3
  const reordRes = await sendMsg({
    type: 'HUBPWA_REORDER_SESSION',
    sessionId: 'ws_sim_1',
    fromIndex: 1,
    toIndex: 2,
  });
  assert.equal(reordRes.ok, true);
  assert.equal(reordRes.session.currentIndex, 2);
  assert.deepEqual(
    Array.from(reordRes.session.items, (it) => it.pwaId),
    ['p1', 'p3', 'p2']
  );

  // 7. Next past end hits boundary: NO extra chrome.tabs.update, stores lastError boundary notice
  commandListener('hubpwa-next-url');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(tabsUpdated.length, 2);
  assert.match(store.hubpwa_active_work_session_v1.lastError, /Fim da lista/);

  // 8. Save HUD position & GET_COUNTER check
  await sendMsg({ type: 'HUBPWA_SET_HUD_POSITION', position: { x: 140, y: 92 } });
  assert.deepEqual({ ...store.hubpwa_hud_position_v1 }, { x: 140, y: 92 });
  const counterRes = await sendMsg({ type: 'HUBPWA_GET_COUNTER' });
  assert.equal(counterRes.visible, true);
  assert.equal(counterRes.index, 3);
  assert.equal(counterRes.total, 3);
  assert.ok(historyStateListener);
});


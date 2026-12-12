import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('MV3 Manifest: clean MV3 architecture with zero bloated scripts and 4 navigation commands', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../manifest.json'), 'utf-8'));
  const bgSrc = fs.readFileSync(path.resolve(__dirname, '../background.js'), 'utf-8');
  const contentSrc = fs.readFileSync(path.resolve(__dirname, '../content.js'), 'utf-8');
  const workPageSrc = fs.readFileSync(path.resolve(__dirname, '../../src/components/WorkSessionPage.tsx'), 'utf-8');

  // Clean manifest content scripts: only content.js
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].js, ['content.js']);
  assert.equal(manifest.content_scripts[0].run_at, 'document_start');

  // 4 Registered commands for both Alt+Shift and Ctrl+Shift
  assert.equal(manifest.commands['hubpwa-next-url'].suggested_key.default, 'Alt+Shift+Right');
  assert.equal(manifest.commands['hubpwa-prev-url'].suggested_key.default, 'Alt+Shift+Left');
  assert.equal(manifest.commands['hubpwa-next-url-ctrl'].suggested_key.default, 'Ctrl+Shift+Right');
  assert.equal(manifest.commands['hubpwa-prev-url-ctrl'].suggested_key.default, 'Ctrl+Shift+Left');

  // Purged non-essential modules: zero references to antipopup or orientation modules
  assert.doesNotMatch(bgSrc, /antipopup/i);
  assert.doesNotMatch(bgSrc, /orientationCore/i);
  assert.doesNotMatch(bgSrc, /applyTabOrientationEffects/i);
  assert.doesNotMatch(bgSrc, /applyTouchEmulation/i);
  assert.doesNotMatch(contentSrc, /HubPWAAntiPopupCore/);
  assert.doesNotMatch(contentSrc, /HubPWAOrientationCore/);
  assert.doesNotMatch(contentSrc, /hp-panel/);
  assert.doesNotMatch(contentSrc, /scanAndFilterPopups/);

  // Background engine features
  assert.match(bgSrc, /HUBPWA_PING/);
  assert.match(bgSrc, /HUBPWA_METADATA_READY/);
  assert.match(bgSrc, /HUBPWA_HUB_SYNC_EVENT/);
  assert.match(bgSrc, /HUBPWA_REORDER_SESSION/);
  assert.match(bgSrc, /HUBPWA_MARK_FAILURE/);
  assert.match(bgSrc, /HUBPWA_SET_HUD_POSITION/);
  assert.match(bgSrc, /navToken/);
  assert.match(bgSrc, /ensureHubSseStream/);
  assert.match(bgSrc, /function serialize\(/);
  assert.match(bgSrc, /isTypingInTab/);
  assert.match(bgSrc, /chrome\.tabs\.update/);
  assert.match(bgSrc, /webNavigation\.onCompleted/);
  assert.match(bgSrc, /webNavigation\.onErrorOccurred/);
  assert.match(bgSrc, /net::ERR_ABORTED/);
  assert.doesNotMatch(bgSrc, /chrome\.windows\.create/);

  // Content script vertical HUD
  assert.match(contentSrc, /HUBPWA_EXTENSION_READY/);
  assert.match(contentSrc, /work-session-hud-collapsed/);
  assert.match(contentSrc, /work-session-queue-drawer/);
  assert.match(contentSrc, /HUBPWA_REORDER_SESSION/);
  assert.match(contentSrc, /HUBPWA_SET_HUD_POSITION/);
  assert.match(contentSrc, /Recolher HUD/);
  assert.match(contentSrc, /chrome\.storage\.onChanged/);
  assert.match(contentSrc, /shadowHost\.isConnected/);
  assert.match(contentSrc, /fail-nav/);
  assert.match(contentSrc, /normalizeMoneyDateInput/);
  assert.match(contentSrc, /DOMContentLoaded/);
  assert.doesNotMatch(contentSrc, /marginTop\s*=/);

  // WorkSessionPage: single-tab, zero Companion, zero window.open
  assert.doesNotMatch(workPageSrc, /window\.open/);
  assert.doesNotMatch(workPageSrc, /companion/i);
  assert.doesNotMatch(workPageSrc, /work-session-confirm-btn/);
  assert.doesNotMatch(workPageSrc, /work-session-confirm-access-btn/);
  assert.doesNotMatch(workPageSrc, /Confirmar Acesso/i);
});

test('MV3 background.js runtime: autostart direct nav, technical completion recording, ERR_ABORTED ignore, SW restart recovery, and queue reorder', async () => {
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
    vm.runInNewContext(bgSrc, sb);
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

  // 4. Typing guard blocks Alt+Shift+Right and Ctrl+Shift+Right shortcuts when typingReturn is true
  typingReturn = true;
  commandListener('hubpwa-next-url');
  commandListener('hubpwa-next-url-ctrl');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(tabsUpdated.length, 1); // neither executed due to typing guard

  // 5. Advance to p2 via hubpwa-next-url-ctrl (Ctrl+Shift+Right) and simulate DNS error -> records ok: false
  typingReturn = false;
  commandListener('hubpwa-next-url-ctrl');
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

test('Keyboard shortcuts: content.js and WorkSessionPage support both Alt+Shift and Ctrl+Shift with typing protection', () => {
  const contentSrc = fs.readFileSync(path.resolve(__dirname, '../content.js'), 'utf-8');
  const workPageSrc = fs.readFileSync(path.resolve(__dirname, '../../src/components/WorkSessionPage.tsx'), 'utf-8');

  // content.js shortcut listeners
  assert.match(contentSrc, /isAltShift\s*=\s*e\.altKey\s*&&\s*e\.shiftKey/);
  assert.match(contentSrc, /isCtrlShift\s*=\s*e\.ctrlKey\s*&&\s*e\.shiftKey/);
  assert.match(contentSrc, /if\s*\(!isAltShift\s*&&\s*!isCtrlShift\)\s*return;/);
  assert.match(contentSrc, /if\s*\(isTypingInPage\(\)\)\s*return;/);

  // WorkSessionPage shortcut listeners
  assert.match(workPageSrc, /isAltShift\s*=\s*e\.altKey\s*&&\s*e\.shiftKey/);
  assert.match(workPageSrc, /isCtrlShift\s*=\s*e\.ctrlKey\s*&&\s*e\.shiftKey/);
  assert.match(workPageSrc, /if\s*\(!isAltShift\s*&&\s*!isCtrlShift\)\s*return;/);
  assert.match(workPageSrc, /isContentEditable/);
});

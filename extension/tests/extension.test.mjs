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

test('MV3 Manifest, background.js, and content.js expose document_start, HUBPWA_PING, metadata push, SSE sync, and navToken contracts', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../manifest.json'), 'utf-8'));
  const bgSrc = fs.readFileSync(path.resolve(__dirname, '../background.js'), 'utf-8');
  const contentSrc = fs.readFileSync(path.resolve(__dirname, '../content.js'), 'utf-8');

  assert.equal(manifest.content_scripts[0].run_at, 'document_start');

  assert.match(bgSrc, /HUBPWA_PING/);
  assert.match(bgSrc, /HUBPWA_METADATA_READY/);
  assert.match(bgSrc, /HUBPWA_HUB_SYNC_EVENT/);
  assert.match(bgSrc, /\?includeMeta=1/);
  assert.match(bgSrc, /navToken/);
  assert.match(bgSrc, /ensureHubSseStream/);

  assert.match(contentSrc, /HUBPWA_EXTENSION_READY/);
  assert.match(contentSrc, /confirm-nav/);
  assert.match(contentSrc, /fail-nav/);
  assert.match(contentSrc, /normalizeMoneyDateInput/);
  assert.match(contentSrc, /DOMContentLoaded/);
});

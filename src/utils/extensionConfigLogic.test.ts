import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultExtensionConfig,
  normalizeRuleDomain,
  migrateExtensionConfig,
  addAntiPopupDomainRule,
  removeAntiPopupDomainRule,
} from './extensionConfigLogic';

test('createDefaultExtensionConfig provides sensible defaults for orientation, antipopup, and floating menu', () => {
  const cfg = createDefaultExtensionConfig();
  assert.equal(cfg.orientation.defaultMode, 'normal');
  assert.equal(cfg.orientation.autoDetectPG, true);
  assert.equal(cfg.antipopup.enabled, true);
  assert.equal(cfg.antipopup.preserveLegitimateModals, true);
  assert.equal(cfg.antipopup.preserveGameIframes, true);
  assert.deepEqual(cfg.floatingMenuPosition, { x: 24, y: 84 });
});

test('migrateExtensionConfig preserves legacy domain rules and normalizes domains', () => {
  assert.equal(normalizeRuleDomain('https://WWW.Exemplo.COM/lobby?a=1'), 'exemplo.com');

  const legacy = {
    mode: 'portrait',
    manualRules: [
      { id: 'r1', host: 'https://www.casino1.com/home', cssSelector: '.van-popup.ad-box', label: 'Banner 1' },
      { host: 'casino1.com', cssSelector: '.van-popup.ad-box' }, // duplicate
    ],
    floatingMenuPosition: { x: 120, y: 240 },
  };

  const migrated = migrateExtensionConfig(legacy);
  assert.equal(migrated.orientation.defaultMode, 'portrait');
  assert.equal(migrated.antipopup.domainRules.length, 1);
  assert.equal(migrated.antipopup.domainRules[0].domain, 'casino1.com');
  assert.equal(migrated.antipopup.domainRules[0].selector, '.van-popup.ad-box');
  assert.deepEqual(migrated.floatingMenuPosition, { x: 120, y: 240 });
});

test('addAntiPopupDomainRule and removeAntiPopupDomainRule manage persistent domain rules without duplicates', () => {
  let cfg = createDefaultExtensionConfig();
  cfg = addAntiPopupDomainRule(cfg, 'https://www.siteA.com/game', '.promo-overlay', 'Promo');
  assert.equal(cfg.antipopup.domainRules.length, 1);

  // Duplicate domain+selector should be ignored
  cfg = addAntiPopupDomainRule(cfg, 'sitea.com', '.promo-overlay');
  assert.equal(cfg.antipopup.domainRules.length, 1);

  const ruleId = cfg.antipopup.domainRules[0].id;
  cfg = removeAntiPopupDomainRule(cfg, ruleId);
  assert.equal(cfg.antipopup.domainRules.length, 0);
});

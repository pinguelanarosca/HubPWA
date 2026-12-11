import type { AntiPopupDomainRule, ExtensionConfig, OrientationMode } from '../types/pwa.ts';

export function createDefaultExtensionConfig(now: Date = new Date()): ExtensionConfig {
  return {
    version: 1,
    orientation: {
      defaultMode: 'normal',
      touchEmulation: true,
      resizeWindow: true,
      autoDetectPG: true,
      portraitSize: { width: 539, height: 993 },
      landscapeSize: { width: 1180, height: 760 },
    },
    antipopup: {
      enabled: true,
      paused: false,
      pausedDomains: [],
      blockFrameworks: {
        vant: true,
        vue: true,
        ionic: true,
        genericOverlays: true,
      },
      preserveLegitimateModals: true,
      preserveGameIframes: true,
      showBlockedThumbnail: true,
      thumbnailDurationMs: 4500,
      domainRules: [],
    },
    floatingMenuPosition: { x: 24, y: 84 },
    panelVisible: false,
    updatedAt: now.toISOString(),
  };
}

export function normalizeRuleDomain(input: string): string {
  const trimmed = (input || '').trim().toLowerCase();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return trimmed.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] || '';
  }
}

/**
 * Migrates legacy extension settings & manual domain rules without losing prior user rules.
 */
export function migrateExtensionConfig(
  raw: unknown,
  now: Date = new Date()
): ExtensionConfig {
  const base = createDefaultExtensionConfig(now);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;

  const rawOrient = (r.orientation && typeof r.orientation === 'object'
    ? r.orientation
    : {}) as Record<string, unknown>;

  const modeCandidate = rawOrient.defaultMode ?? r.orientationMode ?? r.mode;
  const defaultMode: OrientationMode =
    modeCandidate === 'portrait' || modeCandidate === 'landscape' || modeCandidate === 'normal'
      ? modeCandidate
      : base.orientation.defaultMode;

  const portraitRaw = (rawOrient.portraitSize || {}) as Record<string, unknown>;
  const landscapeRaw = (rawOrient.landscapeSize || {}) as Record<string, unknown>;

  const rawAnti = (r.antipopup && typeof r.antipopup === 'object'
    ? r.antipopup
    : r.antiPopup && typeof r.antiPopup === 'object'
    ? r.antiPopup
    : {}) as Record<string, unknown>;

  const rawFrameworks = (rawAnti.blockFrameworks && typeof rawAnti.blockFrameworks === 'object'
    ? rawAnti.blockFrameworks
    : {}) as Record<string, unknown>;

  const rawRules = Array.isArray(rawAnti.domainRules)
    ? rawAnti.domainRules
    : Array.isArray(r.manualRules)
    ? r.manualRules
    : Array.isArray(r.rules)
    ? r.rules
    : [];

  const domainRules: AntiPopupDomainRule[] = [];
  const seenRuleKeys = new Set<string>();
  for (let i = 0; i < rawRules.length; i += 1) {
    const entry = rawRules[i];
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const domain = normalizeRuleDomain(String(rec.domain || rec.host || ''));
    const selector = String(rec.selector || rec.cssSelector || '').trim();
    if (!domain || !selector) continue;
    const dedupeKey = `${domain}::${selector}`;
    if (seenRuleKeys.has(dedupeKey)) continue;
    seenRuleKeys.add(dedupeKey);
    domainRules.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `rule_${i}_${Date.now()}`,
      domain,
      selector,
      label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined,
      enabled: rec.enabled !== false,
      createdAt:
        typeof rec.createdAt === 'string' && rec.createdAt.trim()
          ? rec.createdAt
          : now.toISOString(),
    });
  }

  const pausedDomains = Array.isArray(rawAnti.pausedDomains)
    ? Array.from(
        new Set(
          rawAnti.pausedDomains
            .map((d) => normalizeRuleDomain(String(d)))
            .filter(Boolean)
        )
      )
    : [];

  const rawPos = (r.floatingMenuPosition && typeof r.floatingMenuPosition === 'object'
    ? r.floatingMenuPosition
    : {}) as Record<string, unknown>;

  return {
    version: 1,
    orientation: {
      defaultMode,
      touchEmulation:
        typeof rawOrient.touchEmulation === 'boolean'
          ? rawOrient.touchEmulation
          : base.orientation.touchEmulation,
      resizeWindow:
        typeof rawOrient.resizeWindow === 'boolean'
          ? rawOrient.resizeWindow
          : base.orientation.resizeWindow,
      autoDetectPG:
        typeof rawOrient.autoDetectPG === 'boolean'
          ? rawOrient.autoDetectPG
          : base.orientation.autoDetectPG,
      portraitSize: {
        width: clampDimension(portraitRaw.width, base.orientation.portraitSize.width, 320, 2560),
        height: clampDimension(portraitRaw.height, base.orientation.portraitSize.height, 420, 2160),
      },
      landscapeSize: {
        width: clampDimension(landscapeRaw.width, base.orientation.landscapeSize.width, 480, 3840),
        height: clampDimension(landscapeRaw.height, base.orientation.landscapeSize.height, 360, 2160),
      },
    },
    antipopup: {
      enabled: typeof rawAnti.enabled === 'boolean' ? rawAnti.enabled : base.antipopup.enabled,
      paused: typeof rawAnti.paused === 'boolean' ? rawAnti.paused : base.antipopup.paused,
      pausedDomains,
      blockFrameworks: {
        vant:
          typeof rawFrameworks.vant === 'boolean'
            ? rawFrameworks.vant
            : base.antipopup.blockFrameworks.vant,
        vue:
          typeof rawFrameworks.vue === 'boolean'
            ? rawFrameworks.vue
            : base.antipopup.blockFrameworks.vue,
        ionic:
          typeof rawFrameworks.ionic === 'boolean'
            ? rawFrameworks.ionic
            : base.antipopup.blockFrameworks.ionic,
        genericOverlays:
          typeof rawFrameworks.genericOverlays === 'boolean'
            ? rawFrameworks.genericOverlays
            : base.antipopup.blockFrameworks.genericOverlays,
      },
      preserveLegitimateModals:
        typeof rawAnti.preserveLegitimateModals === 'boolean'
          ? rawAnti.preserveLegitimateModals
          : base.antipopup.preserveLegitimateModals,
      preserveGameIframes:
        typeof rawAnti.preserveGameIframes === 'boolean'
          ? rawAnti.preserveGameIframes
          : base.antipopup.preserveGameIframes,
      showBlockedThumbnail:
        typeof rawAnti.showBlockedThumbnail === 'boolean'
          ? rawAnti.showBlockedThumbnail
          : base.antipopup.showBlockedThumbnail,
      thumbnailDurationMs: clampDimension(
        rawAnti.thumbnailDurationMs,
        base.antipopup.thumbnailDurationMs,
        1500,
        15000
      ),
      domainRules,
    },
    floatingMenuPosition: {
      x: clampDimension(rawPos.x, base.floatingMenuPosition.x, 8, 3000),
      y: clampDimension(rawPos.y, base.floatingMenuPosition.y, 8, 2000),
    },
    panelVisible: typeof r.panelVisible === 'boolean' ? r.panelVisible : base.panelVisible,
    updatedAt: now.toISOString(),
  };
}

function clampDimension(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function addAntiPopupDomainRule(
  config: ExtensionConfig,
  domainInput: string,
  selector: string,
  label?: string,
  now: Date = new Date()
): ExtensionConfig {
  const domain = normalizeRuleDomain(domainInput);
  const cleanSelector = (selector || '').trim();
  if (!domain || !cleanSelector) return config;

  const existing = config.antipopup.domainRules.some(
    (r) => r.domain === domain && r.selector === cleanSelector
  );
  if (existing) return config;

  const nextRule: AntiPopupDomainRule = {
    id: `rule_${now.getTime()}_${Math.random().toString(36).slice(2, 6)}`,
    domain,
    selector: cleanSelector,
    ...(label && label.trim() ? { label: label.trim() } : {}),
    enabled: true,
    createdAt: now.toISOString(),
  };

  return {
    ...config,
    antipopup: {
      ...config.antipopup,
      domainRules: [nextRule, ...config.antipopup.domainRules],
    },
    updatedAt: now.toISOString(),
  };
}

export function removeAntiPopupDomainRule(
  config: ExtensionConfig,
  ruleId: string,
  now: Date = new Date()
): ExtensionConfig {
  return {
    ...config,
    antipopup: {
      ...config.antipopup,
      domainRules: config.antipopup.domainRules.filter((r) => r.id !== ruleId),
    },
    updatedAt: now.toISOString(),
  };
}

import type { AccessHistoryEntry, AccessTimeWindowFilter, DailyFlagKey, DailyFlagState, FlagFilterKey, PWAFlags, PWAItem, PWAStats, SortOption, StatusFilter } from '../types/pwa.ts';
import { matchesAccessTimeWindow } from './historyLogic.ts';

/**
 * Returns the date in YYYY-MM-DD format in the user's local timezone
 */
export function getLocalDateString(dateInput: Date | string = new Date()): string {
  try {
    const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
    if (isNaN(d.getTime())) return '';
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  } catch {
    return '';
  }
}

/**
 * Returns the current date in YYYY-MM-DD local format
 */
export function getTodayString(d: Date = new Date()): string {
  return getLocalDateString(d);
}

/**
 * Checks whether the PWA was accessed today in the user's local timezone
 * (returns true for GREEN / Acessado hoje, false for RED / Pendente hoje)
 */
export function isAccessedToday(
  lastAccessedDate: string | null | undefined,
  todayStr: string = getTodayString()
): boolean {
  if (!lastAccessedDate) return false;

  const cleanLast = String(lastAccessedDate).trim();
  if (!cleanLast || cleanLast === 'null' || cleanLast === 'undefined') return false;

  const targetToday = todayStr || getTodayString();

  // 1. Direct match with today's local date prefix (e.g. "2026-11-09T..." startsWith "2026-11-09")
  if (cleanLast.startsWith(targetToday)) {
    return true;
  }

  // 2. Parse ISO timestamp and convert to user's local timezone date
  const accessLocalDate = getLocalDateString(cleanLast);
  if (accessLocalDate && accessLocalDate === targetToday) {
    return true;
  }

  // 3. Fallback raw slice check
  const rawPrefix = cleanLast.slice(0, 10);
  if (rawPrefix === targetToday) {
    return true;
  }

  return false;
}

/**
 * Robustly matches whether two PWA items represent the same underlying app.
 * Compares id, appId, rawFileName, desktopPath, normalized URL, and name.
 */
export function isSameOrMatchingPWA(
  a: { id?: string; clonedFromId?: string; appId?: string; url?: string; rawFileName?: string; desktopPath?: string; name?: string },
  b: { id?: string; clonedFromId?: string; appId?: string; url?: string; rawFileName?: string; desktopPath?: string; name?: string }
): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (
    a.clonedFromId ||
    b.clonedFromId ||
    a.id?.startsWith('pwa_clone_') ||
    b.id?.startsWith('pwa_clone_') ||
    a.id?.includes('__dup_') ||
    b.id?.includes('__dup_')
  ) {
    return false;
  }
  if (a.appId && b.appId && a.appId.toLowerCase() === b.appId.toLowerCase()) return true;
  if (a.rawFileName && b.rawFileName && a.rawFileName.toLowerCase() === b.rawFileName.toLowerCase()) return true;
  if (a.desktopPath && b.desktopPath && a.desktopPath === b.desktopPath) return true;

  if (a.url && b.url) {
    const cleanA = a.url.trim().toLowerCase().replace(/\/+$/, '').replace(/^https?:\/\//, '').replace(/^www\./, '');
    const cleanB = b.url.trim().toLowerCase().replace(/\/+$/, '').replace(/^https?:\/\//, '').replace(/^www\./, '');
    if (cleanA && cleanB && cleanA === cleanB) return true;
  }

  if (a.name && b.name) {
    const normNameA = a.name.trim().toLowerCase();
    const normNameB = b.name.trim().toLowerCase();
    if (normNameA && normNameB && normNameA === normNameB) return true;
  }

  return false;
}

/**
 * Non-destructively guarantees every PWAItem in a list has a unique, non-empty `id`.
 * Never removes, merges, or alters user data (notes, flags, ratings, folders, profiles, or history).
 * If a duplicate or empty `id` is found, subsequent copies receive a deterministic unique suffix (`__dup_2`, `__dup_3`, ...).
 */
export function ensureUniquePWAIds(items: PWAItem[]): PWAItem[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const seenIds = new Set<string>();
  const result: PWAItem[] = [];

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!item || typeof item !== 'object') continue;

    const rawId = typeof item.id === 'string' ? item.id.trim() : '';

    if (!rawId) {
      const slug =
        (item.appId || item.name || 'item')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 24) || 'item';
      let counter = 1;
      let candidate = `pwa_repaired_${slug}_${idx}`;
      while (seenIds.has(candidate)) {
        counter++;
        candidate = `pwa_repaired_${slug}_${idx}_${counter}`;
      }
      seenIds.add(candidate);
      result.push({ ...item, id: candidate });
      continue;
    }

    if (!seenIds.has(rawId)) {
      seenIds.add(rawId);
      result.push(item.id === rawId ? item : { ...item, id: rawId });
      continue;
    }

    let counter = 2;
    let candidate = `${rawId}__dup_${counter}`;
    while (seenIds.has(candidate)) {
      counter++;
      candidate = `${rawId}__dup_${counter}`;
    }
    seenIds.add(candidate);
    result.push({ ...item, id: candidate });
  }

  return result;
}

/**
 * Detects whether an app or desktop shortcut belongs to Android or Redroid
 */
export function isAndroidOrRedroidApp(app: {
  name?: string;
  rawFileName?: string;
  execLine?: string;
  url?: string;
  notes?: string;
  category?: string;
  desktopPath?: string;
  appId?: string;
  aliases?: string[];
}): boolean {
  if (!app) return false;

  const aliasesStr = Array.isArray(app.aliases) ? app.aliases.join(' ') : '';
  const text = [
    app.name || '',
    app.rawFileName || '',
    app.execLine || '',
    app.url || '',
    app.notes || '',
    app.category || '',
    app.desktopPath || '',
    app.appId || '',
    aliasesStr,
  ]
    .join(' ')
    .toLowerCase();

  return (
    text.includes('redroid') ||
    text.includes('android') ||
    text.includes('waydroid') ||
    text.includes('anbox') ||
    text.includes('scrcpy')
  );
}

/**
 * Formats access timestamp into human-readable date and time for access logs
 */
export function formatAccessDateTime(
  dateInput: string | null | undefined
): { dateStr: string; timeStr: string; fullStr: string; hasRecord: boolean } {
  if (!dateInput || !dateInput.trim()) {
    return { dateStr: '', timeStr: '', fullStr: 'Sem registro', hasRecord: false };
  }

  try {
    const raw = dateInput.trim();
    let y = '';
    let m = '';
    let d = '';
    let hh = '';
    let mm = '';
    let ss = '';

    if (raw.includes('T')) {
      const [dPart, tPart] = raw.split('T');
      if (dPart) {
        const dPieces = dPart.split('-');
        if (dPieces.length === 3) {
          [y, m, d] = dPieces;
        }
      }
      if (tPart) {
        const cleanT = tPart.replace(/Z|[-+].*$/, '');
        const tPieces = cleanT.split(':');
        if (tPieces.length >= 2) {
          hh = tPieces[0].padStart(2, '0');
          mm = tPieces[1].padStart(2, '0');
          ss = (tPieces[2] || '').split('.')[0].padStart(2, '0');
        }
      }
    } else if (raw.includes('-')) {
      const dPieces = raw.split('-');
      if (dPieces.length === 3) {
        [y, m, d] = dPieces;
      }
    }

    if (!d || !m) {
      const parsedDate = new Date(raw);
      if (!isNaN(parsedDate.getTime())) {
        y = String(parsedDate.getFullYear());
        m = String(parsedDate.getMonth() + 1).padStart(2, '0');
        d = String(parsedDate.getDate()).padStart(2, '0');
        hh = String(parsedDate.getHours()).padStart(2, '0');
        mm = String(parsedDate.getMinutes()).padStart(2, '0');
        ss = String(parsedDate.getSeconds()).padStart(2, '0');
      }
    }

    if (!d || !m) {
      return { dateStr: raw, timeStr: '', fullStr: raw, hasRecord: true };
    }

    const dateStr = `${d}/${m}/${y || ''}`.replace(/\/$/, '');
    const timeStr = hh && mm ? (ss ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`) : '';
    const fullStr = timeStr ? `${dateStr} às ${timeStr}` : dateStr;

    return {
      dateStr,
      timeStr,
      fullStr,
      hasRecord: true,
    };
  } catch {
    return { dateStr: '', timeStr: '', fullStr: 'Sem registro', hasRecord: false };
  }
}

/**
 * Formats access timestamp strictly as "DD/MM HH:mm" without seconds.
 * Example: "06/11 14:32"
 */
export function formatAccessCompact(dateInput: string | null | undefined): string {
  if (!dateInput || !dateInput.trim()) {
    return '';
  }
  try {
    const raw = dateInput.trim();
    let m = '';
    let d = '';
    let hh = '00';
    let mm = '00';

    if (raw.includes('T')) {
      const [dPart, tPart] = raw.split('T');
      if (dPart) {
        const dPieces = dPart.split('-');
        if (dPieces.length === 3) {
          [, m, d] = dPieces;
        }
      }
      if (tPart) {
        const cleanT = tPart.replace(/Z|[-+].*$/, '');
        const tPieces = cleanT.split(':');
        if (tPieces.length >= 2) {
          hh = tPieces[0].padStart(2, '0');
          mm = tPieces[1].padStart(2, '0');
        }
      }
    } else if (raw.includes('-')) {
      const dPieces = raw.split('-');
      if (dPieces.length === 3) {
        [, m, d] = dPieces;
      }
    }

    if (!d || !m) {
      const parsedDate = new Date(raw);
      if (!isNaN(parsedDate.getTime())) {
        m = String(parsedDate.getMonth() + 1).padStart(2, '0');
        d = String(parsedDate.getDate()).padStart(2, '0');
        hh = String(parsedDate.getHours()).padStart(2, '0');
        mm = String(parsedDate.getMinutes()).padStart(2, '0');
      }
    }

    if (!d || !m) {
      return '';
    }

    return `${d}/${m} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

/**
 * Formats access timestamp with dash: "06/11 - 21:22" or "- Sem registro -" when missing
 */
export function formatAccessLogDash(dateInput: string | null | undefined): string {
  const compact = formatAccessCompact(dateInput);
  if (!compact) return '- Sem registro -';
  return compact.replace(' ', ' - ');
}

/**
 * Marks a PWA item as accessed today
 */
export function markAsAccessed(
  item: PWAItem,
  now: Date = new Date(),
  todayStr: string = getTodayString(now)
): PWAItem {
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const localIso = `${todayStr}T${hours}:${minutes}:${seconds}.000Z`;

  const existingLogs = Array.isArray(item.accessLogs) ? item.accessLogs : [];
  const updatedLogs = [localIso, ...existingLogs.filter((l) => l !== localIso)].slice(0, 60);

  const existingHistory = Array.isArray(item.accessHistory) ? item.accessHistory : [];
  const updatedHistory = [
    {
      timestamp: localIso,
      source: 'hub' as const,
      profileDirectory: item.profileDirectory,
      visitedUrl: item.url,
    },
    ...existingHistory.filter((h) => h && h.timestamp !== localIso),
  ].slice(0, 80);

  return {
    ...item,
    lastAccessedDate: localIso,
    accessLogs: updatedLogs,
    accessHistory: updatedHistory,
    accessCount: (item.accessCount || 0) + 1,
  };
}

/**
 * Toggles a PWA's daily access state (accessed <-> pending)
 */
export function toggleAccessedToday(
  item: PWAItem,
  todayStr: string = getTodayString()
): PWAItem {
  const currentlyAccessed = isAccessedToday(item.lastAccessedDate, todayStr);
  if (currentlyAccessed) {
    return {
      ...item,
      lastAccessedDate: null,
      accessCount: Math.max(0, (item.accessCount || 1) - 1),
    };
  } else {
    const now = new Date();
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');
    const localIso = `${todayStr}T${hours}:${minutes}:${seconds}.000Z`;

    const existingLogs = Array.isArray(item.accessLogs) ? item.accessLogs : [];
    const updatedLogs = [localIso, ...existingLogs.filter((l) => l !== localIso)].slice(0, 60);

    const existingHistory = Array.isArray(item.accessHistory) ? item.accessHistory : [];
    const updatedHistory = [
      {
        timestamp: localIso,
        source: 'hub' as const,
        profileDirectory: item.profileDirectory,
        visitedUrl: item.url,
      },
      ...existingHistory.filter((h) => h && h.timestamp !== localIso),
    ].slice(0, 80);

    return {
      ...item,
      lastAccessedDate: localIso,
      accessLogs: updatedLogs,
      accessHistory: updatedHistory,
      accessCount: (item.accessCount || 0) + 1,
    };
  }
}

/**
 * Detects legacy generic-prone third-party favicon URLs that frequently serve monochrome letter placeholders
 */
export function isDeprecatedGenericIconUrl(iconUrl?: string | null): boolean {
  if (!iconUrl || !iconUrl.trim()) return false;
  const lower = iconUrl.trim().toLowerCase();
  return (
    lower.includes('google.com/s2/favicons') ||
    lower.includes('gstatic.com/faviconv2') ||
    lower.includes('icons.duckduckgo.com')
  );
}

/**
 * Returns true if an icon URL represents an explicit custom image/URL or a web-resolved /api/icon?domain=...
 * reference that should be preserved across local .desktop rescans (never overwritten by chrome-* paths).
 */
export function isPreservableIconUrl(iconUrl?: string | null): boolean {
  if (!iconUrl || !iconUrl.trim()) return false;
  const clean = iconUrl.trim();
  if (isDeprecatedGenericIconUrl(clean)) return false;
  if (clean.startsWith('data:')) return true;
  if (clean.startsWith('http://') || clean.startsWith('https://')) return true;
  if (clean.includes('/api/icon')) {
    return (
      clean.includes('domain=') &&
      !clean.includes('name=chrome-') &&
      !clean.includes('path=')
    );
  }
  return false;
}

/**
 * Detects whether a local icon candidate name/path refers to Chrome's auto-generated shortcut icon
 */
export function isChromeShortcutLocalCandidate(cand?: string | null): boolean {
  if (!cand) return false;
  const lower = cand.trim().toLowerCase();
  return (
    /(?:^|[\\/=?&])chrome-/i.test(lower) ||
    /(?:^|[\\/_-])profile[_\s-]?\d+/i.test(lower) ||
    /[-_]default(?:\.\w+)?$/i.test(lower) ||
    lower.includes('web applications') ||
    lower.includes('google-chrome')
  );
}

/**
 * Returns true if a stored icon URL points to a Chrome shortcut local reference (/api/icon?name=chrome-... or path=...)
 * while a real web domain exists to resolve an authentic web logo instead.
 */
export function shouldUpgradeChromeShortcutIcon(iconUrl?: string | null, appUrl?: string | null): boolean {
  if (!iconUrl || !iconUrl.trim()) return false;
  const clean = iconUrl.trim();
  if (!clean.includes('/api/icon')) return false;
  const isLegacyChromeRef =
    clean.includes('name=chrome-') ||
    clean.includes('path=') ||
    (!clean.includes('domain=') && isChromeShortcutLocalCandidate(clean));
  if (!isLegacyChromeRef) return false;

  if (!appUrl || !appUrl.trim()) return false;
  const domain = getCleanDomain(appUrl).trim().toLowerCase();
  return Boolean(
    domain &&
      domain.includes('.') &&
      domain !== 'app.com' &&
      domain !== 'seu-app.com' &&
      !domain.includes('localhost')
  );
}

/**
 * Appends or replaces a cache-busting `&v=<token>` query param on non-data-URI icon URLs.
 */
export function appendCacheBuster(iconUrl: string, token: string | number): string {
  if (!iconUrl || !iconUrl.trim()) return '';
  const clean = iconUrl.trim();
  if (clean.startsWith('data:')) return clean;

  const stripped = clean
    .replace(/([?&])v=[^&]*&?/g, '$1')
    .replace(/([?&])refresh=[^&]*&?/g, '$1')
    .replace(/[?&]$/, '');

  const separator = stripped.includes('?') ? '&' : '?';
  return `${stripped}${separator}v=${encodeURIComponent(String(token))}`;
}

/**
 * Extracts ordered icon candidate URLs (apple-touch-icon, link icon, og:image) from HTML regardless of attribute order.
 */
export function extractHtmlIconCandidates(html: string, domain: string): string[] {
  if (!html || !domain) return [];
  const rawHrefs: string[] = [];

  const linkTags = html.match(/<link\b[^>]*>/gi) || [];
  const appleLinks: string[] = [];
  const standardLinks: string[] = [];

  for (const tag of linkTags) {
    const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!relMatch || !hrefMatch) continue;
    const rel = relMatch[1].toLowerCase();
    const href = hrefMatch[1].trim();
    if (!href || href.startsWith('data:text')) continue;
    if (rel.includes('apple-touch-icon')) {
      appleLinks.push(href);
    } else if (/\bicon\b/i.test(rel)) {
      standardLinks.push(href);
    }
  }

  rawHrefs.push(...appleLinks, ...standardLinks);

  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const propMatch = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i);
    const contentMatch = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (!propMatch || !contentMatch) continue;
    const prop = propMatch[1].toLowerCase();
    if (prop === 'og:image' || prop === 'twitter:image') {
      rawHrefs.push(contentMatch[1].trim());
    }
  }

  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const rawHref of rawHrefs) {
    let absUrl = '';
    if (rawHref.startsWith('http://') || rawHref.startsWith('https://') || rawHref.startsWith('data:image')) {
      absUrl = rawHref;
    } else if (rawHref.startsWith('//')) {
      absUrl = `https:${rawHref}`;
    } else if (rawHref.startsWith('/')) {
      absUrl = `https://${domain}${rawHref}`;
    } else {
      absUrl = `https://${domain}/${rawHref.replace(/^\.\//, '')}`;
    }
    if (absUrl && !seen.has(absUrl)) {
      seen.add(absUrl);
      resolved.push(absUrl);
    }
  }
  return resolved;
}

/**
 * Resolves the favicon URL once at insertion time.
 * This stores the static icon URL permanently in the PWA object to prevent system overload.
 */
export function resolveFaviconAtInsertion(url: string, customIcon?: string, name?: string): string {
  if (
    customIcon &&
    customIcon.trim().length > 0 &&
    !customIcon.includes('/api/icon') &&
    !isDeprecatedGenericIconUrl(customIcon)
  ) {
    return customIcon.trim();
  }

  let domain = '';
  if (url) {
    try {
      const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
      domain = parsed.hostname.replace(/^www\./, '');
      if (domain.endsWith('com.com')) {
        domain = domain.slice(0, -7) + '.com';
      }
    } catch {
      // ignore
    }
  }

  // If no domain or placeholder domain, check if name contains a domain (e.g. 03win.com, 13E.COM)
  if ((!domain || domain === 'app.com' || domain === 'seu-app.com') && name) {
    const domainMatch = name.trim().match(/([a-zA-Z0-9-]+\.[a-zA-Z]{2,}(?:\.[a-zA-Z]{2,})?)/i);
    if (domainMatch) {
      domain = domainMatch[1].toLowerCase().replace(/^www\./, '');
    }
  }

  if (!domain) return '';

  // Use local smart proxy that validates image size and filters out generic letter placeholders
  const nameQuery = name ? `&name=${encodeURIComponent(name)}` : '';
  return `/api/icon?domain=${encodeURIComponent(domain)}${nameQuery}`;
}

/**
 * Backwards-compatible alias for resolveFaviconAtInsertion
 */
export const getFaviconUrl = resolveFaviconAtInsertion;

/**
 * Extracts a clean domain label from a URL
 */
export function getCleanDomain(url: string): string {
  try {
    const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
    let domain = parsed.hostname.replace(/^www\./, '');
    if (domain.endsWith('com.com')) {
      domain = domain.slice(0, -7) + '.com';
    }
    return domain;
  } catch {
    return url;
  }
}

/**
 * Computes dashboard statistics for daily progress
 */
export function calculateStats(items: PWAItem[], todayStr: string = getTodayString()): PWAStats {
  const safeItems = Array.isArray(items) ? items.filter((it) => it && typeof it === 'object' && typeof it.name === 'string') : [];
  const total = safeItems.length;
  if (total === 0) {
    return {
      total: 0,
      accessedTodayCount: 0,
      pendingTodayCount: 0,
      completionPercentage: 0,
    };
  }

  let accessedCount = 0;
  for (const item of safeItems) {
    if (isAccessedToday(item.lastAccessedDate, todayStr)) {
      accessedCount++;
    }
  }

  const pendingCount = total - accessedCount;
  const percentage = Math.round((accessedCount / total) * 100);

  return {
    total,
    accessedTodayCount: accessedCount,
    pendingTodayCount: pendingCount,
    completionPercentage: percentage,
  };
}

/**
 * Normalizes text for resilient searching (lowercased, diacritics stripped, trimmed)
 */
export function normalizeSearchText(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Returns compact alphanumeric representation of text (e.g. "95-D" -> "95d")
 */
export function toCompactAlphaNumeric(text: string | null | undefined): string {
  if (!text) return '';
  return normalizeSearchText(text).replace(/[^a-z0-9]/g, '');
}

/**
 * Intelligent search matcher for PWA items
 */
export function matchesPWASearch(item: PWAItem, rawQuery: string): boolean {
  if (!rawQuery || !rawQuery.trim()) return true;
  const qNorm = normalizeSearchText(rawQuery);
  const qCompact = toCompactAlphaNumeric(rawQuery);
  if (!qNorm) return true;

  const queryTokens = qNorm.split(/\s+/).filter(Boolean);
  const domain = getCleanDomain(item.url || '');

  const corpusParts: string[] = [
    item.name || '',
    item.url || '',
    domain,
    item.rawFileName || '',
    item.appId || '',
    item.profileDirectory || '',
    item.category || '',
    item.notes || '',
    ...(Array.isArray(item.aliases) ? item.aliases : []),
    ...(Array.isArray(item.mergedNames) ? item.mergedNames : []),
    ...(Array.isArray(item.mergedDesktopFiles) ? item.mergedDesktopFiles : []),
  ];

  const fullCorpusNorm = corpusParts.map(normalizeSearchText).join(' ');
  const fullCorpusCompact = corpusParts.map(toCompactAlphaNumeric).join(' ');

  // 1. All search tokens match in normalized text
  const allTokensMatch = queryTokens.every((token) => fullCorpusNorm.includes(token));
  if (allTokensMatch) return true;

  // 2. Compact alphanumeric match (e.g. "95D" matching "95-D" or "95d.desktop")
  if (qCompact.length >= 2 && fullCorpusCompact.includes(qCompact)) {
    return true;
  }

  return false;
}

/**
 * Filters and sorts PWA list
 */
export function filterAndSortPWAs(
  items: PWAItem[],
  options: {
    search?: string;
    category?: string;
    group?: string;
    folderFilter?: string;
    folderFilterIds?: Set<string>;
    validFolderIds?: Set<string>;
    statusFilter?: StatusFilter;
    starFilter?: string;
    profileFilter?: string;
    flagFilters?: FlagFilterKey[];
    timeWindow?: AccessTimeWindowFilter | null;
    sortBy?: SortOption;
    todayStr?: string;
  }
): PWAItem[] {
  const safeItems = Array.isArray(items) ? items.filter((it) => it && typeof it === 'object' && typeof it.name === 'string') : [];
  const {
    search = '',
    category,
    group,
    folderFilter = 'all',
    folderFilterIds,
    validFolderIds,
    statusFilter = 'all',
    starFilter = 'all',
    profileFilter = 'all',
    flagFilters = [],
    timeWindow = null,
    sortBy = 'pinned',
    todayStr = getTodayString(),
  } = options;

  const targetGroup = group || category || 'all';
  const rawProfileFilter = (profileFilter || 'all').trim();
  const normalizedProfileFilter =
    rawProfileFilter.toLowerCase() === 'all'
      ? 'all'
      : rawProfileFilter.toLowerCase() === 'none'
      ? 'none'
      : normalizeChromeProfileInput(rawProfileFilter).toLowerCase();

  return safeItems
    .filter((item) => {
      // Folder filter
      if (folderFilter && folderFilter !== 'all') {
        if (folderFilter === 'unfiled') {
          if (item.folderId && (!validFolderIds || validFolderIds.has(item.folderId))) {
            return false;
          }
        } else if (folderFilterIds) {
          if (!item.folderId || !folderFilterIds.has(item.folderId)) {
            return false;
          }
        } else if (item.folderId !== folderFilter) {
          return false;
        }
      }

      // Group/Category filter
      if (targetGroup !== 'all') {
        const itemGroup = item.group || item.category || 'Geral';
        if (itemGroup.toLowerCase() !== targetGroup.toLowerCase()) {
          return false;
        }
      }

      // Daily status filter
      if (statusFilter !== 'all') {
        const accessed = isAccessedToday(item.lastAccessedDate, todayStr);
        if (statusFilter === 'accessed' && !accessed) return false;
        if (statusFilter === 'pending' && accessed) return false;
      }

      // Star rating filter
      if (starFilter && starFilter !== 'all') {
        const rating = typeof item.rating === 'number' ? item.rating : (item.pinned ? 5 : 0);
        if (starFilter === '5' && rating !== 5) return false;
        if (starFilter === '4' && rating < 4) return false;
        if (starFilter === '3' && rating < 3) return false;
        if (starFilter === 'unrated' && rating > 0) return false;
      }

      // Chrome profile filter
      if (normalizedProfileFilter !== 'all') {
        const itemProfileKey = getNormalizedPWAChromeProfileKey(item);
        if (normalizedProfileFilter === 'none') {
          if (itemProfileKey !== '') return false;
        } else if (itemProfileKey !== normalizedProfileFilter) {
          return false;
        }
      }

      // Custom bottom markings filter ($ Date, COM, RD, IRB)
      if (Array.isArray(flagFilters) && flagFilters.length > 0) {
        const matchesAllSelectedFlags = flagFilters.every((flagKey) =>
          isPWAFlagActive(item, flagKey, todayStr)
        );
        if (!matchesAllSelectedFlags) {
          return false;
        }
      }

      // Time window filter ("acessadas hoje entre X e Y hora" or any day)
      if (timeWindow && timeWindow.enabled) {
        if (!matchesAccessTimeWindow(item, timeWindow, todayStr)) {
          return false;
        }
      }

      // Intelligent multi-field search
      if (search && search.trim()) {
        if (!matchesPWASearch(item, search)) {
          return false;
        }
      }

      return true;
    })
    .sort((a, b) => {
      const ratingA = typeof a.rating === 'number' ? a.rating : (a.pinned ? 5 : 0);
      const ratingB = typeof b.rating === 'number' ? b.rating : (b.pinned ? 5 : 0);

      const accessedA = isAccessedToday(a.lastAccessedDate, todayStr);
      const accessedB = isAccessedToday(b.lastAccessedDate, todayStr);

      if (sortBy === 'pendingFirst') {
        if (accessedA !== accessedB) {
          return accessedA ? 1 : -1;
        }
        if (ratingA !== ratingB) {
          return ratingB - ratingA;
        }
        return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
      }

      if (sortBy === 'pinned') {
        if (ratingA !== ratingB) {
          return ratingB - ratingA;
        }
        return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
      }

      switch (sortBy) {
        case 'name':
          return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
        case 'category': {
          const groupA = a.group || a.category || 'Geral';
          const groupB = b.group || b.category || 'Geral';
          return (
            groupA.localeCompare(groupB, 'pt-BR', { sensitivity: 'base' }) ||
            a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' })
          );
        }
        case 'accessCount':
          return (b.accessCount || 0) - (a.accessCount || 0);
        case 'leastAccessed':
          return (a.accessCount || 0) - (b.accessCount || 0);
        case 'lastAccessed': {
          const timeA = a.lastAccessedDate ? new Date(a.lastAccessedDate).getTime() : 0;
          const timeB = b.lastAccessedDate ? new Date(b.lastAccessedDate).getTime() : 0;
          return timeB - timeA;
        }
        default:
          return 0;
      }
    });
}

/**
 * Validates and imports PWA items from JSON format
 */
export function importPWAsFromJson(rawJson: string): PWAItem[] {
  const parsed = JSON.parse(rawJson);
  const candidateList = Array.isArray(parsed) ? parsed : parsed.pwas || parsed.items;

  if (!Array.isArray(candidateList)) {
    throw new Error('Formato inválido: o JSON deve conter uma lista de PWAs.');
  }

  return candidateList
    .map((raw: unknown, idx: number): PWAItem | null => {
      if (typeof raw !== 'object' || raw === null) return null;
      const r = raw as Record<string, unknown>;
      const name = String(r.name || r.title || 'Sem título').trim();
      const url = String(r.url || r.link || '').trim();
      if (!url) return null;

      return {
        id: String(r.id || `pwa_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 7)}`),
        name,
        url: url.startsWith('http') ? url : `https://${url}`,
        category: String(r.group || r.category || 'Geral').trim(),
        group: String(r.group || r.category || 'Geral').trim(),
        folderId: typeof r.folderId === 'string' && r.folderId.trim() ? r.folderId.trim() : null,
        notes: String(r.notes || r.anotacoes || r.description || '').trim(),
        icon: typeof r.icon === 'string' && r.icon.trim()
          ? r.icon.trim()
          : resolveFaviconAtInsertion(url),
        ...(typeof r.profileDirectory === 'string' && r.profileDirectory.trim()
          ? { profileDirectory: normalizeChromeProfileInput(r.profileDirectory) }
          : {}),
        ...(typeof r.rating === 'number' ? { rating: r.rating } : {}),
        ...(Array.isArray(r.aliases) ? { aliases: r.aliases.map((a) => String(a)) } : {}),
        ...(typeof r.clonedFromId === 'string' && r.clonedFromId.trim()
          ? { clonedFromId: r.clonedFromId.trim() }
          : {}),
        ...(typeof r.execLine === 'string' && r.execLine.trim() ? { execLine: r.execLine.trim() } : {}),
        ...(typeof r.rawFileName === 'string' && r.rawFileName.trim()
          ? { rawFileName: r.rawFileName.trim() }
          : {}),
        ...(typeof r.desktopPath === 'string' && r.desktopPath.trim()
          ? { desktopPath: r.desktopPath.trim() }
          : {}),
        ...(typeof r.appId === 'string' && r.appId.trim() ? { appId: r.appId.trim() } : {}),
        lastAccessedDate: typeof r.lastAccessedDate === 'string' ? r.lastAccessedDate : null,
        ...(Array.isArray(r.accessLogs) ? { accessLogs: r.accessLogs.map((l) => String(l)) } : {}),
        ...(Array.isArray(r.accessHistory) ? { accessHistory: r.accessHistory as PWAItem['accessHistory'] } : {}),
        accessCount: typeof r.accessCount === 'number' ? r.accessCount : 0,
        pinned: Boolean(r.pinned || (typeof r.rating === 'number' && r.rating > 0)),
        flags:
          typeof r.flags === 'object' && r.flags !== null
            ? migratePWAFlags(r.flags as Record<string, unknown>)
            : undefined,
        createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
      };
    })
    .filter((item): item is PWAItem => item !== null);
}

/**
 * Exports PWA items to a clean JSON string
 */
export function exportPWAsToJson(items: PWAItem[]): string {
  return JSON.stringify(items, null, 2);
}

export interface ChromeProfileDisplay {
  raw: string;
  profileNumber: string;
  shortLabel: string;
  badgeText: string;
  tooltip: string;
  isDefault: boolean;
}

/**
 * Extracts and normalizes `--profile-directory` from a Chrome Exec command line,
 * handling double/single-quoted values, whole-flag quotes ("--profile-directory=Profile 5"),
 * shell-escaped spaces (Profile\ 5), and unquoted "Profile 5" before flags/EOL.
 */
export function extractProfileDirectoryFromExecLine(execLine?: string | null): string | undefined {
  if (!execLine || typeof execLine !== 'string') return undefined;

  const wholeQuoted = execLine.match(
    /(?:^|\s)(?:"--profile-directory=([^"]+)"|'--profile-directory=([^']+)')/i
  );
  if (wholeQuoted) {
    const val = (wholeQuoted[1] || wholeQuoted[2] || '').replace(/\\ /g, ' ').trim();
    const normalized = val ? normalizeChromeProfileInput(val) : '';
    if (normalized) return normalized;
  }

  const valQuoted = execLine.match(/--profile-directory=(?:"([^"]+)"|'([^']+)')/i);
  if (valQuoted) {
    const val = (valQuoted[1] || valQuoted[2] || '').replace(/\\ /g, ' ').trim();
    const normalized = val ? normalizeChromeProfileInput(val) : '';
    if (normalized) return normalized;
  }

  const unquoted = execLine.match(/--profile-directory=((?:\\.|[^\s"'])+)(.*)$/i);
  if (unquoted) {
    let raw = unquoted[1].replace(/\\(.)/g, '$1').trim();
    const rest = unquoted[2] || '';
    if (/^(?:profile|perfil)$/i.test(raw)) {
      const numAfterSpace = rest.match(/^\s+(\d+)(?=\s|$|["'])/);
      if (numAfterSpace) {
        raw = `${raw} ${numAfterSpace[1]}`;
      }
    }
    const normalized = normalizeChromeProfileInput(raw);
    if (normalized) return normalized;
  }

  return undefined;
}

/**
 * Replaces `--profile-directory=...` cleanly across quoted, shell-escaped, and unquoted Chrome Exec forms.
 */
export function replaceProfileDirectoryFlag(execLine: string, targetProfile: string): string {
  const safeTarget = normalizeChromeProfileInput(targetProfile) || targetProfile.trim();
  const replacement = `--profile-directory="${safeTarget}"`;
  return execLine.replace(
    /"--profile-directory=[^"]*"|'--profile-directory=[^']*'|--profile-directory=(?:"[^"]*"|'[^']*'|(?:profile|perfil)\s+\d+|(?:\\.|[^\s"'])+)/i,
    replacement
  );
}

/**
 * Extracts Chrome profile directory from explicit field, Chrome Exec command line, or filename/path.
 */
export function extractChromeProfileDirectory(item: {
  profileDirectory?: string;
  execLine?: string;
  rawFileName?: string;
  desktopPath?: string;
}): string | undefined {
  if (!item) return undefined;

  if (item.profileDirectory && item.profileDirectory.trim()) {
    const normalized = normalizeChromeProfileInput(item.profileDirectory);
    if (normalized) return normalized;
  }

  const fromExec = extractProfileDirectoryFromExecLine(item.execLine);
  if (fromExec) return fromExec;

  const fileCandidates = [item.rawFileName, item.desktopPath].filter(Boolean) as string[];
  for (const candidate of fileCandidates) {
    const fnMatch = candidate.match(/Profile[_\s-]?(\d+)|(Default)/i);
    if (fnMatch) {
      if (fnMatch[2]) return 'Default';
      if (fnMatch[1]) return `Profile ${fnMatch[1]}`;
    }
  }

  return undefined;
}

/**
 * Formats Chrome profile identifier for compact display beside PWA star ratings.
 * Examples:
 * - "Profile 5" -> badgeText: "Perfil 5", shortLabel: "P5", profileNumber: "5"
 * - "Default"   -> badgeText: "Default", shortLabel: "Default", profileNumber: "0"
 */
export function formatChromeProfileDisplay(item: {
  profileDirectory?: string;
  execLine?: string;
  rawFileName?: string;
  desktopPath?: string;
}): ChromeProfileDisplay | null {
  const raw = extractChromeProfileDirectory(item);
  if (!raw) return null;

  const clean = raw.trim();
  if (!clean) return null;

  if (/^default$/i.test(clean) || /^padr[aã]o$/i.test(clean)) {
    return {
      raw: clean,
      profileNumber: '0',
      shortLabel: 'Default',
      badgeText: 'Default',
      tooltip: `Perfil do Chrome: ${clean} (Padrão)`,
      isDefault: true,
    };
  }

  const numMatch = clean.match(/^(?:profile|perfil)?[_\s-]*(\d+)$/i);
  if (numMatch) {
    const num = numMatch[1];
    return {
      raw: clean,
      profileNumber: num,
      shortLabel: `P${num}`,
      badgeText: `Perfil ${num}`,
      tooltip: `Perfil do Chrome: ${clean}`,
      isDefault: false,
    };
  }

  return {
    raw: clean,
    profileNumber: clean,
    shortLabel: clean,
    badgeText: clean,
    tooltip: `Perfil do Chrome: ${clean}`,
    isDefault: false,
  };
}

/**
 * Sanitizes live typing inside a DD/MM day/month field without fighting backspace.
 * Auto-inserts "/" after 2 digits when typing a 3rd digit (e.g. "1611" -> "16/11").
 */
export function sanitizeDayMonthTyping(raw: string): string {
  const cleaned = (raw || '').replace(/[^\d/]/g, '');
  if (!cleaned) return '';

  const slashIdx = cleaned.indexOf('/');
  if (slashIdx === -1) {
    const digits = cleaned.slice(0, 4);
    if (digits.length >= 3) {
      return `${digits.slice(0, 2)}/${digits.slice(2, 4)}`;
    }
    return digits;
  }

  const dayPart = cleaned.slice(0, slashIdx).replace(/\//g, '').slice(0, 2);
  const monthPart = cleaned.slice(slashIdx + 1).replace(/\//g, '').slice(0, 2);
  return `${dayPart}/${monthPart}`;
}

/**
 * Normalizes and clamps a DD/MM string on blur (e.g. "5/9" -> "05/09", "35/15" -> "31/12").
 */
export function normalizeDayMonthOnBlur(raw: string): string {
  const sanitized = sanitizeDayMonthTyping(raw).trim();
  if (!sanitized) return '';

  let dayStr = '';
  let monthStr = '';

  if (sanitized.includes('/')) {
    const [d, m] = sanitized.split('/');
    dayStr = d || '';
    monthStr = m || '';
  } else if (sanitized.length === 4) {
    dayStr = sanitized.slice(0, 2);
    monthStr = sanitized.slice(2, 4);
  } else {
    dayStr = sanitized.slice(0, 2);
  }

  if (dayStr) {
    let dNum = parseInt(dayStr, 10);
    if (!isNaN(dNum)) {
      if (dNum < 1) dNum = 1;
      if (dNum > 31) dNum = 31;
      dayStr = monthStr ? String(dNum).padStart(2, '0') : dayStr.length === 2 ? String(dNum).padStart(2, '0') : dayStr;
    }
  }

  if (monthStr) {
    let mNum = parseInt(monthStr, 10);
    if (!isNaN(mNum)) {
      if (mNum < 1) mNum = 1;
      if (mNum > 12) mNum = 12;
      monthStr = String(mNum).padStart(2, '0');
    }
    return `${(dayStr || '01').padStart(2, '0')}/${monthStr}`;
  }

  return dayStr;
}

const DAILY_FLAG_FIELD_MAP: Record<
  DailyFlagKey,
  {
    dateField: 'comDate' | 'rbDate' | 'bonDate';
    stateField: 'comState' | 'rbState' | 'bonState';
  }
> = {
  com: { dateField: 'comDate', stateField: 'comState' },
  rb: { dateField: 'rbDate', stateField: 'rbState' },
  bon: { dateField: 'bonDate', stateField: 'bonState' },
};

function normalizeDailyFlagState(raw: unknown): DailyFlagState | null | undefined {
  if (raw === 'check' || raw === 'x') return raw;
  if (raw === null) return null;
  return undefined;
}

/**
 * Normalizes and migrates legacy rdDate/irbDate fields to rbDate/bonDate cleanly.
 */
export function migratePWAFlags(rawFlags?: Record<string, unknown> | null): PWAFlags | undefined {
  if (!rawFlags || typeof rawFlags !== 'object') return undefined;
  const f = rawFlags as Record<string, unknown>;
  const result: PWAFlags = {};

  if (typeof f.moneyDate === 'string' && f.moneyDate.trim()) {
    result.moneyDate = normalizeDayMonthOnBlur(f.moneyDate);
  }
  if (f.comDate !== undefined) {
    result.comDate = f.comDate ? String(f.comDate) : null;
  }
  const comState = normalizeDailyFlagState(f.comState);
  if (comState !== undefined) {
    result.comState = comState;
  }

  const rbRaw = f.rbDate !== undefined ? f.rbDate : f.rdDate;
  if (rbRaw !== undefined) {
    result.rbDate = rbRaw ? String(rbRaw) : null;
  }
  const rbState = normalizeDailyFlagState(f.rbState !== undefined ? f.rbState : f.rdState);
  if (rbState !== undefined) {
    result.rbState = rbState;
  }

  const bonRaw = f.bonDate !== undefined ? f.bonDate : f.irbDate;
  if (bonRaw !== undefined) {
    result.bonDate = bonRaw ? String(bonRaw) : null;
  }
  const bonState = normalizeDailyFlagState(f.bonState !== undefined ? f.bonState : f.irbState);
  if (bonState !== undefined) {
    result.bonState = bonState;
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Returns the active daily state ('check' | 'x' | null) for COM, RB, or BON on `todayStr`.
 * Automatically resets to null at midnight rollover. Legacy records with `comDate === todayStr`
 * and no explicit `comState` smoothly resolve as 'check'.
 */
export function getPWAFlagState(
  item: Pick<PWAItem, 'flags'> | undefined,
  flag: DailyFlagKey,
  todayStr: string = getTodayString()
): DailyFlagState | null {
  const flags = item?.flags;
  if (!flags) return null;
  const { dateField, stateField } = DAILY_FLAG_FIELD_MAP[flag];
  const storedDate = flags[dateField];
  if (!storedDate || storedDate.trim() !== todayStr) {
    return null;
  }
  const storedState = flags[stateField];
  return storedState === 'x' ? 'x' : 'check';
}

/**
 * Checks whether a PWA flag or DD/MM date marking is active for the given local day (`todayStr`).
 * - `moneyDate`: active whenever a non-empty DD/MM date is filled (never resets at midnight).
 * - `com`, `rb`, `bon`: active when either green check ('check') or red X ('x') is selected today.
 * - `com:check` / `com:x` (etc.): active only when that exact state is selected today.
 */
export function isPWAFlagActive(
  item: Pick<PWAItem, 'flags'> | undefined,
  flag: FlagFilterKey,
  todayStr: string = getTodayString()
): boolean {
  const flags = item?.flags;
  if (!flags) return false;
  if (flag === 'moneyDate') {
    return Boolean(flags.moneyDate && flags.moneyDate.trim().length > 0);
  }
  if (flag.includes(':')) {
    const [baseFlag, targetState] = flag.split(':') as [DailyFlagKey, DailyFlagState];
    return getPWAFlagState(item, baseFlag, todayStr) === targetState;
  }
  return getPWAFlagState(item, flag as DailyFlagKey, todayStr) !== null;
}

/**
 * Toggles or sets a daily-resetting selection (`com`, `rb`, `bon`) for `todayStr`.
 * Clicking the currently active state ('check' or 'x') clears it back to null (optional).
 */
export function togglePWAFlag(
  item: PWAItem,
  flag: DailyFlagKey,
  todayStr: string = getTodayString(),
  targetState?: DailyFlagState | null
): PWAItem {
  const { dateField, stateField } = DAILY_FLAG_FIELD_MAP[flag];
  const currentFlags = item.flags || {};
  const currentState = getPWAFlagState(item, flag, todayStr);

  let nextDate: string | null = null;
  let nextState: DailyFlagState | null = null;

  if (targetState === null) {
    nextDate = null;
    nextState = null;
  } else {
    const desired: DailyFlagState = targetState ?? 'check';
    if (currentState === desired) {
      // Optional toggle-off when clicking the already-selected icon
      nextDate = null;
      nextState = null;
    } else {
      nextDate = todayStr;
      nextState = desired;
    }
  }

  const nextFlags: PWAFlags = {
    ...currentFlags,
    [dateField]: nextDate,
    [stateField]: nextState,
  };
  return {
    ...item,
    flags: nextFlags,
  };
}

/**
 * Updates the persistent DD/MM date field next to the green dollar icon.
 */
export function updatePWAMoneyDate(item: PWAItem, moneyDate: string): PWAItem {
  const currentFlags = item.flags || {};
  return {
    ...item,
    flags: {
      ...currentFlags,
      moneyDate,
    },
  };
}

export interface DailyFlagBreakdown {
  total: number;
  check: number;
  x: number;
}

export interface PWAFlagBreakdown {
  moneyDate: number;
  com: DailyFlagBreakdown;
  rb: DailyFlagBreakdown;
  bon: DailyFlagBreakdown;
}

/**
 * Counts active markings (both total and check/x breakdown) across PWAs for `todayStr`.
 */
export function countPWAFlagBreakdown(
  items: PWAItem[],
  todayStr: string = getTodayString()
): PWAFlagBreakdown {
  const counts: PWAFlagBreakdown = {
    moneyDate: 0,
    com: { total: 0, check: 0, x: 0 },
    rb: { total: 0, check: 0, x: 0 },
    bon: { total: 0, check: 0, x: 0 },
  };
  for (const it of items) {
    if (!it || !it.flags) continue;
    if (isPWAFlagActive(it, 'moneyDate', todayStr)) counts.moneyDate++;
    (['com', 'rb', 'bon'] as DailyFlagKey[]).forEach((key) => {
      const st = getPWAFlagState(it, key, todayStr);
      if (st === 'check') {
        counts[key].total++;
        counts[key].check++;
      } else if (st === 'x') {
        counts[key].total++;
        counts[key].x++;
      }
    });
  }
  return counts;
}

/**
 * Counts active markings across PWAs for the given local day (`todayStr`).
 */
export function countPWAFlags(
  items: PWAItem[],
  todayStr: string = getTodayString()
): Record<'moneyDate' | DailyFlagKey, number> {
  const breakdown = countPWAFlagBreakdown(items, todayStr);
  return {
    moneyDate: breakdown.moneyDate,
    com: breakdown.com.total,
    rb: breakdown.rb.total,
    bon: breakdown.bon.total,
  };
}

/**
 * Computes milliseconds remaining until the next local midnight (+100ms buffer).
 */
export function getMsUntilNextMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    100
  );
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}

/**
 * Returns the list of PWAs eligible for "Selecionar todas" in the active context:
 * - In 'folders' mode inside a folder: ONLY PWAs directly inside that folder.
 * - In 'folders' mode at root: ONLY unfiled PWAs ("PWAs sem pasta").
 * - In other modes ('cards', 'compact-table', 'dense-grid'): the currently filtered displayedItems.
 */
export function getScopedSelectableItems(
  displayedItems: PWAItem[],
  options: {
    density: string;
    folders: Array<{ id: string }>;
    currentFolderId: string | null;
  }
): PWAItem[] {
  if (options.density !== 'folders') {
    return displayedItems;
  }
  const validFolderIds = new Set(options.folders.map((f) => f.id));
  if (options.currentFolderId && validFolderIds.has(options.currentFolderId)) {
    return displayedItems.filter((it) => it.folderId === options.currentFolderId);
  }
  return displayedItems.filter((it) => !it.folderId || !validFolderIds.has(it.folderId));
}

/**
 * Bulk sets star rating (0..5) on target PWA IDs. Rating 0 clears stars and pinned flag.
 */
export function batchSetRating(
  items: PWAItem[],
  targetIds: Set<string>,
  rating: number
): PWAItem[] {
  const clamped = Math.max(0, Math.min(5, Math.round(rating)));
  return items.map((it) => {
    if (!targetIds.has(it.id)) return it;
    return {
      ...it,
      rating: clamped,
      pinned: clamped > 0,
    };
  });
}

/**
 * Bulk sets daily status ('accessed', 'pending', or 'toggle') on target PWA IDs.
 */
export function batchSetStatus(
  items: PWAItem[],
  targetIds: Set<string>,
  mode: 'accessed' | 'pending' | 'toggle',
  now: Date = new Date(),
  todayStr: string = getTodayString(now)
): PWAItem[] {
  return items.map((it) => {
    if (!targetIds.has(it.id)) return it;
    if (mode === 'toggle') {
      return toggleAccessedToday(it, todayStr);
    }
    if (mode === 'accessed') {
      return isAccessedToday(it.lastAccessedDate, todayStr)
        ? it
        : markAsAccessed(it, now, todayStr);
    }
    // mode === 'pending'
    return {
      ...it,
      lastAccessedDate: null,
    };
  });
}

/**
 * Bulk sets or clears a daily flag ('com', 'rb', 'bon') on target PWA IDs.
 * Supports `true` (defaults to 'check'), `'check'`, `'x'`, `false`, or `null`.
 */
export function batchSetDailyFlag(
  items: PWAItem[],
  targetIds: Set<string>,
  flag: DailyFlagKey,
  activeOrState: boolean | DailyFlagState | null,
  todayStr: string = getTodayString()
): PWAItem[] {
  const { dateField, stateField } = DAILY_FLAG_FIELD_MAP[flag];
  const resolvedState: DailyFlagState | null =
    activeOrState === true
      ? 'check'
      : activeOrState === false || activeOrState === null
      ? null
      : activeOrState;

  return items.map((it) => {
    if (!targetIds.has(it.id)) return it;
    return {
      ...it,
      flags: {
        ...(it.flags || {}),
        [dateField]: resolvedState ? todayStr : null,
        [stateField]: resolvedState,
      },
    };
  });
}

/**
 * Bulk clears daily selections (COM, RB, BON) and/or permanent moneyDate on target PWA IDs.
 */
export function batchClearFlags(
  items: PWAItem[],
  targetIds: Set<string>,
  options: { clearDaily?: boolean; clearMoneyDate?: boolean } = { clearDaily: true, clearMoneyDate: false }
): PWAItem[] {
  return items.map((it) => {
    if (!targetIds.has(it.id)) return it;
    const prev = it.flags || {};
    return {
      ...it,
      flags: {
        ...prev,
        ...(options.clearDaily
          ? { comDate: null, comState: null, rbDate: null, rbState: null, bonDate: null, bonState: null }
          : {}),
        ...(options.clearMoneyDate ? { moneyDate: '' } : {}),
      },
    };
  });
}

export interface ChromeProfileOption {
  directory: string;
  displayName?: string;
}

/**
 * Normalizes a user-supplied Chrome profile input into Chrome's `--profile-directory` format.
 * Examples:
 * - "5" -> "Profile 5"
 * - "perfil 3" -> "Profile 3"
 * - "default" -> "Default"
 * - "Profile 2" -> "Profile 2"
 */
export function normalizeChromeProfileInput(rawInput: string): string {
  const trimmed = (rawInput || '')
    .replace(/\\ /g, ' ')
    .replace(/\\+$/g, '')
    .trim();
  if (!trimmed) return '';
  if (/^(default|padr[aã]o)$/i.test(trimmed)) return 'Default';
  // Reject phantom bare "Profile" / "Perfil" placeholders with no profile number
  if (/^(?:profile|perfil)[_\s-]*$/i.test(trimmed)) return '';
  const numOnly = trimmed.match(/^(?:(?:profile|perfil)[_\s-]*)?(\d+)$/i);
  if (numOnly) {
    return `Profile ${numOnly[1]}`;
  }
  return trimmed;
}

/**
 * Strips any trailing profile suffix like " (Perfil 2)" or " (Default)" from a PWA name
 * so repeated clones don't stack suffixes.
 */
export function stripProfileSuffixFromName(name: string): string {
  return (name || '').replace(/\s*\((?:Perfil\s+\d+|Default|Profile\s+\d+)\)\s*$/i, '').trim();
}

/**
 * Creates an independent clone of a PWA item bound to a target Chrome profile directory.
 * Clears `.desktop`-hardcoded paths (`rawFileName`, `desktopPath`, `execLine`, `appId`)
 * so launches open directly with `--profile-directory="<target>" --app="<url>"`.
 */
export function clonePWAForProfile(
  source: PWAItem,
  options: {
    profileDirectory: string;
    name?: string;
    copyNotesAndFlags?: boolean;
    keepFolderAndGroup?: boolean;
    now?: Date;
    existingIds?: Set<string>;
  }
): PWAItem {
  const normalizedProfile = normalizeChromeProfileInput(options.profileDirectory);
  if (!normalizedProfile) {
    throw new Error('Perfil do navegador inválido para clonagem.');
  }

  const now = options.now || new Date();
  const display = formatChromeProfileDisplay({ profileDirectory: normalizedProfile });
  const baseName = stripProfileSuffixFromName(source.name) || source.name;
  const targetName =
    options.name && options.name.trim()
      ? options.name.trim()
      : `${baseName} (${display?.badgeText || normalizedProfile})`;

  const copyNotesAndFlags = options.copyNotesAndFlags !== false;
  const keepFolderAndGroup = options.keepFolderAndGroup !== false;
  const groupName = keepFolderAndGroup ? (source.group || source.category || 'Geral') : 'Geral';

  let cloneId = `pwa_clone_${now.getTime()}_${Math.random().toString(36).substring(2, 7)}`;
  if (options.existingIds) {
    let suffix = 2;
    while (options.existingIds.has(cloneId)) {
      cloneId = `pwa_clone_${now.getTime()}_${Math.random().toString(36).substring(2, 7)}_${suffix++}`;
    }
  }

  return {
    id: cloneId,
    clonedFromId: source.id,
    name: targetName,
    url: source.url,
    icon: source.icon || resolveFaviconAtInsertion(source.url, undefined, baseName),
    category: groupName,
    group: groupName,
    folderId: keepFolderAndGroup ? (source.folderId ?? null) : null,
    notes: copyNotesAndFlags ? (source.notes || '') : '',
    flags: copyNotesAndFlags && source.flags ? { ...source.flags } : undefined,
    rating: typeof source.rating === 'number' ? source.rating : (source.pinned ? 5 : 0),
    pinned: Boolean(source.pinned || (source.rating && source.rating > 0)),
    profileDirectory: normalizedProfile,
    aliases: Array.isArray(source.aliases) ? [...source.aliases] : undefined,
    lastAccessedDate: null,
    accessLogs: [],
    accessCount: 0,
    createdAt: now.toISOString(),
  };
}

/**
 * Builds a deduplicated, naturally sorted list of existing Chrome profile choices:
 * - When local Chrome profiles are discovered from the OS (`discovered`), ONLY those real profiles are returned
 *   so non-existent profiles are never fabricated or created.
 * - Otherwise (e.g. cloud preview / offline unit tests without local Chrome), falls back to profiles
 *   already referenced in `items`, or `Default` if none exist yet.
 */
export function buildAvailableChromeProfiles(
  items: PWAItem[],
  discovered: ChromeProfileOption[] = []
): ChromeProfileOption[] {
  const map = new Map<string, ChromeProfileOption>();

  const upsert = (directory: string, displayName?: string) => {
    const normalized = normalizeChromeProfileInput(directory);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { directory: normalized, displayName: displayName?.trim() || undefined });
    } else if (displayName?.trim() && !existing.displayName) {
      map.set(key, { directory: existing.directory, displayName: displayName.trim() });
    }
  };

  if (Array.isArray(discovered) && discovered.length > 0) {
    for (const prof of discovered) {
      if (prof?.directory) upsert(prof.directory, prof.displayName);
    }
  } else {
    for (const item of items) {
      const dir = extractChromeProfileDirectory(item);
      if (dir) upsert(dir);
    }
    if (map.size === 0) {
      upsert('Default');
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const aDef = a.directory.toLowerCase() === 'default';
    const bDef = b.directory.toLowerCase() === 'default';
    if (aDef !== bDef) return aDef ? -1 : 1;

    const aNum = a.directory.match(/^profile\s+(\d+)$/i);
    const bNum = b.directory.match(/^profile\s+(\d+)$/i);
    if (aNum && bNum) return Number(aNum[1]) - Number(bNum[1]);
    if (aNum) return -1;
    if (bNum) return 1;

    return a.directory.localeCompare(b.directory, 'pt-BR', { sensitivity: 'base' });
  });
}

/**
 * Resolves `targetProfile` strictly against `availableProfiles` (existing Chrome profiles):
 * - Returns `null` when clearing the profile (`null` or empty string).
 * - Returns the canonical Chrome profile `directory` if `targetProfile` matches an existing Chrome profile.
 * - Returns `undefined` if `targetProfile` does not exist in `availableProfiles` (refuses to invent profiles).
 */
export function resolveExistingChromeProfile(
  targetProfile: string | null | undefined,
  availableProfiles: ChromeProfileOption[]
): string | null | undefined {
  if (targetProfile === null || targetProfile === undefined) return null;
  const trimmed = String(targetProfile).trim();
  if (!trimmed) return null;

  const normalized = normalizeChromeProfileInput(trimmed);
  if (!normalized) return undefined;

  const matched = availableProfiles.find(
    (p) => p.directory.toLowerCase() === normalized.toLowerCase()
  );
  return matched ? matched.directory : undefined;
}

export interface ChromeProfileFilterOption {
  key: string;
  directory: string;
  displayName?: string;
  label: string;
  count: number;
}

export interface ChromeProfileFilterSummary {
  options: ChromeProfileFilterOption[];
  unassignedCount: number;
}

/**
 * Resolves the canonical lowercase Chrome profile key for a PWA item (e.g. "default", "profile 5"),
 * or returns "" when no profile is associated.
 */
export function getNormalizedPWAChromeProfileKey(item: {
  profileDirectory?: string;
  execLine?: string;
  rawFileName?: string;
  desktopPath?: string;
}): string {
  const raw = extractChromeProfileDirectory(item);
  if (!raw) return '';
  const normalized = normalizeChromeProfileInput(raw);
  return normalized ? normalized.toLowerCase() : '';
}

function formatProfileFilterOptionLabel(directory: string, displayName?: string): string {
  const display = formatChromeProfileDisplay({ profileDirectory: directory });
  const baseLabel = display?.badgeText || directory;
  const trimmedName = displayName?.trim();
  const hasDistinctName =
    Boolean(trimmedName) &&
    trimmedName!.toLowerCase() !== directory.toLowerCase() &&
    trimmedName!.toLowerCase() !== baseLabel.toLowerCase();

  return hasDistinctName ? `${baseLabel} — ${trimmedName}` : baseLabel;
}

/**
 * Builds naturally sorted Chrome profile filter options with per-profile PWA counts
 * from the active PWA list and any discovered OS Chrome profiles.
 */
export function buildChromeProfileFilterOptions(
  items: PWAItem[],
  discovered: ChromeProfileOption[] = []
): ChromeProfileFilterSummary {
  const safeItems = Array.isArray(items) ? items : [];
  const map = new Map<string, { directory: string; displayName?: string; count: number }>();
  let unassignedCount = 0;

  const upsert = (directory: string, displayName?: string, incrementCount: boolean = false) => {
    const normalized = normalizeChromeProfileInput(directory);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        directory: normalized,
        displayName: displayName?.trim() || undefined,
        count: incrementCount ? 1 : 0,
      });
    } else {
      if (displayName?.trim() && !existing.displayName) {
        existing.displayName = displayName.trim();
      }
      if (incrementCount) {
        existing.count += 1;
      }
    }
  };

  for (const prof of discovered) {
    if (prof?.directory) {
      upsert(prof.directory, prof.displayName, false);
    }
  }

  for (const item of safeItems) {
    if (!item || typeof item !== 'object') continue;
    const raw = extractChromeProfileDirectory(item);
    if (!raw) {
      unassignedCount += 1;
      continue;
    }
    const normalized = normalizeChromeProfileInput(raw);
    if (!normalized) {
      unassignedCount += 1;
      continue;
    }
    upsert(normalized, undefined, true);
  }

  const options = Array.from(map.entries())
    .sort(([, a], [, b]) => {
      const aDef = a.directory.toLowerCase() === 'default';
      const bDef = b.directory.toLowerCase() === 'default';
      if (aDef !== bDef) return aDef ? -1 : 1;

      const aNum = a.directory.match(/^profile\s+(\d+)$/i);
      const bNum = b.directory.match(/^profile\s+(\d+)$/i);
      if (aNum && bNum) return Number(aNum[1]) - Number(bNum[1]);
      if (aNum) return -1;
      if (bNum) return 1;

      return a.directory.localeCompare(b.directory, 'pt-BR', { sensitivity: 'base' });
    })
    .map(([key, entry]) => ({
      key,
      directory: entry.directory,
      displayName: entry.displayName,
      label: formatProfileFilterOptionLabel(entry.directory, entry.displayName),
      count: entry.count,
    }));

  return { options, unassignedCount };
}

export interface CardSelectModifiers {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  fromCheckbox?: boolean;
}

export interface CardSelectionResult {
  selectedIds: Set<string>;
  lastSelectedId: string | null;
}

/**
 * Returns PWA IDs in exact visual render order so Shift+Click range selection
 * always follows the on-screen card sequence (flat or grouped by group name).
 */
export function getVisuallyOrderedPWAIds(
  items: PWAItem[],
  groupByGroup: boolean = false
): string[] {
  if (!groupByGroup) {
    return items.map((it) => it.id).filter(Boolean);
  }

  const groupsMap = new Map<string, string[]>();
  for (const item of items) {
    if (!item.id) continue;
    const g = item.group || item.category || 'Geral';
    const bucket = groupsMap.get(g);
    if (bucket) {
      bucket.push(item.id);
    } else {
      groupsMap.set(g, [item.id]);
    }
  }

  const sortedGroupNames = Array.from(groupsMap.keys()).sort((a, b) =>
    a.localeCompare(b, 'pt-BR')
  );
  const ordered: string[] = [];
  for (const grpName of sortedGroupNames) {
    const ids = groupsMap.get(grpName);
    if (ids) ordered.push(...ids);
  }
  return ordered;
}

/**
 * Computes next PWA selection set & anchor after a card/checkbox click:
 * - Shift + click: selects contiguous range between lastSelectedId and clickedId
 *   (or merges range with currentSelected when Ctrl/Cmd is also held)
 * - Card empty-space click, checkbox click, or Ctrl/Cmd + click: toggles clickedId
 *   while keeping all previously selected PWAs until undone
 */
export function computeCardSelection(
  currentSelected: Set<string>,
  lastSelectedId: string | null,
  clickedId: string,
  orderedIds: string[],
  modifiers: CardSelectModifiers = {}
): CardSelectionResult {
  if (!clickedId) {
    return { selectedIds: new Set(currentSelected), lastSelectedId };
  }

  const shiftKey = Boolean(modifiers.shiftKey);
  const ctrlOrMeta = Boolean(modifiers.ctrlKey || modifiers.metaKey);

  if (shiftKey && lastSelectedId) {
    const anchorIdx = orderedIds.indexOf(lastSelectedId);
    const targetIdx = orderedIds.indexOf(clickedId);
    if (anchorIdx !== -1 && targetIdx !== -1) {
      const start = Math.min(anchorIdx, targetIdx);
      const end = Math.max(anchorIdx, targetIdx);
      const rangeIds = orderedIds.slice(start, end + 1);
      const next = ctrlOrMeta ? new Set(currentSelected) : new Set<string>();
      for (const id of rangeIds) {
        next.add(id);
      }
      return {
        selectedIds: next,
        lastSelectedId,
      };
    }
  }

  const next = new Set(currentSelected);
  let nextAnchor = lastSelectedId;
  if (next.has(clickedId)) {
    next.delete(clickedId);
    if (nextAnchor === clickedId || (nextAnchor && !next.has(nextAnchor))) {
      const remaining = Array.from(next);
      nextAnchor = remaining.length > 0 ? remaining[remaining.length - 1] : null;
    }
  } else {
    next.add(clickedId);
    nextAnchor = clickedId;
  }

  return {
    selectedIds: next,
    lastSelectedId: nextAnchor,
  };
}

/**
 * Normalizes a PWA URL consistently for identity and deduplication checks.
 */
export function normalizeAppUrlForMatch(rawUrl?: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  return rawUrl
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

/**
 * Extracts canonical lowercase profile key declared explicitly at the end of a PWA name
 * (e.g. "Bet (Perfil 5)" -> "profile 5", "13E.COM (Default)" -> "default").
 */
export function extractExplicitProfileSuffixKey(name?: string): string {
  if (!name || typeof name !== 'string') return '';
  const m = name.trim().match(/\((Perfil\s+\d+|Default|Profile\s+\d+)\)\s*$/i);
  if (!m) return '';
  const normalized = normalizeChromeProfileInput(m[1]);
  return normalized ? normalized.toLowerCase() : '';
}

/**
 * Updates a PWA item's Chrome profile and sanitizes stale `.desktop` launcher bindings
 * (`execLine`, `rawFileName`, `desktopPath`, `appId`) whenever the target profile differs
 * from the launcher's embedded profile so `Default` launchers never override an edited profile.
 */
export function sanitizeLauncherMetadataForProfile(
  item: PWAItem,
  nextProfileDir: string | undefined
): { changed: boolean; item: PWAItem } {
  const normalizedTarget =
    nextProfileDir && nextProfileDir.trim()
      ? normalizeChromeProfileInput(nextProfileDir)
      : undefined;
  const targetKey = normalizedTarget ? normalizedTarget.toLowerCase() : '';
  const currentKey = getNormalizedPWAChromeProfileKey(item);
  const currentExplicit =
    item.profileDirectory && item.profileDirectory.trim()
      ? normalizeChromeProfileInput(item.profileDirectory)
      : undefined;

  const nativeLauncherProfile = extractChromeProfileDirectory({
    execLine: item.execLine,
    rawFileName: item.rawFileName,
    desktopPath: item.desktopPath,
  });
  const nativeLauncherKey = nativeLauncherProfile
    ? normalizeChromeProfileInput(nativeLauncherProfile).toLowerCase()
    : '';

  const needsProfileChange =
    currentKey !== targetKey || (normalizedTarget || undefined) !== currentExplicit;
  const hasConflictingLauncher =
    Boolean(nativeLauncherKey && nativeLauncherKey !== targetKey) ||
    Boolean(!targetKey && (item.rawFileName || item.desktopPath || item.appId || item.execLine));

  if (!needsProfileChange && !hasConflictingLauncher) {
    return { changed: false, item };
  }

  if (!hasConflictingLauncher && !needsProfileChange) {
    return { changed: false, item };
  }

  const shouldStripNativeDesktop =
    needsProfileChange || hasConflictingLauncher;

  const rewriteExecForProfile = (rawExec?: string, fallbackUrl?: string): string | undefined => {
    if (!rawExec || !normalizedTarget) return undefined;
    let updated = /--profile-directory=/i.test(rawExec)
      ? replaceProfileDirectoryFlag(rawExec, normalizedTarget)
      : rawExec;
    if (/--app-id=(?:"[^"]*"|'[^']*'|[^\s"']+)/i.test(updated)) {
      const cleanUrl = (fallbackUrl || '').trim();
      if (!/^https?:\/\//i.test(cleanUrl)) {
        return undefined;
      }
      updated = updated.replace(
        /--app-id=(?:"[^"]*"|'[^']*'|[^\s"']+)/i,
        `--app="${cleanUrl}"`
      );
    }
    return updated;
  };

  const nextExecLine = shouldStripNativeDesktop
    ? rewriteExecForProfile(item.execLine, item.url)
    : item.execLine;

  return {
    changed: true,
    item: {
      ...item,
      profileDirectory: normalizedTarget,
      execLine: nextExecLine,
      ...(shouldStripNativeDesktop
        ? {
            rawFileName: undefined,
            desktopPath: undefined,
            appId: undefined,
          }
        : {}),
    },
  };
}

/**
 * Bulk assigns or clears the Chrome profile directory across `targetIds`,
 * sanitizing conflicting `.desktop` launcher metadata so launches target the new profile.
 * When `allowedProfiles` is supplied, only existing Chrome profiles in that list are accepted.
 */
export function batchSetChromeProfile(
  items: PWAItem[],
  targetIds: Set<string>,
  nextProfileDir: string | null | undefined,
  allowedProfiles?: ChromeProfileOption[]
): PWAItem[] {
  if (!Array.isArray(items) || !targetIds || targetIds.size === 0) {
    return items;
  }

  let normalizedTarget: string | undefined;
  if (typeof nextProfileDir === 'string' && nextProfileDir.trim()) {
    if (Array.isArray(allowedProfiles) && allowedProfiles.length > 0) {
      const resolved = resolveExistingChromeProfile(nextProfileDir, allowedProfiles);
      if (typeof resolved !== 'string') {
        return items;
      }
      normalizedTarget = resolved;
    } else {
      normalizedTarget = normalizeChromeProfileInput(nextProfileDir);
    }
  }

  return items.map((it) => {
    if (!targetIds.has(it.id)) return it;
    return sanitizeLauncherMetadataForProfile(it, normalizedTarget).item;
  });
}

/**
 * Selects the canonical user profile when consolidating matched platform installations
 * and detects whether that profile differs from the scanned `.desktop` launcher's native profile.
 */
export function resolveConsolidatedScannedProfile(
  matches: PWAItem[],
  scanned: PWAItem
): {
  finalProfileDirectory: string | undefined;
  profileOverridden: boolean;
  nextExecLine: string | undefined;
} {
  // Prefer any match explicitly assigned to a non-Default custom profile (e.g. Profile 5)
  // over stale/uncleaned Default entries, choosing most recently updated when ties occur.
  const candidatesWithProfile = matches
    .filter((m) => Boolean(m.profileDirectory && m.profileDirectory.trim()))
    .map((m) => ({
      item: m,
      normalized: normalizeChromeProfileInput(m.profileDirectory!),
    }))
    .filter((entry) => Boolean(entry.normalized));

  const nonDefaultCandidate = candidatesWithProfile.find(
    (c) => c.normalized.toLowerCase() !== 'default'
  );
  const pickedUserProfile = nonDefaultCandidate
    ? nonDefaultCandidate.normalized
    : candidatesWithProfile[0]?.normalized;

  const nativeScannedProfileRaw = extractChromeProfileDirectory({
    execLine: scanned.execLine,
    rawFileName: scanned.rawFileName,
    desktopPath: scanned.desktopPath,
  });
  const nativeScannedProfile = nativeScannedProfileRaw
    ? normalizeChromeProfileInput(nativeScannedProfileRaw)
    : undefined;
  const scannedExplicitProfile = scanned.profileDirectory
    ? normalizeChromeProfileInput(scanned.profileDirectory)
    : undefined;

  const finalProfileDirectory =
    pickedUserProfile || scannedExplicitProfile || nativeScannedProfile || undefined;

  const nativeKey = nativeScannedProfile ? nativeScannedProfile.toLowerCase() : '';
  const finalKey = finalProfileDirectory ? finalProfileDirectory.toLowerCase() : '';
  const profileOverridden = Boolean(
    finalKey && nativeKey && finalKey !== nativeKey
  );

  let nextExecLine: string | undefined = scanned.execLine;
  if (profileOverridden) {
    if (finalProfileDirectory && scanned.execLine && /--profile-directory=/i.test(scanned.execLine)) {
      let rewritten = replaceProfileDirectoryFlag(scanned.execLine, finalProfileDirectory);
      if (/--app-id=(?:"[^"]*"|'[^']*'|[^\s"']+)/i.test(rewritten)) {
        const cleanUrl = (scanned.url || '').trim();
        rewritten = /^https?:\/\//i.test(cleanUrl)
          ? rewritten.replace(
              /--app-id=(?:"[^"]*"|'[^']*'|[^\s"']+)/i,
              `--app="${cleanUrl}"`
            )
          : '';
      }
      nextExecLine = rewritten || undefined;
    } else {
      nextExecLine = undefined;
    }
  }

  return {
    finalProfileDirectory,
    profileOverridden,
    nextExecLine,
  };
}

/**
 * Filters incoming `.desktop` or JSON backup PWAs so re-importing files never creates
 * duplicate cards or accidental `Default` copies alongside existing entries.
 */
export function filterNonDuplicateImportedPWAs(
  existing: PWAItem[],
  incoming: PWAItem[],
  mode: 'desktop' | 'json'
): PWAItem[] {
  const safeExisting = Array.isArray(existing) ? existing : [];
  const safeIncoming = Array.isArray(incoming) ? incoming : [];

  const seenIds = new Set<string>(safeExisting.map((i) => i.id).filter(Boolean));
  const seenAppIds = new Set<string>(
    safeExisting.map((i) => i.appId?.trim().toLowerCase()).filter(Boolean) as string[]
  );
  const seenRawFiles = new Set<string>(
    safeExisting.map((i) => i.rawFileName?.trim().toLowerCase()).filter(Boolean) as string[]
  );
  const seenDesktopPaths = new Set<string>(
    safeExisting.map((i) => i.desktopPath?.trim()).filter(Boolean) as string[]
  );
  const existingByUrl = new Map<string, string[]>();

  for (const item of safeExisting) {
    const urlNorm = normalizeAppUrlForMatch(item.url);
    if (!urlNorm) continue;
    const profKey = getNormalizedPWAChromeProfileKey(item);
    const list = existingByUrl.get(urlNorm);
    if (list) list.push(profKey);
    else existingByUrl.set(urlNorm, [profKey]);
  }

  const accepted: PWAItem[] = [];

  for (const cand of safeIncoming) {
    if (!cand || typeof cand !== 'object' || !cand.url) continue;
    if (cand.id && seenIds.has(cand.id)) continue;

    const appIdNorm = cand.appId?.trim().toLowerCase();
    if (appIdNorm && seenAppIds.has(appIdNorm)) continue;

    const rawFileNorm = cand.rawFileName?.trim().toLowerCase();
    if (rawFileNorm && seenRawFiles.has(rawFileNorm)) continue;

    const desktopPathNorm = cand.desktopPath?.trim();
    if (desktopPathNorm && seenDesktopPaths.has(desktopPathNorm)) continue;

    const urlNorm = normalizeAppUrlForMatch(cand.url);
    const candProfKey = getNormalizedPWAChromeProfileKey(cand);

    if (urlNorm && existingByUrl.has(urlNorm)) {
      const existingProfiles = existingByUrl.get(urlNorm)!;
      const sameProfileMatch = existingProfiles.some((p) => p === candProfKey);
      const desktopDefaultOrUnassignedShadow =
        mode === 'desktop' &&
        (candProfKey === '' ||
          candProfKey === 'default' ||
          existingProfiles.includes(''));

      if (sameProfileMatch || desktopDefaultOrUnassignedShadow) {
        continue;
      }
    }

    accepted.push(cand);
    if (cand.id) seenIds.add(cand.id);
    if (appIdNorm) seenAppIds.add(appIdNorm);
    if (rawFileNorm) seenRawFiles.add(rawFileNorm);
    if (desktopPathNorm) seenDesktopPaths.add(desktopPathNorm);
    if (urlNorm) {
      const list = existingByUrl.get(urlNorm);
      if (list) list.push(candProfKey);
      else existingByUrl.set(urlNorm, [candProfKey]);
    }
  }

  return accepted;
}

export interface SameProfileDuplicateGroup {
  groupKey: string;
  profileKey: string;
  profileLabel: string;
  normalizedUrl: string;
  keeper: PWAItem;
  mergedKeeper: PWAItem;
  duplicates: PWAItem[];
}

export interface SameProfileDedupePlan {
  groups: SameProfileDuplicateGroup[];
  duplicateIds: Set<string>;
  duplicateItems: PWAItem[];
  updatedKeepers: PWAItem[];
  totalDuplicates: number;
}

function scoreSameProfileKeeper(item: PWAItem, originalIndex: number): number {
  let score = 0;
  if (item.id && !item.id.includes('__dup_')) score += 1000;
  if (item.id && !item.id.startsWith('pwa_clone_') && !item.clonedFromId) score += 500;
  if (item.folderId) score += 200;

  const grp = (item.group || item.category || 'Geral').trim().toLowerCase();
  if (grp && grp !== 'geral') score += 150;

  const rating = typeof item.rating === 'number' ? item.rating : item.pinned ? 5 : 0;
  score += rating * 20;

  if (item.profileDirectory && item.profileDirectory.trim()) score += 80;
  if (isPreservableIconUrl(item.icon)) score += 60;
  if (item.notes && item.notes.trim().length > 0) score += 40;
  if ((item.accessCount || 0) > 0) score += 15;
  if (item.lastAccessedDate) score += 10;

  // Prefer earlier item slightly as deterministic tie-breaker
  score -= originalIndex * 0.001;
  return score;
}

function mergeSameProfileFlags(orderedGroup: PWAItem[]): PWAFlags | undefined {
  let moneyDate: string | undefined;
  let comDate: string | null | undefined;
  let comState: DailyFlagState | null | undefined;
  let rbDate: string | null | undefined;
  let rbState: DailyFlagState | null | undefined;
  let bonDate: string | null | undefined;
  let bonState: DailyFlagState | null | undefined;

  for (const item of orderedGroup) {
    const f = item.flags;
    if (!f) continue;
    if (!moneyDate && f.moneyDate && f.moneyDate.trim()) {
      moneyDate = f.moneyDate.trim();
    }
    if (f.comDate && (!comDate || f.comDate > comDate)) {
      comDate = f.comDate;
      comState = f.comState ?? 'check';
    }
    if (f.rbDate && (!rbDate || f.rbDate > rbDate)) {
      rbDate = f.rbDate;
      rbState = f.rbState ?? 'check';
    }
    if (f.bonDate && (!bonDate || f.bonDate > bonDate)) {
      bonDate = f.bonDate;
      bonState = f.bonState ?? 'check';
    }
  }

  const merged: PWAFlags = {
    ...(moneyDate ? { moneyDate } : {}),
    ...(comDate !== undefined ? { comDate, comState: comState ?? null } : {}),
    ...(rbDate !== undefined ? { rbDate, rbState: rbState ?? null } : {}),
    ...(bonDate !== undefined ? { bonDate, bonState: bonState ?? null } : {}),
  };

  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeSameProfileKeeperGroup(keeper: PWAItem, duplicates: PWAItem[]): PWAItem {
  const ordered = [keeper, ...duplicates];

  const betterName =
    keeper.name && keeper.name.trim() && keeper.name.trim().toLowerCase() !== 'sem título'
      ? keeper.name
      : ordered.find((i) => i.name && i.name.trim() && i.name.trim().toLowerCase() !== 'sem título')?.name || keeper.name;

  const keeperGrp = (keeper.group || keeper.category || 'Geral').trim();
  const customGrpItem = ordered.find((i) => {
    const g = (i.group || i.category || 'Geral').trim();
    return Boolean(g) && g.toLowerCase() !== 'geral';
  });
  const finalGroup =
    keeperGrp && keeperGrp.toLowerCase() !== 'geral'
      ? keeperGrp
      : (customGrpItem ? (customGrpItem.group || customGrpItem.category || 'Geral').trim() : keeperGrp || 'Geral');

  const finalFolderId = keeper.folderId ?? ordered.find((i) => Boolean(i.folderId))?.folderId ?? null;

  let maxRating = 0;
  let anyPinned = Boolean(keeper.pinned);
  for (const it of ordered) {
    const r = typeof it.rating === 'number' ? it.rating : it.pinned ? 5 : 0;
    if (r > maxRating) maxRating = r;
    if (it.pinned) anyPinned = true;
  }

  const noteParts: string[] = [];
  for (const it of ordered) {
    const clean = (it.notes || '').trim();
    if (!clean) continue;
    const alreadyCovered = noteParts.some(
      (existing) => existing.toLowerCase().includes(clean.toLowerCase())
    );
    if (!alreadyCovered) {
      noteParts.push(clean);
    }
  }
  const mergedNotes = noteParts.join(' · ');

  const preservableIcon = ordered.find((i) => isPreservableIconUrl(i.icon))?.icon;
  const finalIcon = isPreservableIconUrl(keeper.icon)
    ? keeper.icon
    : preservableIcon || keeper.icon || ordered.find((i) => Boolean(i.icon))?.icon;

  const aliasSet = new Set<string>();
  for (const it of ordered) {
    if (Array.isArray(it.aliases)) {
      it.aliases.forEach((a) => {
        const clean = String(a || '').trim();
        if (clean) aliasSet.add(clean);
      });
    }
    const cleanName = (it.name || '').trim();
    if (cleanName && cleanName.toLowerCase() !== (betterName || '').trim().toLowerCase()) {
      aliasSet.add(cleanName);
    }
  }

  const mergedDesktopFilesSet = new Set<string>();
  const alternatePathsSet = new Set<string>();
  for (const it of ordered) {
    if (it.rawFileName && it.rawFileName.trim()) mergedDesktopFilesSet.add(it.rawFileName.trim());
    if (Array.isArray(it.mergedDesktopFiles)) {
      it.mergedDesktopFiles.forEach((f) => {
        if (f && f.trim()) mergedDesktopFilesSet.add(f.trim());
      });
    }
    if (it.desktopPath && it.desktopPath.trim()) alternatePathsSet.add(it.desktopPath.trim());
    if (Array.isArray(it.alternateDesktopPaths)) {
      it.alternateDesktopPaths.forEach((p) => {
        if (p && p.trim()) alternatePathsSet.add(p.trim());
      });
    }
  }

  let latestAccessIso: string | null = keeper.lastAccessedDate || null;
  let latestAccessMs = latestAccessIso ? new Date(latestAccessIso).getTime() : -1;
  if (Number.isNaN(latestAccessMs)) latestAccessMs = -1;
  for (const it of ordered) {
    if (!it.lastAccessedDate) continue;
    const ts = new Date(it.lastAccessedDate).getTime();
    if (!Number.isNaN(ts)) {
      if (ts > latestAccessMs) {
        latestAccessMs = ts;
        latestAccessIso = it.lastAccessedDate;
      }
    } else if (!latestAccessIso) {
      latestAccessIso = it.lastAccessedDate;
    }
  }

  const maxAccessCount = Math.max(...ordered.map((it) => it.accessCount || 0), 0);

  const logsSet = new Set<string>();
  for (const it of ordered) {
    if (Array.isArray(it.accessLogs)) {
      it.accessLogs.forEach((l) => {
        if (l && typeof l === 'string') logsSet.add(l);
      });
    }
  }
  if (latestAccessIso) logsSet.add(latestAccessIso);
  const mergedLogs = Array.from(logsSet)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 60);

  const historyMap = new Map<string, AccessHistoryEntry>();
  for (const it of ordered) {
    if (!Array.isArray(it.accessHistory)) continue;
    for (const entry of it.accessHistory) {
      if (!entry || !entry.timestamp) continue;
      const key = `${entry.timestamp}|${entry.source || 'hub'}|${entry.visitedUrl || ''}`;
      if (!historyMap.has(key)) {
        historyMap.set(key, entry);
      }
    }
  }
  const mergedHistory = Array.from(historyMap.values())
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 80);

  const mergedFlags = mergeSameProfileFlags(ordered);
  const canonicalProfile = extractChromeProfileDirectory(keeper)
    ? normalizeChromeProfileInput(extractChromeProfileDirectory(keeper)!)
    : keeper.profileDirectory;

  return {
    ...keeper,
    name: betterName,
    group: finalGroup,
    category: finalGroup,
    folderId: finalFolderId,
    notes: mergedNotes,
    icon: finalIcon,
    ...(canonicalProfile ? { profileDirectory: canonicalProfile } : {}),
    rating: maxRating,
    pinned: anyPinned || maxRating > 0,
    ...(aliasSet.size > 0 ? { aliases: Array.from(aliasSet) } : {}),
    ...(mergedDesktopFilesSet.size > 0 ? { mergedDesktopFiles: Array.from(mergedDesktopFilesSet) } : {}),
    ...(alternatePathsSet.size > 0 ? { alternateDesktopPaths: Array.from(alternatePathsSet) } : {}),
    ...(mergedFlags ? { flags: mergedFlags } : {}),
    lastAccessedDate: latestAccessIso,
    accessCount: maxAccessCount,
    ...(mergedLogs.length > 0 ? { accessLogs: mergedLogs } : {}),
    ...(mergedHistory.length > 0 ? { accessHistory: mergedHistory } : {}),
  };
}

/**
 * Detects duplicate PWAs ONLY when they share both the same normalized identity (URL or appId)
 * AND the exact same normalized Chrome profile (`getNormalizedPWAChromeProfileKey`).
 * Clones or entries of the same URL in DIFFERENT Chrome profiles (e.g. Default vs Profile 5)
 * are NEVER treated as duplicates.
 */
export function findSameProfileDuplicateGroups(
  items: PWAItem[],
  targetIds?: Set<string>
): SameProfileDedupePlan {
  const safeItems = Array.isArray(items) ? items : [];
  const candidates = safeItems
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => {
      if (!item || typeof item !== 'object' || !item.id) return false;
      if (targetIds && targetIds.size > 0 && !targetIds.has(item.id)) return false;
      return true;
    });

  const buckets = new Map<string, Array<{ item: PWAItem; idx: number; profileKey: string; urlNorm: string }>>();

  for (const { item, idx } of candidates) {
    const profileKey = getNormalizedPWAChromeProfileKey(item);
    const urlNorm = normalizeAppUrlForMatch(item.url);
    const appIdNorm = (item.appId || '').trim().toLowerCase();
    const identityKey = urlNorm ? `url:${urlNorm}` : appIdNorm ? `appid:${appIdNorm}` : '';
    if (!identityKey) continue;

    const groupKey = `${profileKey}::${identityKey}`;
    const list = buckets.get(groupKey);
    if (list) {
      list.push({ item, idx, profileKey, urlNorm });
    } else {
      buckets.set(groupKey, [{ item, idx, profileKey, urlNorm }]);
    }
  }

  const groups: SameProfileDuplicateGroup[] = [];
  const duplicateIds = new Set<string>();
  const duplicateItems: PWAItem[] = [];
  const updatedKeepers: PWAItem[] = [];

  for (const [groupKey, entries] of buckets.entries()) {
    if (entries.length < 2) continue;

    const sorted = [...entries].sort(
      (a, b) => scoreSameProfileKeeper(b.item, b.idx) - scoreSameProfileKeeper(a.item, a.idx)
    );

    const keeper = sorted[0].item;
    const duplicates = sorted.slice(1).map((e) => e.item);
    const mergedKeeper = mergeSameProfileKeeperGroup(keeper, duplicates);

    const profileKey = sorted[0].profileKey;
    const display = formatChromeProfileDisplay(keeper);
    const profileLabel = display ? display.badgeText : 'Sem perfil';

    groups.push({
      groupKey,
      profileKey,
      profileLabel,
      normalizedUrl: sorted[0].urlNorm,
      keeper,
      mergedKeeper,
      duplicates,
    });

    updatedKeepers.push(mergedKeeper);
    for (const dup of duplicates) {
      duplicateIds.add(dup.id);
      duplicateItems.push(dup);
    }
  }

  return {
    groups,
    duplicateIds,
    duplicateItems,
    updatedKeepers,
    totalDuplicates: duplicateItems.length,
  };
}

/**
 * Removes duplicate PWAs strictly within the same Chrome profile, updating each kept item
 * with consolidated metadata from its removed same-profile duplicates.
 */
export function removeSameProfileDuplicates(
  items: PWAItem[],
  targetIds?: Set<string>
): {
  items: PWAItem[];
  plan: SameProfileDedupePlan;
} {
  const safeItems = Array.isArray(items) ? items : [];
  const plan = findSameProfileDuplicateGroups(safeItems, targetIds);
  if (plan.totalDuplicates === 0) {
    return { items: safeItems, plan };
  }

  const mergedByKeeperId = new Map<string, PWAItem>();
  for (const group of plan.groups) {
    mergedByKeeperId.set(group.keeper.id, group.mergedKeeper);
  }

  const nextItems = safeItems
    .filter((item) => !plan.duplicateIds.has(item.id))
    .map((item) => mergedByKeeperId.get(item.id) || item);

  return { items: nextItems, plan };
}




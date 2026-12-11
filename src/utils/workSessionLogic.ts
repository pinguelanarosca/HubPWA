import type { PWAItem, PWATemperature, WorkSession, WorkSessionItem } from '../types/pwa.ts';
import { extractChromeProfileDirectory, normalizeChromeProfileInput } from './pwaLogic.ts';

export interface SingleProfileValidationResult {
  valid: boolean;
  profileDirectory: string;
  profilesFound: string[];
  error?: string;
}

/**
 * Resolves the canonical Chrome profile directory for a PWA item.
 */
export function resolveItemProfileDirectory(item: {
  profileDirectory?: string;
  execLine?: string;
  rawFileName?: string;
  desktopPath?: string;
}): string {
  const extracted = extractChromeProfileDirectory(item);
  if (!extracted) return 'Default';
  return normalizeChromeProfileInput(extracted) || 'Default';
}

/**
 * Validates that a non-empty list of selected PWAs belongs strictly to a single Chrome profile.
 */
export function validateSessionSingleProfile(items: PWAItem[]): SingleProfileValidationResult {
  const validItems = Array.isArray(items) ? items.filter((it) => it && it.id && it.url) : [];
  if (validItems.length === 0) {
    return {
      valid: false,
      profileDirectory: '',
      profilesFound: [],
      error: 'Selecione pelo menos uma PWA válida para iniciar a navegação sequencial.',
    };
  }

  const profileMap = new Map<string, string>();
  for (const item of validItems) {
    const resolved = resolveItemProfileDirectory(item);
    const key = resolved.toLowerCase();
    if (!profileMap.has(key)) {
      profileMap.set(key, resolved);
    }
  }

  const profilesFound = Array.from(profileMap.values());
  if (profilesFound.length > 1) {
    return {
      valid: false,
      profileDirectory: '',
      profilesFound,
      error: `Cada sessão permite apenas um perfil do Chrome. Foram detectados ${profilesFound.length} perfis na seleção (${profilesFound.join(', ')}).`,
    };
  }

  return {
    valid: true,
    profileDirectory: profilesFound[0] || 'Default',
    profilesFound,
  };
}

export interface SelectionProfileGroup {
  profileDirectory: string;
  count: number;
  pwaIds: string[];
  names: string[];
}

export interface SelectionProfileAnalysis {
  valid: boolean;
  profiles: SelectionProfileGroup[];
  error?: string;
}

/**
 * Groups selected PWAs by canonical Chrome profile directory so the Hub can guide
 * single-profile trimming instead of silently splitting sessions.
 */
export function analyzeSelectionProfiles(items: PWAItem[]): SelectionProfileAnalysis {
  const validItems = Array.isArray(items) ? items.filter((it) => it && it.id && it.url) : [];
  if (validItems.length === 0) {
    return {
      valid: false,
      profiles: [],
      error: 'Selecione pelo menos uma PWA válida para iniciar a navegação sequencial.',
    };
  }

  const groupMap = new Map<string, SelectionProfileGroup>();
  for (const item of validItems) {
    const resolved = resolveItemProfileDirectory(item);
    const key = resolved.toLowerCase();
    let grp = groupMap.get(key);
    if (!grp) {
      grp = { profileDirectory: resolved, count: 0, pwaIds: [], names: [] };
      groupMap.set(key, grp);
    }
    grp.count += 1;
    grp.pwaIds.push(item.id);
    grp.names.push(item.name);
  }

  const profiles = Array.from(groupMap.values()).sort((a, b) => b.count - a.count);
  if (profiles.length > 1) {
    return {
      valid: false,
      profiles,
      error: `Cada sessão permite apenas um perfil do Chrome. Foram detectados ${profiles.length} perfis na seleção (${profiles.map((p) => p.profileDirectory).join(', ')}).`,
    };
  }

  return { valid: true, profiles };
}

export function createWorkSessionState(
  selectedItems: PWAItem[],
  options: {
    id?: string;
    now?: Date;
    profileOverride?: string;
    startImmediately?: boolean;
  } = {}
): WorkSession {
  const validation = validateSessionSingleProfile(selectedItems);
  if (!validation.valid) {
    throw new Error(validation.error || 'Seleção inválida para sessão de trabalho.');
  }

  const now = options.now || new Date();
  const iso = now.toISOString();
  const profileDirectory = options.profileOverride
    ? normalizeChromeProfileInput(options.profileOverride) || validation.profileDirectory
    : validation.profileDirectory;

  const sessionId =
    options.id && options.id.trim()
      ? options.id.trim()
      : `ws_${now.getTime()}_${Math.random().toString(36).slice(2, 7)}`;

  const items: WorkSessionItem[] = selectedItems.map((it) => ({
    pwaId: it.id,
    name: it.name,
    url: it.url,
    icon: it.icon,
    profileDirectory,
    status: 'pending',
  }));

  const startImmediately = Boolean(options.startImmediately) && items.length > 0;

  return {
    id: sessionId,
    profileDirectory,
    status: 'active',
    viewMode: startImmediately ? 'navigating' : 'list',
    currentIndex: startImmediately ? 0 : -1,
    items,
    windowId: null,
    tabId: null,
    createdAt: iso,
    updatedAt: iso,
    endedAt: null,
  };
}

/**
 * Reorders items inside an active WorkSession while strictly preserving:
 * - identity (`pwaId`) of the currently active PWA (`currentIndex` shifts to its new slot)
 * - per-item statuses, visit logs, and error markers
 * - `viewMode` and `profileDirectory` (never interrupts or restarts navigation)
 */
export function reorderWorkSessionItems(
  session: WorkSession,
  fromIndex: number,
  toIndex: number,
  now: Date = new Date()
): { session: WorkSession; changed: boolean } {
  if (!session || !Array.isArray(session.items) || session.items.length < 2) {
    return { session, changed: false };
  }
  const total = session.items.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= total ||
    toIndex < 0 ||
    toIndex >= total ||
    fromIndex === toIndex
  ) {
    return { session, changed: false };
  }

  const activePwaId =
    session.currentIndex >= 0 && session.currentIndex < total
      ? session.items[session.currentIndex]?.pwaId || null
      : null;

  const nextItems = session.items.slice();
  const [moved] = nextItems.splice(fromIndex, 1);
  nextItems.splice(toIndex, 0, moved);

  const nextCurrentIndex = activePwaId
    ? nextItems.findIndex((it) => it.pwaId === activePwaId)
    : session.currentIndex;

  return {
    session: {
      ...session,
      items: nextItems,
      currentIndex: nextCurrentIndex,
      updatedAt: now.toISOString(),
    },
    changed: true,
  };
}

export function reorderWorkSessionByPwaIds(
  session: WorkSession,
  orderedPwaIds: string[],
  now: Date = new Date()
): { session: WorkSession; changed: boolean } {
  if (!session || !Array.isArray(session.items) || session.items.length < 2 || !Array.isArray(orderedPwaIds)) {
    return { session, changed: false };
  }
  const byId = new Map<string, WorkSessionItem>();
  session.items.forEach((it) => {
    if (it?.pwaId) byId.set(it.pwaId, it);
  });

  const reordered: WorkSessionItem[] = [];
  const used = new Set<string>();
  for (const id of orderedPwaIds) {
    const clean = String(id || '').trim();
    if (!clean || used.has(clean)) continue;
    const item = byId.get(clean);
    if (item) {
      used.add(clean);
      reordered.push(item);
    }
  }
  // Append any remaining items that were not explicitly included so no item is ever dropped
  for (const item of session.items) {
    if (!used.has(item.pwaId)) {
      used.add(item.pwaId);
      reordered.push(item);
    }
  }

  const changed = reordered.some((it, idx) => it.pwaId !== session.items[idx]?.pwaId);
  if (!changed) return { session, changed: false };

  const activePwaId =
    session.currentIndex >= 0 && session.currentIndex < session.items.length
      ? session.items[session.currentIndex]?.pwaId || null
      : null;
  const nextCurrentIndex = activePwaId
    ? reordered.findIndex((it) => it.pwaId === activePwaId)
    : session.currentIndex;

  return {
    session: {
      ...session,
      items: reordered,
      currentIndex: nextCurrentIndex,
      updatedAt: now.toISOString(),
    },
    changed: true,
  };
}

export type WorkSessionNavAction = 'start' | 'next' | 'prev' | 'jump' | 'list';

export interface WorkSessionNavigationResult {
  session: WorkSession;
  targetItem: WorkSessionItem | null;
  changed: boolean;
  boundary?: 'start' | 'end' | null;
  boundaryMessage?: string;
}

/**
 * Transitions the WorkSession queue position without mutating PWA access counts yet.
 * Access is only registered once actual navigation succeeds (`recordWorkSessionNavigation`).
 */
export function navigateWorkSession(
  session: WorkSession,
  action: WorkSessionNavAction,
  index?: number,
  now: Date = new Date()
): WorkSessionNavigationResult {
  if (!session || session.status === 'ended' || session.items.length === 0) {
    return { session, targetItem: null, changed: false, boundary: null };
  }

  const iso = now.toISOString();
  const total = session.items.length;

  if (action === 'list') {
    const updated: WorkSession = {
      ...session,
      viewMode: 'list',
      updatedAt: iso,
    };
    return {
      session: updated,
      targetItem: session.currentIndex >= 0 && session.currentIndex < total ? session.items[session.currentIndex] : null,
      changed: session.viewMode !== 'list',
      boundary: null,
    };
  }

  let nextIndex = session.currentIndex;
  let boundary: 'start' | 'end' | null = null;
  let boundaryMessage: string | undefined;

  if (action === 'start') {
    if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < total) {
      nextIndex = index;
    } else if (session.currentIndex >= 0 && session.currentIndex < total) {
      nextIndex = session.currentIndex;
    } else {
      nextIndex = 0;
    }
  } else if (action === 'jump') {
    if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < total) {
      nextIndex = index;
    } else {
      return { session, targetItem: null, changed: false, boundary: null };
    }
  } else if (action === 'next') {
    if (session.currentIndex < 0) {
      nextIndex = 0;
    } else if (session.currentIndex + 1 < total) {
      nextIndex = session.currentIndex + 1;
    } else {
      nextIndex = total - 1;
      if (session.viewMode === 'navigating') {
        boundary = 'end';
        boundaryMessage = 'Fim da lista. Use Anterior ou Listagem.';
      }
    }
  } else if (action === 'prev') {
    if (session.currentIndex < 0) {
      nextIndex = 0;
    } else if (session.currentIndex - 1 >= 0) {
      nextIndex = session.currentIndex - 1;
    } else {
      nextIndex = 0;
      if (session.viewMode === 'navigating') {
        boundary = 'start';
        boundaryMessage = 'Você já está no início da lista.';
      }
    }
  }

  const targetItem = session.items[nextIndex] || null;
  const updated: WorkSession = {
    ...session,
    viewMode: 'navigating',
    currentIndex: nextIndex,
    updatedAt: iso,
  };

  return {
    session: updated,
    targetItem,
    changed: nextIndex !== session.currentIndex || session.viewMode !== 'navigating',
    boundary,
    boundaryMessage,
  };
}

/**
 * Updates a session item after effective navigation or navigation failure.
 * Returns `shouldMarkAccessed = true` ONLY when `ok === true`.
 */
export function recordWorkSessionNavigation(
  session: WorkSession,
  payload: {
    pwaId?: string;
    index?: number;
    ok: boolean;
    finalUrl?: string;
    errorMessage?: string;
    forceFailureStatus?: boolean;
    now?: Date;
  }
): {
  session: WorkSession;
  matchedItem: WorkSessionItem | null;
  shouldMarkAccessed: boolean;
} {
  if (!session || session.items.length === 0) {
    return { session, matchedItem: null, shouldMarkAccessed: false };
  }

  const now = payload.now || new Date();
  const iso = now.toISOString();

  let targetIdx = -1;
  if (payload.pwaId) {
    targetIdx = session.items.findIndex((it) => it.pwaId === payload.pwaId);
    if (targetIdx === -1) {
      return { session, matchedItem: null, shouldMarkAccessed: false };
    }
  } else if (
    typeof payload.index === 'number' &&
    payload.index >= 0 &&
    payload.index < session.items.length
  ) {
    targetIdx = payload.index;
  } else if (session.currentIndex >= 0 && session.currentIndex < session.items.length) {
    targetIdx = session.currentIndex;
  }

  if (targetIdx === -1) {
    return { session, matchedItem: null, shouldMarkAccessed: false };
  }

  const existing = session.items[targetIdx];
  const nextStatus = payload.ok
    ? 'accessed'
    : payload.forceFailureStatus || existing.status !== 'accessed'
    ? 'failed'
    : 'accessed';

  const updatedItem: WorkSessionItem = {
    ...existing,
    status: nextStatus,
    lastVisitedUrl: payload.finalUrl || existing.lastVisitedUrl || existing.url,
    lastVisitedAt: iso,
    ...(payload.ok
      ? { lastError: undefined }
      : { lastError: payload.errorMessage || 'Falha na navegação' }),
  };

  const nextItems = session.items.map((it, idx) => (idx === targetIdx ? updatedItem : it));
  return {
    session: {
      ...session,
      items: nextItems,
      updatedAt: iso,
    },
    matchedItem: updatedItem,
    shouldMarkAccessed: Boolean(payload.ok),
  };
}

/**
 * Ends a work session while preserving current page/index state for reference.
 */
export function endWorkSessionState(session: WorkSession, now: Date = new Date()): WorkSession {
  const iso = now.toISOString();
  return {
    ...session,
    status: 'ended',
    endedAt: iso,
    updatedAt: iso,
  };
}

export function getWorkSessionProgress(session: WorkSession): {
  currentPosition: number; // 1-based when navigating or has valid index, 0 when not started
  total: number;
  accessedCount: number;
  failedCount: number;
  pendingCount: number;
  counterLabel: string;
} {
  const total = session?.items?.length || 0;
  const currentPosition =
    session && session.currentIndex >= 0 && session.currentIndex < total
      ? session.currentIndex + 1
      : 0;
  const accessedCount = session?.items?.filter((i) => i.status === 'accessed').length || 0;
  const failedCount = session?.items?.filter((i) => i.status === 'failed').length || 0;
  const pendingCount = Math.max(0, total - accessedCount);
  const counterLabel = `${currentPosition}/${total}`;
  return {
    currentPosition,
    total,
    accessedCount,
    failedCount,
    pendingCount,
    counterLabel,
  };
}

export function getTemperatureDisplay(temp?: PWATemperature | null): {
  label: string;
  shortLabel: string;
  colorClass: string;
} | null {
  if (temp === 'hot') {
    return {
      label: 'Quente',
      shortLabel: 'Quente',
      colorClass: 'bg-rose-500/15 border-rose-500/40 text-rose-300',
    };
  }
  if (temp === 'warm') {
    return {
      label: 'Morno',
      shortLabel: 'Morno',
      colorClass: 'bg-amber-500/15 border-amber-500/40 text-amber-300',
    };
  }
  if (temp === 'cold') {
    return {
      label: 'Frio',
      shortLabel: 'Frio',
      colorClass: 'bg-sky-500/15 border-sky-500/40 text-sky-300',
    };
  }
  return null;
}

/**
 * Syncs metadata edits from the Hub/Work Menu onto an active work session's item list
 * WITHOUT changing `session.profileDirectory` (per rule: altering PWA profile during a session
 * must never switch the running Chrome window profile).
 */
export function syncItemEditsIntoSession(
  session: WorkSession,
  updatedItem: { id: string; name?: string; url?: string; icon?: string }
): WorkSession {
  if (!session || !updatedItem?.id) return session;
  let changed = false;
  const nextItems = session.items.map((it) => {
    if (it.pwaId !== updatedItem.id) return it;
    changed = true;
    return {
      ...it,
      name: updatedItem.name ?? it.name,
      url: updatedItem.url ?? it.url,
      icon: updatedItem.icon !== undefined ? updatedItem.icon : it.icon,
    };
  });
  if (!changed) return session;
  return {
    ...session,
    items: nextItems,
    updatedAt: new Date().toISOString(),
  };
}

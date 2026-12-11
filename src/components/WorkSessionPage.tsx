import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  ExternalLink,
  Flame,
  Folder,
  FolderPlus,
  List,
  Monitor,
  Pin,
  Play,
  PowerOff,
  RefreshCw,
  Save,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Snowflake,
  Sparkles,
  Square,
  Star,
  Trash2,
  User,
} from 'lucide-react';
import {
  DailyFlagKey,
  DailyFlagState,
  ExtensionConfig,
  OrientationMode,
  PWAFolder,
  PWAItem,
  PWATemperature,
  WorkSession,
} from '../types/pwa';
import {
  ChromeProfileOption,
  formatAccessLogDash,
  formatChromeProfileDisplay,
  getCleanDomain,
  getPWAFlagState,
  getTodayString,
  isAccessedToday,
  normalizeDayMonthOnBlur,
  sanitizeDayMonthTyping,
  togglePWAFlag,
  updatePWAMoneyDate,
} from '../utils/pwaLogic';
import { flattenFoldersHierarchy } from '../utils/folderLogic';
import { normalizeLaunchUrl } from '../utils/launchConfig';
import { createDefaultExtensionConfig } from '../utils/extensionConfigLogic';
import {
  getTemperatureDisplay,
  getWorkSessionProgress,
  navigateWorkSession,
} from '../utils/workSessionLogic';
import { PWAIcon } from './PWAIcon';
import { StarRating } from './StarRating';
import { DAILY_FLAG_META, MoneySymbolIcon } from './PWAFlagsControl';

export interface WorkSessionTimings {
  sessionId: string;
  initAt: number;
  sessionFetchStartAt: number | null;
  sessionFetchEndAt: number | null;
  sessionFetchMs: number | null;
  listRenderAt: number | null;
  listRenderMs: number | null;
  configFetchMs: number | null;
  lastNavigationMs: number | null;
  extensionMode: 'checking' | 'extension' | 'companion';
}

declare global {
  interface Window {
    __HUBPWA_WORK_TIMINGS__?: WorkSessionTimings;
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number
): Promise<{ status: number; ok: boolean; data: T | null }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    let data: T | null = null;
    try {
      data = (await res.json()) as T;
    } catch {
      data = null;
    }
    return { status: res.status, ok: res.ok, data };
  } finally {
    window.clearTimeout(timer);
  }
}

interface WorkSessionPageProps {
  sessionId: string;
  items: PWAItem[];
  folders: PWAFolder[];
  existingGroups: string[];
  availableProfiles: ChromeProfileOption[];
  onRefreshState: () => Promise<void>;
  onOpenExtensionControls: () => void;
  onBackToHub?: () => void;
}

type EditSectionKey = 'edit' | 'folders' | 'org' | 'access' | 'ext';

export const WorkSessionPage: React.FC<WorkSessionPageProps> = ({
  sessionId,
  items,
  folders,
  existingGroups,
  availableProfiles,
  onRefreshState,
  onOpenExtensionControls,
  onBackToHub,
}) => {
  const [session, setSession] = useState<WorkSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [extConfig, setExtConfig] = useState<ExtensionConfig>(() => createDefaultExtensionConfig());
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [isEditMenuOpen, setIsEditMenuOpen] = useState(false);
  const [openSection, setOpenSection] = useState<EditSectionKey | null>('edit');
  const [isNavigating, setIsNavigating] = useState(false);

  // Local metadata hydrated cleanly from ?includeMeta=1 so WorkSessionPage never depends on Hub /api/pwas
  const [metaItemsMap, setMetaItemsMap] = useState<Map<string, PWAItem>>(() => new Map());
  const [metaFolders, setMetaFolders] = useState<PWAFolder[]>([]);
  const [metaGroups, setMetaGroups] = useState<string[]>([]);
  const [metaProfiles, setMetaProfiles] = useState<ChromeProfileOption[]>([]);

  // Companion single-window mode state when MV3 extension isn't loaded
  const [extensionMode, setExtensionMode] = useState<'checking' | 'extension' | 'companion'>('checking');
  const [companionBlockedUrl, setCompanionBlockedUrl] = useState<string | null>(null);
  const [companionWindowOpen, setCompanionWindowOpen] = useState(false);

  // Editable form state synced with current PWA
  const [nameInput, setNameInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [groupInput, setGroupInput] = useState('Geral');
  const [notesInput, setNotesInput] = useState('');
  const [moneyDateInput, setMoneyDateInput] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshingIcon, setIsRefreshingIcon] = useState(false);

  const editMenuContainerRef = useRef<HTMLDivElement>(null);
  const companionWindowRef = useRef<Window | null>(null);
  const sseDebounceRef = useRef<number | null>(null);
  const timingsRef = useRef<WorkSessionTimings>({
    sessionId,
    initAt: performance.now(),
    sessionFetchStartAt: null,
    sessionFetchEndAt: null,
    sessionFetchMs: null,
    listRenderAt: null,
    listRenderMs: null,
    configFetchMs: null,
    lastNavigationMs: null,
    extensionMode: 'checking',
  });

  const publishTimings = useCallback((patch: Partial<WorkSessionTimings>) => {
    const next = { ...timingsRef.current, ...patch };
    timingsRef.current = next;
    window.__HUBPWA_WORK_TIMINGS__ = next;
  }, []);

  const sendToExtension = useCallback(
    (payload: Record<string, unknown>, timeoutMs = 80): Promise<{ ok?: boolean; handled?: boolean; error?: string } | null> => {
      return new Promise((resolve) => {
        const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        let done = false;
        const timer = window.setTimeout(() => {
          if (done) return;
          done = true;
          window.removeEventListener('message', onMsg);
          resolve(null);
        }, timeoutMs);

        const onMsg = (event: MessageEvent) => {
          if (
            event.source !== window ||
            !event.data ||
            event.data.source !== 'hubpwa-extension' ||
            event.data.requestId !== requestId
          ) {
            return;
          }
          if (done) return;
          done = true;
          window.clearTimeout(timer);
          window.removeEventListener('message', onMsg);
          resolve((event.data.response as { ok?: boolean; handled?: boolean; error?: string } | null) || null);
        };

        window.addEventListener('message', onMsg);
        window.postMessage(
          {
            source: 'hubpwa-app',
            requestId,
            payload,
          },
          '*'
        );
      });
    },
    []
  );

  useEffect(() => {
    if (!isEditMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (editMenuContainerRef.current && !editMenuContainerRef.current.contains(e.target as Node)) {
        setIsEditMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsEditMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [isEditMenuOpen]);

  const loadSession = useCallback(
    async (silent = false) => {
      const startAt = performance.now();
      if (!silent) {
        setLoading(true);
        setError(null);
        publishTimings({
          sessionId,
          sessionFetchStartAt: startAt,
        });
      }
      try {
        const wsRes = await fetchJsonWithTimeout<{
          success?: boolean;
          session?: WorkSession;
          itemsMeta?: Record<string, PWAItem>;
          folders?: PWAFolder[];
          groups?: string[];
          chromeProfiles?: ChromeProfileOption[];
        }>(`/api/work-sessions/${encodeURIComponent(sessionId)}?includeMeta=1`, 5000);

        const endAt = performance.now();
        if (!silent) {
          publishTimings({
            sessionFetchEndAt: endAt,
            sessionFetchMs: Math.round((endAt - startAt) * 10) / 10,
          });
        }

        if (wsRes.ok && wsRes.data?.session) {
          setSession(wsRes.data.session);
          setError(null);
          if (wsRes.data.itemsMeta) {
            const nextMap = new Map<string, PWAItem>();
            Object.values(wsRes.data.itemsMeta).forEach((item) => {
              if (item?.id) nextMap.set(item.id, item);
            });
            setMetaItemsMap(nextMap);
          }
          if (Array.isArray(wsRes.data.folders)) setMetaFolders(wsRes.data.folders);
          if (Array.isArray(wsRes.data.groups)) setMetaGroups(wsRes.data.groups);
          if (Array.isArray(wsRes.data.chromeProfiles)) setMetaProfiles(wsRes.data.chromeProfiles);
        } else if (!silent) {
          setSession(null);
          setError(
            wsRes.status === 404
              ? 'Sessão de trabalho não encontrada.'
              : 'Erro ao carregar sessão de trabalho.'
          );
        }
      } catch (err) {
        if (!silent) {
          const isTimeout = err instanceof DOMException && err.name === 'AbortError';
          setError(
            isTimeout
              ? 'Tempo limite excedido ao carregar a sessão de trabalho.'
              : 'Falha ao conectar com o servidor do HubPWA.'
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [sessionId, publishTimings]
  );

  const loadExtConfig = useCallback(async () => {
    const startAt = performance.now();
    try {
      const cfgRes = await fetchJsonWithTimeout<{ config?: ExtensionConfig }>(
        '/api/extension/config',
        4000
      );
      if (cfgRes.ok && cfgRes.data?.config) {
        setExtConfig(cfgRes.data.config);
      }
      publishTimings({
        configFetchMs: Math.round((performance.now() - startAt) * 10) / 10,
      });
    } catch {
      // Secondary config failure never blocks WorkSessionPage
    }
  }, [publishTimings]);

  const loadSessionAndConfig = useCallback(
    () => Promise.all([loadSession(true), loadExtConfig()]).then(() => undefined),
    [loadSession, loadExtConfig]
  );

  useEffect(() => {
    void loadSession(false);
  }, [loadSession]);

  useEffect(() => {
    void loadExtConfig();
  }, [loadExtConfig]);

  // Measure first render of session listing after loading finishes
  useEffect(() => {
    if (!loading && session && timingsRef.current.listRenderAt === null) {
      const now = performance.now();
      publishTimings({
        listRenderAt: now,
        listRenderMs: Math.round((now - timingsRef.current.initAt) * 10) / 10,
      });
    }
  }, [loading, session, publishTimings]);

  // Detect MV3 extension bridge asynchronously (fallback gracefully to Companion HUD)
  useEffect(() => {
    let active = true;
    const onReadyMsg = (event: MessageEvent) => {
      if (
        event.source === window &&
        event.data &&
        event.data.source === 'hubpwa-extension' &&
        event.data.payload?.type === 'HUBPWA_EXTENSION_READY'
      ) {
        if (!active) return;
        setExtensionMode('extension');
        publishTimings({ extensionMode: 'extension' });
      }
    };
    window.addEventListener('message', onReadyMsg);

    void sendToExtension({ type: 'HUBPWA_PING' }, 180).then((res) => {
      if (!active) return;
      const detected: 'extension' | 'companion' = res?.ok ? 'extension' : 'companion';
      setExtensionMode((prev) => {
        const finalMode = prev === 'extension' ? 'extension' : detected;
        publishTimings({ extensionMode: finalMode });
        return finalMode;
      });
    });

    return () => {
      active = false;
      window.removeEventListener('message', onReadyMsg);
    };
  }, [sendToExtension, publishTimings]);

  useEffect(() => {
    if (!session?.id) return;
    window.postMessage(
      {
        source: 'hubpwa-app',
        payload: {
          type: 'HUBPWA_REGISTER_ORIGIN',
          origin: window.location.origin,
        },
      },
      '*'
    );
    window.postMessage(
      {
        source: 'hubpwa-app',
        payload: {
          type: 'HUBPWA_BIND_WORK_TAB',
          sessionId: session.id,
          profileDirectory: session.profileDirectory,
          session,
        },
      },
      '*'
    );
  }, [session?.id, session?.profileDirectory]);

  // Listen to SSE live sync updates from extension, Hub, or another window (debounced)
  useEffect(() => {
    const es = new EventSource('/api/events');
    const scheduleSessionSync = () => {
      if (sseDebounceRef.current !== null) {
        window.clearTimeout(sseDebounceRef.current);
      }
      sseDebounceRef.current = window.setTimeout(() => {
        sseDebounceRef.current = null;
        void loadSession(true);
      }, 60);
    };
    const handleConfigEvent = () => {
      void loadExtConfig();
    };
    const handleHubDataEvent = () => {
      scheduleSessionSync();
    };
    const sessionEvents = ['work_session_updated'];
    const configEvents = ['extension_config_updated'];
    const hubEvents = [
      'pwa_updated',
      'pwa_launched',
      'pwa_cloned',
      'pwa_deleted',
      'pwas_batch_status_updated',
      'pwas_marked_all_today',
      'pwas_reset_today',
      'pwas_batch_updated',
      'state_updated',
      'folders_updated',
    ];
    sessionEvents.forEach((ev) => es.addEventListener(ev, scheduleSessionSync));
    configEvents.forEach((ev) => es.addEventListener(ev, handleConfigEvent));
    hubEvents.forEach((ev) => es.addEventListener(ev, handleHubDataEvent));
    return () => {
      if (sseDebounceRef.current !== null) {
        window.clearTimeout(sseDebounceRef.current);
        sseDebounceRef.current = null;
      }
      sessionEvents.forEach((ev) => es.removeEventListener(ev, scheduleSessionSync));
      configEvents.forEach((ev) => es.removeEventListener(ev, handleConfigEvent));
      hubEvents.forEach((ev) => es.removeEventListener(ev, handleHubDataEvent));
      es.close();
    };
  }, [loadSession, loadExtConfig]);

  const itemsMap = useMemo(() => {
    const map = new Map<string, PWAItem>();
    items.forEach((it) => map.set(it.id, it));
    metaItemsMap.forEach((it, key) => map.set(key, it));
    return map;
  }, [items, metaItemsMap]);

  const effectiveFolders = useMemo(
    () => (metaFolders.length > 0 ? metaFolders : folders),
    [metaFolders, folders]
  );

  const effectiveGroups = useMemo(
    () => (metaGroups.length > 0 ? metaGroups : existingGroups),
    [metaGroups, existingGroups]
  );

  const effectiveProfiles = useMemo(
    () => (metaProfiles.length > 0 ? metaProfiles : availableProfiles),
    [metaProfiles, availableProfiles]
  );

  const flatFolders = useMemo(() => flattenFoldersHierarchy(effectiveFolders), [effectiveFolders]);

  const activeSessionItem = useMemo(() => {
    if (!session || session.currentIndex < 0 || session.currentIndex >= session.items.length) {
      return null;
    }
    return session.items[session.currentIndex];
  }, [session]);

  const displaySessionItem = useMemo(() => {
    return activeSessionItem || (session?.items?.[0] ?? null);
  }, [activeSessionItem, session]);

  const currentPwa: PWAItem | null = useMemo(() => {
    if (!displaySessionItem) return null;
    const fromHub = itemsMap.get(displaySessionItem.pwaId);
    if (fromHub) return fromHub;
    return {
      id: displaySessionItem.pwaId,
      name: displaySessionItem.name,
      url: displaySessionItem.url,
      icon: displaySessionItem.icon,
      category: 'Geral',
      group: 'Geral',
      notes: '',
      lastAccessedDate:
        displaySessionItem.status === 'accessed' ? displaySessionItem.lastVisitedAt || null : null,
      accessCount: 0,
      profileDirectory: displaySessionItem.profileDirectory,
      createdAt: session?.createdAt || new Date().toISOString(),
    };
  }, [displaySessionItem, session, itemsMap]);

  useEffect(() => {
    if (!currentPwa) return;
    setNameInput(currentPwa.name || '');
    setUrlInput(currentPwa.url || '');
    setGroupInput(currentPwa.group || currentPwa.category || 'Geral');
    setNotesInput(currentPwa.notes || '');
    setMoneyDateInput(currentPwa.flags?.moneyDate || '');
  }, [
    currentPwa?.id,
    currentPwa?.name,
    currentPwa?.url,
    currentPwa?.group,
    currentPwa?.category,
    currentPwa?.notes,
    currentPwa?.flags?.moneyDate,
  ]);

  const showToastNotice = useCallback((msg: string) => {
    setNavNotice(msg);
    window.setTimeout(() => {
      setNavNotice((prev) => (prev === msg ? null : prev));
    }, 2500);
  }, []);

  const openCompanionTargetWindow = useCallback((targetUrl: string, sessId: string): boolean => {
    const windowName = `hubpwa_ws_target_${sessId}`;
    const existing = companionWindowRef.current;
    if (existing && !existing.closed) {
      try {
        existing.location.href = targetUrl;
        existing.focus();
        setCompanionBlockedUrl(null);
        setCompanionWindowOpen(true);
        return true;
      } catch {
        // Cross-origin frame/handle inaccessible; reuse named window via window.open below
      }
    }
    const win = window.open(targetUrl, windowName, 'popup=yes,width=1160,height=840');
    if (!win || win.closed) {
      setCompanionBlockedUrl(targetUrl);
      setCompanionWindowOpen(false);
      return false;
    }
    companionWindowRef.current = win;
    try {
      win.focus();
    } catch {
      // Ignore focus restriction
    }
    setCompanionBlockedUrl(null);
    setCompanionWindowOpen(true);
    return true;
  }, []);

  const handleNavigate = useCallback(
    async (action: 'start' | 'next' | 'prev' | 'jump' | 'list', index?: number) => {
      if (!session || session.status === 'ended') return;
      const navStart = performance.now();
      setIsEditMenuOpen(false);
      setCompanionBlockedUrl(null);
      if (action !== 'list') {
        setIsNavigating(true);
      }

      // Compute synchronous predicted target so Companion popup opens inside the user click gesture
      let syncOpenedUrl: string | null = null;
      let syncPopupSucceeded = false;
      if (action !== 'list' && extensionMode !== 'extension') {
        const predicted = navigateWorkSession(session, action, index);
        if (predicted.targetItem?.url) {
          const syncRaw = itemsMap.get(predicted.targetItem.pwaId)?.url || predicted.targetItem.url;
          const syncNormalized = normalizeLaunchUrl(syncRaw) || syncRaw;
          if (syncNormalized) {
            syncOpenedUrl = syncNormalized;
            syncPopupSucceeded = openCompanionTargetWindow(syncNormalized, session.id);
          }
        }
      }

      try {
        const res = await fetch(`/api/work-sessions/${encodeURIComponent(session.id)}/navigate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, index }),
        });
        if (!res.ok) {
          setIsNavigating(false);
          return;
        }

        const data = await res.json();
        const nextSession: WorkSession | undefined = data?.session;
        const targetItem = data?.targetItem as WorkSession['items'][number] | null | undefined;
        if (nextSession) {
          setSession(nextSession);
        }

        if (action === 'list' || !nextSession || !targetItem?.url) {
          setIsNavigating(false);
          publishTimings({
            lastNavigationMs: Math.round((performance.now() - navStart) * 10) / 10,
          });
          return;
        }

        const rawUrl = itemsMap.get(targetItem.pwaId)?.url || targetItem.url;
        const targetUrl = normalizeLaunchUrl(rawUrl) || rawUrl;
        if (!targetUrl) {
          setIsNavigating(false);
          return;
        }

        // Fast-path when MV3 extension is present: extension navigates this tab and keeps its persistent HUD
        if (extensionMode !== 'companion') {
          const extRes = await sendToExtension(
            {
              type: 'HUBPWA_NAVIGATE_TAB_TO_URL',
              sessionId: nextSession.id,
              pwaId: targetItem.pwaId,
              index: nextSession.currentIndex,
              url: targetUrl,
              action,
              profileDirectory: nextSession.profileDirectory,
              session: nextSession,
            },
            100
          );

          if (extRes && extRes.ok && extRes.handled) {
            publishTimings({
              lastNavigationMs: Math.round((performance.now() - navStart) * 10) / 10,
            });
            return;
          }
        }

        // Companion HUD fallback: NEVER replace the Hub WorkSessionPage with window.location.assign!
        // Keep this HUD window open and manage the target PWA in the dedicated Companion popup window.
        let opened = syncPopupSucceeded;
        if (syncOpenedUrl !== targetUrl) {
          opened = openCompanionTargetWindow(targetUrl, nextSession.id);
        }

        setIsNavigating(false);
        if (!opened) {
          setCompanionBlockedUrl(targetUrl);
          showToastNotice('Pop-up bloqueado: clique em "Abrir Janela da PWA" no painel abaixo.');
        }
        publishTimings({
          lastNavigationMs: Math.round((performance.now() - navStart) * 10) / 10,
        });
      } catch {
        setIsNavigating(false);
      }
    },
    [
      session,
      itemsMap,
      extensionMode,
      sendToExtension,
      openCompanionTargetWindow,
      publishTimings,
      showToastNotice,
    ]
  );

  const handleRecordEffectiveNavigation = useCallback(
    async (ok: boolean, finalUrl?: string, errorMessage?: string) => {
      if (!session || !activeSessionItem) return;
      const res = await fetch(
        `/api/work-sessions/${encodeURIComponent(session.id)}/record-navigation`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pwaId: activeSessionItem.pwaId,
            index: session.currentIndex,
            ok,
            finalUrl: finalUrl || activeSessionItem.url,
            errorMessage,
          }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.session) setSession(data.session);
        await onRefreshState();
        showToastNotice(
          ok
            ? `Acesso registrado para ${activeSessionItem.name}.`
            : `Falha registrada para ${activeSessionItem.name}.`
        );
      }
    },
    [session, activeSessionItem, onRefreshState, showToastNotice]
  );

  const handleEndSession = useCallback(async () => {
    if (!session) return;
    setIsEditMenuOpen(false);
    window.postMessage(
      {
        source: 'hubpwa-app',
        payload: { type: 'HUBPWA_END_SESSION', sessionId: session.id },
      },
      '*'
    );
    const res = await fetch(`/api/work-sessions/${encodeURIComponent(session.id)}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keepPageOpen: true }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.session) setSession(data.session);
      await onRefreshState();
      showToastNotice('Sessão encerrada. Página atual mantida aberta.');
    }
  }, [session, onRefreshState, showToastNotice]);

  const handlePatchPwa = useCallback(
    async (pwaId: string, patch: Record<string, unknown>, feedback?: string) => {
      const res = await fetch(`/api/pwas/${encodeURIComponent(pwaId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        await Promise.all([loadSessionAndConfig(), onRefreshState()]);
        if (feedback) showToastNotice(feedback);
      }
    },
    [loadSessionAndConfig, onRefreshState, showToastNotice]
  );

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPwa) return;
    setIsSaving(true);
    try {
      const cleanGroup = groupInput.trim() || 'Geral';
      await handlePatchPwa(
        currentPwa.id,
        {
          name: nameInput.trim() || currentPwa.name,
          url: urlInput.trim() || currentPwa.url,
          group: cleanGroup,
          category: cleanGroup,
          notes: notesInput,
        },
        'Dados da PWA salvos e sincronizados.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleRefreshIcon = async () => {
    if (!currentPwa) return;
    setIsRefreshingIcon(true);
    try {
      const res = await fetch('/api/pwas/refresh-icons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [currentPwa.id] }),
      });
      if (res.ok) {
        await Promise.all([loadSessionAndConfig(), onRefreshState()]);
        showToastNotice('Ícone atualizado.');
      }
    } finally {
      setIsRefreshingIcon(false);
    }
  };

  const handleCreateFolderAndAssign = async () => {
    if (!currentPwa || !newFolderName.trim()) return;
    const res = await fetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newFolderName.trim() }),
    });
    if (res.ok) {
      const data = await res.json();
      setNewFolderName('');
      if (data?.folder?.id) {
        await handlePatchPwa(currentPwa.id, { folderId: data.folder.id }, `Pasta "${data.folder.name}" aplicada.`);
      } else {
        await onRefreshState();
      }
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      await Promise.all([loadSessionAndConfig(), onRefreshState()]);
      showToastNotice('Pasta excluída.');
    }
  };

  const handleUpdateExtensionConfig = useCallback(async (next: ExtensionConfig) => {
    setExtConfig(next);
    await fetch('/api/extension/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: next }),
    });
  }, []);

  const handleToggleDailyFlag = async (flag: DailyFlagKey, desired?: DailyFlagState | null) => {
    if (!currentPwa) return;
    const todayStr = getTodayString();
    const updated = togglePWAFlag(currentPwa, flag, todayStr, desired);
    await handlePatchPwa(currentPwa.id, { flags: updated.flags });
  };

  const handleCommitMoneyDate = async (rawVal: string) => {
    if (!currentPwa) return;
    const normalized = normalizeDayMonthOnBlur(rawVal);
    setMoneyDateInput(normalized);
    if (normalized !== (currentPwa.flags?.moneyDate || '')) {
      const updated = updatePWAMoneyDate(currentPwa, normalized);
      await handlePatchPwa(currentPwa.id, { flags: updated.flags });
    }
  };

  // Keyboard shortcuts inside Work Page: Alt+Shift+ArrowRight / Alt+Shift+ArrowLeft
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        void handleNavigate('next');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void handleNavigate('prev');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleNavigate]);

  if (loading) {
    return (
      <div
        data-testid="work-session-loading"
        className="min-h-screen bg-[#0d0e12] text-neutral-200 flex items-center justify-center text-sm"
      >
        Carregando Página de Trabalho...
      </div>
    );
  }

  if (error || !session) {
    return (
      <div
        data-testid="work-session-error"
        className="min-h-screen bg-[#0d0e12] text-neutral-200 flex flex-col items-center justify-center p-6 text-center gap-3"
      >
        <AlertTriangle className="w-8 h-8 text-amber-400" />
        <h1 className="text-base font-bold text-white">{error || 'Sessão indisponível'}</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="work-session-retry-btn"
            onClick={() => void loadSession(false)}
            className="px-3.5 py-1.5 rounded-md bg-[#1a1e28] hover:bg-[#242a38] border border-white/[0.12] text-neutral-100 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Tentar novamente</span>
          </button>
          <a
            href="/"
            className="px-3.5 py-1.5 rounded-md bg-emerald-400 text-neutral-950 font-semibold text-xs"
          >
            Voltar ao HubPWA
          </a>
        </div>
      </div>
    );
  }

  const todayStr = getTodayString();
  const progress = getWorkSessionProgress(session);
  const profileDisp = formatChromeProfileDisplay({ profileDirectory: session.profileDirectory });

  const displayName = currentPwa?.name || displaySessionItem?.name || 'Página de Trabalho';
  const displayUrl = currentPwa?.url || displaySessionItem?.url || '';
  const displayDomain = displayUrl ? getCleanDomain(displayUrl) : 'Fila de navegação';

  const displayAccessed = Boolean(
    displaySessionItem?.status === 'accessed' ||
      (currentPwa && isAccessedToday(currentPwa.lastAccessedDate, todayStr))
  );
  const displayFailed = !displayAccessed && displaySessionItem?.status === 'failed';

  const effectiveLastAccessed =
    currentPwa?.lastAccessedDate !== undefined
      ? currentPwa.lastAccessedDate
      : displaySessionItem?.status === 'accessed'
      ? displaySessionItem.lastVisitedAt || null
      : null;
  const lastAccessText = formatAccessLogDash(effectiveLastAccessed);

  const currentRating = currentPwa ? Number(currentPwa.rating || 0) : 0;
  const currentFolderName =
    flatFolders.find((f) => f.folder.id === currentPwa?.folderId)?.folder.name || 'Sem Pasta';

  const toggleSection = (sec: EditSectionKey) => {
    setOpenSection((prev) => (prev === sec ? null : sec));
  };

  return (
    <div data-testid="work-session-page" className="min-h-screen bg-[#0d0e12] text-neutral-100 flex flex-col">
      {/* Persistent Fixed Top Bar */}
      <header
        data-testid="work-session-top-bar"
        className="sticky top-0 z-40 h-11 bg-[#0b0d12]/98 backdrop-blur-md border-b border-white/[0.1] px-2.5 flex items-center justify-between gap-2 select-none"
      >
        {/* Left: Hub link + Current PWA Icon, Name, Domain, Chrome Profile, Queue Position, Access Status & Last Access */}
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
          <a
            href="/"
            title="Voltar ao HubPWA"
            onClick={(e) => {
              if (onBackToHub) {
                e.preventDefault();
                onBackToHub();
              }
            }}
            className="inline-flex items-center gap-1 h-7 px-2 rounded bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-[11px] font-medium text-neutral-300 hover:text-white transition-colors shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3 h-3" />
            <span>Hub</span>
          </a>

          {displaySessionItem && (
            <div className="flex items-center gap-2 min-w-0">
              <PWAIcon
                icon={currentPwa?.icon || displaySessionItem.icon}
                name={displayName}
                url={displayUrl}
                size="sm"
              />
              <div className="min-w-0 flex items-baseline gap-1.5">
                <span
                  data-testid="work-session-topbar-name"
                  className="text-xs font-bold text-white truncate max-w-[170px]"
                  title={displayName}
                >
                  {displayName}
                </span>
                <span
                  data-testid="work-session-topbar-domain"
                  className="text-[11px] text-neutral-400 font-mono truncate max-w-[160px] hidden sm:inline"
                  title={displayUrl}
                >
                  {displayDomain}
                </span>
              </div>
            </div>
          )}

          <span
            data-testid="work-session-topbar-profile"
            className="inline-flex items-center gap-1 h-6 px-2 rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 text-[11px] font-semibold whitespace-nowrap shrink-0"
            title={`Perfil do Chrome: ${session.profileDirectory}`}
          >
            <User className="w-3 h-3" />
            <span>{profileDisp?.badgeText || session.profileDirectory}</span>
          </span>

          <span
            data-testid="work-session-counter"
            className="inline-flex items-center h-6 px-2 rounded bg-emerald-500/12 border border-emerald-500/30 font-mono text-[11px] font-bold text-emerald-300 tabular-nums whitespace-nowrap shrink-0"
            title="Posição na fila (atual/total)"
          >
            {progress.counterLabel}
          </span>

          <span
            data-testid="work-session-topbar-status"
            className={`inline-flex items-center gap-1 h-6 px-2 rounded border text-[11px] font-semibold whitespace-nowrap shrink-0 ${
              displayAccessed
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                : displayFailed
                ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
            }`}
          >
            {displayAccessed ? (
              <>
                <CheckCircle2 className="w-3 h-3" />
                <span>Acessada</span>
              </>
            ) : displayFailed ? (
              <>
                <AlertTriangle className="w-3 h-3" />
                <span>Falhou</span>
              </>
            ) : (
              <>
                <Clock className="w-3 h-3" />
                <span>Pendente</span>
              </>
            )}
          </span>

          <span
            data-testid="work-session-topbar-last-access"
            className="text-[11px] text-neutral-400 font-mono tabular-nums whitespace-nowrap hidden md:inline shrink-0"
            title={`Último acesso: ${lastAccessText}`}
          >
            Último: {lastAccessText}
          </span>

          {session.status === 'ended' && (
            <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[11px] font-semibold shrink-0">
              Encerrada
            </span>
          )}
        </div>

        {/* Right: Direct Navigation & Session Controls + Expandable Edit & Organization Menu */}
        <div ref={editMenuContainerRef} className="flex items-center gap-1.5 shrink-0 relative">
          <button
            type="button"
            data-testid="work-session-prev-btn"
            disabled={session.status === 'ended' || session.items.length === 0}
            onClick={() => void handleNavigate('prev')}
            title="PWA anterior (Alt+Shift+←)"
            className="h-7 px-2 rounded-md bg-[#161922] hover:bg-[#1f2330] disabled:opacity-40 border border-white/[0.1] text-neutral-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Anterior</span>
          </button>

          <button
            type="button"
            data-testid="work-session-next-btn"
            disabled={session.status === 'ended' || session.items.length === 0}
            onClick={() => void handleNavigate('next')}
            title="Próxima PWA (Alt+Shift+→)"
            className="h-7 px-2.5 rounded-md bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-neutral-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <span className="hidden sm:inline">Próximo</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid="work-session-back-list-btn"
            disabled={session.status === 'ended' || session.viewMode === 'list'}
            onClick={() => void handleNavigate('list')}
            title="Retornar à listagem da sessão"
            className={`h-7 px-2 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
              session.viewMode === 'list'
                ? 'bg-sky-500/20 border-sky-500/45 text-sky-200'
                : 'bg-[#161922] hover:bg-[#1f2330] border-white/[0.1] text-sky-300'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Listagem</span>
          </button>

          <button
            type="button"
            data-testid="work-session-end-btn"
            disabled={session.status === 'ended'}
            onClick={() => void handleEndSession()}
            title="Encerrar sessão de trabalho"
            className="h-7 px-2 rounded-md bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 border border-rose-500/35 text-rose-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <PowerOff className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Encerrar</span>
          </button>

          <button
            type="button"
            data-testid="work-session-edit-menu-btn"
            aria-expanded={isEditMenuOpen}
            onClick={() => setIsEditMenuOpen((prev) => !prev)}
            className={`h-7 px-2.5 rounded-md border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              isEditMenuOpen
                ? 'bg-[#222634] border-emerald-400/70 text-white'
                : 'bg-[#161922] hover:bg-[#1f2330] border-white/[0.12] text-emerald-300'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Editar & Organizar</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isEditMenuOpen ? 'rotate-180' : ''}`} />
          </button>

          {/* Expandable Edit & Organization Menu */}
          {isEditMenuOpen && (
            <div
              data-testid="work-session-edit-dropdown"
              className="absolute right-0 top-full mt-1.5 w-[350px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-60px)] overflow-y-auto rounded-xl bg-[#11131a] border border-white/[0.12] shadow-2xl shadow-black/90 text-xs text-neutral-200 z-50"
            >
              {/* Dropdown Context Header */}
              <div className="px-3 py-2 border-b border-white/[0.08] flex items-center justify-between gap-2 bg-[#0b0d12]">
                <div className="min-w-0">
                  <div className="font-bold text-white truncate">{displayName}</div>
                  <div className="text-[11px] text-neutral-400 font-mono truncate">{displayDomain}</div>
                </div>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 shrink-0">
                  {progress.counterLabel}
                </span>
              </div>

              {/* 1. Dados, Grupo e Notas */}
              {currentPwa && (
                <div className="border-b border-white/[0.06]">
                  <button
                    type="button"
                    data-testid="ws-menu-section-edit"
                    aria-expanded={openSection === 'edit'}
                    onClick={() => toggleSection('edit')}
                    className="w-full px-3 py-2 flex items-center justify-between hover:bg-white/[0.04] font-medium cursor-pointer"
                  >
                    <span className="flex items-center gap-2 text-neutral-100">
                      <Edit3 className="w-3.5 h-3.5 text-sky-400" />
                      <span>Editar Dados, Grupo e Notas</span>
                    </span>
                    <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'edit' ? 'rotate-90' : ''}`} />
                  </button>

                  {openSection === 'edit' && (
                    <form onSubmit={handleSaveDetails} className="px-3 pb-3 pt-1.5 space-y-2 bg-[#0a0c10]">
                      <div>
                        <label htmlFor="ws-pwa-name" className="text-[10px] uppercase font-semibold text-neutral-400">
                          Nome da PWA
                        </label>
                        <input
                          id="ws-pwa-name"
                          data-testid="ws-edit-name-input"
                          type="text"
                          value={nameInput}
                          onChange={(e) => setNameInput(e.target.value)}
                          className="mt-0.5 w-full h-7 px-2 rounded bg-[#141720] border border-white/[0.1] text-white text-xs focus:outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-1.5">
                        <div>
                          <label htmlFor="ws-pwa-group" className="text-[10px] uppercase font-semibold text-neutral-400">
                            Grupo
                          </label>
                          <input
                            id="ws-pwa-group"
                            data-testid="ws-edit-group-input"
                            type="text"
                            list="ws-group-options"
                            value={groupInput}
                            onChange={(e) => setGroupInput(e.target.value)}
                            className="mt-0.5 w-full h-7 px-2 rounded bg-[#141720] border border-white/[0.1] text-white text-xs focus:outline-none focus:border-emerald-500"
                          />
                          <datalist id="ws-group-options">
                            {effectiveGroups.map((g) => (
                              <option key={g} value={g} />
                            ))}
                          </datalist>
                        </div>

                        <div>
                          <label htmlFor="ws-pwa-url" className="text-[10px] uppercase font-semibold text-neutral-400">
                            URL
                          </label>
                          <input
                            id="ws-pwa-url"
                            data-testid="ws-edit-url-input"
                            type="text"
                            value={urlInput}
                            onChange={(e) => setUrlInput(e.target.value)}
                            className="mt-0.5 w-full h-7 px-2 rounded bg-[#141720] border border-white/[0.1] text-white text-xs font-mono focus:outline-none focus:border-emerald-500"
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="ws-pwa-notes" className="text-[10px] uppercase font-semibold text-neutral-400">
                          Anotações
                        </label>
                        <textarea
                          id="ws-pwa-notes"
                          data-testid="ws-edit-notes-input"
                          rows={2}
                          value={notesInput}
                          onChange={(e) => setNotesInput(e.target.value)}
                          className="mt-0.5 w-full px-2 py-1 rounded bg-[#141720] border border-white/[0.1] text-white text-xs resize-none focus:outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="ws-edit-pin-btn"
                          onClick={() => void handlePatchPwa(currentPwa.id, { pinned: !currentPwa.pinned })}
                          className={`h-7 px-2 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                            currentPwa.pinned
                              ? 'bg-amber-500/15 border-amber-500/45 text-amber-300'
                              : 'bg-[#141720] border-white/[0.1] text-neutral-300 hover:text-white'
                          }`}
                        >
                          <Pin className="w-3 h-3" />
                          <span>{currentPwa.pinned ? 'Fixada' : 'Fixar'}</span>
                        </button>

                        <button
                          type="button"
                          data-testid="ws-edit-refresh-icon-btn"
                          disabled={isRefreshingIcon}
                          onClick={() => void handleRefreshIcon()}
                          className="h-7 px-2 rounded bg-[#141720] hover:bg-[#1d212e] border border-white/[0.1] text-neutral-300 hover:text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${isRefreshingIcon ? 'animate-spin' : ''}`} />
                          <span>Ícone</span>
                        </button>

                        <button
                          type="submit"
                          data-testid="ws-edit-save-btn"
                          disabled={isSaving}
                          className="flex-1 h-7 px-2.5 rounded bg-emerald-400 hover:bg-emerald-300 text-neutral-950 font-bold text-xs inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{isSaving ? 'Salvando...' : 'Salvar'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {/* 2. Pastas */}
              {currentPwa && (
                <div className="border-b border-white/[0.06]">
                  <button
                    type="button"
                    data-testid="ws-menu-section-folders"
                    aria-expanded={openSection === 'folders'}
                    onClick={() => toggleSection('folders')}
                    className="w-full px-3 py-2 flex items-center justify-between hover:bg-white/[0.04] font-medium cursor-pointer"
                  >
                    <span className="flex items-center gap-2 text-neutral-100">
                      <Folder className="w-3.5 h-3.5 text-amber-400" />
                      <span>Pastas</span>
                    </span>
                    <span className="flex items-center gap-1.5 text-[11px] text-neutral-400 max-w-[160px]">
                      <span className="truncate">{currentFolderName}</span>
                      <ChevronRight className={`w-3.5 h-3.5 shrink-0 transition-transform ${openSection === 'folders' ? 'rotate-90' : ''}`} />
                    </span>
                  </button>

                  {openSection === 'folders' && (
                    <div className="px-3 pb-3 pt-1.5 space-y-2 bg-[#0a0c10]">
                      <div className="flex items-center gap-1.5">
                        <select
                          aria-label="Selecionar pasta da PWA"
                          data-testid="ws-folder-select"
                          value={currentPwa.folderId || ''}
                          onChange={(e) =>
                            void handlePatchPwa(currentPwa.id, { folderId: e.target.value || null }, 'Pasta atualizada.')
                          }
                          className="flex-1 h-7 px-2 rounded bg-[#141720] border border-white/[0.1] text-white text-xs"
                        >
                          <option value="">Sem Pasta (Raiz)</option>
                          {flatFolders.map(({ folder, label }) => (
                            <option key={folder.id} value={folder.id}>
                              {label}
                            </option>
                          ))}
                        </select>

                        {currentPwa.folderId && (
                          <button
                            type="button"
                            title="Excluir pasta atual"
                            aria-label="Excluir pasta atual"
                            onClick={() => void handleDeleteFolder(currentPwa.folderId!)}
                            className="h-7 px-2 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          data-testid="ws-new-folder-input"
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          placeholder="Nova pasta..."
                          className="flex-1 h-7 px-2 rounded bg-[#141720] border border-white/[0.1] text-white text-xs"
                        />
                        <button
                          type="button"
                          data-testid="ws-create-folder-btn"
                          disabled={!newFolderName.trim()}
                          onClick={() => void handleCreateFolderAndAssign()}
                          className="h-7 px-2.5 rounded bg-[#1e2230] hover:bg-[#2a3042] disabled:opacity-40 border border-white/[0.1] text-emerald-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <FolderPlus className="w-3.5 h-3.5" />
                          <span>Criar</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 3. Classificação, Temperatura e Perfil */}
              {currentPwa && (
                <div className="border-b border-white/[0.06]">
                  <button
                    type="button"
                    data-testid="ws-menu-section-org"
                    aria-expanded={openSection === 'org'}
                    onClick={() => toggleSection('org')}
                    className="w-full px-3 py-2 flex items-center justify-between hover:bg-white/[0.04] font-medium cursor-pointer"
                  >
                    <span className="flex items-center gap-2 text-neutral-100">
                      <Star className="w-3.5 h-3.5 text-amber-300" />
                      <span>Classificação, Temp. e Perfil</span>
                    </span>
                    <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'org' ? 'rotate-90' : ''}`} />
                  </button>

                  {openSection === 'org' && (
                    <div className="px-3 pb-3 pt-1.5 space-y-2 bg-[#0a0c10]">
                      <div className="grid grid-cols-2 gap-2">
                        <div className="p-2 rounded-lg bg-[#141720] border border-white/[0.08] space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase font-semibold text-neutral-400">Estrelas</span>
                            {currentRating > 0 && (
                              <button
                                type="button"
                                onClick={() => void handlePatchPwa(currentPwa.id, { rating: 0 })}
                                className="text-[10px] text-neutral-400 hover:text-white cursor-pointer"
                              >
                                Limpar
                              </button>
                            )}
                          </div>
                          <StarRating
                            rating={currentRating}
                            onChange={(r) => void handlePatchPwa(currentPwa.id, { rating: r })}
                            size="sm"
                          />
                        </div>

                        <div className="p-2 rounded-lg bg-[#141720] border border-white/[0.08] space-y-1">
                          <span className="text-[10px] uppercase font-semibold text-neutral-400 block">
                            Temperatura
                          </span>
                          <div className="flex items-center gap-1">
                            {(
                              [
                                { key: 'hot', label: 'Quente', Icon: Flame, cls: 'text-rose-300 border-rose-500/50 bg-rose-500/15' },
                                { key: 'warm', label: 'Morno', Icon: Sparkles, cls: 'text-amber-300 border-amber-500/50 bg-amber-500/15' },
                                { key: 'cold', label: 'Frio', Icon: Snowflake, cls: 'text-sky-300 border-sky-500/50 bg-sky-500/15' },
                              ] as const
                            ).map(({ key, label, Icon, cls }) => {
                              const active = currentPwa.temperature === key;
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  data-testid={`ws-temp-${key}`}
                                  title={label}
                                  aria-pressed={active}
                                  onClick={() =>
                                    void handlePatchPwa(currentPwa.id, {
                                      temperature: active ? null : (key as PWATemperature),
                                    })
                                  }
                                  className={`flex-1 h-6 rounded border text-[10px] font-semibold flex items-center justify-center cursor-pointer ${
                                    active
                                      ? cls
                                      : 'bg-[#0b0d12] border-white/[0.08] text-neutral-400 hover:text-white'
                                  }`}
                                >
                                  <Icon className="w-3 h-3" />
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="p-2 rounded-lg bg-[#141720] border border-white/[0.08] space-y-1">
                        <label htmlFor="ws-profile-select" className="text-[10px] uppercase font-semibold text-neutral-400 flex items-center gap-1">
                          <User className="w-3 h-3 text-sky-400" />
                          <span>Perfil da PWA (não altera janela ativa)</span>
                        </label>
                        <select
                          id="ws-profile-select"
                          data-testid="ws-profile-select"
                          value={currentPwa.profileDirectory || ''}
                          onChange={(e) =>
                            void handlePatchPwa(
                              currentPwa.id,
                              { profileDirectory: e.target.value || null },
                              'Perfil atualizado.'
                            )
                          }
                          className="w-full h-7 px-2 rounded bg-[#0b0d12] border border-white/[0.1] text-white text-xs font-mono"
                        >
                          <option value="">Sem perfil</option>
                          {effectiveProfiles.map((prof) => {
                            const disp = formatChromeProfileDisplay({ profileDirectory: prof.directory });
                            return (
                              <option key={prof.directory} value={prof.directory}>
                                {disp?.badgeText || prof.directory}
                                {prof.displayName ? ` (${prof.displayName})` : ''}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 4. Acesso e Marcações */}
              {currentPwa && (
                <div className="border-b border-white/[0.06]">
                  <button
                    type="button"
                    data-testid="ws-menu-section-access"
                    aria-expanded={openSection === 'access'}
                    onClick={() => toggleSection('access')}
                    className="w-full px-3 py-2 flex items-center justify-between hover:bg-white/[0.04] font-medium cursor-pointer"
                  >
                    <span className="flex items-center gap-2 text-neutral-100">
                      {displayAccessed ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-rose-400" />
                      )}
                      <span>Status e Marcações</span>
                    </span>
                    <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'access' ? 'rotate-90' : ''}`} />
                  </button>

                  {openSection === 'access' && (
                    <div className="px-3 pb-3 pt-1.5 space-y-2 bg-[#0a0c10]">
                      <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#141720] border border-white/[0.08]">
                        <div className="min-w-0">
                          <div className="text-[11px] font-semibold">
                            {displayAccessed ? 'Acessado hoje' : 'Acesso pendente'}
                          </div>
                          <div className="text-[10px] text-neutral-400 truncate tabular-nums">
                            Último: {lastAccessText} · Total: {currentPwa.accessCount || 0}
                          </div>
                        </div>
                        <button
                          type="button"
                          data-testid="ws-toggle-access-btn"
                          onClick={() => void handlePatchPwa(currentPwa.id, { toggleAccessedToday: true })}
                          className="h-7 px-2.5 rounded bg-[#222634] hover:bg-[#2c3144] border border-white/[0.1] text-[11px] font-semibold text-white shrink-0 cursor-pointer"
                        >
                          Alternar
                        </button>
                      </div>

                      {activeSessionItem && session.viewMode !== 'list' && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            data-testid="work-session-confirm-access-btn"
                            onClick={() => void handleRecordEffectiveNavigation(true)}
                            className="h-7 px-2 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Confirmar</span>
                          </button>
                          <button
                            type="button"
                            data-testid="work-session-mark-failed-btn"
                            onClick={() => void handleRecordEffectiveNavigation(false, undefined, 'Falha manual')}
                            className="h-7 px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <AlertTriangle className="w-3 h-3" />
                            <span>Marcar Falha</span>
                          </button>
                        </div>
                      )}

                      {/* $ Data + COM / RB / BON */}
                      <div className="p-2 rounded-lg bg-[#141720] border border-white/[0.08] space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-300">
                            <MoneySymbolIcon className="w-4 h-4" />
                            <span>$ Data (DD/MM)</span>
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={5}
                            data-testid="ws-money-date-input"
                            value={moneyDateInput}
                            placeholder="DD/MM"
                            onChange={(e) => {
                              const next = sanitizeDayMonthTyping(e.target.value);
                              setMoneyDateInput(next);
                              if (next === '' || /^\d{2}\/\d{2}$/.test(next)) {
                                const updated = updatePWAMoneyDate(currentPwa, next);
                                void handlePatchPwa(currentPwa.id, { flags: updated.flags });
                              }
                            }}
                            onBlur={(e) => void handleCommitMoneyDate(e.target.value)}
                            className="w-16 h-6 px-1.5 rounded bg-[#0b0d12] border border-emerald-500/45 text-emerald-300 font-mono text-[11px] font-bold text-center focus:outline-none"
                          />
                        </div>

                        <div className="grid grid-cols-3 gap-1.5">
                          {DAILY_FLAG_META.map(({ key, label }) => {
                            const st = getPWAFlagState(currentPwa, key, todayStr);
                            return (
                              <div
                                key={key}
                                className={`flex items-center justify-between px-1.5 py-1 rounded border text-[10px] font-bold ${
                                  st === 'check'
                                    ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                                    : st === 'x'
                                    ? 'bg-rose-950/60 border-rose-500/50 text-rose-200'
                                    : 'bg-[#0b0d12] border-white/[0.1] text-neutral-400'
                                }`}
                              >
                                <span>{label}</span>
                                <span className="inline-flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    data-testid={`ws-flag-${key}-check`}
                                    onClick={() => void handleToggleDailyFlag(key, 'check')}
                                    className={`px-1 rounded cursor-pointer ${
                                      st === 'check' ? 'bg-emerald-500 text-neutral-950' : 'hover:bg-white/10'
                                    }`}
                                    title={`Marcar ✓ em ${label}`}
                                  >
                                    ✓
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`ws-flag-${key}-x`}
                                    onClick={() => void handleToggleDailyFlag(key, 'x')}
                                    className={`px-1 rounded cursor-pointer ${
                                      st === 'x' ? 'bg-rose-500 text-white' : 'hover:bg-white/10'
                                    }`}
                                    title={`Marcar ✕ em ${label}`}
                                  >
                                    ✕
                                  </button>
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 5. Orientação e Antipopup */}
              <div>
                <button
                  type="button"
                  data-testid="ws-menu-section-ext"
                  aria-expanded={openSection === 'ext'}
                  onClick={() => toggleSection('ext')}
                  className="w-full px-3 py-2 flex items-center justify-between hover:bg-white/[0.04] font-medium cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-neutral-100">
                    <Shield className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Orientação e Antipopup</span>
                  </span>
                  <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'ext' ? 'rotate-90' : ''}`} />
                </button>

                {openSection === 'ext' && (
                  <div className="px-3 pb-3 pt-1.5 space-y-2 bg-[#0a0c10]">
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { mode: 'normal', label: 'Normal', Icon: Monitor },
                          { mode: 'portrait', label: 'Retrato', Icon: Smartphone },
                          { mode: 'landscape', label: 'Paisagem', Icon: Square },
                        ] as const
                      ).map(({ mode, label, Icon }) => {
                        const active = extConfig.orientation.defaultMode === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            data-testid={`ws-orient-${mode}`}
                            onClick={() =>
                              void handleUpdateExtensionConfig({
                                ...extConfig,
                                orientation: {
                                  ...extConfig.orientation,
                                  defaultMode: mode as OrientationMode,
                                },
                              })
                            }
                            className={`h-7 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer ${
                              active
                                ? 'bg-emerald-400 text-neutral-950 border-emerald-400 font-bold'
                                : 'bg-[#141720] border-white/[0.1] text-neutral-300 hover:text-white'
                            }`}
                          >
                            <Icon className="w-3 h-3" />
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        data-testid="ws-toggle-antipopup"
                        onClick={() =>
                          void handleUpdateExtensionConfig({
                            ...extConfig,
                            antipopup: {
                              ...extConfig.antipopup,
                              paused: !extConfig.antipopup.paused,
                            },
                          })
                        }
                        className={`h-7 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center cursor-pointer ${
                          !extConfig.antipopup.paused && extConfig.antipopup.enabled
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                        }`}
                      >
                        {extConfig.antipopup.paused ? 'Pausado' : 'Antipopup'}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void handleUpdateExtensionConfig({
                            ...extConfig,
                            orientation: {
                              ...extConfig.orientation,
                              autoDetectPG: !extConfig.orientation.autoDetectPG,
                            },
                          })
                        }
                        className={`h-7 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center cursor-pointer ${
                          extConfig.orientation.autoDetectPG
                            ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                            : 'bg-[#141720] border-white/[0.1] text-neutral-400'
                        }`}
                      >
                        Auto PG
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void handleUpdateExtensionConfig({
                            ...extConfig,
                            orientation: {
                              ...extConfig.orientation,
                              touchEmulation: !extConfig.orientation.touchEmulation,
                            },
                          })
                        }
                        className={`h-7 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center cursor-pointer ${
                          extConfig.orientation.touchEmulation
                            ? 'bg-violet-500/15 border-violet-500/40 text-violet-300'
                            : 'bg-[#141720] border-white/[0.1] text-neutral-400'
                        }`}
                      >
                        Touch
                      </button>
                    </div>

                    <button
                      type="button"
                      data-testid="work-session-ext-controls-btn"
                      onClick={() => {
                        setIsEditMenuOpen(false);
                        onOpenExtensionControls();
                      }}
                      className="w-full h-7 rounded bg-[#141720] hover:bg-[#1d212e] border border-white/[0.1] text-neutral-200 text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Configurações Avançadas (Alt+Shift+O)</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </header>

      {navNotice && (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/35 text-emerald-200 text-xs">
          {navNotice}
        </div>
      )}

      {/* Viewport below top bar: Clean PWA queue listing when in list mode, or unobstructed navigation area */}
      <main className="flex-1 w-full flex flex-col">
        {session.viewMode === 'list' ? (
          <div className="w-full max-w-5xl mx-auto p-4">
            <section
              data-testid="work-session-list"
              className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#14151a] overflow-hidden"
            >
              {session.items.map((entry, idx) => {
                const live = itemsMap.get(entry.pwaId);
                const isCursor = session.currentIndex === idx;
                const accessed =
                  entry.status === 'accessed' ||
                  Boolean(live && isAccessedToday(live.lastAccessedDate, todayStr));
                const tempBadge = getTemperatureDisplay(live?.temperature);
                const effectiveRowLastAccessed =
                  live?.lastAccessedDate !== undefined
                    ? live.lastAccessedDate
                    : entry.status === 'accessed'
                    ? entry.lastVisitedAt || null
                    : null;
                const lastAccess = formatAccessLogDash(effectiveRowLastAccessed);

                return (
                  <div
                    key={entry.pwaId}
                    data-testid={`work-session-row-${idx}`}
                    className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 transition-colors ${
                      isCursor ? 'bg-emerald-500/10' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span className="w-6 text-center font-mono text-xs text-neutral-500 tabular-nums">
                        {idx + 1}
                      </span>
                      <PWAIcon
                        icon={live?.icon || entry.icon}
                        name={live?.name || entry.name}
                        url={live?.url || entry.url}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-white truncate">
                            {live?.name || entry.name}
                          </span>
                          {isCursor && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-400/20 text-emerald-300 text-[10px] font-bold">
                              Posição atual
                            </span>
                          )}
                          {tempBadge && (
                            <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${tempBadge.colorClass}`}>
                              {tempBadge.label}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-neutral-400 truncate font-mono">
                          {getCleanDomain(live?.url || entry.url)} · Último: {lastAccess}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {live && <StarRating rating={Number(live.rating || 0)} size="sm" readonly />}
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                          accessed
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : entry.status === 'failed'
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {accessed ? (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Acessada</span>
                          </>
                        ) : entry.status === 'failed' ? (
                          <>
                            <AlertTriangle className="w-3 h-3" />
                            <span>Falhou</span>
                          </>
                        ) : (
                          <>
                            <Clock className="w-3 h-3" />
                            <span>Pendente</span>
                          </>
                        )}
                      </span>

                      <button
                        type="button"
                        data-testid={`work-session-start-item-${idx}`}
                        disabled={session.status === 'ended' || isNavigating}
                        onClick={() => void handleNavigate('jump', idx)}
                        className="h-7 px-2.5 rounded-md bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-neutral-950 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        <span>Iniciar daqui</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          </div>
        ) : (
          <div
            data-testid="work-session-viewport-area"
            className="flex-1 w-full flex items-center justify-center p-6"
          >
            {isNavigating ? (
              <div className="text-xs text-neutral-400">
                Abrindo {displayName} ({displayDomain})...
              </div>
            ) : session.status === 'ended' ? (
              <div className="text-xs text-neutral-400">Sessão encerrada.</div>
            ) : activeSessionItem ? (
              <div
                data-testid="work-session-companion-panel"
                className="w-full max-w-lg rounded-xl border border-white/[0.1] bg-[#14151a] p-5 space-y-4 text-xs"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <PWAIcon
                      icon={currentPwa?.icon || activeSessionItem.icon}
                      name={displayName}
                      url={displayUrl}
                      size="md"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-white truncate">{displayName}</div>
                      <div className="text-[11px] text-neutral-400 font-mono truncate">{displayUrl}</div>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold shrink-0 ${
                      displayAccessed
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : displayFailed
                        ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                        : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                    }`}
                  >
                    {displayAccessed ? 'Acessada' : displayFailed ? 'Falhou' : 'Pendente'}
                  </span>
                </div>

                {companionBlockedUrl && (
                  <div
                    data-testid="work-session-popup-blocked"
                    className="p-2.5 rounded-lg bg-amber-500/12 border border-amber-500/35 text-amber-200 text-[11px]"
                  >
                    O navegador bloqueou a abertura automática da janela externa. Clique abaixo para abrir e
                    preservar esta barra de controle ativa.
                  </div>
                )}

                <div className="text-[11px] text-neutral-400 leading-relaxed">
                  {companionWindowOpen
                    ? 'A PWA está aberta na janela auxiliar desta sessão. Esta barra permanece fixa para controlar o avanço, editar propriedades e confirmar o acesso.'
                    : 'Use os controles abaixo para abrir a janela auxiliar da PWA ou confirmar o resultado do acesso sem perder o HUD.'}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="work-session-companion-open-btn"
                    onClick={() => {
                      const target = normalizeLaunchUrl(displayUrl) || displayUrl;
                      if (target) openCompanionTargetWindow(target, session.id);
                    }}
                    className="h-8 px-3 rounded-md bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>{companionWindowOpen ? 'Focar / Reabrir PWA' : 'Abrir Janela da PWA'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="work-session-companion-confirm-btn"
                    onClick={() => void handleRecordEffectiveNavigation(true)}
                    className="h-8 px-3 rounded-md bg-emerald-400 hover:bg-emerald-300 text-neutral-950 font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Confirmar Acesso</span>
                  </button>

                  <button
                    type="button"
                    data-testid="work-session-companion-fail-btn"
                    onClick={() =>
                      void handleRecordEffectiveNavigation(false, undefined, 'Falha informada pelo usuário')
                    }
                    className="h-8 px-3 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Marcar Falha</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
};

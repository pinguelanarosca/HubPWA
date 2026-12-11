import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  List,
  Navigation,
  Play,
  PowerOff,
  SlidersHorizontal,
  User,
} from 'lucide-react';
import { ExtensionConfig, PWAFolder, PWAItem, WorkSession } from '../types/pwa';
import {
  ChromeProfileOption,
  formatAccessLogDash,
  formatChromeProfileDisplay,
  getCleanDomain,
  getTodayString,
  isAccessedToday,
} from '../utils/pwaLogic';
import { normalizeLaunchUrl } from '../utils/launchConfig';
import { createDefaultExtensionConfig } from '../utils/extensionConfigLogic';
import { getTemperatureDisplay, getWorkSessionProgress } from '../utils/workSessionLogic';
import { PWAIcon } from './PWAIcon';
import { StarRating } from './StarRating';
import { FloatingWorkMenu } from './FloatingWorkMenu';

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
  const [openHeaderMenu, setOpenHeaderMenu] = useState<'nav' | 'options' | null>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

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
    if (!openHeaderMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenHeaderMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenHeaderMenu(null);
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openHeaderMenu]);

  const loadSessionAndConfig = useCallback(async () => {
    try {
      const [wsRes, cfgRes] = await Promise.all([
        fetch(`/api/work-sessions/${encodeURIComponent(sessionId)}`, { cache: 'no-store' }),
        fetch('/api/extension/config', { cache: 'no-store' }),
      ]);
      if (wsRes.ok) {
        const wsData = await wsRes.json();
        if (wsData?.session) {
          setSession(wsData.session);
          setError(null);
        }
      } else {
        setError('Sessão de trabalho não encontrada.');
      }
      if (cfgRes.ok) {
        const cfgData = await cfgRes.json();
        if (cfgData?.config) setExtConfig(cfgData.config);
      }
    } catch {
      setError('Falha ao conectar com o servidor do HubPWA.');
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadSessionAndConfig();
  }, [loadSessionAndConfig]);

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

  // Listen to SSE live sync updates from extension, Hub, or another window
  useEffect(() => {
    const es = new EventSource('/api/events');
    const handleWorkSessionEvent = () => {
      void loadSessionAndConfig();
    };
    const handleHubDataEvent = () => {
      void onRefreshState();
      void loadSessionAndConfig();
    };
    const sessionEvents = ['work_session_updated', 'extension_config_updated'];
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
    sessionEvents.forEach((ev) => es.addEventListener(ev, handleWorkSessionEvent));
    hubEvents.forEach((ev) => es.addEventListener(ev, handleHubDataEvent));
    return () => {
      sessionEvents.forEach((ev) => es.removeEventListener(ev, handleWorkSessionEvent));
      hubEvents.forEach((ev) => es.removeEventListener(ev, handleHubDataEvent));
      es.close();
    };
  }, [loadSessionAndConfig, onRefreshState]);

  const itemsMap = useMemo(() => {
    const map = new Map<string, PWAItem>();
    items.forEach((it) => map.set(it.id, it));
    return map;
  }, [items]);

  const activeSessionItem = useMemo(() => {
    if (!session || session.currentIndex < 0 || session.currentIndex >= session.items.length) {
      return null;
    }
    return session.items[session.currentIndex];
  }, [session]);

  const currentPwa: PWAItem | null = useMemo(() => {
    const target = activeSessionItem || (session?.items?.[0] ?? null);
    if (!target) return null;
    const fromHub = itemsMap.get(target.pwaId);
    if (fromHub) return fromHub;
    return {
      id: target.pwaId,
      name: target.name,
      url: target.url,
      icon: target.icon,
      category: 'Geral',
      notes: '',
      lastAccessedDate: null,
      accessCount: 0,
      profileDirectory: target.profileDirectory,
      createdAt: session?.createdAt || new Date().toISOString(),
    };
  }, [activeSessionItem, session, itemsMap]);

  const handleNavigate = useCallback(
    async (action: 'start' | 'next' | 'prev' | 'jump' | 'list', index?: number) => {
      if (!session || session.status === 'ended') return;
      setOpenHeaderMenu(null);

      const res = await fetch(`/api/work-sessions/${encodeURIComponent(session.id)}/navigate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, index }),
      });
      if (!res.ok) return;

      const data = await res.json();
      const nextSession: WorkSession | undefined = data?.session;
      const targetItem = data?.targetItem as WorkSession['items'][number] | null | undefined;
      if (nextSession) {
        setSession(nextSession);
      }

      if (action === 'list' || !nextSession || !targetItem?.url) {
        return;
      }

      const rawUrl = itemsMap.get(targetItem.pwaId)?.url || targetItem.url;
      const targetUrl = normalizeLaunchUrl(rawUrl) || rawUrl;
      if (!targetUrl) return;

      // Fast-path: let the MV3 extension navigate this exact tab while preserving in-page menu & webNavigation tracking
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
        80
      );

      if (extRes && extRes.ok && extRes.handled) {
        return;
      }

      // Self-sufficient fallback: record access with keepalive and navigate the current tab immediately
      void fetch(`/api/work-sessions/${encodeURIComponent(nextSession.id)}/record-navigation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          pwaId: targetItem.pwaId,
          index: nextSession.currentIndex,
          ok: true,
          finalUrl: targetUrl,
        }),
      }).catch(() => {});

      window.location.assign(targetUrl);
    },
    [session, itemsMap, sendToExtension]
  );

  const handleRecordEffectiveNavigation = useCallback(
    async (ok: boolean, finalUrl?: string, errorMessage?: string) => {
      if (!session || !activeSessionItem) return;
      setOpenHeaderMenu(null);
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
        setNavNotice(
          ok
            ? `Acesso registrado para ${activeSessionItem.name}.`
            : `Falha registrada para ${activeSessionItem.name} (acesso não contabilizado).`
        );
        setTimeout(() => setNavNotice(null), 2600);
      }
    },
    [session, activeSessionItem, onRefreshState]
  );

  const handleEndSession = useCallback(async () => {
    if (!session) return;
    setOpenHeaderMenu(null);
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
      setNavNotice('Sessão encerrada. Página atual mantida aberta.');
    }
  }, [session, onRefreshState]);

  const handlePatchPwa = useCallback(
    async (pwaId: string, patch: Record<string, unknown>) => {
      const res = await fetch(`/api/pwas/${encodeURIComponent(pwaId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        await Promise.all([loadSessionAndConfig(), onRefreshState()]);
      }
    },
    [loadSessionAndConfig, onRefreshState]
  );

  const handleCreateFolder = useCallback(
    async (name: string): Promise<PWAFolder | null> => {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (res.ok) {
        const data = await res.json();
        await onRefreshState();
        return data?.folder || null;
      }
      return null;
    },
    [onRefreshState]
  );

  const handleDeleteFolder = useCallback(
    async (folderId: string) => {
      const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        await onRefreshState();
      }
    },
    [onRefreshState]
  );

  const handleUpdateExtensionConfig = useCallback(async (next: ExtensionConfig) => {
    setExtConfig(next);
    await fetch('/api/extension/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: next }),
    });
  }, []);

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
      <div className="min-h-screen bg-[#0d0e12] text-neutral-200 flex items-center justify-center text-sm">
        Carregando Página de Trabalho...
      </div>
    );
  }

  if (error || !session) {
    return (
      <div className="min-h-screen bg-[#0d0e12] text-neutral-200 flex flex-col items-center justify-center p-6 text-center gap-3">
        <AlertTriangle className="w-8 h-8 text-amber-400" />
        <h1 className="text-base font-bold text-white">{error || 'Sessão indisponível'}</h1>
        <a
          href="/"
          className="px-3.5 py-1.5 rounded-md bg-emerald-400 text-neutral-950 font-semibold text-xs"
        >
          Voltar ao HubPWA
        </a>
      </div>
    );
  }

  const todayStr = getTodayString();
  const progress = getWorkSessionProgress(session);
  const profileDisp = formatChromeProfileDisplay({ profileDirectory: session.profileDirectory });

  return (
    <div data-testid="work-session-page" className="min-h-screen bg-[#0d0e12] text-neutral-100 flex flex-col">
      {/* Minimal Header matching HubPWA TopBar expandable menus */}
      <header className="sticky top-0 z-30 bg-[#0d0e12]/95 backdrop-blur-md border-b border-white/[0.08] px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <a
            href="/"
            onClick={(e) => {
              if (onBackToHub) {
                e.preventDefault();
                onBackToHub();
              }
            }}
            className="inline-flex items-center gap-1.5 text-xs text-neutral-400 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Hub</span>
          </a>
          <span className="h-4 w-px bg-white/10" aria-hidden="true" />
          <h1 className="text-sm font-bold text-white whitespace-nowrap">Página de Trabalho</h1>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 text-[11px] font-semibold whitespace-nowrap">
            <User className="w-3 h-3" />
            <span>{profileDisp?.badgeText || session.profileDirectory}</span>
          </span>
          <span
            data-testid="work-session-counter"
            className="font-mono text-xs font-bold text-emerald-300 tabular-nums whitespace-nowrap"
          >
            {progress.counterLabel}
          </span>
          {session.status === 'ended' && (
            <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300 text-[11px] font-semibold">
              Encerrada
            </span>
          )}
        </div>

        {/* Expandable Menus: Navegação ▾ + Opções ▾ (matching Ações do Dia / Em Massa) */}
        <div ref={menuContainerRef} className="flex items-center gap-1.5 relative">
          {/* Menu Navegação */}
          <div className="relative">
            <button
              type="button"
              data-testid="work-session-nav-menu-btn"
              aria-expanded={openHeaderMenu === 'nav'}
              onClick={() => setOpenHeaderMenu((prev) => (prev === 'nav' ? null : 'nav'))}
              className={`h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                openHeaderMenu === 'nav'
                  ? 'bg-[#1f222d] border-emerald-500/60 text-white'
                  : 'bg-[#14161c] hover:bg-[#1a1c24] border-white/[0.08] text-neutral-200'
              }`}
            >
              <Navigation className="w-3.5 h-3.5 text-emerald-400" />
              <span>Navegação</span>
              <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openHeaderMenu === 'nav' ? 'rotate-180' : ''}`} />
            </button>

            {openHeaderMenu === 'nav' && (
              <div
                data-testid="work-session-nav-dropdown"
                className="absolute right-0 mt-1.5 w-60 rounded-lg bg-[#121318] border border-white/[0.1] shadow-2xl shadow-black/80 py-1 text-xs z-50"
              >
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  Controle da Fila ({progress.counterLabel})
                </div>

                {session.viewMode === 'list' ? (
                  <button
                    type="button"
                    data-testid="work-session-play-btn"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleNavigate('start')}
                    className="w-full px-3 py-2 text-left flex items-center gap-2 text-emerald-300 hover:bg-white/[0.06] disabled:opacity-40 font-semibold cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>{session.currentIndex >= 0 ? 'Retomar Navegação' : 'Play (Iniciar Fila)'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="work-session-back-list-btn"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleNavigate('list')}
                    className="w-full px-3 py-2 text-left flex items-center gap-2 text-sky-300 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
                  >
                    <List className="w-3.5 h-3.5" />
                    <span>Retornar à listagem</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="work-session-prev-btn"
                  disabled={session.status === 'ended'}
                  onClick={() => void handleNavigate('prev')}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-neutral-200 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <ChevronLeft className="w-3.5 h-3.5 text-neutral-400" />
                    <span>Anterior</span>
                  </span>
                  <span className="text-[10px] font-mono text-neutral-500">Alt+Shift+←</span>
                </button>

                <button
                  type="button"
                  data-testid="work-session-next-btn"
                  disabled={session.status === 'ended'}
                  onClick={() => void handleNavigate('next')}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-neutral-200 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <ChevronRight className="w-3.5 h-3.5 text-neutral-400" />
                    <span>Próximo</span>
                  </span>
                  <span className="text-[10px] font-mono text-neutral-500">Alt+Shift+→</span>
                </button>

                <div className="my-1 border-t border-white/[0.06]" />

                <button
                  type="button"
                  data-testid="work-session-end-btn"
                  disabled={session.status === 'ended'}
                  onClick={() => void handleEndSession()}
                  className="w-full px-3 py-2 text-left flex items-center gap-2 text-rose-300 hover:bg-rose-500/15 disabled:opacity-40 font-semibold cursor-pointer"
                >
                  <PowerOff className="w-3.5 h-3.5" />
                  <span>{session.status === 'ended' ? 'Sessão Encerrada' : 'Encerrar Sessão'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Menu Opções */}
          <div className="relative">
            <button
              type="button"
              data-testid="work-session-options-menu-btn"
              aria-expanded={openHeaderMenu === 'options'}
              onClick={() => setOpenHeaderMenu((prev) => (prev === 'options' ? null : 'options'))}
              className={`h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                openHeaderMenu === 'options'
                  ? 'bg-[#1f222d] border-emerald-500/60 text-white'
                  : 'bg-[#14161c] hover:bg-[#1a1c24] border-white/[0.08] text-neutral-200'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
              <span>Opções</span>
              <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openHeaderMenu === 'options' ? 'rotate-180' : ''}`} />
            </button>

            {openHeaderMenu === 'options' && (
              <div
                data-testid="work-session-options-dropdown"
                className="absolute right-0 mt-1.5 w-64 rounded-lg bg-[#121318] border border-white/[0.1] shadow-2xl shadow-black/80 py-1 text-xs z-50"
              >
                {activeSessionItem && session.viewMode !== 'list' && (
                  <>
                    <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                      PWA Atual
                    </div>
                    <button
                      type="button"
                      data-testid="work-session-open-same-tab-btn"
                      onClick={() => {
                        void handleNavigate('jump', session.currentIndex);
                      }}
                      className="w-full px-3 py-2 text-left flex items-center gap-2 text-emerald-300 hover:bg-white/[0.06] font-medium cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir URL nesta aba</span>
                    </button>

                    <button
                      type="button"
                      data-testid="work-session-confirm-access-btn"
                      onClick={() => void handleRecordEffectiveNavigation(true)}
                      className="w-full px-3 py-2 text-left flex items-center gap-2 text-neutral-200 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Confirmar Acesso Efetivo</span>
                    </button>

                    <button
                      type="button"
                      data-testid="work-session-mark-failed-btn"
                      onClick={() => void handleRecordEffectiveNavigation(false, undefined, 'Falha manual')}
                      className="w-full px-3 py-2 text-left flex items-center gap-2 text-amber-300 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Marcar Falha (não contabilizar)</span>
                    </button>

                    <div className="my-1 border-t border-white/[0.06]" />
                  </>
                )}

                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  Extensão Auxiliar
                </div>

                <button
                  type="button"
                  data-testid="work-session-ext-controls-btn"
                  onClick={() => {
                    setOpenHeaderMenu(null);
                    onOpenExtensionControls();
                  }}
                  className="w-full px-3 py-2 text-left flex items-center gap-2 text-neutral-200 hover:bg-white/[0.06] cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Orientação & Antipopup</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {navNotice && (
        <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/35 text-emerald-200 text-xs">
          {navNotice}
        </div>
      )}

      {/* Main Content: Selected PWAs List OR Clean Active PWA View */}
      <main className="flex-1 w-full max-w-5xl mx-auto p-4 space-y-4">
        {session.viewMode === 'list' ? (
          <section data-testid="work-session-list" className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#14151a] overflow-hidden">
            {session.items.map((entry, idx) => {
              const live = itemsMap.get(entry.pwaId);
              const isCursor = session.currentIndex === idx;
              const accessed =
                entry.status === 'accessed' ||
                Boolean(live && isAccessedToday(live.lastAccessedDate, todayStr));
              const tempBadge = getTemperatureDisplay(live?.temperature);
              const effectiveLastAccessed =
                live?.lastAccessedDate !== undefined
                  ? live.lastAccessedDate
                  : entry.status === 'accessed'
                  ? entry.lastVisitedAt || null
                  : null;
              const lastAccess = formatAccessLogDash(effectiveLastAccessed);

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
                    <PWAIcon icon={live?.icon || entry.icon} name={live?.name || entry.name} url={live?.url || entry.url} size="md" />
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
                    {live && (
                      <StarRating rating={Number(live.rating || 0)} size="sm" readonly />
                    )}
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
                      disabled={session.status === 'ended'}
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
        ) : (
          <section data-testid="work-session-active-view">
            {activeSessionItem && (
              <div className="p-4 rounded-xl bg-[#14151a] border border-white/[0.08] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <PWAIcon
                      icon={currentPwa?.icon || activeSessionItem.icon}
                      name={currentPwa?.name || activeSessionItem.name}
                      url={currentPwa?.url || activeSessionItem.url}
                      size="lg"
                    />
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-white truncate">
                        {currentPwa?.name || activeSessionItem.name}
                      </h2>
                      <p className="text-xs text-neutral-400 font-mono truncate">
                        {currentPwa?.url || activeSessionItem.url}
                      </p>
                      <p className="text-[11px] text-neutral-500 mt-0.5">
                        Último: {formatAccessLogDash(currentPwa?.lastAccessedDate ?? activeSessionItem.lastVisitedAt)}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold ${
                      activeSessionItem.status === 'accessed' ||
                      Boolean(currentPwa && isAccessedToday(currentPwa.lastAccessedDate, todayStr))
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {activeSessionItem.status === 'accessed' ||
                    Boolean(currentPwa && isAccessedToday(currentPwa.lastAccessedDate, todayStr))
                      ? 'Acessada hoje'
                      : 'Pendente'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.06]">
                  <button
                    type="button"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleNavigate('prev')}
                    className="h-8 px-3 rounded-md bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-neutral-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Anterior</span>
                  </button>

                  <button
                    type="button"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleNavigate('jump', session.currentIndex)}
                    className="h-8 px-3.5 rounded-md bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-neutral-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Abrir URL nesta aba</span>
                  </button>

                  <button
                    type="button"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleNavigate('next')}
                    className="h-8 px-3 rounded-md bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-neutral-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Próximo</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleNavigate('list')}
                    className="h-8 px-3 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 disabled:opacity-40 text-sky-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ml-auto"
                  >
                    <List className="w-3.5 h-3.5" />
                    <span>Retornar à listagem</span>
                  </button>

                  <button
                    type="button"
                    disabled={session.status === 'ended'}
                    onClick={() => void handleEndSession()}
                    className="h-8 px-3 rounded-md bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 disabled:opacity-40 text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <PowerOff className="w-3.5 h-3.5" />
                    <span>Encerrar</span>
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Persistent Draggable Floating Menu (all options inside expandable menus) */}
      <FloatingWorkMenu
        session={session}
        currentPwa={currentPwa}
        folders={folders}
        existingGroups={existingGroups}
        availableProfiles={availableProfiles}
        extensionConfig={extConfig}
        onNavigate={(action) => void handleNavigate(action)}
        onEndSession={() => void handleEndSession()}
        onPatchPwa={handlePatchPwa}
        onCreateFolder={handleCreateFolder}
        onDeleteFolder={handleDeleteFolder}
        onUpdateExtensionConfig={handleUpdateExtensionConfig}
        onOpenExtensionControls={onOpenExtensionControls}
      />
    </div>
  );
};

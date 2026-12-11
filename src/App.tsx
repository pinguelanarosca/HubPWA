import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  PWAItem,
  PWAFolder,
  ViewDensity,
  StatusFilter,
  PWAStats,
  WorkSession,
  AccessTimeWindowFilter,
} from './types/pwa';
import { TopBar, TopBarActivityStatus } from './components/TopBar';
import { ControlToolbar } from './components/ControlToolbar';
import { BatchActionsBar } from './components/BatchActionsBar';
import { CardsView } from './components/CardsView';
import { MiniCardsView } from './components/MiniCardsView';
import { DenseGridView } from './components/DenseGridView';
import { CompactTableView } from './components/CompactTableView';
import { FolderView } from './components/FolderView';
import { WorkSessionPage } from './components/WorkSessionPage';
import { FloatingWorkMenu } from './components/FloatingWorkMenu';
import { ExtensionControlsModal } from './components/ExtensionControlsModal';
import { AddEditPWAModal } from './components/AddEditPWAModal';
import { BackupModal } from './components/BackupModal';
import { GitHubUpdateModal } from './components/GitHubUpdateModal';
import { AutostartModal } from './components/AutostartModal';
import { FolderManagerModal } from './components/FolderManagerModal';
import { GroupManagerModal } from './components/GroupManagerModal';
import { BatchEditModal } from './components/BatchEditModal';
import { ClonePWAProfileModal } from './components/ClonePWAProfileModal';
import { AccessHistoryModal } from './components/AccessHistoryModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { createDefaultExtensionConfig } from './utils/extensionConfigLogic';
import { filterAndSortPWAs, buildChromeProfileFilterOptions, getTodayString } from './utils/pwaLogic';
import { matchesAccessTimeWindow } from './utils/historyLogic';
import { Play, ArrowRight, PowerOff, ExternalLink } from 'lucide-react';

export default function App() {
  const [pwas, setPwas] = useState<PWAItem[]>([]);
  const [folders, setFolders] = useState<PWAFolder[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [groupColors, setGroupColors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(true);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedProfile, setSelectedProfile] = useState<string>('all');
  const [selectedGroup, setSelectedGroup] = useState<string>('all');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [viewDensity, setViewDensity] = useState<ViewDensity>('cards');
  const [chromeProfiles, setChromeProfiles] = useState<Array<{ name: string; directory: string }>>([]);

  // Time Window filter
  const [timeWindow, setTimeWindow] = useState<AccessTimeWindowFilter>({
    enabled: false,
    startTime: '00:00',
    endTime: '23:59',
    dayScope: 'today',
  });

  // Selection for bulk actions & sequential nav
  const [selectedPwaIds, setSelectedPwaIds] = useState<Set<string>>(new Set());
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);

  // Work Session & Sequential Navigation
  const [activeSession, setActiveSession] = useState<WorkSession | null>(null);
  const [showWorkPage, setShowWorkPage] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search);
      return Boolean(p.get('workSession'));
    }
    return false;
  });
  const [urlSessionId, setUrlSessionId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('workSession');
    }
    return null;
  });

  // Modals
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingPwa, setEditingPwa] = useState<PWAItem | null>(null);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isAutostartModalOpen, setIsAutostartModalOpen] = useState(false);
  const [isExtensionModalOpen, setIsExtensionModalOpen] = useState(false);
  const [isFolderManagerOpen, setIsFolderManagerOpen] = useState(false);
  const [isGroupManagerOpen, setIsGroupManagerOpen] = useState(false);
  const [isBatchEditOpen, setIsBatchEditOpen] = useState(false);
  const [cloningPwa, setCloningPwa] = useState<PWAItem | null>(null);
  const [historyPwa, setHistoryPwa] = useState<PWAItem | null>(null);

  // Activity Status indicator for TopBar
  const [activityStatus, setActivityStatus] = useState<TopBarActivityStatus>({
    isExecuting: false,
    isUpdatingIcons: false,
    isRunningScript: false,
  });

  const todayStr = useMemo(() => getTodayString(), []);

  // Fetch initial data
  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/pwas');
      if (res.ok) {
        const data = await res.json();
        setPwas(data.pwas || []);
        setFolders(data.folders || []);
        setGroups(data.groups || []);
        setChromeProfiles(data.chromeProfiles || []);
      }
    } catch (err) {
      console.error('Failed to load PWAs:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    // Poll active session
    const interval = setInterval(async () => {
      try {
        const sRes = await fetch('/api/work-session');
        if (sRes.ok) {
          const sData = await sRes.json();
          setActiveSession(sData.session || null);
        }
      } catch (e) {
        // ignore
      }
    }, 2500);
    return () => clearInterval(interval);
  }, [loadData]);

  // Computed stats
  const stats: PWAStats = useMemo(() => {
    const total = pwas.length;
    let accessedTodayCount = 0;
    pwas.forEach((p) => {
      const accessedToday =
        (p.lastAccessedDate && p.lastAccessedDate.startsWith(todayStr)) ||
        (p.accessLogs && p.accessLogs.some((l) => l.startsWith(todayStr))) ||
        (p.accessHistory && p.accessHistory.some((h) => h.timestamp.startsWith(todayStr)));
      if (accessedToday) accessedTodayCount++;
    });
    const pendingTodayCount = total - accessedTodayCount;
    const completionPercentage = total > 0 ? Math.round((accessedTodayCount / total) * 100) : 0;
    return {
      total,
      accessedTodayCount,
      pendingTodayCount: Math.max(0, pendingTodayCount),
      completionPercentage,
    };
  }, [pwas, todayStr]);

  // Filtered PWAs using domain filter logic
  const filteredPwas = useMemo(() => {
    return filterAndSortPWAs(pwas, {
      search: searchQuery,
      group: selectedGroup,
      folderFilter: selectedFolderId || 'all',
      statusFilter,
      profileFilter: selectedProfile,
      timeWindow: timeWindow.enabled ? timeWindow : null,
      sortBy: 'pinned',
      todayStr,
    });
  }, [pwas, searchQuery, selectedGroup, selectedFolderId, statusFilter, selectedProfile, timeWindow, todayStr]);

  // Match count for time window
  const timeWindowMatchCount = useMemo(() => {
    if (!timeWindow.enabled) return 0;
    return pwas.filter((p) => matchesAccessTimeWindow(p, timeWindow, todayStr)).length;
  }, [pwas, timeWindow, todayStr]);

  // Chrome profile filter summary options
  const profileSummary = useMemo(() => {
    return buildChromeProfileFilterOptions(pwas, chromeProfiles);
  }, [pwas, chromeProfiles]);

  // Selection handlers
  const handleToggleSelectPwa = useCallback((id: string, shiftKey: boolean = false) => {
    setSelectedPwaIds((prev) => {
      const newSet = new Set(prev);
      if (shiftKey && lastSelectedId) {
        const idsList = filteredPwas.map((p) => p.id);
        const startIdx = idsList.indexOf(lastSelectedId);
        const endIdx = idsList.indexOf(id);
        if (startIdx !== -1 && endIdx !== -1) {
          const [low, high] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          for (let i = low; i <= high; i++) {
            newSet.add(idsList[i]);
          }
        } else {
          if (newSet.has(id)) newSet.delete(id);
          else newSet.add(id);
        }
      } else {
        if (newSet.has(id)) newSet.delete(id);
        else newSet.add(id);
      }
      return newSet;
    });
    setLastSelectedId(id);
  }, [filteredPwas, lastSelectedId]);

  const handleSelectAll = useCallback(() => {
    if (selectedPwaIds.size === filteredPwas.length) {
      setSelectedPwaIds(new Set());
    } else {
      setSelectedPwaIds(new Set(filteredPwas.map((p) => p.id)));
    }
  }, [filteredPwas, selectedPwaIds.size]);

  // Bulk action handlers
  const handleBulkDelete = useCallback(async () => {
    if (selectedPwaIds.size === 0) return;
    if (!confirm(`Deseja realmente remover as ${selectedPwaIds.size} PWAs selecionadas?`)) return;
    try {
      const res = await fetch('/api/pwas/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedPwaIds) }),
      });
      if (res.ok) {
        setSelectedPwaIds(new Set());
        loadData();
      }
    } catch (e) {
      console.error(e);
    }
  }, [selectedPwaIds, loadData]);

  const handleBulkProfileChange = useCallback(async (profileDirectory: string | null) => {
    if (selectedPwaIds.size === 0) return;
    try {
      const res = await fetch('/api/pwas/bulk-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedPwaIds), profileDirectory }),
      });
      if (res.ok) {
        loadData();
      }
    } catch (e) {
      console.error(e);
    }
  }, [selectedPwaIds, loadData]);

  const handleStartWorkSession = useCallback(async (selectedOnly: boolean = true) => {
    const targetIds = selectedOnly && selectedPwaIds.size > 0 ? Array.from(selectedPwaIds) : filteredPwas.map((p) => p.id);
    if (targetIds.length === 0) {
      alert('Nenhuma PWA selecionada ou disponível para iniciar a sessão de trabalho.');
      return;
    }
    try {
      setActivityStatus((s) => ({ ...s, isExecuting: true, executingLabel: 'Iniciando sessão de trabalho...' }));
      const res = await fetch('/api/work-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pwaIds: targetIds }),
      });
      const data = await res.json();
      if (res.ok && data.session) {
        setActiveSession(data.session);
        setUrlSessionId(data.session.id);
        setShowWorkPage(true);
      } else {
        alert(data.error || 'Falha ao iniciar a sessão de trabalho.');
      }
    } catch (e) {
      console.error(e);
    } finally {
      setActivityStatus((s) => ({ ...s, isExecuting: false, executingLabel: null }));
    }
  }, [selectedPwaIds, filteredPwas]);

  const handleMarkAllToday = useCallback(async () => {
    try {
      await fetch('/api/pwas/mark-all-today', { method: 'POST' });
      loadData();
    } catch (e) {
      console.error(e);
    }
  }, [loadData]);

  const handleResetToday = useCallback(async () => {
    try {
      await fetch('/api/pwas/reset-today', { method: 'POST' });
      loadData();
    } catch (e) {
      console.error(e);
    }
  }, [loadData]);

  const todayDisplay = useMemo(() => new Date().toLocaleDateString('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
  }), []);

  // If in dedicated Work Session view mode
  if (showWorkPage && (urlSessionId || (activeSession && activeSession.status === 'active'))) {
    const targetSessionId = urlSessionId || activeSession?.id || '';
    return (
      <ErrorBoundary>
        <WorkSessionPage
          sessionId={targetSessionId}
          items={pwas}
          folders={folders}
          existingGroups={groups}
          availableProfiles={chromeProfiles}
          onRefreshState={loadData}
          onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
          onBackToHub={() => setShowWorkPage(false)}
        />
        {isExtensionModalOpen && (
          <ExtensionControlsModal
            isOpen={isExtensionModalOpen}
            onClose={() => setIsExtensionModalOpen(false)}
          />
        )}
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#090a0f] text-slate-100 flex flex-col font-sans select-none">
        {/* TopBar: linha 1 */}
        <TopBar
          stats={stats}
          todayDisplay={todayDisplay}
          onSelectDesktopFiles={async (files) => {
            const formData = new FormData();
            for (let i = 0; i < files.length; i++) {
              formData.append('desktopFiles', files[i]);
            }
            try {
              setActivityStatus((s) => ({ ...s, isExecuting: true, executingLabel: 'Importando PWAs...' }));
              const res = await fetch('/api/desktop/upload', {
                method: 'POST',
                body: formData,
              });
              if (res.ok) loadData();
            } catch (e) {
              console.error(e);
            } finally {
              setActivityStatus((s) => ({ ...s, isExecuting: false, executingLabel: null }));
            }
          }}
          onOpenManualAddModal={() => setIsAddModalOpen(true)}
          onOpenBackupModal={() => setIsBackupModalOpen(true)}
          onOpenUpdateModal={() => setIsUpdateModalOpen(true)}
          onOpenAutostartModal={() => setIsAutostartModalOpen(true)}
          onMarkAllToday={handleMarkAllToday}
          onResetToday={handleResetToday}
          onRefreshAllIcons={async () => {
            try {
              setActivityStatus((s) => ({ ...s, isUpdatingIcons: true, iconsLabel: 'Atualizando ícones...' }));
              await fetch('/api/pwas/refresh-icons', { method: 'POST' });
              loadData();
            } catch (e) {
              console.error(e);
            } finally {
              setActivityStatus((s) => ({ ...s, isUpdatingIcons: false, iconsLabel: null }));
            }
          }}
          onRescanLocalPWAs={async () => {
            try {
              setActivityStatus((s) => ({ ...s, isRunningScript: true, scriptLabel: 'Buscando apps do Chrome...' }));
              await fetch('/api/desktop/rescan', { method: 'POST' });
              loadData();
            } catch (e) {
              console.error(e);
            } finally {
              setActivityStatus((s) => ({ ...s, isRunningScript: false, scriptLabel: null }));
            }
          }}
          onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
          activityStatus={activityStatus}
        />

        {/* ControlToolbar: linha 2 (filtros, perfil, janela, modos, seleção, em massa) + linha 3 (pastas) + linha 4 (grupos) */}
        <ControlToolbar
          search={searchQuery}
          onSearchChange={setSearchQuery}
          selectedGroup={selectedGroup}
          onGroupChange={setSelectedGroup}
          groups={groups}
          groupColors={groupColors}
          onOpenGroupManager={() => setIsGroupManagerOpen(true)}
          folders={folders}
          selectedFolder={selectedFolderId || undefined}
          onFolderChange={(folderId) => setSelectedFolderId(folderId || null)}
          onOpenFolderManager={() => setIsFolderManagerOpen(true)}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          profileFilter={selectedProfile}
          onProfileFilterChange={setSelectedProfile}
          profileSummary={profileSummary}
          availableProfiles={chromeProfiles}
          timeWindow={timeWindow}
          onTimeWindowChange={setTimeWindow}
          timeWindowMatchCount={timeWindowMatchCount}
          density={viewDensity}
          onDensityChange={setViewDensity}
          totalCount={stats.total}
          pendingCount={stats.pendingTodayCount}
          accessedCount={stats.accessedTodayCount}
          selectedCount={selectedPwaIds.size}
          selectableCount={filteredPwas.length}
          allSelected={selectedPwaIds.size === filteredPwas.length && filteredPwas.length > 0}
          onToggleSelectAll={handleSelectAll}
          onDeselectAll={() => setSelectedPwaIds(new Set())}
          onBulkSetRating={async (rating) => {
            await fetch('/api/pwas/batch-rating', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids: Array.from(selectedPwaIds), rating }),
            });
            loadData();
          }}
          onBulkSetStatus={async (mode) => {
            await fetch('/api/pwas/batch-status', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids: Array.from(selectedPwaIds), mode }),
            });
            loadData();
          }}
          onBulkSetProfile={handleBulkProfileChange}
          onBulkOpenEdit={() => setIsBatchEditOpen(true)}
          onBulkDelete={handleBulkDelete}
          onStartWorkSession={() => handleStartWorkSession(true)}
        />

        {/* Active Work Session notification banner when session exists in background */}
        {activeSession && activeSession.status === 'active' && (
          <div
            data-testid="active-session-banner"
            className="mx-4 mt-2 px-3 py-2 rounded-lg bg-emerald-950/40 border border-emerald-500/30 flex items-center justify-between text-xs text-neutral-200"
          >
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-semibold text-emerald-300">Sessão de Trabalho Ativa:</span>
              <span className="text-neutral-300">
                Perfil <strong className="text-white">{activeSession.profileDirectory}</strong> •{' '}
                {activeSession.items.filter((i) => i.status === 'accessed').length} de {activeSession.items.length} acessadas
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowWorkPage(true)}
                className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-bold transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                <span>Abrir Página de Trabalho</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/end`, { method: 'POST' });
                  setActiveSession(null);
                  loadData();
                }}
                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                <PowerOff className="w-3 h-3" />
                <span>Encerrar</span>
              </button>
            </div>
          </div>
        )}

        {/* Main Content Area */}
        <main className="flex-1 p-4 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center h-64 text-slate-400">
              Carregando PWAs e perfis do Chrome...
            </div>
          ) : filteredPwas.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate-500 border border-dashed border-slate-800 rounded-xl p-8 text-center">
              <p className="text-lg font-medium text-slate-300 mb-1">Nenhuma PWA encontrada</p>
              <p className="text-sm max-w-md">
                Tente ajustar os filtros ou adicione novos aplicativos usando o botão "Nova PWA" no topo.
              </p>
            </div>
          ) : viewDensity === 'cards' ? (
            <CardsView
              items={filteredPwas}
              todayStr={todayStr}
              folders={folders}
              groupColors={groupColors}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods.shiftKey)}
              onLaunch={(item) => fetch(`/api/pwas/${item.id}/launch`, { method: 'POST' })}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ lastAccessedDate: isAcc ? null : new Date().toISOString() }),
                });
                loadData();
              }}
              onUpdateNote={async (item, newNote) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ notes: newNote }),
                });
                loadData();
              }}
              onTogglePin={async (item) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ pinned: !item.pinned }),
                });
                loadData();
              }}
              onSetRating={async (item, rating) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ rating }),
                });
                loadData();
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={async (id) => {
                if (confirm('Deseja excluir esta PWA?')) {
                  await fetch(`/api/pwas/${id}`, { method: 'DELETE' });
                  loadData();
                }
              }}
              onViewHistory={(item) => setHistoryPwa(item)}
            />
          ) : viewDensity === 'mini-cards' ? (
            <MiniCardsView
              items={filteredPwas}
              todayStr={todayStr}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods.shiftKey)}
              onLaunch={(item) => fetch(`/api/pwas/${item.id}/launch`, { method: 'POST' })}
            />
          ) : viewDensity === 'dense-grid' ? (
            <DenseGridView
              items={filteredPwas}
              todayStr={todayStr}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods.shiftKey)}
              onLaunch={(item) => fetch(`/api/pwas/${item.id}/launch`, { method: 'POST' })}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ lastAccessedDate: isAcc ? null : new Date().toISOString() }),
                });
                loadData();
              }}
              onUpdateNote={async (item, newNote) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ notes: newNote }),
                });
                loadData();
              }}
              onTogglePin={async (item) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ pinned: !item.pinned }),
                });
                loadData();
              }}
              onSetRating={async (item, rating) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ rating }),
                });
                loadData();
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={async (id) => {
                if (confirm('Deseja excluir esta PWA?')) {
                  await fetch(`/api/pwas/${id}`, { method: 'DELETE' });
                  loadData();
                }
              }}
            />
          ) : viewDensity === 'compact-table' ? (
            <CompactTableView
              items={filteredPwas}
              todayStr={todayStr}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods.shiftKey)}
              onLaunch={(item) => fetch(`/api/pwas/${item.id}/launch`, { method: 'POST' })}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ lastAccessedDate: isAcc ? null : new Date().toISOString() }),
                });
                loadData();
              }}
              onUpdateNote={async (item, newNote) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ notes: newNote }),
                });
                loadData();
              }}
              onTogglePin={async (item) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ pinned: !item.pinned }),
                });
                loadData();
              }}
              onSetRating={async (item, rating) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ rating }),
                });
                loadData();
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={async (id) => {
                if (confirm('Deseja excluir esta PWA?')) {
                  await fetch(`/api/pwas/${id}`, { method: 'DELETE' });
                  loadData();
                }
              }}
            />
          ) : (
            <FolderView
              allItems={pwas}
              filteredItems={filteredPwas}
              folders={folders}
              currentFolderId={selectedFolderId}
              onNavigateFolder={(folderId) => setSelectedFolderId(folderId)}
              todayStr={todayStr}
              groupColors={groupColors}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods.shiftKey)}
              onToggleSelectAll={handleSelectAll}
              onLaunch={(item) => fetch(`/api/pwas/${item.id}/launch`, { method: 'POST' })}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ lastAccessedDate: isAcc ? null : new Date().toISOString() }),
                });
                loadData();
              }}
              onUpdateNote={async (item, newNote) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ notes: newNote }),
                });
                loadData();
              }}
              onTogglePin={async (item) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ pinned: !item.pinned }),
                });
                loadData();
              }}
              onSetRating={async (item, rating) => {
                await fetch(`/api/pwas/${item.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ rating }),
                });
                loadData();
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={async (id) => {
                if (confirm('Deseja excluir esta PWA?')) {
                  await fetch(`/api/pwas/${id}`, { method: 'DELETE' });
                  loadData();
                }
              }}
              onMoveToFolder={async (ids, folderId) => {
                await fetch('/api/pwas/batch-folder', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ ids, folderId }),
                });
                loadData();
              }}
              onCreateFolder={async (name, color, parentId) => {
                await fetch('/api/folders', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name, color, parentId }),
                });
                loadData();
              }}
              onDeleteFolder={async (folderId) => {
                await fetch(`/api/folders/${folderId}`, { method: 'DELETE' });
                loadData();
              }}
              onOpenFolderManager={() => setIsFolderManagerOpen(true)}
              onOpenQuickAssign={() => {}}
            />
          )}
        </main>

        {/* Floating Work Menu on main Hub if session is active */}
        {activeSession && activeSession.status === 'active' && (
          <FloatingWorkMenu
            session={activeSession}
            currentPwa={pwas.find((p) => p.id === activeSession.items[activeSession.currentIndex]?.pwaId) || null}
            folders={folders}
            existingGroups={groups}
            availableProfiles={chromeProfiles}
            extensionConfig={createDefaultExtensionConfig()}
            onNavigate={async (action) => {
              await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/navigate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action }),
              });
              loadData();
            }}
            onEndSession={async () => {
              await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/end`, { method: 'POST' });
              setActiveSession(null);
              loadData();
            }}
            onPatchPwa={async (pwaId, patch) => {
              await fetch(`/api/pwas/${pwaId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
              });
              loadData();
            }}
            onCreateFolder={async (name) => {
              const res = await fetch('/api/folders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name }),
              });
              const data = await res.json();
              loadData();
              return data.folder || null;
            }}
            onDeleteFolder={async (folderId) => {
              await fetch(`/api/folders/${folderId}`, { method: 'DELETE' });
              loadData();
            }}
            onUpdateExtensionConfig={async () => {}}
            onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
          />
        )}

        {/* Modals */}
        {isAddModalOpen && (
          <AddEditPWAModal
            isOpen={isAddModalOpen}
            onClose={() => setIsAddModalOpen(false)}
            onSave={async (pwaData) => {
              await fetch('/api/pwas', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(pwaData),
              });
              setIsAddModalOpen(false);
              loadData();
            }}
            editingItem={null}
            existingGroups={groups}
            folders={folders}
            availableProfiles={chromeProfiles}
          />
        )}

        {editingPwa && (
          <AddEditPWAModal
            isOpen={Boolean(editingPwa)}
            onClose={() => setEditingPwa(null)}
            onSave={async (pwaData) => {
              await fetch(`/api/pwas/${editingPwa.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(pwaData),
              });
              setEditingPwa(null);
              loadData();
            }}
            editingItem={editingPwa}
            existingGroups={groups}
            folders={folders}
            availableProfiles={chromeProfiles}
          />
        )}

        {isBackupModalOpen && (
          <BackupModal
            isOpen={isBackupModalOpen}
            onClose={() => setIsBackupModalOpen(false)}
            items={pwas}
            onImport={async (newItems, mode) => {
              await fetch('/api/pwas/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ items: newItems, mode }),
              });
              loadData();
            }}
            onClearAll={async () => {
              if (confirm('Deseja limpar todos os dados?')) {
                await fetch('/api/pwas/clear', { method: 'POST' });
                loadData();
              }
            }}
          />
        )}

        {isUpdateModalOpen && (
          <GitHubUpdateModal
            isOpen={isUpdateModalOpen}
            onClose={() => setIsUpdateModalOpen(false)}
            onUpdateSuccess={loadData}
          />
        )}

        {isAutostartModalOpen && (
          <AutostartModal
            isOpen={isAutostartModalOpen}
            onClose={() => setIsAutostartModalOpen(false)}
          />
        )}

        {isExtensionModalOpen && (
          <ExtensionControlsModal
            isOpen={isExtensionModalOpen}
            onClose={() => setIsExtensionModalOpen(false)}
          />
        )}

        {isFolderManagerOpen && (
          <FolderManagerModal
            isOpen={isFolderManagerOpen}
            onClose={() => setIsFolderManagerOpen(false)}
            folders={folders}
            items={pwas}
            todayStr={todayStr}
            onCreateFolder={async (name, color, parentId) => {
              await fetch('/api/folders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, color, parentId }),
              });
              loadData();
            }}
            onRenameFolder={async (folderId, newName, newColor) => {
              await fetch(`/api/folders/${folderId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName, color: newColor }),
              });
              loadData();
            }}
            onDeleteFolder={async (folderId) => {
              await fetch(`/api/folders/${folderId}`, { method: 'DELETE' });
              loadData();
            }}
          />
        )}

        {isGroupManagerOpen && (
          <GroupManagerModal
            isOpen={isGroupManagerOpen}
            onClose={() => setIsGroupManagerOpen(false)}
            groups={groups}
            groupColors={groupColors}
            onRenameGroup={async (oldName, newName, colorKey) => {
              await fetch('/api/groups/rename', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ oldName, newName, colorKey }),
              });
              loadData();
            }}
            onUpdateGroupColor={async (groupName, colorKey) => {
              await fetch('/api/groups/color', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ groupName, colorKey }),
              });
              loadData();
            }}
            onAddGroup={async (name, colorKey) => {
              await fetch('/api/groups', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, colorKey }),
              });
              loadData();
            }}
            onDeleteGroup={async (groupName) => {
              await fetch(`/api/groups/${encodeURIComponent(groupName)}`, { method: 'DELETE' });
              loadData();
            }}
          />
        )}

        {isBatchEditOpen && (
          <BatchEditModal
            isOpen={isBatchEditOpen}
            onClose={() => setIsBatchEditOpen(false)}
            selectedCount={selectedPwaIds.size}
            existingGroups={groups}
            folders={folders}
            availableProfiles={chromeProfiles}
            onApply={async (changes) => {
              await fetch('/api/pwas/batch-update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: Array.from(selectedPwaIds), patch: changes }),
              });
              setIsBatchEditOpen(false);
              loadData();
            }}
          />
        )}

        {cloningPwa && (
          <ClonePWAProfileModal
            isOpen={Boolean(cloningPwa)}
            sourceItem={cloningPwa}
            allItems={pwas}
            discoveredProfiles={chromeProfiles}
            onClose={() => setCloningPwa(null)}
            onConfirmClone={async (source, options) => {
              await fetch('/api/pwas/clone', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sourceId: source.id, ...options }),
              });
              setCloningPwa(null);
              loadData();
            }}
          />
        )}

        {historyPwa && (
          <AccessHistoryModal
            isOpen={Boolean(historyPwa)}
            item={historyPwa}
            allItems={pwas}
            todayStr={todayStr}
            discoveredProfiles={chromeProfiles}
            onClose={() => setHistoryPwa(null)}
            onSyncProfileHistory={async (item, profileOverride) => {
              await fetch(`/api/pwas/${item.id}/sync-history`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profileOverride }),
              });
              loadData();
              return {
                historyFound: true,
                chromeVisitsCount: 1,
                profileDirectory: profileOverride || item.profileDirectory || '',
              };
            }}
          />
        )}
      </div>
    </ErrorBoundary>
  );
}

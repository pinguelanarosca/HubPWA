import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  PWAItem,
  PWAFolder,
  ViewDensity,
  StatusFilter,
  StarFilter,
  SortOption,
  FlagFilterKey,
  DailyFlagKey,
  DailyFlagState,
  PWAStats,
  WorkSession,
  AccessTimeWindowFilter,
  ExtensionConfig,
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
import { QuickAssignFolderModal } from './components/QuickAssignFolderModal';
import { DeleteConfirmModal, DedupePreviewGroup } from './components/DeleteConfirmModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { createDefaultExtensionConfig } from './utils/extensionConfigLogic';
import {
  buildChromeProfileFilterOptions,
  computeCardSelection,
  countPWAFlagBreakdown,
  countPWAFlags,
  filterAndSortPWAs,
  findSameProfileDuplicateGroups,
  getScopedSelectableItems,
  getTodayString,
  getVisuallyOrderedPWAIds,
  removeSameProfileDuplicates,
  togglePWAFlag,
  updatePWAMoneyDate,
} from './utils/pwaLogic';
import { getFolderDescendantIds, getFolderStats } from './utils/folderLogic';
import { matchesAccessTimeWindow } from './utils/historyLogic';
import { applyMarkdownAccessUpdates, extractPWAsToMarkdown } from './utils/markdownExporter';
import { ArrowRight, PowerOff, X } from 'lucide-react';

export default function App() {
  const [pwas, setPwas] = useState<PWAItem[]>([]);
  const [folders, setFolders] = useState<PWAFolder[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [groupColors, setGroupColors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(true);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [starFilter, setStarFilter] = useState<StarFilter>('all');
  const [selectedProfile, setSelectedProfile] = useState<string>('all');
  const [selectedGroup, setSelectedGroup] = useState<string>('all');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [flagFilters, setFlagFilters] = useState<FlagFilterKey[]>([]);
  const [sortBy, setSortBy] = useState<SortOption>('pinned');
  const [groupByGroup, setGroupByGroup] = useState<boolean>(false);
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

  // Modals & action feedback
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
  const [quickAssignFolderId, setQuickAssignFolderId] = useState<string | null>(null);
  const [deleteTargetIds, setDeleteTargetIds] = useState<string[]>([]);
  const [dedupeTargetIds, setDedupeTargetIds] = useState<string[] | null>(null);
  const [extensionConfig, setExtensionConfig] = useState<ExtensionConfig>(() => createDefaultExtensionConfig());
  const [noticeBanner, setNoticeBanner] = useState<{ type: 'error' | 'info'; message: string } | null>(null);
  const [isSyncingHistory, setIsSyncingHistory] = useState<boolean>(false);

  // Activity Status indicator for TopBar
  const [activityStatus, setActivityStatus] = useState<TopBarActivityStatus>({
    isExecuting: false,
    isUpdatingIcons: false,
    isRunningScript: false,
  });

  const todayStr = useMemo(() => getTodayString(), []);

  // Fetch initial and synced data
  const loadData = useCallback(async (silent: boolean = false) => {
    try {
      if (!silent) setLoading(true);
      const [res, cfgRes] = await Promise.all([
        fetch('/api/pwas', { cache: 'no-store' }),
        fetch('/api/extension/config', { cache: 'no-store' }).catch(() => null),
      ]);
      if (res.ok) {
        const data = await res.json();
        setPwas(data.pwas || []);
        setFolders(data.folders || []);
        setGroups(data.groups || []);
        setGroupColors(data.groupColors || {});
        setChromeProfiles(data.chromeProfiles || []);
      }
      if (cfgRes && cfgRes.ok) {
        const cfgData = await cfgRes.json();
        if (cfgData?.config) setExtensionConfig(cfgData.config);
      }
    } catch (err) {
      console.error('Failed to load PWAs:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const refreshActiveSession = useCallback(async () => {
    try {
      const sRes = await fetch('/api/work-session', { cache: 'no-store' });
      if (sRes.ok) {
        const sData = await sRes.json();
        setActiveSession(sData.session || null);
      }
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    void loadData(false);
    void refreshActiveSession();

    const interval = setInterval(() => {
      void refreshActiveSession();
    }, 3000);

    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/api/events');
      const refreshAll = () => {
        void loadData(true);
        void refreshActiveSession();
      };
      const syncSessionOnly = () => {
        void refreshActiveSession();
        void loadData(true);
      };
      [
        'pwa_updated',
        'pwa_created',
        'pwa_deleted',
        'pwas_bulk_deleted',
        'pwas_bulk_profile_updated',
        'pwas_bulk_folder_updated',
        'pwas_batch_status_updated',
        'pwas_batch_rating_updated',
        'pwas_batch_group_updated',
        'pwas_batch_flags_updated',
        'pwas_batch_updated',
        'pwas_marked_all_today',
        'pwas_reset_today',
        'pwa_cloned',
        'pwa_launched',
        'folders_updated',
        'groups_updated',
        'extension_config_updated',
        'state_updated',
      ].forEach((evt) => es?.addEventListener(evt, refreshAll));
      es.addEventListener('work_session_updated', syncSessionOnly);
      es.addEventListener('work_session_ended', syncSessionOnly);
    }

    return () => {
      clearInterval(interval);
      es?.close();
    };
  }, [loadData, refreshActiveSession]);

  // Keep selectedPwaIds pruned to existing items
  useEffect(() => {
    const validIds = new Set(pwas.map((p) => p.id));
    setSelectedPwaIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [pwas]);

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

  const validFolderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);

  const folderFilterIds = useMemo(() => {
    if (!selectedFolderId || selectedFolderId === 'all' || selectedFolderId === 'unfiled') {
      return null;
    }
    return getFolderDescendantIds(folders, selectedFolderId);
  }, [folders, selectedFolderId]);

  const { folderItemCounts, unfiledCount } = useMemo(() => {
    const counts: Record<string, number> = {};
    folders.forEach((f) => {
      counts[f.id] = getFolderStats(folders, pwas, f.id, todayStr).totalCount;
    });
    const unfiled = pwas.filter((p) => !p.folderId || !validFolderIds.has(p.folderId)).length;
    return {
      folderItemCounts: counts,
      unfiledCount: unfiled,
    };
  }, [pwas, folders, validFolderIds, todayStr]);

  const flagCounts = useMemo(() => countPWAFlags(pwas, todayStr), [pwas, todayStr]);
  const flagBreakdown = useMemo(() => countPWAFlagBreakdown(pwas, todayStr), [pwas, todayStr]);

  // Filtered PWAs using domain filter logic
  const filteredPwas = useMemo(() => {
    return filterAndSortPWAs(pwas, {
      search: searchQuery,
      group: selectedGroup,
      folderFilter: selectedFolderId || 'all',
      folderFilterIds: folderFilterIds || undefined,
      validFolderIds,
      statusFilter,
      starFilter,
      profileFilter: selectedProfile,
      flagFilters,
      timeWindow: timeWindow.enabled ? timeWindow : null,
      sortBy,
      todayStr,
    });
  }, [
    pwas,
    searchQuery,
    selectedGroup,
    selectedFolderId,
    folderFilterIds,
    validFolderIds,
    statusFilter,
    starFilter,
    selectedProfile,
    flagFilters,
    timeWindow,
    sortBy,
    todayStr,
  ]);

  const scopedSelectableItems = useMemo(() => {
    return getScopedSelectableItems(filteredPwas, {
      density: viewDensity,
      folders,
      currentFolderId: selectedFolderId,
    });
  }, [filteredPwas, viewDensity, folders, selectedFolderId]);

  const orderedSelectableIds = useMemo(() => {
    const source = viewDensity === 'folders' ? scopedSelectableItems : filteredPwas;
    return getVisuallyOrderedPWAIds(source, viewDensity === 'cards' ? groupByGroup : false);
  }, [filteredPwas, scopedSelectableItems, viewDensity, groupByGroup]);

  const allScopedSelected = useMemo(() => {
    if (scopedSelectableItems.length === 0) return false;
    return scopedSelectableItems.every((p) => selectedPwaIds.has(p.id));
  }, [scopedSelectableItems, selectedPwaIds]);

  // Match count for time window
  const timeWindowMatchCount = useMemo(() => {
    if (!timeWindow.enabled) return 0;
    return pwas.filter((p) => matchesAccessTimeWindow(p, timeWindow, todayStr)).length;
  }, [pwas, timeWindow, todayStr]);

  // Chrome profile filter summary options
  const profileSummary = useMemo(() => {
    return buildChromeProfileFilterOptions(pwas, chromeProfiles);
  }, [pwas, chromeProfiles]);

  // Duplicate detection
  const sameProfileDedupeAll = useMemo(() => findSameProfileDuplicateGroups(pwas), [pwas]);
  const activeDedupePlan = useMemo(() => {
    if (dedupeTargetIds === null) return null;
    const scopeSet = dedupeTargetIds.length > 0 ? new Set(dedupeTargetIds) : undefined;
    return findSameProfileDuplicateGroups(pwas, scopeSet);
  }, [pwas, dedupeTargetIds]);

  const dedupePreviewGroups: DedupePreviewGroup[] = useMemo(() => {
    if (!activeDedupePlan) return [];
    return activeDedupePlan.groups.map((g) => ({
      profileLabel: g.profileLabel,
      keeper: g.keeper,
      duplicates: g.duplicates,
    }));
  }, [activeDedupePlan]);

  // Effective target IDs for ControlToolbar bulk menu (selected if >=1 selected, else all scoped visible)
  const getToolbarTargetIds = useCallback(() => {
    if (selectedPwaIds.size > 0) return Array.from(selectedPwaIds);
    return scopedSelectableItems.map((p) => p.id);
  }, [selectedPwaIds, scopedSelectableItems]);

  // Selection handlers
  const handleToggleSelectPwa = useCallback(
    (
      id: string,
      modifiers: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; fromCheckbox?: boolean } = {}
    ) => {
      const result = computeCardSelection(selectedPwaIds, lastSelectedId, id, orderedSelectableIds, modifiers);
      setSelectedPwaIds(result.selectedIds);
      setLastSelectedId(result.lastSelectedId);
    },
    [selectedPwaIds, lastSelectedId, orderedSelectableIds]
  );

  const handleSelectAll = useCallback(() => {
    if (scopedSelectableItems.length === 0) return;
    if (allScopedSelected) {
      setSelectedPwaIds((prev) => {
        const next = new Set(prev);
        scopedSelectableItems.forEach((p) => next.delete(p.id));
        return next;
      });
    } else {
      setSelectedPwaIds((prev) => {
        const next = new Set(prev);
        scopedSelectableItems.forEach((p) => next.add(p.id));
        return next;
      });
    }
  }, [scopedSelectableItems, allScopedSelected]);

  // Single PWA patch helper
  const patchSinglePwa = useCallback(
    async (pwaId: string, patch: Record<string, unknown>) => {
      try {
        const res = await fetch(`/api/pwas/${encodeURIComponent(pwaId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          await loadData(true);
        }
      } catch (err) {
        console.error(err);
      }
    },
    [loadData]
  );

  const handleToggleFlag = useCallback(
    async (item: PWAItem, flag: DailyFlagKey, state?: DailyFlagState | null) => {
      const updated = togglePWAFlag(item, flag, todayStr, state);
      await patchSinglePwa(item.id, { flags: updated.flags });
    },
    [todayStr, patchSinglePwa]
  );

  const handleUpdateMoneyDate = useCallback(
    async (item: PWAItem, moneyDate: string) => {
      const updated = updatePWAMoneyDate(item, moneyDate);
      await patchSinglePwa(item.id, { flags: updated.flags });
    },
    [patchSinglePwa]
  );

  // Bulk handlers
  const handleConfirmDelete = useCallback(async () => {
    if (deleteTargetIds.length === 0) return;
    try {
      if (deleteTargetIds.length === 1) {
        const res = await fetch(`/api/pwas/${encodeURIComponent(deleteTargetIds[0])}`, {
          method: 'DELETE',
        });
        if (res.ok) {
          setSelectedPwaIds((prev) => {
            const next = new Set(prev);
            next.delete(deleteTargetIds[0]);
            return next;
          });
        }
      } else {
        const res = await fetch('/api/pwas/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: deleteTargetIds }),
        });
        if (res.ok) {
          setSelectedPwaIds((prev) => {
            const next = new Set(prev);
            deleteTargetIds.forEach((id) => next.delete(id));
            return next;
          });
        }
      }
      setDeleteTargetIds([]);
      await loadData(true);
    } catch (e) {
      console.error(e);
    }
  }, [deleteTargetIds, loadData]);

  const handleConfirmDedupe = useCallback(async () => {
    if (!activeDedupePlan || activeDedupePlan.totalDuplicates === 0) {
      setDedupeTargetIds(null);
      return;
    }
    try {
      const scopeSet =
        dedupeTargetIds && dedupeTargetIds.length > 0 ? new Set(dedupeTargetIds) : undefined;
      const { plan } = removeSameProfileDuplicates(pwas, scopeSet);
      const removedIds = Array.from(plan.duplicateIds);
      const res = await fetch('/api/pwas/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: plan.updatedKeepers,
          deletedIds: removedIds,
        }),
      });
      if (res.ok) {
        setSelectedPwaIds((prev) => {
          const next = new Set(prev);
          removedIds.forEach((id) => next.delete(id));
          return next;
        });
        setNoticeBanner({
          type: 'info',
          message: `${removedIds.length} duplicata(s) no mesmo perfil removida(s) e histórico consolidado.`,
        });
        await loadData(true);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setDedupeTargetIds(null);
    }
  }, [activeDedupePlan, dedupeTargetIds, pwas, loadData]);

  const handleOpenDedupeModal = useCallback(
    (targetIds?: string[]) => {
      const scopeSet = targetIds && targetIds.length > 0 ? new Set(targetIds) : undefined;
      const plan = findSameProfileDuplicateGroups(pwas, scopeSet);
      if (plan.totalDuplicates === 0) {
        setNoticeBanner({
          type: 'info',
          message: 'Nenhuma duplicata encontrada dentro do mesmo perfil do Chrome.',
        });
        return;
      }
      setDedupeTargetIds(targetIds && targetIds.length > 0 ? targetIds : []);
    },
    [pwas]
  );

  const handleBatchStatus = useCallback(
    async (ids: string[], mode: 'accessed' | 'pending' | 'toggle') => {
      if (ids.length === 0) return;
      await fetch('/api/pwas/batch-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, mode }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleBatchRating = useCallback(
    async (ids: string[], rating: number) => {
      if (ids.length === 0) return;
      await fetch('/api/pwas/batch-rating', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, rating }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleBatchDailyFlag = useCallback(
    async (ids: string[], flag: DailyFlagKey, activeOrState: boolean | DailyFlagState | null) => {
      if (ids.length === 0) return;
      await fetch('/api/pwas/batch-flags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, flag, state: activeOrState, todayStr }),
      });
      await loadData(true);
    },
    [todayStr, loadData]
  );

  const handleBatchClearFlags = useCallback(
    async (ids: string[], options: { clearDaily?: boolean; clearMoneyDate?: boolean }) => {
      if (ids.length === 0) return;
      await fetch('/api/pwas/batch-flags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids,
          clearDaily: options.clearDaily ?? true,
          clearMoneyDate: options.clearMoneyDate ?? false,
        }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleBatchFolder = useCallback(
    async (ids: string[], folderId: string | null) => {
      if (ids.length === 0) return;
      await fetch('/api/pwas/batch-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, folderId }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleCreateAndAssignFolder = useCallback(
    async (folderName: string) => {
      const cleanName = folderName.trim();
      if (!cleanName || selectedPwaIds.size === 0) return;
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cleanName }),
      });
      if (res.ok) {
        const data = await res.json();
        const createdId = data?.folder?.id || null;
        if (createdId) {
          await handleBatchFolder(Array.from(selectedPwaIds), createdId);
          return;
        }
      }
      await loadData(true);
    },
    [selectedPwaIds, handleBatchFolder, loadData]
  );

  const handleBatchGroup = useCallback(
    async (ids: string[], groupName: string) => {
      if (ids.length === 0 || !groupName.trim()) return;
      await fetch('/api/pwas/batch-group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, group: groupName.trim() }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleBulkProfileChange = useCallback(
    async (ids: string[], profileDirectory: string | null) => {
      if (ids.length === 0) return;
      try {
        const res = await fetch('/api/pwas/bulk-profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, profileDirectory }),
        });
        if (res.ok) {
          await loadData(true);
        }
      } catch (e) {
        console.error(e);
      }
    },
    [loadData]
  );

  const handleRefreshIcons = useCallback(
    async (ids?: string[]) => {
      try {
        setActivityStatus((s) => ({ ...s, isUpdatingIcons: true, iconsLabel: 'Atualizando ícones...' }));
        await fetch('/api/pwas/refresh-icons', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
        });
        await loadData(true);
      } catch (e) {
        console.error(e);
      } finally {
        setActivityStatus((s) => ({ ...s, isUpdatingIcons: false, iconsLabel: null }));
      }
    },
    [loadData]
  );

  const handleBatchExtractUrls = useCallback(() => {
    if (selectedPwaIds.size === 0) return;
    extractPWAsToMarkdown(pwas, selectedPwaIds, chromeProfiles);
    setNoticeBanner({
      type: 'info',
      message: `${selectedPwaIds.size} URL(s) exportada(s) em arquivo Markdown (.md).`,
    });
  }, [pwas, selectedPwaIds, chromeProfiles]);

  const handleSyncProfileHistory = useCallback(async () => {
    try {
      setIsSyncingHistory(true);
      setActivityStatus((s) => ({ ...s, isExecuting: true, executingLabel: 'Sincronizando histórico...' }));
      const res = await fetch('/api/pwas/history/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: pwas }),
      });
      if (res.ok) {
        const data = await res.json();
        await loadData(true);
        setNoticeBanner({
          type: 'info',
          message: `Histórico verificado em ${data?.profilesScanned || 0} perfil(is) do Chrome.`,
        });
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsSyncingHistory(false);
      setActivityStatus((s) => ({ ...s, isExecuting: false, executingLabel: null }));
    }
  }, [pwas, loadData]);

  const handleSelectMarkdownStatusFile = useCallback(
    async (file: File) => {
      try {
        const content = await file.text();
        const { updatedItems, matchedCount, markedAccessedCount } = applyMarkdownAccessUpdates(
          pwas,
          content,
          { todayStr }
        );
        if (matchedCount === 0) {
          setNoticeBanner({
            type: 'error',
            message: 'Nenhuma PWA correspondente foi encontrada no arquivo .md selecionado.',
          });
          return;
        }
        const res = await fetch('/api/pwas/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: updatedItems }),
        });
        if (res.ok) {
          await loadData(true);
          setNoticeBanner({
            type: 'info',
            message: `Markdown importado: ${matchedCount} PWA(s) atualizada(s) (${markedAccessedCount} marcada(s) como acessada(s) hoje).`,
          });
        }
      } catch (err) {
        console.error(err);
        setNoticeBanner({
          type: 'error',
          message: 'Falha ao processar o arquivo Markdown (.md).',
        });
      }
    },
    [pwas, todayStr, loadData]
  );

  const handleLaunchPwa = useCallback(
    async (item: PWAItem) => {
      try {
        const res = await fetch('/api/launch-pwa', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: item.id,
            name: item.name,
            url: item.url,
            rawFileName: item.rawFileName,
            appId: item.appId,
            profileDirectory: item.profileDirectory,
            execLine: item.execLine,
            desktopPath: item.desktopPath,
            clonedFromId: item.clonedFromId,
            todayStr,
          }),
        });
        const data = res.ok ? await res.json().catch(() => null) : null;
        if (data && data.launchedNative === false && (data.fallbackUrl || item.url)) {
          const targetUrl = String(data.fallbackUrl || item.url);
          if (/^https?:\/\//i.test(targetUrl)) {
            const link = document.createElement('a');
            link.href = targetUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          }
        }
        await loadData(true);
      } catch (e) {
        console.error(e);
      }
    },
    [todayStr, loadData]
  );

  const handleStartWorkSession = useCallback(
    async (selectedOnly: boolean = true) => {
      const targetItems =
        selectedOnly && selectedPwaIds.size > 0
          ? pwas.filter((p) => selectedPwaIds.has(p.id))
          : filteredPwas;
      const targetIds = targetItems.map((p) => p.id);

      if (targetIds.length === 0) {
        setNoticeBanner({
          type: 'error',
          message: 'Nenhuma PWA selecionada ou disponível para iniciar a sessão de trabalho.',
        });
        return;
      }

      const canLaunchNative = Boolean(
        typeof window !== 'undefined' &&
          (window as unknown as { __HUB_CAN_LAUNCH_NATIVE__?: boolean }).__HUB_CAN_LAUNCH_NATIVE__
      );

      try {
        setNoticeBanner(null);
        setActivityStatus((s) => ({ ...s, isExecuting: true, executingLabel: 'Iniciando sessão de trabalho...' }));
        const res = await fetch('/api/work-sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pwaIds: targetIds,
            items: targetItems,
            openWindow: canLaunchNative,
          }),
        });
        const data = await res.json();
        if (res.ok && data.session) {
          setActiveSession(data.session);
          setUrlSessionId(data.session.id);
          setShowWorkPage(true);
        } else {
          setNoticeBanner({
            type: 'error',
            message: data.error || 'Falha ao iniciar a sessão de trabalho.',
          });
        }
      } catch (e) {
        console.error(e);
        setNoticeBanner({
          type: 'error',
          message: 'Erro de conexão ao iniciar a sessão de trabalho.',
        });
      } finally {
        setActivityStatus((s) => ({ ...s, isExecuting: false, executingLabel: null }));
      }
    },
    [selectedPwaIds, pwas, filteredPwas]
  );

  const handleMarkAllToday = useCallback(async () => {
    try {
      await fetch('/api/pwas/mark-all-today', { method: 'POST' });
      await loadData(true);
    } catch (e) {
      console.error(e);
    }
  }, [loadData]);

  const handleResetToday = useCallback(async () => {
    try {
      await fetch('/api/pwas/reset-today', { method: 'POST' });
      await loadData(true);
    } catch (e) {
      console.error(e);
    }
  }, [loadData]);

  const todayDisplay = useMemo(
    () =>
      new Date().toLocaleDateString('pt-BR', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
      }),
    []
  );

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
          onRefreshState={async () => {
            await loadData(true);
            await refreshActiveSession();
          }}
          onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
          onBackToHub={() => {
            setShowWorkPage(false);
            if (typeof window !== 'undefined' && window.location.search.includes('workSession')) {
              const url = new URL(window.location.href);
              url.searchParams.delete('workSession');
              window.history.replaceState({}, '', url.pathname + url.search);
              setUrlSessionId(null);
            }
            void loadData(true);
            void refreshActiveSession();
          }}
        />
        {isExtensionModalOpen && (
          <ExtensionControlsModal
            isOpen={isExtensionModalOpen}
            onClose={() => {
              setIsExtensionModalOpen(false);
              void loadData(true);
            }}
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
            try {
              setActivityStatus((s) => ({ ...s, isExecuting: true, executingLabel: 'Importando PWAs...' }));
              const filePayloads = await Promise.all(
                Array.from(files).map(async (f) => ({
                  name: f.name,
                  content: await f.text(),
                }))
              );
              const res = await fetch('/api/desktop/upload', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ files: filePayloads }),
              });
              if (res.ok) await loadData(true);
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
          onRefreshAllIcons={() => void handleRefreshIcons()}
          onRescanLocalPWAs={async () => {
            try {
              setActivityStatus((s) => ({ ...s, isRunningScript: true, scriptLabel: 'Buscando apps do Chrome...' }));
              await fetch('/api/desktop/rescan', { method: 'POST' });
              await loadData(true);
            } catch (e) {
              console.error(e);
            } finally {
              setActivityStatus((s) => ({ ...s, isRunningScript: false, scriptLabel: null }));
            }
          }}
          onSyncProfileHistory={() => void handleSyncProfileHistory()}
          isSyncingHistory={isSyncingHistory}
          onSelectMarkdownStatusFile={(file) => void handleSelectMarkdownStatusFile(file)}
          onRemoveSameProfileDuplicates={() => handleOpenDedupeModal()}
          sameProfileDuplicatesCount={sameProfileDedupeAll.totalDuplicates}
          onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
          activityStatus={activityStatus}
        />

        {/* ControlToolbar: filtros, perfil, janela, modos, seleção, em massa, pastas e grupos */}
        <ControlToolbar
          search={searchQuery}
          onSearchChange={setSearchQuery}
          selectedGroup={selectedGroup}
          onGroupChange={setSelectedGroup}
          groups={groups}
          groupColors={groupColors}
          onOpenGroupManager={() => setIsGroupManagerOpen(true)}
          folders={folders}
          selectedFolder={selectedFolderId || 'all'}
          onFolderChange={(folderId) => setSelectedFolderId(folderId === 'all' ? null : folderId)}
          onOpenFolderManager={() => setIsFolderManagerOpen(true)}
          onDropPwaOnFolder={(pwaIds, targetFolderId) => void handleBatchFolder(pwaIds, targetFolderId)}
          unfiledCount={unfiledCount}
          folderItemCounts={folderItemCounts}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          starFilter={starFilter}
          onStarFilterChange={setStarFilter}
          profileFilter={selectedProfile}
          onProfileFilterChange={setSelectedProfile}
          profileSummary={profileSummary}
          availableProfiles={chromeProfiles}
          flagFilters={flagFilters}
          flagCounts={flagCounts}
          flagBreakdown={flagBreakdown}
          onToggleFlagFilter={(flag) =>
            setFlagFilters((prev) =>
              prev.includes(flag) ? prev.filter((f) => f !== flag) : [...prev, flag]
            )
          }
          onClearFlagFilters={() => setFlagFilters([])}
          timeWindow={timeWindow}
          onTimeWindowChange={setTimeWindow}
          timeWindowMatchCount={timeWindowMatchCount}
          density={viewDensity}
          onDensityChange={setViewDensity}
          sortBy={sortBy}
          onSortByChange={setSortBy}
          groupByGroup={groupByGroup}
          onToggleGroupByGroup={() => setGroupByGroup((v) => !v)}
          totalCount={stats.total}
          pendingCount={stats.pendingTodayCount}
          accessedCount={stats.accessedTodayCount}
          selectedCount={selectedPwaIds.size}
          selectableCount={scopedSelectableItems.length}
          allSelected={allScopedSelected}
          onToggleSelectAll={handleSelectAll}
          onDeselectAll={() => setSelectedPwaIds(new Set())}
          onBulkSetRating={(rating) => void handleBatchRating(getToolbarTargetIds(), rating)}
          onBulkSetStatus={(mode) => void handleBatchStatus(getToolbarTargetIds(), mode)}
          onBulkSetProfile={(prof) => void handleBulkProfileChange(getToolbarTargetIds(), prof)}
          onBulkSetDailyFlag={(flag, state) => void handleBatchDailyFlag(getToolbarTargetIds(), flag, state)}
          onBulkClearFlags={() =>
            void handleBatchClearFlags(getToolbarTargetIds(), { clearDaily: true, clearMoneyDate: false })
          }
          onBulkRefreshIcons={() => void handleRefreshIcons(getToolbarTargetIds())}
          onBulkOpenEdit={() => {
            if (selectedPwaIds.size === 0 && scopedSelectableItems.length > 0) {
              setSelectedPwaIds(new Set(scopedSelectableItems.map((p) => p.id)));
            }
            setIsBatchEditOpen(true);
          }}
          onBulkRemoveDuplicates={() => handleOpenDedupeModal(getToolbarTargetIds())}
          sameProfileDuplicatesCount={sameProfileDedupeAll.totalDuplicates}
          onBulkDelete={() => {
            const ids = getToolbarTargetIds();
            if (ids.length > 0) setDeleteTargetIds(ids);
          }}
          onStartWorkSession={() => void handleStartWorkSession(true)}
        />

        {/* Notice banner (replaces native browser alerts inside iframe) */}
        {noticeBanner && (
          <div
            data-testid="notice-banner"
            className={`mx-4 mt-2 px-3 py-2 rounded-lg border flex items-center justify-between text-xs ${
              noticeBanner.type === 'error'
                ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                : 'bg-sky-950/60 border-sky-500/40 text-sky-200'
            }`}
          >
            <span>{noticeBanner.message}</span>
            <button
              type="button"
              onClick={() => setNoticeBanner(null)}
              className="p-0.5 rounded hover:bg-white/10 text-current cursor-pointer"
              aria-label="Fechar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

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
                  await loadData(true);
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
        <main className={`flex-1 p-4 overflow-y-auto ${selectedPwaIds.size > 0 ? 'pb-24' : ''}`}>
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
              groupByGroup={groupByGroup}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, { fromCheckbox: true })}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
              onLaunch={handleLaunchPwa}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await patchSinglePwa(item.id, { lastAccessedDate: isAcc ? null : new Date().toISOString() });
              }}
              onUpdateNote={async (item, newNote) => {
                await patchSinglePwa(item.id, { notes: newNote });
              }}
              onToggleFlag={(item, flag, state) => void handleToggleFlag(item, flag, state)}
              onUpdateMoneyDate={(item, moneyDate) => void handleUpdateMoneyDate(item, moneyDate)}
              onTogglePin={async (item) => {
                await patchSinglePwa(item.id, { pinned: !item.pinned });
              }}
              onSetRating={async (item, rating) => {
                await patchSinglePwa(item.id, { rating });
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={(id) => setDeleteTargetIds([id])}
              onRefreshIcon={(item) => void handleRefreshIcons([item.id])}
              onSaveCustomIcon={(item, iconDataUrl) => void patchSinglePwa(item.id, { icon: iconDataUrl })}
              onMoveToFolder={(pwaIds, targetFolderId) => void handleBatchFolder(pwaIds, targetFolderId)}
              onViewHistory={(item) => setHistoryPwa(item)}
            />
          ) : viewDensity === 'mini-cards' ? (
            <MiniCardsView
              items={filteredPwas}
              todayStr={todayStr}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, { fromCheckbox: true })}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
              onLaunch={handleLaunchPwa}
            />
          ) : viewDensity === 'dense-grid' ? (
            <DenseGridView
              items={filteredPwas}
              todayStr={todayStr}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, { fromCheckbox: true })}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
              onLaunch={handleLaunchPwa}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await patchSinglePwa(item.id, { lastAccessedDate: isAcc ? null : new Date().toISOString() });
              }}
              onUpdateNote={async (item, newNote) => {
                await patchSinglePwa(item.id, { notes: newNote });
              }}
              onToggleFlag={(item, flag, state) => void handleToggleFlag(item, flag, state)}
              onUpdateMoneyDate={(item, moneyDate) => void handleUpdateMoneyDate(item, moneyDate)}
              onTogglePin={async (item) => {
                await patchSinglePwa(item.id, { pinned: !item.pinned });
              }}
              onSetRating={async (item, rating) => {
                await patchSinglePwa(item.id, { rating });
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={(id) => setDeleteTargetIds([id])}
            />
          ) : viewDensity === 'compact-table' ? (
            <CompactTableView
              items={filteredPwas}
              todayStr={todayStr}
              folders={folders}
              selectedIds={selectedPwaIds}
              onToggleSelect={(id) => handleToggleSelectPwa(id, { fromCheckbox: true })}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
              onLaunch={handleLaunchPwa}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await patchSinglePwa(item.id, { lastAccessedDate: isAcc ? null : new Date().toISOString() });
              }}
              onUpdateNote={async (item, newNote) => {
                await patchSinglePwa(item.id, { notes: newNote });
              }}
              onToggleFlag={(item, flag, state) => void handleToggleFlag(item, flag, state)}
              onUpdateMoneyDate={(item, moneyDate) => void handleUpdateMoneyDate(item, moneyDate)}
              onTogglePin={async (item) => {
                await patchSinglePwa(item.id, { pinned: !item.pinned });
              }}
              onSetRating={async (item, rating) => {
                await patchSinglePwa(item.id, { rating });
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onViewHistory={(item) => setHistoryPwa(item)}
              onDelete={(id) => setDeleteTargetIds([id])}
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
              onToggleSelect={(id) => handleToggleSelectPwa(id, { fromCheckbox: true })}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
              onToggleSelectAll={handleSelectAll}
              onLaunch={handleLaunchPwa}
              onToggleStatus={async (item) => {
                const isAcc = (item.lastAccessedDate || '').startsWith(todayStr);
                await patchSinglePwa(item.id, { lastAccessedDate: isAcc ? null : new Date().toISOString() });
              }}
              onUpdateNote={async (item, newNote) => {
                await patchSinglePwa(item.id, { notes: newNote });
              }}
              onToggleFlag={(item, flag, state) => void handleToggleFlag(item, flag, state)}
              onUpdateMoneyDate={(item, moneyDate) => void handleUpdateMoneyDate(item, moneyDate)}
              onTogglePin={async (item) => {
                await patchSinglePwa(item.id, { pinned: !item.pinned });
              }}
              onSetRating={async (item, rating) => {
                await patchSinglePwa(item.id, { rating });
              }}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={(id) => setDeleteTargetIds([id])}
              onRefreshIcon={(item) => void handleRefreshIcons([item.id])}
              onSaveCustomIcon={(item, iconDataUrl) => void patchSinglePwa(item.id, { icon: iconDataUrl })}
              onMoveToFolder={(ids, folderId) => void handleBatchFolder(ids, folderId)}
              onCreateFolder={async (name, color, parentId) => {
                await fetch('/api/folders', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name, color, parentId }),
                });
                await loadData(true);
              }}
              onDeleteFolder={async (folderId) => {
                await fetch(`/api/folders/${folderId}`, { method: 'DELETE' });
                await loadData(true);
              }}
              onOpenFolderManager={() => setIsFolderManagerOpen(true)}
              onOpenQuickAssign={(folderId) => setQuickAssignFolderId(folderId)}
              onViewHistory={(item) => setHistoryPwa(item)}
            />
          )}
        </main>

        {/* Bottom Contextual Batch Actions Bar (appears automatically when >=1 PWA selected) */}
        <BatchActionsBar
          selectedCount={selectedPwaIds.size}
          totalCount={scopedSelectableItems.length}
          allSelected={allScopedSelected}
          onToggleSelectAll={handleSelectAll}
          onDeselectAll={() => setSelectedPwaIds(new Set())}
          onBatchSetStatus={(mode) => void handleBatchStatus(Array.from(selectedPwaIds), mode)}
          onBatchSetRating={(rating) => void handleBatchRating(Array.from(selectedPwaIds), rating)}
          onBatchSetDailyFlag={(flag, state) =>
            void handleBatchDailyFlag(Array.from(selectedPwaIds), flag, state)
          }
          onBatchClearFlags={(opts) => void handleBatchClearFlags(Array.from(selectedPwaIds), opts)}
          onBatchRefreshIcons={() => void handleRefreshIcons(Array.from(selectedPwaIds))}
          onBatchEdit={() => setIsBatchEditOpen(true)}
          onBatchDelete={() => {
            if (selectedPwaIds.size > 0) setDeleteTargetIds(Array.from(selectedPwaIds));
          }}
          onBatchAssignGroup={(groupName) =>
            void handleBatchGroup(Array.from(selectedPwaIds), groupName)
          }
          onBatchAssignFolder={(folderId) =>
            void handleBatchFolder(Array.from(selectedPwaIds), folderId)
          }
          onCreateAndAssignFolder={(folderName) => void handleCreateAndAssignFolder(folderName)}
          onBatchSetProfile={(profileDirectory) =>
            void handleBulkProfileChange(Array.from(selectedPwaIds), profileDirectory)
          }
          onBatchExtractUrls={handleBatchExtractUrls}
          onStartWorkSession={() => void handleStartWorkSession(true)}
          existingGroups={groups}
          folders={folders}
          availableProfiles={chromeProfiles}
        />

        {/* Floating Work Menu on main Hub if session is active */}
        {activeSession && activeSession.status === 'active' && (
          <FloatingWorkMenu
            session={activeSession}
            currentPwa={pwas.find((p) => p.id === activeSession.items[activeSession.currentIndex]?.pwaId) || null}
            folders={folders}
            existingGroups={groups}
            availableProfiles={chromeProfiles}
            extensionConfig={extensionConfig}
            onNavigate={async (action) => {
              await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/navigate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action }),
              });
              await refreshActiveSession();
              await loadData(true);
            }}
            onEndSession={async () => {
              await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/end`, { method: 'POST' });
              setActiveSession(null);
              await loadData(true);
            }}
            onPatchPwa={async (pwaId, patch) => {
              await patchSinglePwa(pwaId, patch as Record<string, unknown>);
              await refreshActiveSession();
            }}
            onCreateFolder={async (name) => {
              const res = await fetch('/api/folders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name }),
              });
              const data = await res.json();
              await loadData(true);
              return data.folder || null;
            }}
            onDeleteFolder={async (folderId) => {
              await fetch(`/api/folders/${folderId}`, { method: 'DELETE' });
              await loadData(true);
            }}
            onUpdateExtensionConfig={async (patch) => {
              const res = await fetch('/api/extension/config', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
              });
              if (res.ok) {
                const data = await res.json();
                if (data?.config) setExtensionConfig(data.config);
              }
            }}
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
              await loadData(true);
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
              await loadData(true);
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
              await loadData(true);
            }}
            onClearAll={async () => {
              await fetch('/api/pwas/clear', { method: 'POST' });
              await loadData(true);
            }}
          />
        )}

        {isUpdateModalOpen && (
          <GitHubUpdateModal
            isOpen={isUpdateModalOpen}
            onClose={() => setIsUpdateModalOpen(false)}
            onUpdateSuccess={() => void loadData(true)}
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
            onClose={() => {
              setIsExtensionModalOpen(false);
              void loadData(true);
            }}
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
              await loadData(true);
            }}
            onRenameFolder={async (folderId, newName, newColor) => {
              await fetch(`/api/folders/${folderId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName, color: newColor }),
              });
              await loadData(true);
            }}
            onDeleteFolder={async (folderId) => {
              await fetch(`/api/folders/${folderId}`, { method: 'DELETE' });
              await loadData(true);
            }}
          />
        )}

        {quickAssignFolderId && (
          <QuickAssignFolderModal
            isOpen={Boolean(quickAssignFolderId)}
            onClose={() => setQuickAssignFolderId(null)}
            targetFolder={folders.find((f) => f.id === quickAssignFolderId) || null}
            allFolders={folders}
            items={pwas}
            onAssignPWAs={(pwaIds, targetFolderId) => void handleBatchFolder(pwaIds, targetFolderId)}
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
              await loadData(true);
            }}
            onUpdateGroupColor={async (groupName, colorKey) => {
              await fetch('/api/groups/color', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ groupName, colorKey }),
              });
              await loadData(true);
            }}
            onAddGroup={async (name, colorKey) => {
              await fetch('/api/groups', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, colorKey }),
              });
              await loadData(true);
            }}
            onDeleteGroup={async (groupName) => {
              await fetch(`/api/groups/${encodeURIComponent(groupName)}`, { method: 'DELETE' });
              await loadData(true);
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
              await loadData(true);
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
              await loadData(true);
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
              const prof = profileOverride || item.profileDirectory || '';
              const res = await fetch(
                `/api/pwas/profile-history?pwaId=${encodeURIComponent(item.id)}&url=${encodeURIComponent(item.url)}&profileDirectory=${encodeURIComponent(prof)}`,
                { cache: 'no-store' }
              );
              const data = res.ok ? await res.json() : null;
              await loadData(true);
              return {
                historyFound: Boolean(data?.historyFound),
                chromeVisitsCount: Number(data?.chromeVisitsCount || 0),
                profileDirectory: data?.profileDirectory || prof || 'Default',
                reason: data?.reason || null,
              };
            }}
          />
        )}

        <DeleteConfirmModal
          isOpen={deleteTargetIds.length > 0 || Boolean(activeDedupePlan && activeDedupePlan.totalDuplicates > 0)}
          mode={dedupeTargetIds !== null ? 'dedupe' : 'delete'}
          itemsToDelete={
            dedupeTargetIds !== null
              ? activeDedupePlan?.duplicateItems || []
              : pwas.filter((p) => deleteTargetIds.includes(p.id))
          }
          dedupeGroups={dedupePreviewGroups}
          onConfirm={() => {
            if (dedupeTargetIds !== null) void handleConfirmDedupe();
            else void handleConfirmDelete();
          }}
          onClose={() => {
            setDeleteTargetIds([]);
            setDedupeTargetIds(null);
          }}
        />
      </div>
    </ErrorBoundary>
  );
}

import React, { Suspense, lazy, useState, useEffect, useMemo, useCallback } from 'react';
import {
  PWAItem,
  PWAFolder,
  ViewDensity,
  StatusFilter,
  StarFilter,
  FlagFilterKey,
  SortOption,
  PWAStats,
  WorkSession,
  AccessTimeWindowFilter,
  DailyFlagKey,
  DailyFlagState,
  ExtensionConfig,
} from './types/pwa';
import { TopBar, TopBarActivityStatus } from './components/TopBar';
import { ControlToolbar } from './components/ControlToolbar';
import { BatchActionsBar } from './components/BatchActionsBar';
import { CardsView } from './components/CardsView';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { DedupePreviewGroup } from './components/DeleteConfirmModal';

const MiniCardsView = lazy(() =>
  import('./components/MiniCardsView').then((m) => ({ default: m.MiniCardsView }))
);
const DenseGridView = lazy(() =>
  import('./components/DenseGridView').then((m) => ({ default: m.DenseGridView }))
);
const CompactTableView = lazy(() =>
  import('./components/CompactTableView').then((m) => ({ default: m.CompactTableView }))
);
const FolderView = lazy(() =>
  import('./components/FolderView').then((m) => ({ default: m.FolderView }))
);
const WorkSessionPage = lazy(() =>
  import('./components/WorkSessionPage').then((m) => ({ default: m.WorkSessionPage }))
);
const FloatingWorkMenu = lazy(() =>
  import('./components/FloatingWorkMenu').then((m) => ({ default: m.FloatingWorkMenu }))
);
const ExtensionControlsModal = lazy(() =>
  import('./components/ExtensionControlsModal').then((m) => ({ default: m.ExtensionControlsModal }))
);
const AddEditPWAModal = lazy(() =>
  import('./components/AddEditPWAModal').then((m) => ({ default: m.AddEditPWAModal }))
);
const BackupModal = lazy(() =>
  import('./components/BackupModal').then((m) => ({ default: m.BackupModal }))
);
const GitHubUpdateModal = lazy(() =>
  import('./components/GitHubUpdateModal').then((m) => ({ default: m.GitHubUpdateModal }))
);
const AutostartModal = lazy(() =>
  import('./components/AutostartModal').then((m) => ({ default: m.AutostartModal }))
);
const FolderManagerModal = lazy(() =>
  import('./components/FolderManagerModal').then((m) => ({ default: m.FolderManagerModal }))
);
const GroupManagerModal = lazy(() =>
  import('./components/GroupManagerModal').then((m) => ({ default: m.GroupManagerModal }))
);
const BatchEditModal = lazy(() =>
  import('./components/BatchEditModal').then((m) => ({ default: m.BatchEditModal }))
);
const ClonePWAProfileModal = lazy(() =>
  import('./components/ClonePWAProfileModal').then((m) => ({ default: m.ClonePWAProfileModal }))
);
const AccessHistoryModal = lazy(() =>
  import('./components/AccessHistoryModal').then((m) => ({ default: m.AccessHistoryModal }))
);
const DeleteConfirmModal = lazy(() =>
  import('./components/DeleteConfirmModal').then((m) => ({ default: m.DeleteConfirmModal }))
);
const QuickAssignFolderModal = lazy(() =>
  import('./components/QuickAssignFolderModal').then((m) => ({ default: m.QuickAssignFolderModal }))
);
import { createDefaultExtensionConfig } from './utils/extensionConfigLogic';
import {
  filterAndSortPWAs,
  buildChromeProfileFilterOptions,
  getTodayString,
  isAccessedToday,
  countPWAFlagBreakdown,
  countPWAFlags,
  findSameProfileDuplicateGroups,
  togglePWAFlag,
  updatePWAMoneyDate,
  getVisuallyOrderedPWAIds,
  computeCardSelection,
} from './utils/pwaLogic';
import { getFolderStats } from './utils/folderLogic';
import {
  formatDateToLocalLogIso,
  matchesAccessTimeWindow,
} from './utils/historyLogic';
import {
  applyMarkdownAccessUpdates,
  extractPWAsToMarkdown,
} from './utils/markdownExporter';
import {
  analyzeSelectionProfiles,
  type SelectionProfileGroup,
} from './utils/workSessionLogic';
import { ArrowRight, PowerOff, AlertCircle, CheckCircle2, X } from 'lucide-react';

export default function App() {
  const [pwas, setPwas] = useState<PWAItem[]>([]);
  const [folders, setFolders] = useState<PWAFolder[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [groupColors, setGroupColors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [extensionConfig, setExtensionConfig] = useState<ExtensionConfig>(() =>
    createDefaultExtensionConfig()
  );

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [starFilter, setStarFilter] = useState<StarFilter>('all');
  const [flagFilters, setFlagFilters] = useState<FlagFilterKey[]>([]);
  const [selectedProfile, setSelectedProfile] = useState<string>('all');
  const [selectedGroup, setSelectedGroup] = useState<string>('all');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [viewDensity, setViewDensity] = useState<ViewDensity>('cards');
  const [sortBy, setSortBy] = useState<SortOption>('pinned');
  const [groupByGroup, setGroupByGroup] = useState<boolean>(false);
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
      return Boolean(new URLSearchParams(window.location.search).get('workSession'));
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
  const [quickAssignFolder, setQuickAssignFolder] = useState<PWAFolder | null>(null);
  const [deleteConfirmState, setDeleteConfirmState] = useState<{
    items: PWAItem[];
    mode: 'delete' | 'dedupe';
    dedupeGroups?: DedupePreviewGroup[];
  } | null>(null);
  const [mixedProfileModal, setMixedProfileModal] = useState<{
    profiles: SelectionProfileGroup[];
  } | null>(null);

  // Non-blocking toast feedback
  const [toastNotice, setToastNotice] = useState<{
    text: string;
    tone: 'info' | 'success' | 'error';
  } | null>(null);

  const showToast = useCallback((text: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToastNotice({ text, tone });
  }, []);

  useEffect(() => {
    if (!toastNotice) return;
    const t = window.setTimeout(() => setToastNotice(null), 3800);
    return () => window.clearTimeout(t);
  }, [toastNotice]);

  // Activity Status indicator for TopBar
  const [activityStatus, setActivityStatus] = useState<TopBarActivityStatus>({
    isExecuting: false,
    isUpdatingIcons: false,
    isRunningScript: false,
  });

  const todayStr = useMemo(() => getTodayString(), []);

  // Fetch initial & live data (silent mode avoids layout flicker on updates)
  const loadData = useCallback(async (silent: boolean = false) => {
    try {
      if (!silent) setLoading(true);
      const [pwaRes, sessionRes, extRes] = await Promise.all([
        fetch('/api/pwas', { cache: 'no-store' }),
        fetch('/api/work-session', { cache: 'no-store' }).catch(() => null),
        fetch('/api/extension/config', { cache: 'no-store' }).catch(() => null),
      ]);
      if (pwaRes.ok) {
        const data = await pwaRes.json();
        setPwas(data.pwas || []);
        setFolders(data.folders || []);
        setGroups(data.groups || []);
        setGroupColors(data.groupColors || {});
        setChromeProfiles(data.chromeProfiles || []);
      }
      if (sessionRes && sessionRes.ok) {
        const sData = await sessionRes.json();
        setActiveSession(sData.session || null);
      }
      if (extRes && extRes.ok) {
        const eData = await extRes.json();
        if (eData?.config) setExtensionConfig(eData.config);
      }
    } catch (err) {
      console.error('Failed to load PWAs:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const refreshStateSilent = useCallback(async () => {
    if (showWorkPage) return;
    await loadData(true);
  }, [loadData, showWorkPage]);

  useEffect(() => {
    if (showWorkPage) return;
    void loadData(false);

    const es = new EventSource('/api/events');
    const handleSync = () => {
      void loadData(true);
    };
    const eventNames = [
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
      'groups_updated',
      'work_session_updated',
      'extension_config_updated',
    ];
    eventNames.forEach((ev) => es.addEventListener(ev, handleSync));
    return () => {
      eventNames.forEach((ev) => es.removeEventListener(ev, handleSync));
      es.close();
    };
  }, [loadData, showWorkPage]);

  const openWorkSessionView = useCallback((sessionId: string) => {
    setUrlSessionId(sessionId);
    setShowWorkPage(true);
    if (typeof window !== 'undefined') {
      const nextUrl = `/?workSession=${encodeURIComponent(sessionId)}`;
      if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
    }
  }, []);

  const closeWorkSessionView = useCallback(() => {
    setShowWorkPage(false);
    setUrlSessionId(null);
    if (typeof window !== 'undefined' && window.location.search.includes('workSession=')) {
      window.history.replaceState(null, '', '/');
    }
  }, []);

  // Computed stats
  const stats: PWAStats = useMemo(() => {
    const total = pwas.length;
    let accessedTodayCount = 0;
    pwas.forEach((p) => {
      if (isAccessedToday(p.lastAccessedDate, todayStr)) {
        accessedTodayCount++;
      }
    });
    const pendingTodayCount = Math.max(0, total - accessedTodayCount);
    const completionPercentage = total > 0 ? Math.round((accessedTodayCount / total) * 100) : 0;
    return {
      total,
      accessedTodayCount,
      pendingTodayCount,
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
      starFilter,
      flagFilters,
      profileFilter: selectedProfile,
      timeWindow: timeWindow.enabled ? timeWindow : null,
      sortBy,
      todayStr,
    });
  }, [
    pwas,
    searchQuery,
    selectedGroup,
    selectedFolderId,
    statusFilter,
    starFilter,
    flagFilters,
    selectedProfile,
    timeWindow,
    sortBy,
    todayStr,
  ]);

  // Match count for time window
  const timeWindowMatchCount = useMemo(() => {
    if (!timeWindow.enabled) return 0;
    return pwas.filter((p) => matchesAccessTimeWindow(p, timeWindow, todayStr)).length;
  }, [pwas, timeWindow, todayStr]);

  // Chrome profile filter summary options
  const profileSummary = useMemo(() => {
    return buildChromeProfileFilterOptions(pwas, chromeProfiles);
  }, [pwas, chromeProfiles]);

  // Flag & Folder breakdowns for ControlToolbar
  const flagBreakdown = useMemo(() => countPWAFlagBreakdown(pwas, todayStr), [pwas, todayStr]);
  const flagCounts = useMemo(() => countPWAFlags(pwas, todayStr), [pwas, todayStr]);

  const { folderItemCounts, unfiledCount } = useMemo(() => {
    const counts: Record<string, number> = {};
    const validFolderIds = new Set(folders.map((f) => f.id));
    folders.forEach((f) => {
      counts[f.id] = getFolderStats(folders, pwas, f.id, todayStr).totalCount;
    });
    const unfiled = pwas.filter((p) => !p.folderId || !validFolderIds.has(p.folderId)).length;
    return { folderItemCounts: counts, unfiledCount: unfiled };
  }, [folders, pwas, todayStr]);

  const sameProfileDedupePlan = useMemo(() => findSameProfileDuplicateGroups(pwas), [pwas]);

  // Selection handlers (respecting visual group order + shift/ctrl modifiers)
  const orderedSelectableIds = useMemo(
    () => getVisuallyOrderedPWAIds(filteredPwas, groupByGroup),
    [filteredPwas, groupByGroup]
  );

  const handleToggleSelectPwa = useCallback(
    (
      id: string,
      modifiers:
        | boolean
        | { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; fromCheckbox?: boolean } = false
    ) => {
      const modObj =
        typeof modifiers === 'boolean'
          ? { shiftKey: modifiers, ctrlKey: false, metaKey: false, fromCheckbox: true }
          : modifiers;

      setSelectedPwaIds((prev) => {
        const res = computeCardSelection(
          prev,
          lastSelectedId,
          id,
          orderedSelectableIds,
          modObj
        );
        setLastSelectedId(res.lastSelectedId);
        return res.selectedIds;
      });
    },
    [orderedSelectableIds, lastSelectedId]
  );

  const handleSelectAll = useCallback(() => {
    if (
      filteredPwas.length > 0 &&
      filteredPwas.every((p) => selectedPwaIds.has(p.id))
    ) {
      setSelectedPwaIds(new Set());
    } else {
      setSelectedPwaIds(new Set(filteredPwas.map((p) => p.id)));
    }
  }, [filteredPwas, selectedPwaIds]);

  const selectedPwaItems = useMemo(
    () => pwas.filter((p) => selectedPwaIds.has(p.id)),
    [pwas, selectedPwaIds]
  );

  // Single-item handlers shared across views
  const handleLaunchPwa = useCallback(
    async (item: PWAItem) => {
      try {
        await fetch(`/api/pwas/${encodeURIComponent(item.id)}/launch`, { method: 'POST' });
        await loadData(true);
      } catch (e) {
        console.error(e);
      }
    },
    [loadData]
  );

  const handleToggleStatusPwa = useCallback(
    async (item: PWAItem) => {
      const accessed = isAccessedToday(item.lastAccessedDate, todayStr);
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lastAccessedDate: accessed ? null : formatDateToLocalLogIso(new Date()),
        }),
      });
      await loadData(true);
    },
    [todayStr, loadData]
  );

  const handleUpdateNotePwa = useCallback(
    async (item: PWAItem, newNote: string) => {
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: newNote }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleTogglePinPwa = useCallback(
    async (item: PWAItem) => {
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: !item.pinned }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleSetRatingPwa = useCallback(
    async (item: PWAItem, rating: number) => {
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleToggleFlagPwa = useCallback(
    async (item: PWAItem, flag: DailyFlagKey, nextState?: DailyFlagState | null) => {
      const updated = togglePWAFlag(item, flag, todayStr, nextState);
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flags: updated.flags || {} }),
      });
      await loadData(true);
    },
    [todayStr, loadData]
  );

  const handleUpdateMoneyDatePwa = useCallback(
    async (item: PWAItem, moneyDate: string) => {
      const updated = updatePWAMoneyDate(item, moneyDate);
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flags: updated.flags || {} }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleRefreshIconPwa = useCallback(
    async (item: PWAItem) => {
      setActivityStatus((s) => ({
        ...s,
        isUpdatingIcons: true,
        iconsLabel: `Atualizando ícone de ${item.name}...`,
      }));
      try {
        await fetch('/api/pwas/refresh-icons', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [item.id] }),
        });
        await loadData(true);
      } finally {
        setActivityStatus((s) => ({ ...s, isUpdatingIcons: false, iconsLabel: null }));
      }
    },
    [loadData]
  );

  const handleSaveCustomIconPwa = useCallback(
    async (item: PWAItem, iconDataUrl: string) => {
      await fetch(`/api/pwas/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ icon: iconDataUrl }),
      });
      await loadData(true);
    },
    [loadData]
  );

  const handleMoveToFolder = useCallback(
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

  const requestDeleteSingle = useCallback(
    (id: string) => {
      const target = pwas.find((p) => p.id === id);
      if (!target) return;
      setDeleteConfirmState({ items: [target], mode: 'delete' });
    },
    [pwas]
  );

  const requestDeleteSelected = useCallback(() => {
    if (selectedPwaItems.length === 0) return;
    setDeleteConfirmState({ items: selectedPwaItems, mode: 'delete' });
  }, [selectedPwaItems]);

  const requestDedupeSameProfile = useCallback(() => {
    if (sameProfileDedupePlan.totalDuplicates === 0) {
      showToast('Nenhuma duplicada dentro do mesmo perfil encontrada.', 'info');
      return;
    }
    const dedupeGroups: DedupePreviewGroup[] = sameProfileDedupePlan.groups.map((g) => ({
      profileLabel: g.profileLabel,
      keeper: g.keeper,
      duplicates: g.duplicates,
    }));
    setDeleteConfirmState({
      items: sameProfileDedupePlan.duplicateItems,
      mode: 'dedupe',
      dedupeGroups,
    });
  }, [sameProfileDedupePlan, showToast]);

  const handleConfirmDeleteOrDedupe = useCallback(async () => {
    if (!deleteConfirmState) return;
    const { items: targetItems, mode } = deleteConfirmState;
    const ids = targetItems.map((i) => i.id);
    setDeleteConfirmState(null);

    try {
      if (mode === 'dedupe') {
        for (const keeper of sameProfileDedupePlan.updatedKeepers) {
          await fetch(`/api/pwas/${encodeURIComponent(keeper.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              notes: keeper.notes,
              rating: keeper.rating,
              flags: keeper.flags,
              accessCount: keeper.accessCount,
              lastAccessedDate: keeper.lastAccessedDate,
              accessHistory: keeper.accessHistory,
              accessLogs: keeper.accessLogs,
            }),
          });
        }
      }

      if (ids.length === 1 && mode === 'delete') {
        await fetch(`/api/pwas/${encodeURIComponent(ids[0])}`, { method: 'DELETE' });
      } else if (ids.length > 0) {
        await fetch('/api/pwas/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        });
      }

      setSelectedPwaIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      await loadData(true);
      showToast(
        mode === 'dedupe'
          ? `${ids.length} duplicada(s) consolidada(s) e removida(s).`
          : `${ids.length} PWA(s) removida(s).`,
        'success'
      );
    } catch (e) {
      console.error(e);
      showToast('Falha ao excluir itens selecionados.', 'error');
    }
  }, [deleteConfirmState, sameProfileDedupePlan.updatedKeepers, loadData, showToast]);

  // Bulk action handlers
  const handleBulkStatus = useCallback(
    async (mode: 'accessed' | 'pending' | 'toggle') => {
      if (selectedPwaIds.size === 0) return;
      await fetch('/api/pwas/batch-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedPwaIds), mode }),
      });
      await loadData(true);
    },
    [selectedPwaIds, loadData]
  );

  const handleBulkRating = useCallback(
    async (rating: number) => {
      if (selectedPwaIds.size === 0) return;
      await fetch('/api/pwas/batch-rating', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedPwaIds), rating }),
      });
      await loadData(true);
    },
    [selectedPwaIds, loadData]
  );

  const handleBulkSetDailyFlag = useCallback(
    async (flag: DailyFlagKey, activeOrState: boolean | DailyFlagState | null) => {
      if (selectedPwaIds.size === 0) return;
      await fetch('/api/pwas/batch-flags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: Array.from(selectedPwaIds),
          flag,
          state: activeOrState,
        }),
      });
      await loadData(true);
    },
    [selectedPwaIds, loadData]
  );

  const handleBulkClearFlags = useCallback(
    async (options: { clearDaily?: boolean; clearMoneyDate?: boolean } = { clearDaily: true, clearMoneyDate: true }) => {
      if (selectedPwaIds.size === 0) return;
      await fetch('/api/pwas/batch-flags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: Array.from(selectedPwaIds),
          clearDaily: options.clearDaily !== false,
          clearMoneyDate: Boolean(options.clearMoneyDate),
        }),
      });
      await loadData(true);
    },
    [selectedPwaIds, loadData]
  );

  const handleBulkRefreshIcons = useCallback(async () => {
    const ids = Array.from(selectedPwaIds);
    if (ids.length === 0) return;
    setActivityStatus((s) => ({
      ...s,
      isUpdatingIcons: true,
      iconsLabel: `Atualizando ${ids.length} ícone(s)...`,
    }));
    try {
      await fetch('/api/pwas/refresh-icons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      await loadData(true);
    } finally {
      setActivityStatus((s) => ({ ...s, isUpdatingIcons: false, iconsLabel: null }));
    }
  }, [selectedPwaIds, loadData]);

  const handleBulkProfileChange = useCallback(
    async (profileDirectory: string | null) => {
      if (selectedPwaIds.size === 0) return;
      try {
        const res = await fetch('/api/pwas/bulk-profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: Array.from(selectedPwaIds), profileDirectory }),
        });
        if (res.ok) {
          await loadData(true);
        }
      } catch (e) {
        console.error(e);
      }
    },
    [selectedPwaIds, loadData]
  );

  const handleBulkAssignGroup = useCallback(
    async (groupName: string) => {
      if (selectedPwaIds.size === 0) return;
      await fetch('/api/pwas/batch-group', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedPwaIds), group: groupName }),
      });
      await loadData(true);
    },
    [selectedPwaIds, loadData]
  );

  const handleCreateAndAssignFolder = useCallback(
    async (folderName: string) => {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: folderName }),
      });
      if (res.ok) {
        const data = await res.json();
        const newFolderId = data?.folder?.id || null;
        if (newFolderId && selectedPwaIds.size > 0) {
          await handleMoveToFolder(Array.from(selectedPwaIds), newFolderId);
        } else {
          await loadData(true);
        }
      }
    },
    [selectedPwaIds, handleMoveToFolder, loadData]
  );

  const launchWorkSessionWithIds = useCallback(
    async (targetIds: string[]) => {
      if (targetIds.length === 0) {
        showToast('Selecione pelo menos uma PWA para iniciar a sessão de trabalho.', 'error');
        return;
      }
      try {
        setActivityStatus((s) => ({
          ...s,
          isExecuting: true,
          executingLabel: 'Iniciando sessão de trabalho...',
        }));
        const res = await fetch('/api/work-sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pwaIds: targetIds }),
        });
        const data = await res.json();
        if (res.ok && data.session) {
          setActiveSession(data.session);
          if (data.launchedNative) {
            showToast(
              `Sessão aberta em nova janela do Chrome (${data.session.profileDirectory}).`,
              'success'
            );
          } else {
            openWorkSessionView(data.session.id);
          }
        } else {
          showToast(data.error || 'Falha ao iniciar a sessão de trabalho.', 'error');
        }
      } catch (e) {
        console.error(e);
        showToast('Erro de conexão ao iniciar sessão de trabalho.', 'error');
      } finally {
        setActivityStatus((s) => ({ ...s, isExecuting: false, executingLabel: null }));
      }
    },
    [openWorkSessionView, showToast]
  );

  const handleStartWorkSession = useCallback(
    async (selectedOnly: boolean = true) => {
      const targetIds =
        selectedOnly && selectedPwaIds.size > 0
          ? Array.from(selectedPwaIds)
          : filteredPwas.map((p) => p.id);
      if (targetIds.length === 0) {
        showToast('Selecione pelo menos uma PWA para iniciar a sessão de trabalho.', 'error');
        return;
      }
      const pwaById = new Map(pwas.map((p) => [p.id, p]));
      const targetItems = targetIds.map((id) => pwaById.get(id)).filter((p): p is PWAItem => Boolean(p));
      const profileAnalysis = analyzeSelectionProfiles(targetItems);
      if (!profileAnalysis.valid && profileAnalysis.profiles.length > 1) {
        setMixedProfileModal({ profiles: profileAnalysis.profiles });
        return;
      }
      await launchWorkSessionWithIds(targetIds);
    },
    [selectedPwaIds, filteredPwas, pwas, showToast, launchWorkSessionWithIds]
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

  const handleToggleFlagFilter = useCallback((flag: FlagFilterKey) => {
    setFlagFilters((prev) =>
      prev.includes(flag) ? prev.filter((f) => f !== flag) : [...prev, flag]
    );
  }, []);

  const handleImportMarkdownFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const result = applyMarkdownAccessUpdates(pwas, text, { todayStr });
        if (result.matchedCount === 0) {
          showToast('Nenhuma PWA correspondente encontrada no arquivo Markdown.', 'error');
          return;
        }
        for (const updated of result.updatedItems) {
          await fetch(`/api/pwas/${encodeURIComponent(updated.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              lastAccessedDate: updated.lastAccessedDate ?? null,
              accessCount: updated.accessCount,
              accessLogs: updated.accessLogs,
              accessHistory: updated.accessHistory,
              profileDirectory: updated.profileDirectory ?? null,
            }),
          });
        }
        await loadData(true);
        showToast(
          `Markdown aplicado: ${result.markedAccessedCount} acessada(s), ${result.markedPendingCount} pendente(s).`,
          'success'
        );
      } catch (e) {
        console.error(e);
        showToast('Falha ao importar marcações do arquivo Markdown.', 'error');
      }
    },
    [pwas, todayStr, loadData, showToast]
  );

  const todayDisplay = useMemo(
    () =>
      new Date().toLocaleDateString('pt-BR', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
      }),
    []
  );

  // Dedicated Work Session view mode
  if (showWorkPage && (urlSessionId || (activeSession && activeSession.status === 'active'))) {
    const targetSessionId = urlSessionId || activeSession?.id || '';
    return (
      <ErrorBoundary>
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#0d0e12] text-neutral-300 flex items-center justify-center text-sm">
              Abrindo Página de Trabalho...
            </div>
          }
        >
          <WorkSessionPage
            sessionId={targetSessionId}
            items={pwas}
            folders={folders}
            existingGroups={groups}
            availableProfiles={chromeProfiles}
            onRefreshState={refreshStateSilent}
            onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
            onBackToHub={closeWorkSessionView}
          />
          {isExtensionModalOpen && (
            <ExtensionControlsModal
              isOpen={isExtensionModalOpen}
              onClose={() => setIsExtensionModalOpen(false)}
            />
          )}
        </Suspense>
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
              setActivityStatus((s) => ({
                ...s,
                isExecuting: true,
                executingLabel: 'Importando PWAs...',
              }));
              const res = await fetch('/api/desktop/upload', {
                method: 'POST',
                body: formData,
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
          onRefreshAllIcons={async () => {
            try {
              setActivityStatus((s) => ({
                ...s,
                isUpdatingIcons: true,
                iconsLabel: 'Atualizando ícones...',
              }));
              await fetch('/api/pwas/refresh-icons', { method: 'POST' });
              await loadData(true);
            } catch (e) {
              console.error(e);
            } finally {
              setActivityStatus((s) => ({ ...s, isUpdatingIcons: false, iconsLabel: null }));
            }
          }}
          onRescanLocalPWAs={async () => {
            try {
              setActivityStatus((s) => ({
                ...s,
                isRunningScript: true,
                scriptLabel: 'Buscando apps do Chrome...',
              }));
              await fetch('/api/desktop/rescan', { method: 'POST' });
              await loadData(true);
            } catch (e) {
              console.error(e);
            } finally {
              setActivityStatus((s) => ({ ...s, isRunningScript: false, scriptLabel: null }));
            }
          }}
          onSelectMarkdownStatusFile={(file) => void handleImportMarkdownFile(file)}
          onRemoveSameProfileDuplicates={requestDedupeSameProfile}
          sameProfileDuplicatesCount={sameProfileDedupePlan.totalDuplicates}
          onOpenExtensionControls={() => setIsExtensionModalOpen(true)}
          activityStatus={activityStatus}
        />

        {/* Non-blocking feedback toast */}
        {toastNotice && (
          <div
            role="status"
            className={`mx-4 mt-2 px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs ${
              toastNotice.tone === 'error'
                ? 'bg-rose-950/70 border-rose-500/40 text-rose-200'
                : toastNotice.tone === 'success'
                ? 'bg-emerald-950/70 border-emerald-500/40 text-emerald-200'
                : 'bg-sky-950/70 border-sky-500/40 text-sky-200'
            }`}
          >
            <span className="flex items-center gap-2">
              {toastNotice.tone === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{toastNotice.text}</span>
            </span>
            <button
              type="button"
              onClick={() => setToastNotice(null)}
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
              aria-label="Fechar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* ControlToolbar */}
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
          onFolderChange={(folderId) =>
            setSelectedFolderId(folderId === 'all' || !folderId ? null : folderId)
          }
          onOpenFolderManager={() => setIsFolderManagerOpen(true)}
          onDropPwaOnFolder={(pwaIds, targetFolderId) =>
            void handleMoveToFolder(pwaIds, targetFolderId)
          }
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
          onToggleFlagFilter={handleToggleFlagFilter}
          onClearFlagFilters={() => setFlagFilters([])}
          timeWindow={timeWindow}
          onTimeWindowChange={setTimeWindow}
          timeWindowMatchCount={timeWindowMatchCount}
          density={viewDensity}
          onDensityChange={setViewDensity}
          sortBy={sortBy}
          onSortByChange={setSortBy}
          totalCount={stats.total}
          pendingCount={stats.pendingTodayCount}
          accessedCount={stats.accessedTodayCount}
          groupByGroup={groupByGroup}
          onToggleGroupByGroup={() => setGroupByGroup((v) => !v)}
          selectedCount={selectedPwaIds.size}
          selectableCount={filteredPwas.length}
          allSelected={
            filteredPwas.length > 0 && filteredPwas.every((p) => selectedPwaIds.has(p.id))
          }
          onToggleSelectAll={handleSelectAll}
          onDeselectAll={() => setSelectedPwaIds(new Set())}
          onBulkSetRating={(rating) => void handleBulkRating(rating)}
          onBulkSetStatus={(mode) => void handleBulkStatus(mode)}
          onBulkSetProfile={handleBulkProfileChange}
          onBulkSetDailyFlag={(flag, state) => void handleBulkSetDailyFlag(flag, state)}
          onBulkClearFlags={() =>
            void handleBulkClearFlags({ clearDaily: true, clearMoneyDate: true })
          }
          onBulkRefreshIcons={() => void handleBulkRefreshIcons()}
          onBulkRemoveDuplicates={requestDedupeSameProfile}
          sameProfileDuplicatesCount={sameProfileDedupePlan.totalDuplicates}
          onBulkOpenEdit={() => setIsBatchEditOpen(true)}
          onBulkDelete={requestDeleteSelected}
          onStartWorkSession={() => void handleStartWorkSession(true)}
        />

        {/* Active Work Session notification banner */}
        {activeSession && activeSession.status === 'active' && (
          <div
            data-testid="active-session-banner"
            className="mx-4 mt-2 px-3 py-2 rounded-lg bg-emerald-950/40 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-200"
          >
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-semibold text-emerald-300">Sessão de Trabalho Ativa:</span>
              <span className="text-neutral-300">
                Perfil <strong className="text-white">{activeSession.profileDirectory}</strong> •{' '}
                {activeSession.items.filter((i) => i.status === 'accessed').length} de{' '}
                {activeSession.items.length} acessadas
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openWorkSessionView(activeSession.id)}
                className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-bold transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                <span>Abrir Página de Trabalho</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  await fetch(
                    `/api/work-sessions/${encodeURIComponent(activeSession.id)}/end`,
                    { method: 'POST' }
                  );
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

        {/* Main Content Area (extra bottom padding when BatchActionsBar is visible) */}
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
              onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
              onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
              onLaunch={(item) => void handleLaunchPwa(item)}
              onToggleStatus={(item) => void handleToggleStatusPwa(item)}
              onUpdateNote={(item, newNote) => void handleUpdateNotePwa(item, newNote)}
              onToggleFlag={(item, flag, st) => void handleToggleFlagPwa(item, flag, st)}
              onUpdateMoneyDate={(item, dt) => void handleUpdateMoneyDatePwa(item, dt)}
              onTogglePin={(item) => void handleTogglePinPwa(item)}
              onSetRating={(item, rating) => void handleSetRatingPwa(item, rating)}
              onEdit={(item) => setEditingPwa(item)}
              onClone={(item) => setCloningPwa(item)}
              onDelete={requestDeleteSingle}
              onRefreshIcon={(item) => void handleRefreshIconPwa(item)}
              onSaveCustomIcon={(item, iconUrl) => void handleSaveCustomIconPwa(item, iconUrl)}
              onMoveToFolder={(ids, folderId) => void handleMoveToFolder(ids, folderId)}
              onViewHistory={(item) => setHistoryPwa(item)}
            />
          ) : viewDensity === 'mini-cards' ? (
            <Suspense fallback={<div className="py-12 text-center text-xs text-neutral-500">Carregando visualização...</div>}>
              <MiniCardsView
                items={filteredPwas}
                todayStr={todayStr}
                selectedIds={selectedPwaIds}
                onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
                onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
                onLaunch={(item) => void handleLaunchPwa(item)}
              />
            </Suspense>
          ) : viewDensity === 'dense-grid' ? (
            <Suspense fallback={<div className="py-12 text-center text-xs text-neutral-500">Carregando visualização...</div>}>
              <DenseGridView
                items={filteredPwas}
                todayStr={todayStr}
                selectedIds={selectedPwaIds}
                onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
                onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
                onLaunch={(item) => void handleLaunchPwa(item)}
                onToggleStatus={(item) => void handleToggleStatusPwa(item)}
                onUpdateNote={(item, newNote) => void handleUpdateNotePwa(item, newNote)}
                onToggleFlag={(item, flag, st) => void handleToggleFlagPwa(item, flag, st)}
                onUpdateMoneyDate={(item, dt) => void handleUpdateMoneyDatePwa(item, dt)}
                onTogglePin={(item) => void handleTogglePinPwa(item)}
                onSetRating={(item, rating) => void handleSetRatingPwa(item, rating)}
                onEdit={(item) => setEditingPwa(item)}
                onClone={(item) => setCloningPwa(item)}
                onDelete={requestDeleteSingle}
              />
            </Suspense>
          ) : viewDensity === 'compact-table' ? (
            <Suspense fallback={<div className="py-12 text-center text-xs text-neutral-500">Carregando tabela...</div>}>
              <CompactTableView
                items={filteredPwas}
                todayStr={todayStr}
                folders={folders}
                selectedIds={selectedPwaIds}
                onToggleSelect={(id) => handleToggleSelectPwa(id, false)}
                onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
                onLaunch={(item) => void handleLaunchPwa(item)}
                onToggleStatus={(item) => void handleToggleStatusPwa(item)}
                onUpdateNote={(item, newNote) => void handleUpdateNotePwa(item, newNote)}
                onToggleFlag={(item, flag, st) => void handleToggleFlagPwa(item, flag, st)}
                onUpdateMoneyDate={(item, dt) => void handleUpdateMoneyDatePwa(item, dt)}
                onTogglePin={(item) => void handleTogglePinPwa(item)}
                onSetRating={(item, rating) => void handleSetRatingPwa(item, rating)}
                onEdit={(item) => setEditingPwa(item)}
                onClone={(item) => setCloningPwa(item)}
                onDelete={requestDeleteSingle}
                onViewHistory={(item) => setHistoryPwa(item)}
              />
            </Suspense>
          ) : (
            <Suspense fallback={<div className="py-12 text-center text-xs text-neutral-500">Carregando pastas...</div>}>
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
                onSelectCard={(id, mods) => handleToggleSelectPwa(id, mods)}
                onToggleSelectAll={handleSelectAll}
                onLaunch={(item) => void handleLaunchPwa(item)}
                onToggleStatus={(item) => void handleToggleStatusPwa(item)}
                onUpdateNote={(item, newNote) => void handleUpdateNotePwa(item, newNote)}
                onToggleFlag={(item, flag, st) => void handleToggleFlagPwa(item, flag, st)}
                onUpdateMoneyDate={(item, dt) => void handleUpdateMoneyDatePwa(item, dt)}
                onTogglePin={(item) => void handleTogglePinPwa(item)}
                onSetRating={(item, rating) => void handleSetRatingPwa(item, rating)}
                onEdit={(item) => setEditingPwa(item)}
                onClone={(item) => setCloningPwa(item)}
                onDelete={requestDeleteSingle}
                onRefreshIcon={(item) => void handleRefreshIconPwa(item)}
                onSaveCustomIcon={(item, iconUrl) => void handleSaveCustomIconPwa(item, iconUrl)}
                onMoveToFolder={(ids, folderId) => void handleMoveToFolder(ids, folderId)}
                onCreateFolder={async (name, color, parentId) => {
                  await fetch('/api/folders', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name, color, parentId }),
                  });
                  await loadData(true);
                }}
                onDeleteFolder={async (folderId) => {
                  await fetch(`/api/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });
                  await loadData(true);
                }}
                onOpenFolderManager={() => setIsFolderManagerOpen(true)}
                onOpenQuickAssign={(folderId) => {
                  const folder = folders.find((f) => f.id === folderId) || null;
                  setQuickAssignFolder(folder);
                }}
                onViewHistory={(item) => setHistoryPwa(item)}
              />
            </Suspense>
          )}
        </main>

        {/* Restored Contextual Bottom Batch Actions Bar */}
        <BatchActionsBar
          selectedCount={selectedPwaIds.size}
          totalCount={filteredPwas.length}
          allSelected={
            filteredPwas.length > 0 && filteredPwas.every((p) => selectedPwaIds.has(p.id))
          }
          onToggleSelectAll={handleSelectAll}
          onDeselectAll={() => setSelectedPwaIds(new Set())}
          onBatchSetStatus={(mode) => void handleBulkStatus(mode)}
          onBatchSetRating={(rating) => void handleBulkRating(rating)}
          onBatchSetDailyFlag={(flag, state) => void handleBulkSetDailyFlag(flag, state)}
          onBatchClearFlags={(opts) => void handleBulkClearFlags(opts)}
          onBatchRefreshIcons={() => void handleBulkRefreshIcons()}
          onBatchEdit={() => setIsBatchEditOpen(true)}
          onBatchDelete={requestDeleteSelected}
          onBatchAssignGroup={(grp) => void handleBulkAssignGroup(grp)}
          onBatchAssignFolder={(folderId) =>
            void handleMoveToFolder(Array.from(selectedPwaIds), folderId)
          }
          onCreateAndAssignFolder={(name) => void handleCreateAndAssignFolder(name)}
          onBatchSetProfile={(prof) => void handleBulkProfileChange(prof)}
          onBatchExtractUrls={() =>
            extractPWAsToMarkdown(pwas, selectedPwaIds, chromeProfiles)
          }
          onStartWorkSession={() => void handleStartWorkSession(true)}
          existingGroups={groups}
          folders={folders}
          availableProfiles={chromeProfiles}
        />

        {/* Floating Work Menu on main Hub if session is active */}
        <Suspense fallback={null}>
        {activeSession && activeSession.status === 'active' && (
          <FloatingWorkMenu
            session={activeSession}
            currentPwa={
              pwas.find((p) => p.id === activeSession.items[activeSession.currentIndex]?.pwaId) ||
              null
            }
            folders={folders}
            existingGroups={groups}
            availableProfiles={chromeProfiles}
            extensionConfig={extensionConfig}
            onNavigate={async (action) => {
              if (action === 'list') {
                await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/navigate`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'list' }),
                });
                openWorkSessionView(activeSession.id);
                return;
              }
              await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/navigate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action }),
              });
              await loadData(true);
            }}
            onEndSession={async () => {
              await fetch(`/api/work-sessions/${encodeURIComponent(activeSession.id)}/end`, {
                method: 'POST',
              });
              setActiveSession(null);
              await loadData(true);
            }}
            onPatchPwa={async (pwaId, patch) => {
              await fetch(`/api/pwas/${encodeURIComponent(pwaId)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
              });
              await loadData(true);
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
              await fetch(`/api/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });
              await loadData(true);
            }}
            onUpdateExtensionConfig={async (nextCfg) => {
              setExtensionConfig(nextCfg);
              await fetch('/api/extension/config', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ config: nextCfg }),
              });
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
              await fetch(`/api/pwas/${encodeURIComponent(editingPwa.id)}`, {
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
              setIsBackupModalOpen(false);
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
              await loadData(true);
            }}
            onRenameFolder={async (folderId, newName, newColor) => {
              await fetch(`/api/folders/${encodeURIComponent(folderId)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName, color: newColor }),
              });
              await loadData(true);
            }}
            onDeleteFolder={async (folderId) => {
              await fetch(`/api/folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });
              await loadData(true);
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
              const res = await fetch(
                `/api/pwas/${encodeURIComponent(item.id)}/sync-history`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ profileOverride }),
                }
              );
              const data = await res.json().catch(() => ({}));
              await loadData(true);
              return {
                historyFound: Boolean(data?.historyFound),
                chromeVisitsCount: Number(data?.chromeVisitsCount || 0),
                profileDirectory: data?.profileDirectory || profileOverride || item.profileDirectory || '',
                reason: data?.reason || null,
              };
            }}
          />
        )}

        {quickAssignFolder && (
          <QuickAssignFolderModal
            isOpen={Boolean(quickAssignFolder)}
            onClose={() => setQuickAssignFolder(null)}
            targetFolder={quickAssignFolder}
            allFolders={folders}
            items={pwas}
            onAssignPWAs={(pwaIds, targetFolderId) =>
              void handleMoveToFolder(pwaIds, targetFolderId)
            }
          />
        )}

        {deleteConfirmState && (
          <DeleteConfirmModal
            isOpen={Boolean(deleteConfirmState)}
            itemsToDelete={deleteConfirmState.items}
            mode={deleteConfirmState.mode}
            dedupeGroups={deleteConfirmState.dedupeGroups}
            onConfirm={() => void handleConfirmDeleteOrDedupe()}
            onClose={() => setDeleteConfirmState(null)}
          />
        )}

        {mixedProfileModal && (
          <div
            data-testid="mixed-profile-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mixed-profile-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
          >
            <div className="w-full max-w-md rounded-xl border border-teal-500/35 bg-[#101319] shadow-2xl p-4 space-y-3 text-xs text-slate-200">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 id="mixed-profile-title" className="text-sm font-bold text-white">
                    Perfis diferentes na seleção
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                    A sessão abre uma janela única no Chrome. Escolha qual perfil manter e desselecione os itens divergentes.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMixedProfileModal(null)}
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                  aria-label="Fechar aviso de perfis mistos"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2 max-h-64 overflow-y-auto">
                {mixedProfileModal.profiles.map((grp) => (
                  <div
                    key={grp.profileDirectory}
                    data-testid={`mixed-profile-option-${grp.profileDirectory}`}
                    className="p-2.5 rounded-lg border border-white/10 bg-[#161b24] flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-teal-300">
                        {grp.profileDirectory}
                      </span>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {grp.count} {grp.count === 1 ? 'PWA' : 'PWAs'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {grp.names.slice(0, 4).join(', ')}
                      {grp.names.length > 4 ? ` +${grp.names.length - 4}` : ''}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        data-testid={`trim-to-profile-${grp.profileDirectory}`}
                        onClick={() => {
                          setSelectedPwaIds(new Set(grp.pwaIds));
                          setMixedProfileModal(null);
                          showToast(
                            `Seleção filtrada para ${grp.profileDirectory} (${grp.count} ${grp.count === 1 ? 'item' : 'itens'}).`,
                            'info'
                          );
                        }}
                        className="flex-1 h-7 px-2.5 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 font-medium cursor-pointer"
                      >
                        Desselecionar divergentes
                      </button>
                      <button
                        type="button"
                        data-testid={`trim-and-start-${grp.profileDirectory}`}
                        onClick={() => {
                          setSelectedPwaIds(new Set(grp.pwaIds));
                          setMixedProfileModal(null);
                          void launchWorkSessionWithIds(grp.pwaIds);
                        }}
                        className="flex-1 h-7 px-2.5 rounded bg-teal-400 hover:bg-teal-300 text-slate-950 font-bold cursor-pointer"
                      >
                        Manter e Iniciar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        </Suspense>
      </div>
    </ErrorBoundary>
  );
}

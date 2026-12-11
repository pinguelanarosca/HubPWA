import React, { useRef, useEffect, useState, useMemo } from 'react';
import {
  Search,
  X,
  List,
  Rows3,
  Folder,
  Star,
  StarOff,
  Settings,
  FolderOpen,
  FolderPlus,
  CheckSquare,
  Square,
  Layers,
  ChevronDown,
  CheckCircle2,
  Clock,
  Image as ImageIcon,
  Edit3,
  Trash2,
  Eraser,
  Check,
  LayoutGrid,
  User,
  Copy,
  Play,
} from 'lucide-react';
import {
  AccessTimeWindowFilter,
  DailyFlagKey,
  DailyFlagState,
  FlagFilterKey,
  PWAFolder,
  SortOption,
  StatusFilter,
  StarFilter,
  ViewDensity,
} from '../types/pwa';
import { getGroupTheme, GROUP_COLOR_THEMES } from '../utils/groupLogic';
import { flattenFoldersHierarchy } from '../utils/folderLogic';
import {
  ChromeProfileFilterSummary,
  ChromeProfileOption,
  PWAFlagBreakdown,
  formatChromeProfileDisplay,
} from '../utils/pwaLogic';
import { buildRelativeTimeWindow } from '../utils/historyLogic';
import { DAILY_FLAG_META } from './PWAFlagsControl';

interface ControlToolbarProps {
  search: string;
  onSearchChange: (val: string) => void;
  selectedGroup: string;
  onGroupChange: (group: string) => void;
  groups: string[];
  groupConfigs?: Record<string, string>;
  groupColors?: Record<string, string>;
  onOpenGroupManager?: () => void;
  folders?: PWAFolder[];
  selectedFolder?: string;
  onFolderChange?: (folderId: string) => void;
  onOpenFolderManager?: () => void;
  onDropPwaOnFolder?: (pwaIds: string[], targetFolderId: string | null) => void;
  unfiledCount?: number;
  folderItemCounts?: Record<string, number>;
  statusFilter: StatusFilter;
  onStatusFilterChange: (status: StatusFilter) => void;
  starFilter?: StarFilter;
  onStarFilterChange?: (star: StarFilter) => void;
  profileFilter?: string;
  onProfileFilterChange?: (profile: string) => void;
  profileSummary?: ChromeProfileFilterSummary;
  flagFilters?: FlagFilterKey[];
  flagCounts?: Record<'moneyDate' | DailyFlagKey, number>;
  flagBreakdown?: PWAFlagBreakdown;
  onToggleFlagFilter?: (flag: FlagFilterKey) => void;
  onClearFlagFilters?: () => void;
  timeWindow?: AccessTimeWindowFilter;
  onTimeWindowChange?: (next: AccessTimeWindowFilter) => void;
  timeWindowMatchCount?: number;
  density: ViewDensity;
  onDensityChange: (mode: ViewDensity) => void;
  sortBy?: SortOption;
  onSortByChange?: (sort: SortOption) => void;
  totalCount: number;
  pendingCount: number;
  accessedCount: number;
  groupByGroup?: boolean;
  onToggleGroupByGroup?: () => void;
  selectableCount?: number;
  selectedCount?: number;
  allSelected?: boolean;
  onToggleSelectAll?: () => void;
  onDeselectAll?: () => void;
  onBulkSetRating?: (rating: number) => void;
  onBulkSetStatus?: (mode: 'accessed' | 'pending') => void;
  onBulkSetProfile?: (profileDirectory: string | null) => void;
  availableProfiles?: ChromeProfileOption[];
  onBulkSetDailyFlag?: (flag: DailyFlagKey, activeOrState: boolean | DailyFlagState | null) => void;
  onBulkClearFlags?: () => void;
  onBulkRefreshIcons?: () => void;
  onBulkOpenEdit?: () => void;
  onBulkRemoveDuplicates?: () => void;
  sameProfileDuplicatesCount?: number;
  onBulkDelete?: () => void;
  onStartWorkSession?: () => void;
}

export const ControlToolbar: React.FC<ControlToolbarProps> = ({
  search,
  onSearchChange,
  selectedGroup,
  onGroupChange,
  groups,
  groupColors = {},
  onOpenGroupManager,
  folders = [],
  selectedFolder = 'all',
  onFolderChange,
  onOpenFolderManager,
  onDropPwaOnFolder,
  unfiledCount = 0,
  folderItemCounts = {},
  statusFilter,
  onStatusFilterChange,
  profileFilter = 'all',
  onProfileFilterChange,
  profileSummary,
  timeWindow,
  onTimeWindowChange,
  timeWindowMatchCount = 0,
  density,
  onDensityChange,
  totalCount,
  pendingCount,
  accessedCount,
  selectableCount = 0,
  selectedCount = 0,
  allSelected = false,
  onToggleSelectAll,
  onDeselectAll,
  onBulkSetRating,
  onBulkSetStatus,
  onBulkSetProfile,
  availableProfiles = [],
  onBulkSetDailyFlag,
  onBulkClearFlags,
  onBulkRefreshIcons,
  onBulkOpenEdit,
  onBulkRemoveDuplicates,
  sameProfileDuplicatesCount = 0,
  onBulkDelete,
  onStartWorkSession,
}) => {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bulkMenuRef = useRef<HTMLDivElement>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [isBulkMenuOpen, setIsBulkMenuOpen] = useState(false);
  const [isTimePanelOpen, setIsTimePanelOpen] = useState(false);

  const flatFolders = useMemo(() => flattenFoldersHierarchy(folders), [folders]);
  const bulkProfileChoices = availableProfiles;

  useEffect(() => {
    if (!isBulkMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (bulkMenuRef.current && !bulkMenuRef.current.contains(e.target as Node)) {
        setIsBulkMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsBulkMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [isBulkMenuOpen]);

  // Keyboard shortcut: '/' focuses search input
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleFolderDrop = (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    setDragOverFolderId(null);
    const pwaId = e.dataTransfer.getData('text/pwa-id');
    if (pwaId && onDropPwaOnFolder) {
      onDropPwaOnFolder([pwaId], targetFolderId);
    }
  };

  return (
    <div data-testid="control-toolbar" className="space-y-1">
      {/* Row 2: Search + Status + Chrome Profile + Time Window + View Modes + Selection + Em Massa */}
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Search Input */}
        <div className="relative flex-1 min-w-[140px]">
          <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            data-testid="search-input"
            type="text"
            value={search}
            onClick={() => {
              if (search) onSearchChange('');
            }}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Buscar nome, domínio ou notas... ( / )"
            title={
              search
                ? 'Clique no campo para limpar e digitar nova busca'
                : 'Buscar por nome, domínio ou anotações (atalho /)'
            }
            className="h-7 w-full bg-[#14161c] border border-white/[0.08] text-neutral-100 placeholder:text-neutral-500 text-xs rounded-md pl-8 pr-7 focus:outline-none focus:border-emerald-500/70 transition-colors"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              title="Limpar busca"
              aria-label="Limpar busca"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Status Filter Tabs: Todas, Pendentes, Acessadas */}
        <div
          className="h-7 inline-flex items-center p-0.5 bg-[#14161c] border border-white/[0.08] rounded-md text-[11px] font-medium notranslate shrink-0 tabular-nums"
          translate="no"
        >
          <button
            type="button"
            onClick={() => onStatusFilterChange('all')}
            className={`h-full px-2 rounded transition-colors whitespace-nowrap cursor-pointer ${
              statusFilter === 'all'
                ? 'bg-white/[0.1] text-white font-semibold'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            Todas ({totalCount})
          </button>

          <button
            type="button"
            onClick={() => onStatusFilterChange('pending')}
            className={`h-full inline-flex items-center gap-1.5 px-2 rounded transition-colors whitespace-nowrap cursor-pointer ${
              statusFilter === 'pending'
                ? 'bg-rose-500/15 text-rose-300 font-semibold'
                : 'text-neutral-400 hover:text-rose-300'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
            <span>Pendentes ({pendingCount})</span>
          </button>

          <button
            type="button"
            onClick={() => onStatusFilterChange('accessed')}
            className={`h-full inline-flex items-center gap-1.5 px-2 rounded transition-colors whitespace-nowrap cursor-pointer ${
              statusFilter === 'accessed'
                ? 'bg-emerald-500/15 text-emerald-300 font-semibold'
                : 'text-neutral-400 hover:text-emerald-300'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            <span>Acessadas ({accessedCount})</span>
          </button>
        </div>

        {/* Chrome Profile Filter */}
        {onProfileFilterChange && (
          <div className="relative flex items-center h-7 shrink-0">
            <User
              className={`w-3 h-3 absolute left-2 pointer-events-none ${
                profileFilter !== 'all' ? 'text-sky-300' : 'text-neutral-400'
              }`}
            />
            <select
              data-testid="profile-filter-select"
              value={profileFilter}
              onChange={(e) => onProfileFilterChange(e.target.value)}
              aria-label="Filtrar por perfil do Chrome"
              title="Filtrar PWAs pelo perfil do Google Chrome"
              className={`h-7 text-[11px] pl-6 pr-6 focus:outline-none focus:border-sky-500/70 appearance-none cursor-pointer border transition-colors ${
                profileFilter !== 'all'
                  ? 'bg-sky-500/12 border-sky-500/40 text-sky-200 font-semibold rounded-l-md'
                  : 'bg-[#14161c] border-white/[0.08] text-neutral-200 hover:border-white/15 rounded-md'
              }`}
            >
              <option value="all">Perfil Chrome (Todos)</option>
              {(profileSummary?.options || []).map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label} ({opt.count})
                </option>
              ))}
              {(profileSummary?.unassignedCount || 0) > 0 && (
                <option value="none">Sem perfil ({profileSummary?.unassignedCount})</option>
              )}
              {profileFilter !== 'all' &&
                profileFilter !== 'none' &&
                !(profileSummary?.options || []).some((opt) => opt.key === profileFilter) && (
                  <option value={profileFilter}>{profileFilter} (0)</option>
                )}
            </select>
            <ChevronDown
              className={`w-3 h-3 pointer-events-none absolute ${
                profileFilter !== 'all' ? 'right-7 text-sky-300' : 'right-2 text-neutral-500'
              }`}
            />
            {profileFilter !== 'all' && (
              <button
                type="button"
                data-testid="profile-filter-quick-clear"
                aria-label="Limpar filtro de perfil do Chrome"
                title="Mostrar todos os perfis do Chrome"
                onClick={() => onProfileFilterChange('all')}
                className="h-7 px-1.5 rounded-r-md bg-sky-500/12 hover:bg-rose-950/60 border border-l-0 border-sky-500/40 hover:border-rose-500/50 text-sky-300 hover:text-rose-200 transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* Time Window Filter */}
        {onTimeWindowChange && timeWindow && (
          <div className="inline-flex items-center h-7 shrink-0">
            <button
              type="button"
              data-testid="time-window-toggle-btn"
              aria-expanded={isTimePanelOpen || timeWindow.enabled}
              onClick={() => setIsTimePanelOpen((prev) => !prev)}
              title="Filtrar PWAs acessadas por janela de horário"
              className={`h-7 inline-flex items-center gap-1.5 px-2.5 text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                timeWindow.enabled
                  ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-200 font-semibold rounded-l-md'
                  : isTimePanelOpen
                  ? 'bg-[#1c1f28] border-white/20 text-white rounded-md'
                  : 'bg-[#14161c] hover:bg-[#1c1f28] border-white/[0.08] text-neutral-200 hover:text-white rounded-md'
              }`}
            >
              <Clock className={`w-3 h-3 ${timeWindow.enabled ? 'text-emerald-400' : 'text-neutral-400'}`} />
              <span className="tabular-nums">
                {timeWindow.enabled
                  ? `${timeWindow.dayScope === 'today' ? 'Hoje' : 'Qualquer dia'} ${timeWindow.startTime}–${timeWindow.endTime}`
                  : 'Janela Horário'}
              </span>
            </button>
            {timeWindow.enabled && (
              <button
                type="button"
                data-testid="time-window-quick-clear"
                aria-label="Limpar filtro de horário"
                title="Desativar filtro de horário"
                onClick={() => {
                  onTimeWindowChange({ ...timeWindow, enabled: false });
                  setIsTimePanelOpen(false);
                }}
                className="h-7 px-1.5 rounded-r-md bg-emerald-500/12 hover:bg-rose-950/60 border border-l-0 border-emerald-500/40 hover:border-rose-500/50 text-emerald-300 hover:text-rose-200 transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* View Modes: Cards, Mini Cards, Tabela */}
        <div className="h-7 inline-flex items-center p-0.5 bg-[#14161c] border border-white/[0.08] rounded-md gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onDensityChange('cards')}
            title="Visualização em Cards"
            aria-label="Cards"
            className={`h-full inline-flex items-center gap-1 px-2 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
              density === 'cards'
                ? 'bg-emerald-400 text-neutral-950 font-bold'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Rows3 className="w-3 h-3" />
            <span>Cards</span>
          </button>
          <button
            type="button"
            onClick={() => onDensityChange('mini-cards')}
            data-testid="view-mode-mini-cards"
            title="Visualização em Mini Cards"
            aria-label="Mini Cards"
            className={`h-full inline-flex items-center gap-1 px-2 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
              density === 'mini-cards'
                ? 'bg-emerald-400 text-neutral-950 font-bold'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <LayoutGrid className="w-3 h-3" />
            <span>Mini Cards</span>
          </button>
          <button
            type="button"
            onClick={() => onDensityChange('compact-table')}
            title="Visualização em Tabela"
            aria-label="Tabela"
            className={`h-full inline-flex items-center gap-1 px-2 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
              density === 'compact-table'
                ? 'bg-emerald-400 text-neutral-950 font-bold'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <List className="w-3 h-3" />
            <span>Tabela</span>
          </button>
        </div>

        {/* Select All + Selected Counter */}
        {selectableCount > 0 && onToggleSelectAll && (
          <div className="inline-flex items-center h-7 shrink-0">
            <button
              type="button"
              onClick={onToggleSelectAll}
              data-testid="toolbar-select-all-btn"
              aria-pressed={allSelected}
              title={
                allSelected
                  ? 'Desmarcar todas as PWAs visíveis neste escopo'
                  : 'Selecionar todas as PWAs visíveis neste escopo'
              }
              className={`h-7 inline-flex items-center gap-1.5 px-2.5 text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                allSelected || selectedCount > 0
                  ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-200 font-semibold'
                  : 'bg-[#14161c] hover:bg-[#1c1f28] border-white/[0.08] text-neutral-200 hover:text-white'
              } ${selectedCount > 0 && onDeselectAll ? 'rounded-l-md' : 'rounded-md'}`}
            >
              {allSelected ? (
                <CheckSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <Square className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
              )}
              <span>{allSelected ? 'Desmarcar tudo' : 'Selecionar tudo'}</span>
              <span
                data-testid="toolbar-selected-counter"
                className={`px-1 py-0 rounded font-mono text-[10px] ${
                  selectedCount > 0
                    ? 'bg-emerald-400/20 text-emerald-300 font-bold'
                    : 'text-neutral-400'
                }`}
              >
                {selectedCount > 0 ? `${selectedCount}/${selectableCount}` : selectableCount}
              </span>
            </button>
            {selectedCount > 0 && onDeselectAll && (
              <button
                type="button"
                data-testid="toolbar-clear-selection-btn"
                onClick={onDeselectAll}
                title="Limpar seleção atual"
                aria-label="Limpar seleção atual"
                className="h-7 px-1.5 rounded-r-md bg-emerald-500/12 hover:bg-rose-950/60 border border-l-0 border-emerald-500/40 hover:border-rose-500/50 text-emerald-300 hover:text-rose-200 transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* Em Massa Dropdown Menu */}
        {selectableCount > 0 && onBulkSetRating && (
          <div className="relative shrink-0" ref={bulkMenuRef}>
            <button
              type="button"
              onClick={() => setIsBulkMenuOpen((prev) => !prev)}
              data-testid="toolbar-bulk-actions-btn"
              aria-expanded={isBulkMenuOpen}
              title="Executar ações em massa"
              className={`h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                isBulkMenuOpen
                  ? 'bg-[#1f222c] border-white/20 text-white'
                  : 'bg-[#14161c] hover:bg-[#1c1f28] border-white/[0.08] text-neutral-200 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Em Massa</span>
              <ChevronDown
                className={`w-3 h-3 text-neutral-400 transition-transform ${
                  isBulkMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isBulkMenuOpen && (
              <div
                data-testid="toolbar-bulk-actions-menu"
                className="absolute right-0 top-full mt-1.5 z-50 w-80 max-h-[78vh] overflow-y-auto bg-[#13151b] border border-white/[0.1] rounded-lg shadow-xl shadow-black/70 p-2.5 text-xs text-neutral-200 space-y-2"
              >
                {/* Scope Header */}
                <div className="px-2.5 py-1.5 rounded-md bg-white/[0.03] border border-white/[0.06] text-[11px] flex items-center justify-between tabular-nums">
                  <span className="text-neutral-400">Escopo das ações:</span>
                  <span className="font-semibold text-emerald-300">
                    {selectedCount > 0
                      ? `${selectedCount} selecionada${selectedCount > 1 ? 's' : ''}`
                      : `Todas as ${selectableCount} visíveis`}
                  </span>
                </div>

                {/* Selection */}
                {onToggleSelectAll && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (!allSelected) onToggleSelectAll();
                        setIsBulkMenuOpen(false);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-[#1a1c24] hover:bg-[#232632] border border-white/[0.07] text-neutral-200 hover:text-white text-[11px] font-medium whitespace-nowrap cursor-pointer"
                    >
                      <CheckSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>Selecionar todas</span>
                    </button>
                    <button
                      type="button"
                      disabled={selectedCount === 0}
                      onClick={() => {
                        onDeselectAll?.();
                        setIsBulkMenuOpen(false);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-[#1a1c24] hover:bg-[#232632] border border-white/[0.07] text-neutral-300 hover:text-white disabled:opacity-40 text-[11px] font-medium whitespace-nowrap cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                      <span>Desmarcar</span>
                    </button>
                  </div>
                )}

                {/* Navegação Sequencial / Página de Trabalho */}
                {onStartWorkSession && (
                  <button
                    type="button"
                    data-testid="bulk-menu-start-work-session"
                    onClick={() => {
                      setIsBulkMenuOpen(false);
                      onStartWorkSession();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md bg-emerald-400 hover:bg-emerald-300 text-neutral-950 font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Navegação Sequencial (Página de Trabalho)</span>
                  </button>
                )}

                {/* Status de Hoje */}
                {onBulkSetStatus && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                    <div className="text-[10px] uppercase font-semibold text-neutral-500 tracking-wider px-0.5">
                      Status de Hoje
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        data-testid="bulk-menu-mark-accessed"
                        onClick={() => {
                          onBulkSetStatus('accessed');
                          setIsBulkMenuOpen(false);
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 font-medium cursor-pointer transition-colors"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>Acessadas</span>
                      </button>
                      <button
                        type="button"
                        data-testid="bulk-menu-mark-pending"
                        onClick={() => {
                          onBulkSetStatus('pending');
                          setIsBulkMenuOpen(false);
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 font-medium cursor-pointer transition-colors"
                      >
                        <Clock className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        <span>Pendentes</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Classificação por Estrelas */}
                <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                  <div className="text-[10px] uppercase font-semibold text-neutral-500 tracking-wider px-0.5 flex items-center gap-1.5">
                    <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" />
                    <span>Classificação (Estrelas)</span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {[1, 2, 3, 4, 5].map((starCount) => (
                      <button
                        key={starCount}
                        type="button"
                        data-testid={`bulk-menu-stars-${starCount}`}
                        onClick={() => {
                          onBulkSetRating(starCount);
                          setIsBulkMenuOpen(false);
                        }}
                        title={`Definir ${starCount} estrela${starCount > 1 ? 's' : ''}`}
                        className="flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-md bg-[#1a1c24] hover:bg-amber-500/15 border border-white/[0.07] hover:border-amber-400/50 text-amber-300 font-semibold cursor-pointer transition-colors"
                      >
                        <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
                        <span className="text-[11px] tabular-nums">{starCount}★</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    data-testid="bulk-menu-clear-stars"
                    onClick={() => {
                      onBulkSetRating(0);
                      setIsBulkMenuOpen(false);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-md text-rose-400 hover:bg-rose-950/50 hover:text-rose-300 flex items-center gap-2 font-medium cursor-pointer transition-colors"
                  >
                    <StarOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>Remover todas as estrelas</span>
                  </button>
                </div>

                {/* Perfil do Chrome */}
                {onBulkSetProfile && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <div className="text-[10px] uppercase font-semibold text-neutral-500 tracking-wider flex items-center gap-1.5">
                        <User className="w-3 h-3 text-sky-400 shrink-0" />
                        <span>Perfil do Chrome</span>
                      </div>
                      <button
                        type="button"
                        data-testid="bulk-menu-profile-clear"
                        onClick={() => {
                          onBulkSetProfile(null);
                          setIsBulkMenuOpen(false);
                        }}
                        title="Remover perfil do Chrome das PWAs alvo"
                        className="px-2 py-0.5 rounded text-rose-400 hover:bg-rose-950/50 hover:text-rose-300 border border-rose-500/30 text-[10px] font-semibold cursor-pointer shrink-0 transition-colors"
                      >
                        Limpar
                      </button>
                    </div>
                    {bulkProfileChoices.length === 0 ? (
                      <p className="px-1 py-1 text-[11px] text-neutral-500 italic">
                        Nenhum perfil encontrado no Chrome.
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 gap-1 max-h-32 overflow-y-auto pr-0.5">
                        {bulkProfileChoices.map((prof) => {
                          const disp = formatChromeProfileDisplay({ profileDirectory: prof.directory });
                          return (
                            <button
                              key={prof.directory}
                              type="button"
                              data-testid={`bulk-menu-profile-${prof.directory}`}
                              onClick={() => {
                                onBulkSetProfile(prof.directory);
                                setIsBulkMenuOpen(false);
                              }}
                              title={
                                prof.displayName
                                  ? `${prof.directory} — ${prof.displayName}`
                                  : prof.directory
                              }
                              className="px-2 py-1 rounded-md bg-[#1a1c24] hover:bg-sky-500/15 border border-white/[0.07] hover:border-sky-400/50 text-sky-200 text-[11px] font-medium truncate text-left cursor-pointer transition-colors"
                            >
                              {disp?.badgeText || prof.directory}
                              {prof.displayName ? ` (${prof.displayName})` : ''}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Marcações do Dia (COM / RB / BON) */}
                {onBulkSetDailyFlag && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                    <div className="text-[10px] uppercase font-semibold text-neutral-500 tracking-wider px-0.5">
                      Marcações de Hoje
                    </div>
                    <div className="space-y-1">
                      {DAILY_FLAG_META.map(({ key, label, badgeColorClass }) => (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-[#181a22] border border-white/[0.06]"
                        >
                          <span className={`font-semibold text-[11px] ${badgeColorClass}`}>{label}</span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              data-testid={`bulk-menu-flag-${key}-check`}
                              title={`Marcar check verde (✓) em ${label}`}
                              onClick={() => {
                                onBulkSetDailyFlag(key, 'check');
                                setIsBulkMenuOpen(false);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold cursor-pointer"
                            >
                              <Check className="w-3 h-3 stroke-[2.5]" />
                            </button>
                            <button
                              type="button"
                              data-testid={`bulk-menu-flag-${key}-x`}
                              title={`Marcar X vermelho (✕) em ${label}`}
                              onClick={() => {
                                onBulkSetDailyFlag(key, 'x');
                                setIsBulkMenuOpen(false);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-[10px] font-bold cursor-pointer"
                            >
                              <X className="w-3 h-3 stroke-[2.5]" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {onBulkClearFlags && (
                      <button
                        type="button"
                        onClick={() => {
                          onBulkClearFlags();
                          setIsBulkMenuOpen(false);
                        }}
                        className="w-full px-2.5 py-1.5 rounded-md hover:bg-white/[0.05] text-neutral-300 hover:text-white flex items-center gap-2 text-[11px] cursor-pointer transition-colors"
                      >
                        <Eraser className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                        <span>Limpar marcações do dia</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Edição e Ícones */}
                {(onBulkRefreshIcons || onBulkOpenEdit) && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1">
                    <div className="text-[10px] uppercase font-semibold text-neutral-500 tracking-wider px-0.5">
                      Edição e Manutenção
                    </div>
                    {onBulkRefreshIcons && (
                      <button
                        type="button"
                        data-testid="bulk-menu-refresh-icons"
                        onClick={() => {
                          onBulkRefreshIcons();
                          setIsBulkMenuOpen(false);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/[0.05] hover:text-sky-300 flex items-center gap-2 text-neutral-200 font-medium cursor-pointer transition-colors"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        <span>Atualizar ícones pertinentes</span>
                      </button>
                    )}
                    {onBulkOpenEdit && (
                      <button
                        type="button"
                        data-testid="bulk-menu-edit"
                        onClick={() => {
                          setIsBulkMenuOpen(false);
                          onBulkOpenEdit();
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-white/[0.05] hover:text-white flex items-center gap-2 text-neutral-200 font-medium cursor-pointer transition-colors"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                        <span>Editar Pasta / Grupo / Notas...</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Ações Destrutivas */}
                {(onBulkRemoveDuplicates || onBulkDelete) && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-1">
                    <div className="text-[10px] uppercase font-semibold text-rose-400/80 tracking-wider px-0.5">
                      Zona Destrutiva
                    </div>
                    {onBulkRemoveDuplicates && (
                      <button
                        type="button"
                        data-testid="bulk-menu-remove-duplicates"
                        onClick={() => {
                          setIsBulkMenuOpen(false);
                          onBulkRemoveDuplicates();
                        }}
                        title="Remover cópias com a mesma URL apenas dentro do mesmo perfil do Chrome"
                        className="w-full text-left px-2.5 py-1.5 rounded-md text-rose-400 hover:bg-rose-950/50 hover:text-rose-300 flex items-center justify-between gap-2 font-medium cursor-pointer transition-colors"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Copy className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          <span className="truncate">Remover duplicadas (mesmo perfil)</span>
                        </span>
                        {sameProfileDuplicatesCount > 0 && (
                          <span className="text-[10px] font-mono font-semibold text-rose-300 shrink-0">
                            ({sameProfileDuplicatesCount})
                          </span>
                        )}
                      </button>
                    )}
                    {onBulkDelete && (
                      <button
                        type="button"
                        data-testid="bulk-menu-delete"
                        onClick={() => {
                          setIsBulkMenuOpen(false);
                          onBulkDelete();
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-md text-rose-400 hover:bg-rose-950/50 hover:text-rose-300 flex items-center gap-2 font-medium cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        <span>Excluir PWAs...</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Expandable Time Window Filter Panel */}
      {onTimeWindowChange && timeWindow && (isTimePanelOpen || timeWindow.enabled) && (
        <div
          data-testid="time-window-panel"
          className="px-2.5 py-1.5 rounded-md bg-[#13151b] border border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 text-neutral-300 font-semibold shrink-0 text-[11px]">
              <Clock className="w-3 h-3 text-emerald-400" />
              <span>Janela:</span>
            </div>

            <div className="inline-flex items-center p-0.5 rounded-md bg-[#0d0e12] border border-white/[0.08]">
              <button
                type="button"
                data-testid="time-window-scope-today"
                onClick={() =>
                  onTimeWindowChange({ ...timeWindow, enabled: true, dayScope: 'today' })
                }
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  timeWindow.dayScope === 'today'
                    ? 'bg-emerald-500/20 text-emerald-300 font-semibold'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                Acessadas hoje
              </button>
              <button
                type="button"
                data-testid="time-window-scope-any"
                onClick={() =>
                  onTimeWindowChange({ ...timeWindow, enabled: true, dayScope: 'any' })
                }
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  timeWindow.dayScope === 'any'
                    ? 'bg-sky-500/20 text-sky-300 font-semibold'
                    : 'text-neutral-400 hover:text-neutral-200'
                }`}
              >
                Qualquer dia
              </button>
            </div>

            <div className="inline-flex items-center gap-1">
              <label htmlFor="time-window-start-input" className="text-[11px] text-neutral-400">
                Das
              </label>
              <input
                id="time-window-start-input"
                data-testid="time-window-start"
                type="time"
                aria-label="Horário inicial"
                value={timeWindow.startTime}
                onChange={(e) =>
                  onTimeWindowChange({
                    ...timeWindow,
                    enabled: true,
                    startTime: e.target.value || '00:00',
                  })
                }
                className="bg-[#0d0e12] border border-white/[0.1] focus:border-emerald-500 rounded px-1.5 py-0.5 text-[11px] font-mono text-white focus:outline-none"
              />
              <label htmlFor="time-window-end-input" className="text-[11px] text-neutral-400">
                às
              </label>
              <input
                id="time-window-end-input"
                data-testid="time-window-end"
                type="time"
                aria-label="Horário final"
                value={timeWindow.endTime}
                onChange={(e) =>
                  onTimeWindowChange({
                    ...timeWindow,
                    enabled: true,
                    endTime: e.target.value || '23:59',
                  })
                }
                className="bg-[#0d0e12] border border-white/[0.1] focus:border-emerald-500 rounded px-1.5 py-0.5 text-[11px] font-mono text-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {[
                { id: 'last1h', label: 'Última 1h', getRange: () => buildRelativeTimeWindow(1) },
                { id: 'last3h', label: 'Últimas 3h', getRange: () => buildRelativeTimeWindow(3) },
                { id: 'morning', label: 'Manhã (06–12h)', getRange: () => ({ startTime: '06:00', endTime: '11:59' }) },
                { id: 'afternoon', label: 'Tarde (12–18h)', getRange: () => ({ startTime: '12:00', endTime: '17:59' }) },
                { id: 'night', label: 'Noite (18–00h)', getRange: () => ({ startTime: '18:00', endTime: '23:59' }) },
              ].map((preset) => {
                const presetRange = preset.getRange();
                const isActive =
                  timeWindow.enabled &&
                  timeWindow.startTime === presetRange.startTime &&
                  timeWindow.endTime === presetRange.endTime;

                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`time-window-preset-${preset.id}`}
                    onClick={() =>
                      onTimeWindowChange({
                        ...timeWindow,
                        enabled: true,
                        startTime: presetRange.startTime,
                        endTime: presetRange.endTime,
                      })
                    }
                    className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200 font-semibold'
                        : 'bg-[#0d0e12] hover:bg-[#1c1f28] border-white/[0.07] text-neutral-300 hover:text-white'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {timeWindow.enabled ? (
              <span
                data-testid="time-window-match-count"
                className="text-emerald-300 font-mono text-[11px] font-semibold tabular-nums"
              >
                {timeWindowMatchCount} na janela
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onTimeWindowChange({ ...timeWindow, enabled: true })}
                className="px-2 py-0.5 rounded bg-emerald-400 hover:bg-emerald-300 text-neutral-950 text-[11px] font-bold transition-colors cursor-pointer"
              >
                Aplicar
              </button>
            )}

            <button
              type="button"
              data-testid="time-window-clear"
              onClick={() => {
                onTimeWindowChange({ ...timeWindow, enabled: false });
                setIsTimePanelOpen(false);
              }}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-neutral-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>{timeWindow.enabled ? 'Limpar' : 'Fechar'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Row 3: Pastas (Always Directly Accessible Inline Strip) */}
      {onFolderChange && (
        <div
          data-testid="toolbar-folders-row"
          className="flex flex-wrap items-center gap-1 text-[11px] pt-1 border-t border-white/[0.05]"
        >
          <div className="flex items-center gap-1.5 text-neutral-400 shrink-0 mr-1">
            <FolderOpen className="w-3 h-3 text-emerald-400" />
            <span className="font-semibold text-neutral-300">Pastas</span>
            {onOpenFolderManager && (
              <button
                type="button"
                onClick={onOpenFolderManager}
                title="Criar ou gerenciar pastas"
                aria-label="Gerenciar Pastas"
                className="h-5 inline-flex items-center gap-0.5 px-1.5 rounded text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10 border border-emerald-500/25 transition-colors cursor-pointer text-[10px] font-semibold"
              >
                <FolderPlus className="w-2.5 h-2.5" />
                <span>Nova</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => onFolderChange('all')}
            className={`h-6 px-2 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
              selectedFolder === 'all'
                ? 'bg-emerald-400 text-neutral-950 font-bold'
                : 'bg-[#14161c] hover:bg-[#1c1f28] text-neutral-300 hover:text-white border border-white/[0.06]'
            }`}
          >
            Todas ({totalCount})
          </button>

          <button
            type="button"
            onClick={() => onFolderChange('unfiled')}
            onDragOver={(e) => {
              if (!onDropPwaOnFolder) return;
              e.preventDefault();
              setDragOverFolderId('__unfiled__');
            }}
            onDragLeave={() => setDragOverFolderId(null)}
            onDrop={(e) => handleFolderDrop(e, null)}
            className={`h-6 px-2 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
              dragOverFolderId === '__unfiled__'
                ? 'bg-emerald-900/70 text-white border border-emerald-400'
                : selectedFolder === 'unfiled'
                ? 'bg-emerald-400 text-neutral-950 font-bold'
                : 'bg-[#14161c] hover:bg-[#1c1f28] text-neutral-300 hover:text-white border border-white/[0.06]'
            }`}
          >
            Sem Pasta ({unfiledCount})
          </button>

          {flatFolders.map(({ folder, label }) => {
            const theme = GROUP_COLOR_THEMES[folder.color || 'emerald'] || GROUP_COLOR_THEMES.emerald;
            const count = folderItemCounts[folder.id] || 0;
            const isActive = selectedFolder === folder.id;
            const isDragTarget = dragOverFolderId === folder.id;

            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => onFolderChange(folder.id)}
                onDragOver={(e) => {
                  if (!onDropPwaOnFolder) return;
                  e.preventDefault();
                  setDragOverFolderId(folder.id);
                }}
                onDragLeave={() => setDragOverFolderId(null)}
                onDrop={(e) => handleFolderDrop(e, folder.id)}
                className={`h-6 inline-flex items-center gap-1 px-2 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer tabular-nums ${
                  isDragTarget
                    ? 'bg-emerald-900/70 text-white border border-emerald-400'
                    : isActive
                    ? 'bg-emerald-400 text-neutral-950 font-bold'
                    : 'bg-[#14161c] hover:bg-[#1c1f28] text-neutral-300 hover:text-white border border-white/[0.06]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${theme.dotColor}`} />
                <span>{label}</span>
                <span
                  className={`text-[10px] font-mono ${
                    isActive ? 'text-neutral-900' : 'text-neutral-500'
                  }`}
                >
                  ({count})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Row 4: Grupos (Always Directly Accessible Inline Strip with Existing Group Colors) */}
      <div
        data-testid="toolbar-groups-row"
        className="flex flex-wrap items-center gap-1 text-[11px] pt-1 border-t border-white/[0.05]"
      >
        <div className="flex items-center gap-1 text-neutral-400 shrink-0 mr-0.5">
          <Folder className="w-3 h-3 text-emerald-400" />
          <span className="font-semibold text-neutral-300">Grupos</span>
          {onOpenGroupManager && (
            <button
              type="button"
              onClick={onOpenGroupManager}
              title="Gerenciar nomes e símbolos dos grupos"
              aria-label="Gerenciar grupos"
              className="p-0.5 rounded text-neutral-400 hover:text-emerald-400 hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <Settings className="w-3 h-3" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => onGroupChange('all')}
          className={`h-6 px-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
            selectedGroup === 'all'
              ? 'bg-neutral-100 text-neutral-950 font-bold'
              : 'bg-[#14161c] hover:bg-[#1c1f28] text-neutral-300 hover:text-white border border-white/[0.06]'
          }`}
        >
          Todos
        </button>

        {groups.map((grp) => {
          const theme = getGroupTheme(grp, groupColors);
          const isSelected = selectedGroup === grp;
          return (
            <button
              key={grp}
              type="button"
              onClick={() => onGroupChange(grp)}
              className={`h-6 inline-flex items-center gap-1 px-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-neutral-100 text-neutral-950 font-bold'
                  : 'bg-[#14161c] hover:bg-[#1c1f28] text-neutral-300 hover:text-white border border-white/[0.06]'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${theme.dotColor}`} />
              <span>{grp}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

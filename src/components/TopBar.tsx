import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Upload,
  CheckCircle2,
  RotateCcw,
  RotateCw,
  FolderOpen,
  ChevronDown,
  Link,
  Calendar,
  Power,
  History,
  Loader2,
  RefreshCw,
  Terminal,
  FileUp,
  Copy,
  Shield,
} from 'lucide-react';
import { PWAStats } from '../types/pwa';

export interface TopBarActivityStatus {
  isExecuting: boolean;
  executingLabel?: string | null;
  isUpdatingIcons: boolean;
  iconsLabel?: string | null;
  isRunningScript: boolean;
  scriptLabel?: string | null;
}

interface TopBarProps {
  stats: PWAStats;
  todayDisplay: string;
  onSelectDesktopFiles: (files: FileList) => void;
  onOpenManualAddModal: () => void;
  onOpenBackupModal: () => void;
  onOpenUpdateModal: () => void;
  onOpenAutostartModal?: () => void;
  onMarkAllToday: () => void;
  onResetToday: () => void;
  onRefreshAllIcons?: () => void;
  onRescanLocalPWAs?: () => void;
  onSyncProfileHistory?: () => void;
  onSelectMarkdownStatusFile?: (file: File) => void;
  onRemoveSameProfileDuplicates?: () => void;
  sameProfileDuplicatesCount?: number;
  isSyncingHistory?: boolean;
  activityStatus?: TopBarActivityStatus;
  onOpenExtensionControls?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  stats,
  todayDisplay,
  onSelectDesktopFiles,
  onOpenManualAddModal,
  onOpenBackupModal,
  onOpenUpdateModal,
  onOpenAutostartModal,
  onMarkAllToday,
  onResetToday,
  onRefreshAllIcons,
  onRescanLocalPWAs,
  onSyncProfileHistory,
  onSelectMarkdownStatusFile,
  onRemoveSameProfileDuplicates,
  sameProfileDuplicatesCount = 0,
  isSyncingHistory = false,
  activityStatus,
  onOpenExtensionControls,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mdStatusInputRef = useRef<HTMLInputElement>(null);
  const actionsMenuRef = useRef<HTMLDivElement>(null);
  const newPwaMenuRef = useRef<HTMLDivElement>(null);

  const [isActionsOpen, setIsActionsOpen] = useState(false);
  const [isNewPwaMenuOpen, setIsNewPwaMenuOpen] = useState(false);

  useEffect(() => {
    if (!isActionsOpen && !isNewPwaMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setIsActionsOpen(false);
      }
      if (newPwaMenuRef.current && !newPwaMenuRef.current.contains(e.target as Node)) {
        setIsNewPwaMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsActionsOpen(false);
        setIsNewPwaMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isActionsOpen, isNewPwaMenuOpen]);

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onSelectDesktopFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleMdStatusFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && onSelectMarkdownStatusFile) {
      onSelectMarkdownStatusFile(file);
    }
    e.target.value = '';
  };

  const handleOpenExplorer = () => {
    setIsNewPwaMenuOpen(false);
    fileInputRef.current?.click();
  };

  const isExecuting = Boolean(activityStatus?.isExecuting || isSyncingHistory);
  const executingText =
    activityStatus?.executingLabel || (isSyncingHistory ? 'Sincronizando histórico...' : 'Executando...');
  const isUpdatingIcons = Boolean(activityStatus?.isUpdatingIcons);
  const iconsText = activityStatus?.iconsLabel || 'Atualizando ícones...';
  const isRunningScript = Boolean(activityStatus?.isRunningScript);
  const scriptText = activityStatus?.scriptLabel || 'Executando script...';
  const hasAnyActiveProcess = isExecuting || isUpdatingIcons || isRunningScript;

  const activeProcessSummary = [
    isExecuting ? executingText : null,
    isUpdatingIcons ? iconsText : null,
    isRunningScript ? scriptText : null,
  ]
    .filter(Boolean)
    .join(' • ');

  return (
    <header data-testid="topbar" className="relative z-20 bg-[#0d0e12]">
      {/* Hidden file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".desktop,application/x-desktop,text/plain"
        onChange={handleFileInputChange}
        className="hidden"
        aria-hidden="true"
        data-testid="ubuntu-desktop-file-input"
      />
      <input
        ref={mdStatusInputRef}
        type="file"
        accept=".md,.markdown,text/markdown"
        onChange={handleMdStatusFileChange}
        className="hidden"
        aria-hidden="true"
        data-testid="topbar-md-status-file-input"
      />

      <div className="w-full px-3 sm:px-5 py-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {/* Left: App Identity + Dynamic Top-Left Execution Indicator */}
        <div className="order-1 flex items-center gap-2.5 shrink-0 min-w-0">
          <a
            href="/"
            className="inline-flex items-center gap-2 text-sm font-bold tracking-tight text-white hover:text-neutral-200 transition-colors whitespace-nowrap shrink-0"
          >
            <img
              src="/favicon.svg"
              alt="Chrome PWA Hub"
              className="w-5 h-5 rounded shrink-0"
            />
            <span>Chrome PWA Hub</span>
          </a>

          <span aria-hidden="true" className="hidden sm:inline-block h-3.5 w-px bg-white/10 shrink-0" />

          {/* Dynamic Execution Status Indicator */}
          <div
            data-testid="topbar-activity-status"
            aria-live="polite"
            title={hasAnyActiveProcess ? activeProcessSummary : 'Sistema pronto (sem processos em execução)'}
            className={`hidden sm:inline-flex items-center gap-1.5 shrink-0 max-w-[160px] lg:max-w-[240px] xl:max-w-[300px] text-[11px] whitespace-nowrap overflow-hidden ${
              hasAnyActiveProcess ? 'text-neutral-200 font-medium' : 'text-neutral-500'
            }`}
          >
            {!hasAnyActiveProcess ? (
              <span className="inline-flex items-center gap-1.5 truncate">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500/70 shrink-0" />
                <span>Pronto</span>
              </span>
            ) : (
              <div className="inline-flex items-center gap-2 min-w-0 truncate">
                {isExecuting && (
                  <span
                    data-testid="topbar-status-executing"
                    className="inline-flex items-center gap-1 text-amber-300 min-w-0"
                  >
                    <Loader2 className="w-3 h-3 text-amber-400 animate-spin shrink-0" />
                    <span className="truncate">{executingText}</span>
                  </span>
                )}
                {isUpdatingIcons && (
                  <span
                    data-testid="topbar-status-icons"
                    className="inline-flex items-center gap-1 text-sky-300 min-w-0"
                  >
                    <RefreshCw className="w-3 h-3 text-sky-400 animate-spin shrink-0" />
                    <span className="truncate">{iconsText}</span>
                  </span>
                )}
                {isRunningScript && (
                  <span
                    data-testid="topbar-status-script"
                    className="inline-flex items-center gap-1 text-violet-300 min-w-0"
                  >
                    <Terminal className="w-3 h-3 text-violet-400 shrink-0" />
                    <span className="truncate">{scriptText}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Center/Right: Date + Accessed (green) + Pending (red) + Daily Progress */}
        <div
          className="order-3 xl:order-2 w-full xl:w-auto flex flex-wrap items-center justify-between xl:justify-center gap-x-3 gap-y-1 text-[11px] text-neutral-300 whitespace-nowrap shrink-0 notranslate tabular-nums pt-0.5 xl:pt-0 border-t border-white/[0.04] xl:border-t-0"
          translate="no"
        >
          <span className="inline-flex items-center gap-1.5 text-neutral-400">
            <Calendar className="w-3 h-3 text-neutral-500 shrink-0" />
            <span>{todayDisplay}</span>
          </span>

          <div className="inline-flex items-center gap-3">
            <span
              title={`${stats.accessedTodayCount} acessadas hoje`}
              className="inline-flex items-center gap-1.5 text-emerald-400 font-semibold"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
              <span>{stats.accessedTodayCount} acess.</span>
            </span>

            <span
              title={`${stats.pendingTodayCount} pendentes hoje`}
              className="inline-flex items-center gap-1.5 text-rose-400 font-semibold"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
              <span>{stats.pendingTodayCount} pend.</span>
            </span>

            <div className="inline-flex items-center gap-2">
              <span className="font-semibold text-white">{stats.completionPercentage}%</span>
              <div className="w-14 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="bg-emerald-400 h-full rounded-full transition-all duration-300"
                  style={{ width: `${stats.completionPercentage}%` }}
                />
              </div>
              <span className="font-mono text-[10px] text-neutral-400">
                {stats.accessedTodayCount}/{stats.total}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Ações do Dia + Autostart + Atualizar + Nova PWA */}
        <div className="order-2 xl:order-3 flex items-center gap-1.5 shrink-0">
          {/* Ações do Dia Dropdown */}
          <div className="relative" ref={actionsMenuRef}>
            <button
              type="button"
              data-testid="topbar-actions-btn"
              aria-expanded={isActionsOpen}
              onClick={() => {
                setIsActionsOpen((prev) => !prev);
                setIsNewPwaMenuOpen(false);
              }}
              className={`h-7 inline-flex items-center gap-1 px-2.5 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                isActionsOpen
                  ? 'bg-[#1f222c] border-white/20 text-white'
                  : 'bg-[#14161c] hover:bg-[#1c1f28] border-white/[0.08] text-neutral-200 hover:text-white'
              }`}
            >
              <span>Ações do Dia</span>
              <ChevronDown
                className={`w-3 h-3 text-neutral-400 transition-transform ${isActionsOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {isActionsOpen && (
              <div
                data-testid="topbar-actions-menu"
                className="absolute right-0 top-full mt-1.5 w-64 py-1.5 bg-[#13151b] border border-white/[0.1] rounded-lg shadow-xl shadow-black/70 z-50 text-xs text-neutral-200"
              >
                {/* Group: Status de Hoje */}
                <div className="px-3 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  Status de Hoje
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsActionsOpen(false);
                    onMarkAllToday();
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-emerald-300 flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Marcar todas como acessadas</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsActionsOpen(false);
                    onResetToday();
                  }}
                  className="w-full text-left px-3 py-1.5 text-rose-400 hover:bg-rose-950/50 hover:text-rose-300 flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>Resetar status de hoje</span>
                </button>

                {/* Group: Sincronização & Ícones */}
                {(onSyncProfileHistory || onRescanLocalPWAs || onRefreshAllIcons) && (
                  <>
                    <div className="border-t border-white/[0.06] my-1.5" />
                    <div className="px-3 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                      Sincronização e Ícones
                    </div>
                    {onSyncProfileHistory && (
                      <button
                        type="button"
                        data-testid="topbar-sync-history-btn"
                        disabled={isSyncingHistory}
                        onClick={() => {
                          setIsActionsOpen(false);
                          onSyncProfileHistory();
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-emerald-300 disabled:opacity-50 flex items-center gap-2 cursor-pointer transition-colors"
                      >
                        <History
                          className={`w-3.5 h-3.5 text-emerald-400 shrink-0 ${isSyncingHistory ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {isSyncingHistory ? 'Sincronizando histórico...' : 'Sincronizar Histórico dos Perfis'}
                        </span>
                      </button>
                    )}
                    {onRescanLocalPWAs && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsOpen(false);
                          onRescanLocalPWAs();
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-emerald-300 flex items-center gap-2 cursor-pointer transition-colors"
                      >
                        <RotateCw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>Sincronizar PWAs locais</span>
                      </button>
                    )}
                    {onRefreshAllIcons && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsOpen(false);
                          onRefreshAllIcons();
                        }}
                        className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-sky-300 flex items-center gap-2 cursor-pointer transition-colors"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        <span>Recarregar todos os ícones</span>
                      </button>
                    )}
                  </>
                )}

                {/* Group: Dados e Backup */}
                <div className="border-t border-white/[0.06] my-1.5" />
                <div className="px-3 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  Dados e Backup
                </div>
                {onSelectMarkdownStatusFile && (
                  <button
                    type="button"
                    data-testid="topbar-import-md-status-btn"
                    onClick={() => {
                      setIsActionsOpen(false);
                      mdStatusInputRef.current?.click();
                    }}
                    title="Enviar documento .md exportado para atualizar status (Acessada/Pendente) e Perfil do Chrome das PWAs"
                    className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-sky-300 flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <FileUp className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span>Atualizar Status / Perfil (.md)</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsActionsOpen(false);
                    onOpenBackupModal();
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-white flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Upload className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                  <span>Backup / Restaurar</span>
                </button>

                {/* Group: Extensão Auxiliar */}
                {onOpenExtensionControls && (
                  <>
                    <div className="border-t border-white/[0.06] my-1.5" />
                    <div className="px-3 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                      Extensão Auxiliar
                    </div>
                    <button
                      type="button"
                      data-testid="topbar-extension-controls-btn"
                      onClick={() => {
                        setIsActionsOpen(false);
                        onOpenExtensionControls();
                      }}
                      className="w-full text-left px-3 py-1.5 hover:bg-white/[0.05] hover:text-emerald-300 flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      <Shield className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>Orientação & Antipopup</span>
                    </button>
                  </>
                )}

                {/* Group: Limpeza (Destructive) */}
                {onRemoveSameProfileDuplicates && (
                  <>
                    <div className="border-t border-white/[0.06] my-1.5" />
                    <div className="px-3 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                      Limpeza
                    </div>
                    <button
                      type="button"
                      data-testid="topbar-remove-duplicates-btn"
                      onClick={() => {
                        setIsActionsOpen(false);
                        onRemoveSameProfileDuplicates();
                      }}
                      title="Remover cópias com a mesma URL apenas dentro do mesmo perfil do Chrome"
                      className="w-full text-left px-3 py-1.5 text-rose-400 hover:bg-rose-950/50 hover:text-rose-300 flex items-center justify-between gap-2 cursor-pointer transition-colors"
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
                  </>
                )}
              </div>
            )}
          </div>

          {/* Autostart */}
          {onOpenAutostartModal && (
            <button
              type="button"
              onClick={onOpenAutostartModal}
              title="Configurar inicialização automática ao ligar ou reiniciar o PC (Ubuntu)"
              className="h-7 inline-flex items-center gap-1 px-2.5 text-[11px] font-medium text-emerald-300 hover:text-emerald-200 bg-emerald-500/10 hover:bg-emerald-500/15 border border-emerald-500/25 rounded-md transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Power className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="hidden md:inline">Autostart</span>
            </button>
          )}

          {/* Atualizar */}
          <button
            type="button"
            onClick={onOpenUpdateModal}
            title="Atualizar do GitHub"
            className="h-7 inline-flex items-center gap-1 px-2.5 text-[11px] font-medium text-neutral-200 hover:text-white bg-[#14161c] hover:bg-[#1c1f28] border border-white/[0.08] rounded-md transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <RotateCw className="w-3 h-3 text-emerald-400 shrink-0" />
            <span className="hidden sm:inline">Atualizar</span>
          </button>

          {/* Primary CTA: Nova PWA */}
          <div className="relative inline-flex items-stretch h-7" ref={newPwaMenuRef}>
            <button
              type="button"
              onClick={handleOpenExplorer}
              title="Abrir explorador de arquivos do Ubuntu (.desktop)"
              className="inline-flex items-center gap-1 px-2.5 text-[11px] font-bold text-neutral-950 bg-emerald-400 hover:bg-emerald-300 rounded-l-md transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-neutral-950 stroke-[2.75]" />
              <span>Nova PWA</span>
            </button>

            <button
              type="button"
              aria-label="Mais opções de cadastro"
              aria-expanded={isNewPwaMenuOpen}
              onClick={() => {
                setIsNewPwaMenuOpen((prev) => !prev);
                setIsActionsOpen(false);
              }}
              className="px-1.5 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 rounded-r-md border-l border-emerald-600/30 flex items-center justify-center cursor-pointer transition-colors"
            >
              <ChevronDown className="w-3 h-3" />
            </button>

            {isNewPwaMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-60 py-1.5 bg-[#13151b] border border-white/[0.1] rounded-lg shadow-xl shadow-black/70 z-50 text-xs">
                <button
                  type="button"
                  onClick={handleOpenExplorer}
                  className="w-full text-left px-3 py-2 text-neutral-200 hover:bg-white/[0.05] flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <div>
                    <span className="font-semibold block text-white">Selecionar arquivos .desktop</span>
                    <span className="text-[10px] text-neutral-400 block font-mono">
                      ~/.local/share/applications
                    </span>
                  </div>
                </button>
                <div className="border-t border-white/[0.06] my-1" />
                <button
                  type="button"
                  onClick={() => {
                    setIsNewPwaMenuOpen(false);
                    onOpenManualAddModal();
                  }}
                  className="w-full text-left px-3 py-2 text-neutral-200 hover:bg-white/[0.05] flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <Link className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                  <div>
                    <span className="font-medium block text-neutral-200">Cadastrar URL manualmente</span>
                    <span className="text-[10px] text-neutral-400 block">Digitar nome e endereço</span>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};

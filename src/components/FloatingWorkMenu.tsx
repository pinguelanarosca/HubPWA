import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  Flame,
  Folder,
  FolderPlus,
  Layers,
  List,
  Monitor,
  Navigation,
  PowerOff,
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
  X,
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
  formatAccessDateTime,
  formatChromeProfileDisplay,
  getPWAFlagState,
  getTodayString,
  isAccessedToday,
} from '../utils/pwaLogic';
import { flattenFoldersHierarchy } from '../utils/folderLogic';
import { getWorkSessionProgress } from '../utils/workSessionLogic';
import { StarRating } from './StarRating';
import { DAILY_FLAG_META } from './PWAFlagsControl';

const FLOATING_POS_STORAGE_KEY = 'hubpwa_floating_menu_pos_v1';

type MenuSectionKey = 'nav' | 'access' | 'edit' | 'folders' | 'org' | 'extension' | null;

interface FloatingWorkMenuProps {
  session: WorkSession | null;
  currentPwa: PWAItem | null;
  folders: PWAFolder[];
  existingGroups: string[];
  availableProfiles: ChromeProfileOption[];
  extensionConfig: ExtensionConfig;
  onNavigate: (action: 'start' | 'next' | 'prev' | 'list') => void;
  onEndSession: () => void;
  onPatchPwa: (pwaId: string, patch: Record<string, unknown>) => Promise<void>;
  onCreateFolder: (name: string) => Promise<PWAFolder | null>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onUpdateExtensionConfig: (next: ExtensionConfig) => Promise<void>;
  onOpenExtensionControls?: () => void;
}

export const FloatingWorkMenu: React.FC<FloatingWorkMenuProps> = ({
  session,
  currentPwa,
  folders,
  existingGroups,
  availableProfiles,
  extensionConfig,
  onNavigate,
  onEndSession,
  onPatchPwa,
  onCreateFolder,
  onDeleteFolder,
  onUpdateExtensionConfig,
  onOpenExtensionControls,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [openSection, setOpenSection] = useState<MenuSectionKey>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>(() => {
    try {
      const saved = localStorage.getItem(FLOATING_POS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
          return { x: parsed.x, y: parsed.y };
        }
      }
    } catch {}
    return extensionConfig?.floatingMenuPosition || { x: 24, y: 84 };
  });

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origX: 24, origY: 84 });

  // Local editable form state synced when currentPwa changes
  const [nameInput, setNameInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [groupInput, setGroupInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!currentPwa) return;
    setNameInput(currentPwa.name || '');
    setUrlInput(currentPwa.url || '');
    setGroupInput(currentPwa.group || currentPwa.category || 'Geral');
    setNotesInput(currentPwa.notes || '');
  }, [currentPwa?.id, currentPwa?.name, currentPwa?.url, currentPwa?.group, currentPwa?.category, currentPwa?.notes]);

  useEffect(() => {
    if (
      extensionConfig?.floatingMenuPosition &&
      !dragRef.current.active &&
      typeof extensionConfig.floatingMenuPosition.x === 'number'
    ) {
      try {
        if (!localStorage.getItem(FLOATING_POS_STORAGE_KEY)) {
          setPosition(extensionConfig.floatingMenuPosition);
        }
      } catch {}
    }
  }, [extensionConfig?.floatingMenuPosition]);

  const flatFolders = useMemo(() => flattenFoldersHierarchy(folders), [folders]);
  const todayStr = getTodayString();
  const progress = session ? getWorkSessionProgress(session) : null;

  const clampPos = (x: number, y: number) => {
    const maxX = typeof window !== 'undefined' ? Math.max(24, window.innerWidth - 64) : 1200;
    const maxY = typeof window !== 'undefined' ? Math.max(24, window.innerHeight - 64) : 800;
    return {
      x: Math.max(8, Math.min(maxX, Math.round(x))),
      y: Math.max(8, Math.min(maxY, Math.round(y))),
    };
  };

  const persistPosition = (nextPos: { x: number; y: number }) => {
    try {
      localStorage.setItem(FLOATING_POS_STORAGE_KEY, JSON.stringify(nextPos));
    } catch {}
    void onUpdateExtensionConfig({
      ...extensionConfig,
      floatingMenuPosition: nextPos,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
    };

    const handleMove = (ev: PointerEvent) => {
      if (!dragRef.current.active) return;
      const dx = ev.clientX - dragRef.current.startX;
      const dy = ev.clientY - dragRef.current.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        dragRef.current.moved = true;
      }
      setPosition(clampPos(dragRef.current.origX + dx, dragRef.current.origY + dy));
    };

    const handleUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      const wasMoved = dragRef.current.moved;
      const finalPos = clampPos(
        dragRef.current.origX + (ev.clientX - dragRef.current.startX),
        dragRef.current.origY + (ev.clientY - dragRef.current.startY)
      );
      dragRef.current.active = false;
      if (wasMoved) {
        setPosition(finalPos);
        persistPosition(finalPos);
      } else {
        setExpanded((prev) => !prev);
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const toggleSection = (key: Exclude<MenuSectionKey, null>) => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPwa) return;
    setIsSaving(true);
    try {
      await onPatchPwa(currentPwa.id, {
        name: nameInput.trim() || currentPwa.name,
        url: urlInput.trim() || currentPwa.url,
        group: groupInput.trim() || 'Geral',
        category: groupInput.trim() || 'Geral',
        notes: notesInput,
      });
      setSaveMessage('Alterações salvas e sincronizadas.');
      setTimeout(() => setSaveMessage(null), 2200);
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleDailyFlag = async (flag: DailyFlagKey, desired: DailyFlagState) => {
    if (!currentPwa) return;
    const current = getPWAFlagState(currentPwa, flag, todayStr);
    const nextState = current === desired ? null : desired;
    const dateField = flag === 'com' ? 'comDate' : flag === 'rb' ? 'rbDate' : 'bonDate';
    const stateField = flag === 'com' ? 'comState' : flag === 'rb' ? 'rbState' : 'bonState';
    await onPatchPwa(currentPwa.id, {
      flags: {
        ...(currentPwa.flags || {}),
        [dateField]: nextState ? todayStr : null,
        [stateField]: nextState,
      },
    });
  };

  const currentRating = currentPwa ? Number(currentPwa.rating || 0) : 0;
  const accessedToday = currentPwa ? isAccessedToday(currentPwa.lastAccessedDate, todayStr) : false;
  const accessDateLabel = currentPwa ? formatAccessDateTime(currentPwa.lastAccessedDate).fullStr : '';
  const currentFolderName =
    flatFolders.find((f) => f.folder.id === currentPwa?.folderId)?.folder.name || 'Sem Pasta';

  const drawerLeft = typeof window !== 'undefined'
    ? Math.max(12, Math.min(position.x, window.innerWidth - 336))
    : position.x;
  const drawerTop = typeof window !== 'undefined'
    ? Math.max(12, Math.min(position.y + 52, window.innerHeight - 480))
    : position.y + 52;

  return (
    <div data-testid="floating-work-menu-root" className="fixed inset-0 pointer-events-none z-50">
      {/* Minimalist Collapsed Draggable Trigger */}
      <button
        type="button"
        data-testid="floating-work-menu-trigger"
        aria-label="Abrir menu flutuante de trabalho"
        aria-expanded={expanded}
        onPointerDown={handlePointerDown}
        style={{ left: `${position.x}px`, top: `${position.y}px` }}
        title="Menu Flutuante (clique para expandir, arraste para mover)"
        className="fixed pointer-events-auto h-10 px-3 rounded-xl bg-[#12151c]/95 hover:bg-[#191d27] border border-emerald-400/60 shadow-xl shadow-black/70 text-emerald-300 flex items-center gap-2 cursor-grab active:cursor-grabbing select-none backdrop-blur-md transition-colors"
      >
        <Layers className="w-4 h-4 text-emerald-400 shrink-0" />
        <span className="font-mono text-xs font-bold tabular-nums text-white whitespace-nowrap">
          {progress ? progress.counterLabel : 'Hub'}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {/* Expanded Floating Menu Panel with Expandable Submenus */}
      {expanded && (
        <section
          data-testid="floating-work-menu-panel"
          aria-label="Menu flutuante da sessão de trabalho"
          style={{ left: `${drawerLeft}px`, top: `${drawerTop}px` }}
          className="fixed pointer-events-auto w-[320px] max-w-[calc(100vw-24px)] max-h-[80vh] overflow-y-auto bg-[#121318]/98 border border-white/[0.12] rounded-xl shadow-2xl shadow-black/85 py-1.5 text-xs text-neutral-200 backdrop-blur-md"
        >
          {/* Compact Header */}
          <div className="px-3 py-2 border-b border-white/[0.08] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold text-white truncate">
                {currentPwa ? currentPwa.name : 'Menu da Sessão'}
              </div>
              <div className="text-[11px] text-neutral-400 flex items-center gap-1.5 tabular-nums">
                <span>{session?.profileDirectory || 'Default'}</span>
                {progress && (
                  <>
                    <span>·</span>
                    <span className="text-emerald-300 font-semibold">{progress.counterLabel}</span>
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              data-testid="floating-menu-close-btn"
              onClick={() => setExpanded(false)}
              aria-label="Recolher menu flutuante"
              className="p-1 rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {saveMessage && (
            <div className="mx-2.5 mt-2 px-2.5 py-1.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[11px]">
              {saveMessage}
            </div>
          )}

          {/* 1. Navegação da Fila */}
          {session && (
            <div className="border-b border-white/[0.06]">
              <button
                type="button"
                data-testid="floating-menu-section-nav"
                aria-expanded={openSection === 'nav'}
                onClick={() => toggleSection('nav')}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.05] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-medium text-neutral-100">
                  <Navigation className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Navegação da Fila</span>
                </span>
                <span className="flex items-center gap-1.5 text-[11px] text-neutral-400">
                  <span className="font-mono">{progress?.counterLabel}</span>
                  <ChevronRight className={`w-3.5 h-3.5 transition-transform ${openSection === 'nav' ? 'rotate-90' : ''}`} />
                </span>
              </button>
              {openSection === 'nav' && (
                <div className="px-3 pb-2.5 pt-1 grid grid-cols-2 gap-1.5 bg-[#0c0d11]/60">
                  <button
                    type="button"
                    data-testid="floating-menu-prev"
                    disabled={session.status === 'ended'}
                    onClick={() => onNavigate('prev')}
                    className="h-7 px-2 rounded-md bg-[#1a1c24] hover:bg-[#232632] disabled:opacity-40 border border-white/[0.08] text-neutral-200 flex items-center justify-center gap-1 font-medium cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Anterior</span>
                  </button>
                  <button
                    type="button"
                    data-testid="floating-menu-next"
                    disabled={session.status === 'ended'}
                    onClick={() => onNavigate('next')}
                    className="h-7 px-2 rounded-md bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-neutral-950 flex items-center justify-center gap-1 font-bold cursor-pointer"
                  >
                    <span>Próximo</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid="floating-menu-return-list"
                    disabled={session.status === 'ended'}
                    onClick={() => onNavigate('list')}
                    className="h-7 px-2 rounded-md bg-[#1a1c24] hover:bg-[#232632] disabled:opacity-40 border border-white/[0.08] text-neutral-200 flex items-center justify-center gap-1 font-medium cursor-pointer"
                  >
                    <List className="w-3.5 h-3.5 text-sky-400" />
                    <span>Listagem</span>
                  </button>
                  <button
                    type="button"
                    data-testid="floating-menu-end-session"
                    disabled={session.status === 'ended'}
                    onClick={onEndSession}
                    className="h-7 px-2 rounded-md bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 border border-rose-500/40 text-rose-300 flex items-center justify-center gap-1 font-semibold cursor-pointer"
                  >
                    <PowerOff className="w-3.5 h-3.5" />
                    <span>Encerrar</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 2. Acesso e Marcações */}
          {currentPwa && (
            <div className="border-b border-white/[0.06]">
              <button
                type="button"
                data-testid="floating-menu-section-access"
                aria-expanded={openSection === 'access'}
                onClick={() => toggleSection('access')}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.05] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-medium text-neutral-100">
                  {accessedToday ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-rose-400" />
                  )}
                  <span>Acesso e Marcações</span>
                </span>
                <span className="flex items-center gap-1.5 text-[11px] text-neutral-400">
                  <span className={accessedToday ? 'text-emerald-300' : 'text-rose-300'}>
                    {accessedToday ? 'Hoje' : 'Pendente'}
                  </span>
                  <ChevronRight className={`w-3.5 h-3.5 transition-transform ${openSection === 'access' ? 'rotate-90' : ''}`} />
                </span>
              </button>
              {openSection === 'access' && (
                <div className="px-3 pb-2.5 pt-1.5 space-y-2 bg-[#0c0d11]/60">
                  <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#161821] border border-white/[0.06]">
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold">
                        {accessedToday ? 'Acessado hoje: Sim' : 'Acessado hoje: Pendente'}
                      </div>
                      <div className="text-[10px] text-neutral-400 truncate mt-0.5 tabular-nums">
                        Último: {accessDateLabel} · Total: {currentPwa.accessCount || 0}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="floating-menu-toggle-access"
                      onClick={() => void onPatchPwa(currentPwa.id, { toggleAccessedToday: true })}
                      className="px-2 py-1 rounded bg-[#222633] hover:bg-[#2c3142] border border-white/[0.1] text-[11px] font-medium text-white shrink-0 cursor-pointer"
                    >
                      Alternar
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 p-2 rounded-lg bg-[#161821] border border-white/[0.06]">
                    <span className="text-[10px] uppercase font-semibold text-neutral-400">Marcações:</span>
                    <div className="flex items-center gap-1">
                      {DAILY_FLAG_META.map(({ key, label }) => {
                        const st = getPWAFlagState(currentPwa, key, todayStr);
                        return (
                          <button
                            key={key}
                            type="button"
                            data-testid={`floating-menu-flag-${key}`}
                            onClick={() =>
                              void handleToggleDailyFlag(key, st === 'check' ? 'x' : 'check')
                            }
                            className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer ${
                              st === 'check'
                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                                : st === 'x'
                                ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                                : 'bg-[#0a0b0f] border-white/[0.1] text-neutral-400'
                            }`}
                          >
                            {label} {st === 'check' ? '✓' : st === 'x' ? '✕' : ''}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 3. Editar Dados e Anotações */}
          {currentPwa && (
            <div className="border-b border-white/[0.06]">
              <button
                type="button"
                data-testid="floating-menu-section-edit"
                aria-expanded={openSection === 'edit'}
                onClick={() => toggleSection('edit')}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.05] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-medium text-neutral-100">
                  <Edit3 className="w-3.5 h-3.5 text-sky-400" />
                  <span>Editar Dados e Notas</span>
                </span>
                <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'edit' ? 'rotate-90' : ''}`} />
              </button>
              {openSection === 'edit' && (
                <form onSubmit={handleSaveDetails} className="px-3 pb-2.5 pt-1.5 space-y-2 bg-[#0c0d11]/60">
                  <div>
                    <label htmlFor="fm-pwa-name" className="text-[10px] uppercase font-semibold text-neutral-400">
                      Nome da PWA
                    </label>
                    <input
                      id="fm-pwa-name"
                      data-testid="floating-menu-name-input"
                      type="text"
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      className="mt-0.5 w-full h-7 px-2 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label htmlFor="fm-pwa-group" className="text-[10px] uppercase font-semibold text-neutral-400">
                        Grupo
                      </label>
                      <input
                        id="fm-pwa-group"
                        type="text"
                        list="fm-group-options"
                        value={groupInput}
                        onChange={(e) => setGroupInput(e.target.value)}
                        className="mt-0.5 w-full h-7 px-2 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs focus:outline-none focus:border-emerald-500"
                      />
                      <datalist id="fm-group-options">
                        {existingGroups.map((g) => (
                          <option key={g} value={g} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label htmlFor="fm-pwa-url" className="text-[10px] uppercase font-semibold text-neutral-400">
                        URL
                      </label>
                      <input
                        id="fm-pwa-url"
                        type="text"
                        value={urlInput}
                        onChange={(e) => setUrlInput(e.target.value)}
                        className="mt-0.5 w-full h-7 px-2 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs font-mono focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="fm-pwa-notes" className="text-[10px] uppercase font-semibold text-neutral-400">
                      Anotações
                    </label>
                    <textarea
                      id="fm-pwa-notes"
                      data-testid="floating-menu-notes-input"
                      rows={2}
                      value={notesInput}
                      onChange={(e) => setNotesInput(e.target.value)}
                      className="mt-0.5 w-full px-2 py-1 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs resize-none focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <button
                    type="submit"
                    data-testid="floating-menu-save-btn"
                    disabled={isSaving}
                    className="w-full h-7 rounded-md bg-emerald-400 hover:bg-emerald-300 text-neutral-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSaving ? 'Salvando...' : 'Salvar Alterações'}</span>
                  </button>
                </form>
              )}
            </div>
          )}

          {/* 4. Pastas */}
          {currentPwa && (
            <div className="border-b border-white/[0.06]">
              <button
                type="button"
                data-testid="floating-menu-section-folders"
                aria-expanded={openSection === 'folders'}
                onClick={() => toggleSection('folders')}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.05] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-medium text-neutral-100">
                  <Folder className="w-3.5 h-3.5 text-amber-400" />
                  <span>Pastas</span>
                </span>
                <span className="flex items-center gap-1.5 text-[11px] text-neutral-400 max-w-[140px]">
                  <span className="truncate">{currentFolderName}</span>
                  <ChevronRight className={`w-3.5 h-3.5 shrink-0 transition-transform ${openSection === 'folders' ? 'rotate-90' : ''}`} />
                </span>
              </button>
              {openSection === 'folders' && (
                <div className="px-3 pb-2.5 pt-1.5 space-y-2 bg-[#0c0d11]/60">
                  <div className="flex items-center gap-1.5">
                    <select
                      id="fm-folder-select"
                      data-testid="floating-menu-folder-select"
                      value={currentPwa.folderId || ''}
                      onChange={(e) =>
                        void onPatchPwa(currentPwa.id, { folderId: e.target.value || null })
                      }
                      className="flex-1 h-7 px-2 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs"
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
                        title="Excluir esta pasta"
                        aria-label="Excluir pasta selecionada"
                        onClick={() => void onDeleteFolder(currentPwa.folderId!)}
                        className="h-7 px-2 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      data-testid="floating-menu-new-folder-input"
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      placeholder="Nova pasta..."
                      className="flex-1 h-7 px-2 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs"
                    />
                    <button
                      type="button"
                      data-testid="floating-menu-create-folder-btn"
                      disabled={!newFolderName.trim()}
                      onClick={async () => {
                        const created = await onCreateFolder(newFolderName.trim());
                        if (created) {
                          setNewFolderName('');
                          await onPatchPwa(currentPwa.id, { folderId: created.id });
                        }
                      }}
                      className="h-7 px-2 rounded bg-[#232632] hover:bg-[#2f3445] disabled:opacity-40 border border-white/[0.1] text-emerald-300 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                      <span>Criar</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 5. Classificação, Temperatura e Perfil */}
          {currentPwa && (
            <div className="border-b border-white/[0.06]">
              <button
                type="button"
                data-testid="floating-menu-section-org"
                aria-expanded={openSection === 'org'}
                onClick={() => toggleSection('org')}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.05] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-medium text-neutral-100">
                  <Star className="w-3.5 h-3.5 text-amber-300" />
                  <span>Classificação, Temp. e Perfil</span>
                </span>
                <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'org' ? 'rotate-90' : ''}`} />
              </button>
              {openSection === 'org' && (
                <div className="px-3 pb-2.5 pt-1.5 space-y-2 bg-[#0c0d11]/60">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="p-2 rounded-lg bg-[#161821] border border-white/[0.06] space-y-1">
                      <span className="text-[10px] uppercase font-semibold text-neutral-400 block">
                        Estrelas
                      </span>
                      <StarRating
                        rating={currentRating}
                        onChange={(r) => void onPatchPwa(currentPwa.id, { rating: r })}
                        size="sm"
                      />
                    </div>
                    <div className="p-2 rounded-lg bg-[#161821] border border-white/[0.06] space-y-1">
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
                              data-testid={`floating-menu-temp-${key}`}
                              title={label}
                              aria-pressed={active}
                              onClick={() =>
                                void onPatchPwa(currentPwa.id, {
                                  temperature: active ? null : (key as PWATemperature),
                                })
                              }
                              className={`flex-1 h-6 rounded border text-[10px] font-semibold flex items-center justify-center gap-0.5 cursor-pointer ${
                                active
                                  ? cls
                                  : 'bg-[#0a0b0f] border-white/[0.08] text-neutral-400 hover:text-white'
                              }`}
                            >
                              <Icon className="w-3 h-3" />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="p-2 rounded-lg bg-[#161821] border border-white/[0.06] space-y-1">
                    <label htmlFor="fm-profile-select" className="text-[10px] uppercase font-semibold text-neutral-400 flex items-center gap-1">
                      <User className="w-3 h-3 text-sky-400" />
                      <span>Perfil da PWA (não muda janela ativa)</span>
                    </label>
                    <select
                      id="fm-profile-select"
                      data-testid="floating-menu-profile-select"
                      value={currentPwa.profileDirectory || ''}
                      onChange={(e) =>
                        void onPatchPwa(currentPwa.id, {
                          profileDirectory: e.target.value || null,
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-[#0a0b0f] border border-white/[0.1] text-white text-xs font-mono"
                    >
                      <option value="">Sem perfil</option>
                      {availableProfiles.map((prof) => {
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

          {/* 6. Orientação & Antipopup */}
          <div>
            <button
              type="button"
              data-testid="floating-menu-section-extension"
              aria-expanded={openSection === 'extension'}
              onClick={() => toggleSection('extension')}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-white/[0.05] text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 font-medium text-neutral-100">
                <Shield className="w-3.5 h-3.5 text-emerald-400" />
                <span>Orientação e Antipopup</span>
              </span>
              <ChevronRight className={`w-3.5 h-3.5 text-neutral-400 transition-transform ${openSection === 'extension' ? 'rotate-90' : ''}`} />
            </button>
            {openSection === 'extension' && (
              <div className="px-3 pb-2.5 pt-1.5 space-y-2 bg-[#0c0d11]/60">
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { mode: 'normal', label: 'Normal', Icon: Monitor },
                      { mode: 'portrait', label: 'Retrato', Icon: Smartphone },
                      { mode: 'landscape', label: 'Paisagem', Icon: Square },
                    ] as const
                  ).map(({ mode, label, Icon }) => {
                    const active = extensionConfig.orientation.defaultMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        data-testid={`floating-menu-orient-${mode}`}
                        onClick={() =>
                          void onUpdateExtensionConfig({
                            ...extensionConfig,
                            orientation: { ...extensionConfig.orientation, defaultMode: mode as OrientationMode },
                          })
                        }
                        className={`h-7 px-1.5 rounded border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer ${
                          active
                            ? 'bg-emerald-400 text-neutral-950 border-emerald-400 font-bold'
                            : 'bg-[#1a1c24] border-white/[0.08] text-neutral-300 hover:text-white'
                        }`}
                      >
                        <Icon className="w-3 h-3" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    data-testid="floating-menu-toggle-antipopup"
                    onClick={() =>
                      void onUpdateExtensionConfig({
                        ...extensionConfig,
                        antipopup: {
                          ...extensionConfig.antipopup,
                          paused: !extensionConfig.antipopup.paused,
                        },
                      })
                    }
                    className={`h-7 px-2 rounded border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer ${
                      !extensionConfig.antipopup.paused && extensionConfig.antipopup.enabled
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    }`}
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>
                      {extensionConfig.antipopup.paused ? 'Pausado' : 'Antipopup Ativo'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateExtensionConfig({
                        ...extensionConfig,
                        orientation: {
                          ...extensionConfig.orientation,
                          autoDetectPG: !extensionConfig.orientation.autoDetectPG,
                        },
                      })
                    }
                    className={`h-7 px-2 rounded border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer ${
                      extensionConfig.orientation.autoDetectPG
                        ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                        : 'bg-[#1a1c24] border-white/[0.08] text-neutral-400'
                    }`}
                  >
                    <span>
                      {extensionConfig.orientation.autoDetectPG ? 'Auto PG: Sim' : 'Auto PG: Não'}
                    </span>
                  </button>
                </div>

                {onOpenExtensionControls && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpanded(false);
                      onOpenExtensionControls();
                    }}
                    className="w-full h-7 rounded bg-[#1a1c24] hover:bg-[#232632] border border-white/[0.08] text-neutral-200 text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Configurações Avançadas (Alt+Shift+O)</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

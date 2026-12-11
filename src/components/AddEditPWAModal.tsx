import React, { useState, useEffect, useMemo, useRef } from 'react';
import { X, Globe, RotateCw, Upload } from 'lucide-react';
import { PWAFolder, PWAItem, PWATemperature } from '../types/pwa';
import { PWAIcon } from './PWAIcon';
import { StarRating } from './StarRating';
import {
  ChromeProfileOption,
  appendCacheBuster,
  formatChromeProfileDisplay,
  getCleanDomain,
  isDeprecatedGenericIconUrl,
  resolveFaviconAtInsertion,
} from '../utils/pwaLogic';
import { flattenFoldersHierarchy } from '../utils/folderLogic';

interface AddEditPWAModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (pwaData: Partial<PWAItem> & { name: string; url: string; category: string; group?: string; folderId?: string | null; notes: string }) => void;
  editingItem: PWAItem | null;
  existingGroups?: string[];
  existingCategories?: string[];
  folders?: PWAFolder[];
  availableProfiles?: ChromeProfileOption[];
  defaultFolderId?: string | null;
}

export const AddEditPWAModal: React.FC<AddEditPWAModalProps> = ({
  isOpen,
  onClose,
  onSave,
  editingItem,
  existingGroups,
  existingCategories = [],
  folders = [],
  availableProfiles = [],
  defaultFolderId = null,
}) => {
  const groupsList = existingGroups || existingCategories;
  const flatFolders = useMemo(() => flattenFoldersHierarchy(folders), [folders]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [group, setGroup] = useState('Geral');
  const [folderId, setFolderId] = useState('');
  const [notes, setNotes] = useState('');
  const [customIcon, setCustomIcon] = useState('');
  const [iconRefreshCount, setIconRefreshCount] = useState(0);
  const [profileDirectory, setProfileDirectory] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [pinned, setPinned] = useState(false);
  const [rating, setRating] = useState(0);
  const [temperature, setTemperature] = useState<PWATemperature | ''>('');
  const [error, setError] = useState('');
  const wasOpenRef = useRef(false);
  const lastEditingIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      lastEditingIdRef.current = null;
      return;
    }

    const currentEditId = editingItem?.id || null;
    if (wasOpenRef.current && lastEditingIdRef.current === currentEditId) {
      return;
    }

    wasOpenRef.current = true;
    lastEditingIdRef.current = currentEditId;

    if (editingItem) {
      setName(editingItem.name);
      setUrl(editingItem.url);
      setGroup(editingItem.group || editingItem.category || 'Geral');
      setFolderId(editingItem.folderId || '');
      setNotes(editingItem.notes || '');
      // Only lock customIcon if it is an actual user-entered external URL/upload, NOT internal /api/icon or generic favicons
      const isExternalUserIcon =
        Boolean(editingItem.icon) &&
        (editingItem.icon!.startsWith('http://') || editingItem.icon!.startsWith('https://') || editingItem.icon!.startsWith('data:')) &&
        !isDeprecatedGenericIconUrl(editingItem.icon) &&
        !editingItem.icon!.includes('/api/icon');
      setCustomIcon(isExternalUserIcon ? (editingItem.icon || '') : '');
      setIconRefreshCount(0);
      setProfileDirectory(editingItem.profileDirectory || '');
      setAliasesText(Array.isArray(editingItem.aliases) ? editingItem.aliases.join(', ') : '');
      const initialRating = typeof editingItem.rating === 'number' ? editingItem.rating : (editingItem.pinned ? 5 : 0);
      setRating(initialRating);
      setPinned(initialRating > 0);
      setTemperature(editingItem.temperature || '');
      setError('');
    } else {
      setName('');
      setUrl('');
      setGroup(groupsList[0] || 'Geral');
      setFolderId(defaultFolderId || '');
      setNotes('');
      setCustomIcon('');
      setIconRefreshCount(0);
      setProfileDirectory('');
      setAliasesText('');
      setRating(0);
      setPinned(false);
      setTemperature('');
      setError('');
    }
  }, [editingItem, isOpen, groupsList, defaultFolderId]);

  if (!isOpen) return null;

  // Auto-suggest name from URL domain if name is empty and pre-warm icon resolution
  const handleUrlBlur = () => {
    if (url.trim()) {
      try {
        const clean = getCleanDomain(url);
        const parts = clean.split('.');
        const domainName = parts[0] || '';
        if (domainName && !name.trim()) {
          setName(domainName.charAt(0).toUpperCase() + domainName.slice(1));
        }
        fetch(`/api/icon/resolve?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name || domainName)}`).catch(() => {});
      } catch {
        // ignore
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Por favor, informe o nome da PWA.');
      return;
    }
    if (!url.trim()) {
      setError('Por favor, informe a URL da PWA.');
      return;
    }

    let finalUrl = url.trim();
    if (!finalUrl.startsWith('http://') && !finalUrl.startsWith('https://')) {
      finalUrl = `https://${finalUrl}`;
    }

    const parsedAliases = aliasesText
      .split(/[,;\n]/)
      .map((a) => a.trim())
      .filter((a) => a.length > 0);

    const baseResolvedIcon =
      customIcon.trim() && !customIcon.includes('/api/icon')
        ? customIcon.trim()
        : resolveFaviconAtInsertion(finalUrl, undefined, name.trim());
    const resolvedIcon =
      iconRefreshCount > 0 && baseResolvedIcon
        ? appendCacheBuster(baseResolvedIcon, Date.now())
        : baseResolvedIcon;

    onSave({
      ...(editingItem ? { id: editingItem.id } : {}),
      name: name.trim(),
      url: finalUrl,
      category: group.trim() || 'Geral',
      group: group.trim() || 'Geral',
      folderId: folderId || null,
      notes: notes.trim(),
      icon: resolvedIcon,
      profileDirectory: profileDirectory.trim() || undefined,
      aliases: parsedAliases.length > 0 ? parsedAliases : undefined,
      pinned: rating > 0 || pinned,
      rating,
      temperature: temperature || undefined,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
      <div
        className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-pwa-title"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
          <h2 id="modal-pwa-title" className="text-sm font-semibold text-white">
            {editingItem ? 'Editar PWA' : 'Adicionar Nova PWA'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="p-2.5 rounded-md bg-rose-950/70 border border-rose-800 text-rose-300 text-xs">
              {error}
            </div>
          )}

          {/* Icon Preview */}
          <div className="flex items-center justify-between p-3 rounded-lg bg-neutral-950/60 border border-neutral-800/80 gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <PWAIcon
                icon={
                  customIcon.trim() ||
                  (url
                    ? `${resolveFaviconAtInsertion(url, undefined, name)}${
                        iconRefreshCount > 0 ? `&refresh=1&v=${iconRefreshCount}` : ''
                      }`
                    : '')
                }
                name={name || 'P'}
                url={url}
                size="lg"
              />
              <div className="min-w-0">
                <span className="text-xs font-semibold text-neutral-200 block truncate">
                  {name || 'Nome da PWA'}
                </span>
                <span className="text-[11px] text-neutral-400 block truncate">
                  {url ? getCleanDomain(url) : 'https://seu-app.com'}
                </span>
              </div>
            </div>
            {url && (
              <button
                type="button"
                onClick={() => {
                  setCustomIcon('');
                  setIconRefreshCount((prev) => prev + 1);
                  fetch(
                    `/api/icon/resolve?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name || '')}&refresh=1`
                  ).catch(() => {});
                }}
                title="Recarregar ícone padrão a partir da URL"
                className="shrink-0 px-2.5 py-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300 bg-emerald-950/60 hover:bg-emerald-900/80 border border-emerald-800/80 rounded-md transition-colors cursor-pointer flex items-center gap-1"
              >
                <RotateCw className="w-3 h-3" />
                <span>Atualizar Ícone</span>
              </button>
            )}
          </div>

          {/* URL Input */}
          <div>
            <label htmlFor="pwa-url" className="block text-xs font-medium text-neutral-300 mb-1">
              URL da Aplicação *
            </label>
            <div className="relative">
              <Globe className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="pwa-url"
                type="text"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onBlur={handleUrlBlur}
                placeholder="https://app.example.com"
                className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg pl-8 pr-3 py-2 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              />
            </div>
          </div>

          {/* Name Input */}
          <div>
            <label htmlFor="pwa-name" className="block text-xs font-medium text-neutral-300 mb-1">
              Nome da PWA *
            </label>
            <input
              id="pwa-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Notion, Linear, GitHub..."
              className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
            />
          </div>

          {/* Group & Folder Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="pwa-group" className="block text-xs font-medium text-neutral-300 mb-1">
                Grupo
              </label>
              <input
                id="pwa-group"
                type="text"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="Ex: Produtividade, Dev..."
                list="group-suggestions"
                className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              />
              <datalist id="group-suggestions">
                {groupsList.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="pwa-folder" className="block text-xs font-medium text-neutral-300 mb-1">
                Pasta
              </label>
              <select
                id="pwa-folder"
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              >
                <option value="">Sem Pasta (Raiz)</option>
                {flatFolders.map(({ folder, label }) => (
                  <option key={folder.id} value={folder.id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Notes / Anotações Field */}
          <div>
            <label htmlFor="pwa-notes" className="block text-xs font-medium text-neutral-300 mb-1">
              Campo para Anotações referentes à PWA
            </label>
            <textarea
              id="pwa-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex: Sprint diário às 10h; verificar backlog Q4; login na conta corporativa..."
              className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 resize-none"
            />
          </div>

          {/* Chrome Profile Directory (Optional, existing Chrome profiles only) */}
          <div>
            <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
              <label htmlFor="pwa-profile" className="block text-xs font-medium text-neutral-300">
                Perfil do Chrome (Opcional)
              </label>
              {availableProfiles.length > 0 && (
                <div className="flex gap-1 flex-wrap">
                  {availableProfiles.map((prof) => {
                    const disp = formatChromeProfileDisplay({ profileDirectory: prof.directory });
                    const isSelected = profileDirectory.toLowerCase() === prof.directory.toLowerCase();
                    return (
                      <button
                        key={prof.directory}
                        type="button"
                        onClick={() => setProfileDirectory(prof.directory)}
                        title={prof.displayName ? `${prof.directory} — ${prof.displayName}` : prof.directory}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-blue-900 border border-blue-600 text-blue-200 font-semibold'
                            : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-400'
                        }`}
                      >
                        {disp?.shortLabel || prof.directory}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <select
              id="pwa-profile"
              data-testid="add-edit-profile-select"
              value={profileDirectory}
              onChange={(e) => setProfileDirectory(e.target.value)}
              className="w-full bg-neutral-950 border border-neutral-800 text-neutral-300 text-xs rounded-lg px-3 py-1.5 focus:outline-none focus:border-emerald-500 font-mono"
            >
              <option value="">Sem perfil definido</option>
              {availableProfiles.map((prof) => {
                const disp = formatChromeProfileDisplay({ profileDirectory: prof.directory });
                return (
                  <option key={prof.directory} value={prof.directory}>
                    {disp?.badgeText || prof.directory}
                    {prof.displayName ? ` — ${prof.displayName}` : ''}
                  </option>
                );
              })}
              {profileDirectory &&
                !availableProfiles.some(
                  (p) => p.directory.toLowerCase() === profileDirectory.toLowerCase()
                ) && (
                  <option value={profileDirectory}>
                    {profileDirectory} (atual)
                  </option>
                )}
            </select>
          </div>

          {/* Aliases / Apelidos para busca inteligente */}
          <div>
            <label htmlFor="pwa-aliases" className="block text-xs font-medium text-neutral-300 mb-1">
              Apelidos / Tags de Busca (Opcional)
            </label>
            <input
              id="pwa-aliases"
              type="text"
              value={aliasesText}
              onChange={(e) => setAliasesText(e.target.value)}
              placeholder="Ex: 95D, CRM, Loja Principal (separados por vírgula)"
              className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-1.5 focus:outline-none focus:border-emerald-500"
            />
            <p className="text-[10px] text-neutral-400 mt-1">
              Digite apelidos ou códigos para encontrar esta PWA instantaneamente na busca.
            </p>
          </div>

          {/* Optional Custom Icon URL or Image File Upload */}
          <div>
            <label htmlFor="pwa-custom-icon" className="block text-xs font-medium text-neutral-300 mb-1">
              Ícone da PWA (URL da Imagem ou Upload do Computador)
            </label>
            <div className="space-y-2">
              <input
                id="pwa-custom-icon"
                type="text"
                value={customIcon}
                onChange={(e) => setCustomIcon(e.target.value)}
                placeholder="https://exemplo.com/icon.png ou cole a URL da imagem"
                className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-1.5 focus:outline-none focus:border-emerald-500 font-mono"
              />
              <div className="flex items-center gap-2">
                <input
                  type="file"
                  accept="image/*"
                  id="pwa-icon-file-upload"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      const reader = new FileReader();
                      reader.onload = (event) => {
                        if (event.target?.result) {
                          setCustomIcon(String(event.target.result));
                        }
                      };
                      reader.readAsDataURL(file);
                    }
                  }}
                />
                <label
                  htmlFor="pwa-icon-file-upload"
                  className="px-3 py-1.5 bg-neutral-900 hover:bg-neutral-800 text-xs text-emerald-400 hover:text-emerald-300 border border-neutral-700/80 rounded-lg cursor-pointer flex items-center gap-1.5 font-medium transition-colors"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Selecionar arquivo de imagem do computador...</span>
                </label>
                {customIcon && (
                  <button
                    type="button"
                    onClick={() => setCustomIcon('')}
                    className="text-[11px] text-rose-400 hover:text-rose-300 underline cursor-pointer"
                  >
                    Remover ícone customizado
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 1 to 5 Stars Classification & Temperature */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex items-center justify-between pt-1 pb-1 px-2 rounded-lg bg-neutral-950/60 border border-neutral-800/60 p-2">
              <div>
                <label className="text-xs font-medium text-neutral-200 block">
                  Classificação
                </label>
                <p className="text-[10px] text-neutral-400">
                  {rating > 0
                    ? `${rating} estrela${rating > 1 ? 's' : ''}`
                    : 'Sem estrelas'}
                </p>
              </div>
              <StarRating
                rating={rating}
                onChange={(newRating) => {
                  setRating(newRating);
                  setPinned(newRating > 0);
                }}
                size="sm"
              />
            </div>

            <div>
              <label htmlFor="pwa-temperature" className="block text-xs font-medium text-neutral-300 mb-1">
                Temperatura
              </label>
              <select
                id="pwa-temperature"
                data-testid="add-edit-temperature-select"
                value={temperature}
                onChange={(e) => setTemperature((e.target.value || '') as PWATemperature | '')}
                className="w-full bg-neutral-950 border border-neutral-800 text-neutral-200 text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-emerald-500"
              >
                <option value="">Sem temperatura</option>
                <option value="hot">Quente</option>
                <option value="warm">Morno</option>
                <option value="cold">Frio</option>
              </select>
            </div>
          </div>

          {/* Form Actions */}
          <div className="pt-3 border-t border-neutral-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg text-xs font-semibold text-neutral-950 bg-emerald-400 hover:bg-emerald-300 transition-colors shadow-xs cursor-pointer"
            >
              {editingItem ? 'Salvar Alterações' : 'Adicionar PWA'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

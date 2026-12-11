import React, { useEffect, useState } from 'react';
import {
  ChevronRight,
  Copy,
  FolderCog,
  Globe,
  Monitor,
  Plus,
  Shield,
  Smartphone,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { ExtensionConfig, OrientationMode } from '../types/pwa';
import {
  addAntiPopupDomainRule,
  createDefaultExtensionConfig,
  removeAntiPopupDomainRule,
} from '../utils/extensionConfigLogic';

interface ExtensionControlsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ModalSectionKey = 'orientation' | 'antipopup' | 'rules' | 'extension' | null;

export const ExtensionControlsModal: React.FC<ExtensionControlsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [config, setConfig] = useState<ExtensionConfig>(() => createDefaultExtensionConfig());
  const [extensionPath, setExtensionPath] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [newSelector, setNewSelector] = useState('');
  const [copiedPath, setCopiedPath] = useState(false);
  const [openSection, setOpenSection] = useState<ModalSectionKey>(null);

  useEffect(() => {
    if (!isOpen) return;
    setOpenSection(null);
    let cancelled = false;
    (async () => {
      try {
        const [cfgRes, statusRes] = await Promise.all([
          fetch('/api/extension/config', { cache: 'no-store' }),
          fetch('/api/extension/status', { cache: 'no-store' }),
        ]);
        if (!cancelled && cfgRes.ok) {
          const data = await cfgRes.json();
          if (data?.config) setConfig(data.config);
        }
        if (!cancelled && statusRes.ok) {
          const st = await statusRes.json();
          if (st?.extensionPath) setExtensionPath(st.extensionPath);
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const saveConfig = async (next: ExtensionConfig) => {
    setConfig(next);
    await fetch('/api/extension/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: next }),
    }).catch(() => {});
  };

  const toggleSection = (key: Exclude<ModalSectionKey, null>) => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  const orientationLabel =
    config.orientation.defaultMode === 'portrait'
      ? 'Retrato'
      : config.orientation.defaultMode === 'landscape'
      ? 'Paisagem'
      : 'Normal';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs">
      <div
        data-testid="extension-controls-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ext-controls-title"
        className="w-full max-w-lg max-h-[88vh] overflow-y-auto bg-[#12141a] border border-white/[0.1] rounded-xl shadow-2xl text-xs text-neutral-200"
      >
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-emerald-400" />
            <h2 id="ext-controls-title" className="text-sm font-bold text-white">
              Orientação & Antipopup (Extensão Auxiliar)
            </h2>
          </div>
          <button
            type="button"
            data-testid="extension-controls-close-btn"
            onClick={onClose}
            aria-label="Fechar janela de orientação e antipopup"
            className="p-1 rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="divide-y divide-white/[0.06]">
          {/* 1. Expandable Orientation Menu */}
          <section>
            <button
              type="button"
              data-testid="ext-section-orientation"
              aria-expanded={openSection === 'orientation'}
              onClick={() => toggleSection('orientation')}
              className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-white/[0.04] text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 font-semibold text-white">
                <Monitor className="w-4 h-4 text-sky-400" />
                <span>Orientação da Tela (Isolada por Aba)</span>
              </span>
              <span className="flex items-center gap-2 text-[11px] text-neutral-400">
                <span className="px-2 py-0.5 rounded bg-[#1b1e28] border border-white/[0.08] text-neutral-200">
                  {orientationLabel}
                </span>
                <ChevronRight className={`w-4 h-4 transition-transform ${openSection === 'orientation' ? 'rotate-90' : ''}`} />
              </span>
            </button>

            {openSection === 'orientation' && (
              <div className="px-4 pb-3.5 pt-1 space-y-2.5 bg-[#0e1015]">
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { mode: 'normal', label: 'Normal', Icon: Monitor },
                      { mode: 'portrait', label: 'Retrato', Icon: Smartphone },
                      { mode: 'landscape', label: 'Paisagem', Icon: Square },
                    ] as const
                  ).map(({ mode, label, Icon }) => {
                    const active = config.orientation.defaultMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        data-testid={`ext-orient-${mode}`}
                        onClick={() =>
                          void saveConfig({
                            ...config,
                            orientation: { ...config.orientation, defaultMode: mode as OrientationMode },
                          })
                        }
                        className={`h-8 rounded-lg border flex items-center justify-center gap-1.5 font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-emerald-400 text-neutral-950 border-emerald-400'
                            : 'bg-[#181b23] border-white/[0.08] text-neutral-200 hover:bg-[#202430]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.orientation.touchEmulation}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          orientation: { ...config.orientation, touchEmulation: e.target.checked },
                        })
                      }
                    />
                    <span>Emulação de toque</span>
                  </label>

                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.orientation.resizeWindow}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          orientation: { ...config.orientation, resizeWindow: e.target.checked },
                        })
                      }
                    />
                    <span>Ajustar dimensões</span>
                  </label>

                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.orientation.autoDetectPG}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          orientation: { ...config.orientation, autoDetectPG: e.target.checked },
                        })
                      }
                    />
                    <span>Detectar PG auto</span>
                  </label>
                </div>
              </div>
            )}
          </section>

          {/* 2. Expandable Antipopup Menu */}
          <section>
            <button
              type="button"
              data-testid="ext-section-antipopup"
              aria-expanded={openSection === 'antipopup'}
              onClick={() => toggleSection('antipopup')}
              className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-white/[0.04] text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 font-semibold text-white">
                <Shield className="w-4 h-4 text-emerald-400" />
                <span>Antipopup Seletivo (Vant, Vue, Ionic)</span>
              </span>
              <span className="flex items-center gap-2 text-[11px]">
                <span
                  className={`px-2 py-0.5 rounded border font-semibold ${
                    config.antipopup.paused
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                      : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  }`}
                >
                  {config.antipopup.paused ? 'Pausado' : 'Ativo'}
                </span>
                <ChevronRight className={`w-4 h-4 text-neutral-400 transition-transform ${openSection === 'antipopup' ? 'rotate-90' : ''}`} />
              </span>
            </button>

            {openSection === 'antipopup' && (
              <div className="px-4 pb-3.5 pt-1 space-y-2.5 bg-[#0e1015]">
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="ext-antipopup-pause-btn"
                    onClick={() =>
                      void saveConfig({
                        ...config,
                        antipopup: { ...config.antipopup, paused: !config.antipopup.paused },
                      })
                    }
                    className={`px-2.5 py-1 rounded border font-semibold cursor-pointer ${
                      config.antipopup.paused
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                        : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    }`}
                  >
                    {config.antipopup.paused ? 'Retomar Antipopup' : 'Pausar Antipopup'}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.antipopup.enabled}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          antipopup: { ...config.antipopup, enabled: e.target.checked },
                        })
                      }
                    />
                    <span>Antipopup habilitado globalmente</span>
                  </label>

                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.antipopup.showBlockedThumbnail}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          antipopup: { ...config.antipopup, showBlockedThumbnail: e.target.checked },
                        })
                      }
                    />
                    <span>Miniatura temporária com Restaurar</span>
                  </label>

                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.antipopup.preserveLegitimateModals}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          antipopup: {
                            ...config.antipopup,
                            preserveLegitimateModals: e.target.checked,
                          },
                        })
                      }
                    />
                    <span>Preservar login, cadastro, depósito e saque</span>
                  </label>

                  <label className="flex items-center gap-2 p-2 rounded-lg bg-[#181b23] border border-white/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.antipopup.preserveGameIframes}
                      onChange={(e) =>
                        void saveConfig({
                          ...config,
                          antipopup: { ...config.antipopup, preserveGameIframes: e.target.checked },
                        })
                      }
                    />
                    <span>Não interferir nos iframes dos jogos</span>
                  </label>
                </div>
              </div>
            )}
          </section>

          {/* 3. Expandable Domain Rules Menu */}
          <section>
            <button
              type="button"
              data-testid="ext-section-rules"
              aria-expanded={openSection === 'rules'}
              onClick={() => toggleSection('rules')}
              className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-white/[0.04] text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 font-semibold text-white">
                <Globe className="w-4 h-4 text-amber-400" />
                <span>Regras Persistentes por Domínio</span>
              </span>
              <span className="flex items-center gap-2 text-[11px] text-neutral-400">
                <span className="font-mono">({config.antipopup.domainRules.length})</span>
                <ChevronRight className={`w-4 h-4 transition-transform ${openSection === 'rules' ? 'rotate-90' : ''}`} />
              </span>
            </button>

            {openSection === 'rules' && (
              <div className="px-4 pb-3.5 pt-1 space-y-2 bg-[#0e1015]">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    data-testid="ext-rule-domain-input"
                    value={newDomain}
                    onChange={(e) => setNewDomain(e.target.value)}
                    placeholder="Domínio (ex: exemplo.com)"
                    className="flex-1 h-7 px-2 rounded bg-[#0c0d12] border border-white/[0.1] text-white"
                  />
                  <input
                    type="text"
                    data-testid="ext-rule-selector-input"
                    value={newSelector}
                    onChange={(e) => setNewSelector(e.target.value)}
                    placeholder="Seletor CSS (ex: .promo-modal)"
                    className="flex-1 h-7 px-2 rounded bg-[#0c0d12] border border-white/[0.1] text-white font-mono"
                  />
                  <button
                    type="button"
                    data-testid="ext-rule-add-btn"
                    disabled={!newDomain.trim() || !newSelector.trim()}
                    onClick={() => {
                      const next = addAntiPopupDomainRule(config, newDomain, newSelector);
                      setNewDomain('');
                      setNewSelector('');
                      void saveConfig(next);
                    }}
                    className="h-7 px-2.5 rounded bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-neutral-950 font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Adicionar</span>
                  </button>
                </div>

                {config.antipopup.domainRules.length > 0 && (
                  <div className="max-h-28 overflow-y-auto space-y-1 pt-1">
                    {config.antipopup.domainRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#0c0d12] border border-white/[0.06]"
                      >
                        <span className="truncate font-mono text-[11px]">
                          <strong className="text-emerald-300">{rule.domain}</strong> · {rule.selector}
                        </span>
                        <button
                          type="button"
                          onClick={() => void saveConfig(removeAntiPopupDomainRule(config, rule.id))}
                          className="text-rose-400 hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 4. Expandable Helper Extension Path Menu */}
          {extensionPath && (
            <section>
              <button
                type="button"
                data-testid="ext-section-path"
                aria-expanded={openSection === 'extension'}
                onClick={() => toggleSection('extension')}
                className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-white/[0.04] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 font-semibold text-white">
                  <FolderCog className="w-4 h-4 text-neutral-400" />
                  <span>Pasta da Extensão Auxiliar (MV3)</span>
                </span>
                <ChevronRight className={`w-4 h-4 text-neutral-400 transition-transform ${openSection === 'extension' ? 'rotate-90' : ''}`} />
              </button>

              {openSection === 'extension' && (
                <div className="px-4 pb-3.5 pt-1 space-y-2 bg-[#0e1015]">
                  <div className="p-2.5 rounded-lg bg-[#161922] border border-white/[0.08] flex items-center justify-between gap-2">
                    <div className="text-[11px] text-neutral-300 font-mono truncate">{extensionPath}</div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(extensionPath).catch(() => {});
                        setCopiedPath(true);
                        setTimeout(() => setCopiedPath(false), 1800);
                      }}
                      className="h-7 px-2.5 rounded bg-[#232632] hover:bg-[#2d3242] text-neutral-200 font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copiedPath ? 'Copiado!' : 'Copiar Caminho'}</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-neutral-400 leading-relaxed">
                    Dica Ubuntu: se o Chrome já estiver aberto sem <code className="font-mono text-neutral-200">--load-extension</code>, carregue esta pasta uma vez em{' '}
                    <code className="font-mono text-neutral-200">chrome://extensions</code> (Modo do desenvolvedor) no perfil utilizado.
                  </p>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

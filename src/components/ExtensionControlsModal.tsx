import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  FolderCog,
  Keyboard,
  Layers,
  Sparkles,
  X,
} from 'lucide-react';

interface ExtensionControlsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ExtensionControlsModal: React.FC<ExtensionControlsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [extensionPath, setExtensionPath] = useState('');
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const statusRes = await fetch('/api/extension/status', { cache: 'no-store' });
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
            <Layers className="w-4 h-4 text-emerald-400" />
            <h2 id="ext-controls-title" className="text-sm font-bold text-white">
              Extensão Auxiliar HubPWA & Atalhos
            </h2>
          </div>
          <button
            type="button"
            data-testid="extension-controls-close-btn"
            onClick={onClose}
            aria-label="Fechar janela de controle da extensão"
            className="p-1 rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* 1. Keyboard Shortcuts */}
          <section className="p-3 rounded-lg bg-[#0d0f14] border border-white/[0.08] space-y-2.5">
            <div className="flex items-center gap-2 text-white font-semibold">
              <Keyboard className="w-4 h-4 text-emerald-400" />
              <span>Atalhos de Navegação Sequencial</span>
            </div>
            <div className="space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between p-2 rounded bg-[#161922] border border-white/[0.05]">
                <span className="text-neutral-300">Avançar para a próxima PWA</span>
                <div className="flex items-center gap-1.5 font-mono text-emerald-300">
                  <kbd className="px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.1]">Alt+Shift+→</kbd>
                  <span className="text-neutral-500">ou</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.1]">Ctrl+Shift+→</kbd>
                </div>
              </div>

              <div className="flex items-center justify-between p-2 rounded bg-[#161922] border border-white/[0.05]">
                <span className="text-neutral-300">Voltar para a PWA anterior</span>
                <div className="flex items-center gap-1.5 font-mono text-emerald-300">
                  <kbd className="px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.1]">Alt+Shift+←</kbd>
                  <span className="text-neutral-500">ou</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.1]">Ctrl+Shift+←</kbd>
                </div>
              </div>
            </div>
            <p className="text-[10px] text-neutral-400">
              * Os atalhos são ignorados automaticamente quando você estiver digitando em campos de texto na página.
            </p>
          </section>

          {/* 2. HUD Features Summary */}
          <section className="p-3 rounded-lg bg-[#0d0f14] border border-white/[0.08] space-y-2">
            <div className="flex items-center gap-2 text-white font-semibold">
              <Sparkles className="w-4 h-4 text-teal-400" />
              <span>HUD Flutuante & Fila de Execução</span>
            </div>
            <ul className="space-y-1.5 text-[11px] text-neutral-300 list-disc list-inside">
              <li>Navegação contínua na mesma aba via <code className="font-mono text-neutral-200">chrome.tabs.update</code> sem abrir abas extras.</li>
              <li>HUD vertical flutuante e arrastável ancorado na lateral, com persistência de posição.</li>
              <li>Modo recolhido compacto (66px) e modo expandido completo (292px).</li>
              <li>Fila de execução reorganizável por arraste (drag-and-drop) sem interromper a navegação.</li>
              <li>Edição de estrelas, flags COM / RB / BON e metadados sincronizados diretamente com o Hub.</li>
              <li>Registro automático de acessos com controle estrito por PWA e perfil do navegador.</li>
            </ul>
          </section>

          {/* 3. Helper Extension Path */}
          {extensionPath && (
            <section className="p-3 rounded-lg bg-[#0d0f14] border border-white/[0.08] space-y-2">
              <div className="flex items-center gap-2 text-white font-semibold">
                <FolderCog className="w-4 h-4 text-neutral-400" />
                <span>Pasta da Extensão (Carregamento no Chrome)</span>
              </div>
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
                  {copiedPath ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedPath ? 'Copiado!' : 'Copiar Caminho'}</span>
                </button>
              </div>
              <p className="text-[10px] text-neutral-400 leading-relaxed">
                No Google Chrome, acesse <code className="font-mono text-neutral-200">chrome://extensions</code>, ative o Modo do desenvolvedor e clique em &quot;Carregar sem compactação&quot; selecionando esta pasta.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

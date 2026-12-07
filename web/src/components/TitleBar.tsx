import { useEffect, useState } from "react";
import { Minus, Square, Copy, X, Wallet } from "lucide-react";

interface TauriWindow {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onResized: (cb: () => void) => Promise<() => void>;
}

function getTauriWindow(): TauriWindow | null {
  const g = (window as unknown as { __TAURI__?: { window?: { getCurrentWindow?: () => TauriWindow } } }).__TAURI__;
  return g?.window?.getCurrentWindow ? g.window.getCurrentWindow() : null;
}

export function isTauriApp(): boolean {
  return getTauriWindow() !== null;
}

export function TitleBar() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getTauriWindow();
    if (!win) return;
    let unlisten: (() => void) | null = null;
    const sync = () => {
      win.isMaximized().then(setMaximized).catch(() => undefined);
    };
    sync();
    win.onResized(sync).then((fn) => {
      unlisten = fn;
    }).catch(() => undefined);
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const win = getTauriWindow();
  if (!win) return null;

  const btn =
    "h-full w-11 inline-flex items-center justify-center text-folio-text-sec hover:bg-folio-subtle hover:text-folio-text transition-colors duration-100 cursor-default";

  return (
    <div
      data-tauri-drag-region
      className="fixed top-0 inset-x-0 z-[100] h-8 flex items-center justify-between bg-folio-surface border-b border-folio-line select-none"
    >
      <div data-tauri-drag-region className="flex items-center gap-2 pl-3 h-full pointer-events-none">
        <span className="w-4 h-4 rounded-[5px] bg-folio-accent text-folio-on-accent flex items-center justify-center">
          <Wallet className="w-2.5 h-2.5" />
        </span>
        <span className="text-[12px] font-semibold text-folio-text-sec">Folio</span>
      </div>

      <div className="flex items-center h-full">
        <button type="button" aria-label="Minimizar" onClick={() => win.minimize()} className={btn}>
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label={maximized ? "Restaurar" : "Maximizar"}
          onClick={() => win.toggleMaximize()}
          className={btn}
        >
          {maximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
        </button>
        <button
          type="button"
          aria-label="Fechar"
          onClick={() => win.close()}
          className="h-full w-11 inline-flex items-center justify-center text-folio-text-sec hover:bg-[#E81123] hover:text-white transition-colors duration-100 cursor-default"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

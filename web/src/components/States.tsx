import { AlertTriangle, CheckCircle2, RefreshCw, Sparkles, WifiOff, X } from "lucide-react";
import type { ToastMessage } from "../context/AppContext";

export function MonthSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Carregando dados do mês">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-3">
            <div className="skeleton-block h-4 w-24" />
            <div className="skeleton-block h-7 w-36" />
            <div className="skeleton-block h-3 w-28" />
          </div>
        ))}
      </div>
      <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center justify-between py-2">
            <div className="flex items-center gap-3">
              <div className="skeleton-block w-10 h-10 rounded-xl" />
              <div className="space-y-2">
                <div className="skeleton-block h-4 w-44" />
                <div className="skeleton-block h-3 w-32" />
              </div>
            </div>
            <div className="skeleton-block h-5 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="bg-folio-surface border border-folio-line rounded-2xl p-10 text-center flex flex-col items-center gap-3">
      <div className="w-12 h-12 rounded-2xl bg-folio-accent-soft text-folio-accent-text flex items-center justify-center">
        <Sparkles className="w-6 h-6" />
      </div>
      <h3 className="text-base font-bold text-folio-text">{title}</h3>
      <p className="text-sm text-folio-muted max-w-md">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="folio-btn mt-2 px-5 py-2.5 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function OfflineBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="bg-folio-aviso-soft border border-folio-aviso/40 text-folio-aviso rounded-xl px-4 py-3 flex items-center justify-between gap-4">
      <div className="flex items-center gap-2.5 text-sm font-medium">
        <WifiOff className="w-4 h-4 shrink-0" />
        <span>Sem conexão com a internet. Ver dados e lançar no Folio exigem internet.</span>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="folio-btn px-3 py-1.5 bg-folio-surface border border-folio-line text-folio-text text-xs"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        Tentar novamente
      </button>
    </div>
  );
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="bg-folio-despesa-soft border border-folio-despesa/40 rounded-2xl p-6 flex items-center justify-between gap-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-folio-despesa shrink-0 mt-0.5" />
        <div>
          <div className="text-sm font-bold text-folio-despesa">Não foi possível conectar à nuvem</div>
          <div className="text-xs text-folio-text-sec mt-1">{message}</div>
        </div>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="folio-btn px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        Tentar novamente
      </button>
    </div>
  );
}

export function ToastBar({ toast, onDismiss }: { toast: ToastMessage; onDismiss: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 animate-modal-in bg-folio-surface border border-folio-line-strong rounded-xl px-4 py-3 flex items-center gap-3 max-w-md"
      style={{ boxShadow: "var(--folio-shadow-overlay)" }}
    >
      <CheckCircle2
        className={`w-4 h-4 shrink-0 ${
          toast.tone === "error"
            ? "text-folio-despesa"
            : toast.tone === "info"
            ? "text-folio-ia"
            : "text-folio-receita"
        }`}
      />
      <span className="text-sm font-medium text-folio-text">{toast.text}</span>
      {toast.undoLabel && toast.onUndo && (
        <button
          type="button"
          onClick={() => {
            toast.onUndo?.();
            onDismiss();
          }}
          className="text-xs font-bold text-folio-accent-text hover:underline cursor-pointer ml-1"
        >
          {toast.undoLabel}
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso"
        className="text-folio-muted hover:text-folio-text cursor-pointer"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

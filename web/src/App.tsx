import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight } from "lucide-react";
import type { Transaction } from "@folio/shared";
import { AppProvider, useApp, type RouteId } from "./context/AppContext";
import { Sidebar } from "./components/Sidebar";
import { ExportModal, TransactionDetailModal, TransactionModal } from "./components/Modals";
import { OfflineBanner, ToastBar } from "./components/States";
import { AuthScreen } from "./screens/AuthScreen";
import { BancoDetailScreen } from "./screens/BancoDetailScreen";
import { MesScreen } from "./screens/MesScreen";
import { ContasBancosScreen } from "./screens/ContasBancosScreen";
import { ReservasScreen } from "./screens/ReservasScreen";
import { CategoriasScreen, ConfigScreen, LivrosScreen, LogIaScreen } from "./screens/SecondaryScreens";
import { AndroidShell } from "./screens/AndroidShell";

function useIsMobile() {
  const [mobile, setMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const update = () => setMobile(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return mobile;
}

const ROUTE_LABELS: Record<RouteId, string> = {
  mes: "Visão Consolidada",
  contas: "Bancos",
  banco: "Banco",
  reservas: "Reservas",
  categorias: "Categorias",
  "log-ia": "Log da IA",
  configuracoes: "Configurações",
  livros: "Livros",
};

function FolioAppInner() {
  const {
    user,
    authLoading,
    offline,
    route,
    setRoute,
    activeBankId,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
    books,
    activeBookId,
    overview,
    refresh,
    toast,
    dismissToast,
  } = useApp();
  const isMobile = useIsMobile();

  const [txModalMode, setTxModalMode] = useState<"expense" | "income" | "transfer" | null>(null);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [detailTx, setDetailTx] = useState<Transaction | null>(null);
  const [showExport, setShowExport] = useState(false);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-folio-bg flex items-center justify-center text-sm font-semibold text-folio-muted">
        Carregando Folio...
      </div>
    );
  }

  if (!user) return <AuthScreen />;

  const activeAccountMap = new Map((overview?.accounts || []).map((a) => [a.id, a]));
  const activeBankMap = new Map((overview?.banks || []).map((b) => [b.id, b]));
  const activeCatMap = new Map((overview?.categories || []).map((c) => [c.id, c]));

  return (
    <>
      {isMobile ? (
        <AndroidShell
          onNewTransaction={() => { setEditingTx(null); setTxModalMode("expense"); }}
          onSelectTransaction={(tx) => setDetailTx(tx)}
        />
      ) : (
        <div className="min-h-screen bg-folio-bg flex">
          <Sidebar onOpenExport={() => setShowExport(true)} />
          <main className="flex-1 min-w-0 p-6 xl:p-8 max-w-[1320px] mx-auto space-y-5">
            {/* Barra de histórico de navegação (Voltar / Avançar + Breadcrumb + suporte ao botão lateral do mouse) */}
            <div className="flex items-center justify-between gap-3 pb-2 border-b border-folio-line/70">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={goBack}
                  disabled={!canGoBack}
                  title="Voltar para a tela anterior (Botão lateral do mouse ou Alt+←)"
                  aria-label="Voltar para a tela anterior"
                  className="h-8 px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-semibold bg-folio-surface border border-folio-line text-folio-text-sec hover:bg-folio-subtle hover:text-folio-text disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Voltar</span>
                </button>
                <button
                  type="button"
                  onClick={goForward}
                  disabled={!canGoForward}
                  title="Avançar (Botão lateral do mouse ou Alt+→)"
                  aria-label="Avançar"
                  className="h-8 w-8 rounded-lg inline-flex items-center justify-center bg-folio-surface border border-folio-line text-folio-text-sec hover:bg-folio-subtle hover:text-folio-text disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>

                <nav className="flex items-center gap-1.5 text-xs text-folio-muted pl-2" aria-label="Caminho atual">
                  {route === "banco" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setRoute("contas")}
                        className="hover:text-folio-text font-medium cursor-pointer"
                      >
                        Bancos
                      </button>
                      <ChevronRight className="w-3.5 h-3.5" />
                      <span className="font-bold text-folio-text">
                        {activeBankId ? activeBankMap.get(activeBankId)?.name || "Banco" : "Banco"}
                      </span>
                    </>
                  ) : (
                    <span className="font-semibold text-folio-text-sec">{ROUTE_LABELS[route]}</span>
                  )}
                </nav>
              </div>
            </div>

            {offline && <OfflineBanner onRetry={refresh} />}

            {books.length === 0 ? (
              <LivrosScreen />
            ) : route === "banco" && activeBankId ? (
              <BancoDetailScreen
                bankId={activeBankId}
                onNewTransaction={() => { setEditingTx(null); setTxModalMode("expense"); }}
                onSelectTransaction={(tx) => setDetailTx(tx)}
              />
            ) : route === "mes" ? (
              <MesScreen
                onNewTransaction={() => { setEditingTx(null); setTxModalMode("expense"); }}
                onNewTransfer={() => { setEditingTx(null); setTxModalMode("transfer"); }}
                onSelectTransaction={(tx) => setDetailTx(tx)}
                onEditTransaction={(tx) => { setDetailTx(null); setEditingTx(tx); }}
              />
            ) : route === "contas" ? (
              <ContasBancosScreen />
            ) : route === "reservas" ? (
              <ReservasScreen />
            ) : route === "categorias" ? (
              <CategoriasScreen />
            ) : route === "log-ia" ? (
              <LogIaScreen />
            ) : route === "livros" ? (
              <LivrosScreen />
            ) : (
              <ConfigScreen />
            )}
          </main>
        </div>
      )}

      {(txModalMode || editingTx) && overview && (
        <TransactionModal
          editing={editingTx}
          initialMode={txModalMode || "expense"}
          accounts={overview.accounts}
          banks={overview.banks}
          categories={overview.categories}
          books={books}
          activeBookId={activeBookId}
          onClose={() => { setTxModalMode(null); setEditingTx(null); }}
        />
      )}

      {detailTx && (
        <TransactionDetailModal
          tx={detailTx}
          account={activeAccountMap.get(detailTx.accountId)}
          bank={activeAccountMap.get(detailTx.accountId)?.bankId ? activeBankMap.get(activeAccountMap.get(detailTx.accountId)!.bankId!) : undefined}
          category={detailTx.categoryId ? activeCatMap.get(detailTx.categoryId) : undefined}
          onEdit={() => {
            setEditingTx(detailTx);
            setDetailTx(null);
          }}
          onClose={() => setDetailTx(null)}
        />
      )}

      {showExport && <ExportModal onClose={() => setShowExport(false)} />}
      {toast && <ToastBar toast={toast} onDismiss={dismissToast} />}
    </>
  );
}

export default function App() {
  return (
    <AppProvider>
      <FolioAppInner />
    </AppProvider>
  );
}

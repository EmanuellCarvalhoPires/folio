import { useEffect, useState } from "react";
import type { Transaction } from "@folio/shared";
import { AppProvider, useApp } from "./context/AppContext";
import { Sidebar } from "./components/Sidebar";
import { ExportModal, TransactionDetailModal, TransactionModal } from "./components/Modals";
import { OfflineBanner, ToastBar } from "./components/States";
import { AuthScreen } from "./screens/AuthScreen";
import { MesScreen } from "./screens/MesScreen";
import { ContasBancosScreen } from "./screens/ContasBancosScreen";
import { FaturasScreen } from "./screens/FaturasScreen";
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

function FolioAppInner() {
  const { user, authLoading, offline, route, books, activeBookId, overview, refresh, toast, dismissToast } = useApp();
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
            {offline && <OfflineBanner onRetry={refresh} />}

            {books.length === 0 ? (
              <LivrosScreen />
            ) : route === "mes" ? (
              <MesScreen
                onNewTransaction={() => { setEditingTx(null); setTxModalMode("expense"); }}
                onNewTransfer={() => { setEditingTx(null); setTxModalMode("transfer"); }}
                onSelectTransaction={(tx) => setDetailTx(tx)}
              />
            ) : route === "contas" ? (
              <ContasBancosScreen />
            ) : route === "faturas" ? (
              <FaturasScreen onNewExpense={() => { setEditingTx(null); setTxModalMode("expense"); }} />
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

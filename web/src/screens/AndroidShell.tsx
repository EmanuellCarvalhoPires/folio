import { useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Plus, Search, ShoppingBag, Wallet, X } from "lucide-react";
import { formatBRL, isTransactionNeutralizedInView, type Transaction, type TransactionViewScope } from "@folio/shared";
import { useApp } from "../context/AppContext";
import { BANK_STYLES } from "../components/BankCard";
import { BankChip } from "../components/BankChip";
import { DonutChart } from "../components/DonutChart";
import { EmptyState, ErrorCard, MonthSkeleton } from "../components/States";
import { YearMonthBar } from "../components/YearMonthBar";
import { getBankFilterKey } from "../domain/monthView";

/**
 * Experiência Android Enxuto (390px) orientada pelo Simple Finances (ADR-0004):
 * - Troca de livro (TopBar -> Sheet Meus Livros), Ano/Mês, Resumo (Receitas/Despesas/Economia),
 *   Donut, Strip rápido dos 4 bancos + Carteira, Abas, Busca, Lista de lançamentos e FAB +.
 * - Sem faturas, reservas, contas/bancos dedicadas, categorias, log IA, exportação ou token.
 */
export function AndroidShell({
  onNewTransaction,
  onSelectTransaction,
}: {
  onNewTransaction: () => void;
  onSelectTransaction: (tx: Transaction) => void;
}) {
  const {
    user, books, activeBookId, setActiveBookId,
    year, setYear, month, setMonth,
    overview, loadingOverview, overviewError, refresh,
    activeBankFilter, setActiveBankFilter,
    logout,
  } = useApp();

  const [tab, setTab] = useState<"expense" | "income" | "transfer">("expense");
  const [query, setQuery] = useState("");
  const [showBookSheet, setShowBookSheet] = useState(false);

  const activeBook = books.find((b) => b.id === activeBookId);
  const banks = overview?.banks || [];
  const accounts = overview?.accounts || [];
  const categories = overview?.categories || [];
  const transactions = overview?.transactions || [];

  const bankById = useMemo(() => new Map(banks.map((b) => [b.id, b])), [banks]);
  const accById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const viewScope: TransactionViewScope = activeBankFilter !== "todos" ? "bank" : "all";

  const bankScopedTxs = useMemo(() => {
    if (activeBankFilter === "todos") return transactions;
    return transactions.filter((t) => {
      const acc = accById.get(t.accountId);
      const bank = acc?.bankId ? bankById.get(acc.bankId) : null;
      if (activeBankFilter === "carteira") return acc?.type === "wallet";
      return Boolean(bank && (getBankFilterKey(bank) === activeBankFilter || bank.id === activeBankFilter));
    });
  }, [transactions, activeBankFilter, accById, bankById]);

  const tabCounts = useMemo(() => {
    let expense = 0;
    let income = 0;
    let neutral = 0;
    for (const t of bankScopedTxs) {
      if (isTransactionNeutralizedInView(t, viewScope)) {
        neutral += 1;
      } else if (t.kind === "expense" || (t.kind === "income" && Boolean(t.refundOfTransactionId))) {
        expense += 1;
      } else if (t.kind === "income") {
        income += 1;
      }
    }
    return { expense, income, neutral };
  }, [bankScopedTxs, viewScope]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bankScopedTxs.filter((t) => {
      const isNeutral = isTransactionNeutralizedInView(t, viewScope);
      if (tab === "transfer") {
        if (!isNeutral) return false;
      } else if (tab === "income") {
        if (t.kind !== "income" || Boolean(t.refundOfTransactionId) || isNeutral) return false;
      } else {
        if (isNeutral || !(t.kind === "expense" || (t.kind === "income" && Boolean(t.refundOfTransactionId)))) {
          return false;
        }
      }
      if (q) {
        if (!t.description.toLowerCase().includes(q) && !(t.bankDescription || "").toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [bankScopedTxs, tab, viewScope, query]);

  return (
    <div className="min-h-dvh bg-folio-bg pb-24 overflow-x-clip">
      {/* TopBar estilo Simple Finances */}
      <header className="sticky top-0 z-30 bg-folio-bg/95 backdrop-blur-sm px-4 py-3 flex items-center justify-between gap-2 border-b border-folio-line">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-9 h-9 rounded-xl bg-folio-accent flex items-center justify-center text-folio-on-accent">
            <Wallet className="w-5 h-5" />
          </div>
          <span className="text-base font-bold text-folio-text">Folio</span>
        </div>

        <button
          type="button"
          onClick={() => setShowBookSheet(true)}
          className="min-h-[44px] min-w-[44px] max-w-[160px] px-3 rounded-full bg-folio-surface border-[1.5px] border-folio-accent/60 inline-flex items-center gap-2 text-xs font-bold text-folio-text cursor-pointer"
        >
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: activeBook?.color || "var(--folio-accent)" }} />
          <span className="truncate">{activeBook?.name || "Livro"}</span>
          <ChevronDown className="w-3.5 h-3.5 shrink-0 text-folio-accent-text" />
        </button>

        <button
          type="button"
          onClick={logout}
          title="Sair da conta"
          aria-label="Sair da conta"
          className="min-w-[44px] min-h-[44px] w-11 h-11 shrink-0 rounded-full bg-folio-surface border border-folio-line flex items-center justify-center text-xs font-bold text-folio-accent-text cursor-pointer"
        >
          {user?.name?.slice(0, 2).toUpperCase() || "FO"}
        </button>
      </header>

      <main className="px-4 pt-3 space-y-3.5 max-w-lg mx-auto">
        <YearMonthBar year={year} month={month} onYearChange={setYear} onMonthChange={setMonth} compact />

        {overviewError ? (
          <ErrorCard message={overviewError} onRetry={refresh} />
        ) : loadingOverview && !overview ? (
          <MonthSkeleton />
        ) : overview ? (
          <>
            {/* SummaryCards estilo Simple Finances */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-folio-surface border border-folio-line rounded-2xl p-3.5 space-y-1">
                <div className="flex items-center justify-between text-xs text-folio-muted font-medium">
                  <span>Receitas</span>
                  <ArrowUpRight className="w-4 h-4 text-folio-receita" />
                </div>
                <div className="text-base font-bold tabular-nums text-folio-receita">{formatBRL(overview.summary.incomeCents)}</div>
              </div>
              <div className="bg-folio-surface border border-folio-line rounded-2xl p-3.5 space-y-1">
                <div className="flex items-center justify-between text-xs text-folio-muted font-medium">
                  <span>Despesas</span>
                  <ArrowDownRight className="w-4 h-4 text-folio-despesa" />
                </div>
                <div className="text-base font-bold tabular-nums text-folio-despesa">{formatBRL(overview.summary.expenseCents)}</div>
              </div>
            </div>

            <div className="bg-folio-surface border-[1.5px] border-folio-accent rounded-2xl p-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-folio-muted font-medium">Economia · Saldo líquido</div>
                <div className="text-lg font-bold tabular-nums text-folio-text">{formatBRL(overview.summary.netCents)}</div>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-folio-receita-soft text-folio-receita text-xs font-bold tabular-nums">
                {overview.summary.savingsPct >= 0 ? `+${overview.summary.savingsPct}%` : `${overview.summary.savingsPct}%`}
              </span>
            </div>

            {/* Donut compacto */}
            <div className="bg-folio-surface border border-folio-line rounded-2xl p-4">
              <DonutChart slices={overview.summary.byCategory} totalCents={overview.summary.expenseCents} compact />
            </div>

            {/* Strip rápido de bancos (44px touch targets) */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 max-w-full">
              <BankChip slug="todos" label="Todos" selected={activeBankFilter === "todos"} onClick={() => setActiveBankFilter("todos")} compact />
              {banks.map((b) => {
                const filterKey = getBankFilterKey(b);
                return (
                  <BankChip
                    key={b.id}
                    slug={b.slug}
                    monogram={b.monogram}
                    label={b.monogram}
                    selected={activeBankFilter === filterKey || activeBankFilter === b.id}
                    onClick={() => setActiveBankFilter(filterKey)}
                    compact
                  />
                );
              })}
              <BankChip slug="carteira" label="Carteira" selected={activeBankFilter === "carteira"} onClick={() => setActiveBankFilter("carteira")} compact />
            </div>

            {/* Abas segmentadas */}
            <div className="grid grid-cols-3 gap-1 p-1 bg-folio-subtle rounded-xl">
              {([
                ["expense", `Despesas (${tabCounts.expense})`],
                ["income", `Receitas (${tabCounts.income})`],
                ["transfer", `Neutros (${tabCounts.neutral})`],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`min-h-[44px] min-w-[44px] px-1.5 rounded-lg text-xs font-bold tabular-nums truncate cursor-pointer transition-colors duration-150 motion-reduce:transition-none ${
                    tab === id ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Busca */}
            <div className="relative">
              <Search className="w-4 h-4 text-folio-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por descrição ou etiqueta..."
                className="w-full min-h-[44px] h-11 pl-10 pr-3 rounded-xl bg-folio-surface border border-folio-line-strong text-sm text-folio-text"
              />
            </div>

            {/* Lista de lançamentos */}
            {filtered.length === 0 ? (
              <EmptyState title="Nenhum lançamento neste mês" description="Toque no botão + abaixo para criar o primeiro lançamento." />
            ) : (
              <div className="bg-folio-surface rounded-xl border border-folio-line divide-y divide-folio-line overflow-hidden">
                {filtered.map((tx) => {
                  const acc = accById.get(tx.accountId);
                  const bank = acc?.bankId ? bankById.get(acc.bankId) : null;
                  const cat = tx.categoryId ? catById.get(tx.categoryId) : null;
                  const st = BANK_STYLES[bank?.slug || "carteira"] || BANK_STYLES.custom;
                  return (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => onSelectTransaction(tx)}
                      className="w-full min-h-[64px] min-w-[44px] text-left px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-folio-elevated/60 transition-colors duration-150 motion-reduce:transition-none"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: st.softVar, color: st.textVar }}>
                          <ShoppingBag className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-folio-text truncate">{tx.description}</div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-folio-muted mt-0.5">
                            <span className="tabular-nums">{tx.date.slice(5).split("-").reverse().join("/")}</span>
                            {cat && <span className="truncate max-w-[110px]">· {cat.name}</span>}
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold" style={{ backgroundColor: st.softVar, color: st.textVar }}>
                              {bank?.monogram || "R$"}
                            </span>
                          </div>
                        </div>
                      </div>
                      <span
                        className={`text-sm font-bold tabular-nums shrink-0 ${
                          tx.kind === "income"
                            ? "text-folio-receita"
                            : tx.kind === "expense"
                              ? "text-folio-despesa"
                              : "text-folio-text-sec"
                        }`}
                      >
                        {tx.kind === "income" ? "+ " : tx.kind === "expense" ? "- " : ""}
                        {formatBRL(tx.amountCents)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </main>

      {/* FAB + (56×56px estilo Simple Finances) */}
      <button
        type="button"
        onClick={onNewTransaction}
        aria-label="Novo lançamento"
        className="folio-btn fixed bottom-5 right-5 z-40 w-14 h-14 !rounded-full bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent shadow-lg"
      >
        <Plus className="w-6 h-6" />
      </button>

      {/* Sheet Trocar Livro */}
      {showBookSheet && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-end justify-center" onClick={() => setShowBookSheet(false)}>
          <div className="animate-sheet-up w-full max-w-lg bg-folio-surface rounded-t-3xl p-5 space-y-4 border-t border-folio-line" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-folio-text">Meus Livros</h3>
              <button type="button" onClick={() => setShowBookSheet(false)} aria-label="Fechar" className="min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center text-folio-muted cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-2.5 pb-4">
              {books.map((b) => {
                const selected = b.id === activeBookId;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      setActiveBookId(b.id);
                      setShowBookSheet(false);
                    }}
                    className={`w-full min-h-[56px] px-4 py-3 rounded-2xl border flex items-center justify-between text-left cursor-pointer ${
                      selected ? "bg-folio-accent-soft border-folio-accent border-[1.5px]" : "bg-folio-elevated border-folio-line"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-3.5 h-3.5 rounded-full" style={{ backgroundColor: b.color }} />
                      <div>
                        <div className="text-sm font-bold text-folio-text">{b.name}</div>
                        <div className="text-xs text-folio-muted">{b.type === "comercial" ? "Comercial" : "Individual"}</div>
                      </div>
                    </div>
                    <span className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(b.totalBalanceCents)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

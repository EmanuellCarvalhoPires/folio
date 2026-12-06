import { useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronRight,
  PiggyBank,
  Plus,
  Search,
  ShoppingBag,
  Sparkles,
  TriangleAlert,
  Wallet,
} from "lucide-react";
import { formatBRL, type Transaction } from "@folio/shared";
import { useApp } from "../context/AppContext";
import { BANK_STYLES } from "../components/BankCard";
import { BankChip } from "../components/BankChip";
import { DonutChart } from "../components/DonutChart";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState, ErrorCard, MonthSkeleton } from "../components/States";
import { YearMonthBar } from "../components/YearMonthBar";

const MONTH_FULL = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

export function MesScreen({
  onNewTransaction,
  onNewTransfer,
  onSelectTransaction,
}: {
  onNewTransaction: () => void;
  onNewTransfer: () => void;
  onSelectTransaction: (tx: Transaction) => void;
}) {
  const {
    overview, loadingOverview, overviewError, refresh,
    year, setYear, month, setMonth,
    activeBankFilter, setActiveBankFilter,
    highlightedAiTxId, setRoute,
  } = useApp();

  const [tab, setTab] = useState<"all" | "expense" | "income" | "transfer">("all");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"date" | "amount">("date");

  const banks = overview?.banks || [];
  const accounts = overview?.accounts || [];
  const categories = overview?.categories || [];
  const transactions = overview?.transactions || [];

  const bankById = useMemo(() => new Map(banks.map((b) => [b.id, b])), [banks]);
  const accById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const negativeAccounts = useMemo(
    () => accounts.filter((a) => a.type === "checking" && a.balanceCents < 0),
    [accounts]
  );

  const filtered = useMemo(() => {
    return transactions
      .filter((t) => {
        if (tab !== "all" && t.kind !== tab) return false;
        if (activeBankFilter !== "todos") {
          const acc = accById.get(t.accountId);
          const bank = acc?.bankId ? bankById.get(acc.bankId) : null;
          if (activeBankFilter === "carteira") {
            if (acc?.type !== "wallet") return false;
          } else if (bank?.slug !== activeBankFilter) {
            return false;
          }
        }
        if (query.trim()) {
          const q = query.trim().toLowerCase();
          const catName = t.categoryId ? catById.get(t.categoryId)?.name.toLowerCase() || "" : "";
          const match = t.description.toLowerCase().includes(q) || catName.includes(q) || t.tags.some((tg) => tg.toLowerCase().includes(q));
          if (!match) return false;
        }
        return true;
      })
      .sort((a, b) => (sortBy === "amount" ? b.amountCents - a.amountCents : b.date.localeCompare(a.date)));
  }, [transactions, tab, activeBankFilter, query, sortBy, accById, bankById, catById]);

  if (overviewError) return <ErrorCard message={overviewError} onRetry={refresh} />;
  if (loadingOverview && !overview) return <MonthSkeleton />;
  if (!overview) return null;

  const { summary } = overview;
  const expenseRatio = summary.incomeCents > 0 ? Math.round((summary.expenseCents / summary.incomeCents) * 100) : 0;

  // Resumo por banco para o Strip horizontal
  const bankStrip = banks.map((b) => {
    const cc = accounts.find((a) => a.bankId === b.id && a.type === "checking");
    const card = accounts.find((a) => a.bankId === b.id && a.type === "card");
    const inv = overview.invoices.find((i) => i.cardId === card?.id);
    return { bank: b, cc, card, inv };
  });
  const walletAcc = accounts.find((a) => a.type === "wallet");

  return (
    <div className="space-y-6">
      {/* Cabeçalho + Alerta Saldo Negativo + CTA Primário Único */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-folio-text">
              {MONTH_FULL[month - 1]} {year}
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-folio-accent-soft text-folio-accent-text">
              Livro {overview.book.name}
            </span>
          </div>
          <p className="text-xs text-folio-muted mt-0.5">
            Visão mensal consolidada · Bancos separados · Atualização em tempo real
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {negativeAccounts.map((acc) => {
            const b = acc.bankId ? bankById.get(acc.bankId) : null;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => setRoute("contas")}
                className="inline-flex items-center gap-2 min-h-[32px] px-3 py-1.5 rounded-full bg-folio-aviso-soft border border-folio-aviso/40 text-folio-aviso text-xs font-semibold cursor-pointer hover:opacity-90 transition-opacity duration-150"
              >
                <TriangleAlert className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate tabular-nums">{b?.name || acc.name} · {formatBRL(acc.balanceCents)} · Saldo negativo</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={onNewTransfer}
            className="folio-btn px-4 py-2.5 bg-folio-surface border border-folio-line-strong text-folio-text text-sm hover:bg-folio-elevated"
          >
            <ArrowLeftRight className="w-4 h-4" />
            Transferir
          </button>

          <button
            type="button"
            onClick={onNewTransaction}
            className="folio-btn px-5 py-2.5 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
          >
            <Plus className="w-4 h-4" />
            Novo lançamento
          </button>
        </div>
      </div>

      {/* Faixa de Ano e Mês (Simple Finances) */}
      <div className="bg-folio-surface border border-folio-line rounded-2xl px-4 py-2.5">
        <YearMonthBar year={year} month={month} onYearChange={setYear} onMonthChange={setMonth} />
      </div>

      {/* 3 Cards de Resumo + Donut vetorial por Categoria */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-2.5 xl:col-span-3 bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-folio-muted">Receitas</span>
            <span className="w-8 h-8 rounded-lg bg-folio-receita-soft text-folio-receita flex items-center justify-center">
              <ArrowUpRight className="w-4 h-4" />
            </span>
          </div>
          <div className="text-[22px] font-bold tracking-tight tabular-nums text-folio-receita">
            {formatBRL(summary.incomeCents)}
          </div>
          <div className="text-xs text-folio-muted">
            {transactions.filter((t) => t.kind === "income").length} entradas no mês
          </div>
        </div>

        <div className="lg:col-span-2.5 xl:col-span-3 bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-folio-muted">Despesas</span>
            <span className="w-8 h-8 rounded-lg bg-folio-despesa-soft text-folio-despesa flex items-center justify-center">
              <ArrowDownRight className="w-4 h-4" />
            </span>
          </div>
          <div className="text-[22px] font-bold tracking-tight tabular-nums text-folio-despesa">
            {formatBRL(summary.expenseCents)}
          </div>
          <div className="text-xs text-folio-muted tabular-nums">{expenseRatio}% das receitas</div>
        </div>

        <div className="lg:col-span-3 xl:col-span-2 bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-folio-muted">Economia · Saldo</span>
            <span className="w-8 h-8 rounded-lg bg-folio-accent-soft text-folio-accent-text flex items-center justify-center">
              <PiggyBank className="w-4 h-4" />
            </span>
          </div>
          <div className={`text-[22px] font-bold tracking-tight tabular-nums ${summary.netCents >= 0 ? "text-folio-accent-text" : "text-folio-despesa"}`}>
            {formatBRL(summary.netCents)}
          </div>
          <div className="text-xs font-semibold text-folio-receita tabular-nums">
            {summary.savingsPct >= 0 ? `+${summary.savingsPct}% economizado` : `${summary.savingsPct}% déficit`}
          </div>
        </div>

        <div className="lg:col-span-4 xl:col-span-4 bg-folio-surface border border-folio-line rounded-2xl p-5 flex items-center">
          <DonutChart slices={summary.byCategory} totalCents={summary.expenseCents} />
        </div>
      </div>

      {/* Strip interativo dos 4 Bancos Principais + Carteira */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {bankStrip.map(({ bank, cc, inv }) => {
          const st = BANK_STYLES[bank.slug] || BANK_STYLES.custom;
          const isNeg = (cc?.balanceCents ?? 0) < 0;
          const isSelected = activeBankFilter === bank.slug;
          return (
            <button
              key={bank.id}
              type="button"
              onClick={() => setActiveBankFilter(isSelected ? "todos" : bank.slug)}
              className="text-left bg-folio-surface rounded-xl p-3.5 border transition-transform duration-150 cursor-pointer hover:-translate-y-0.5"
              style={{
                borderColor: isSelected ? st.ring : isNeg ? "var(--folio-aviso)" : "var(--folio-line)",
                borderWidth: isSelected || isNeg ? 1.5 : 1,
                backgroundColor: isSelected ? st.softVar : "var(--folio-surface)",
              }}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-6 h-6 rounded-md text-[10px] font-bold text-white flex items-center justify-center shrink-0" style={{ backgroundColor: st.badgeBg }}>
                    {bank.monogram}
                  </span>
                  <span className="text-xs font-bold text-folio-text truncate">{bank.name}</span>
                </div>
                {isNeg && <TriangleAlert className="w-3.5 h-3.5 text-folio-aviso shrink-0" />}
              </div>
              <div className={`text-sm font-bold tabular-nums ${isNeg ? "text-folio-aviso" : "text-folio-text"}`}>
                {cc ? formatBRL(cc.balanceCents) : "—"}
              </div>
              <div className="text-[11px] text-folio-muted mt-0.5 truncate tabular-nums">
                {isNeg ? "Saldo negativo" : inv ? `Fatura ${formatBRL(inv.totalCents)}` : "Conta corrente"}
              </div>
            </button>
          );
        })}

        {walletAcc && (
          <button
            type="button"
            onClick={() => setActiveBankFilter(activeBankFilter === "carteira" ? "todos" : "carteira")}
            className="text-left bg-folio-surface rounded-xl p-3.5 border transition-transform duration-150 cursor-pointer hover:-translate-y-0.5"
            style={{
              borderColor: activeBankFilter === "carteira" ? "var(--bank-wallet)" : "var(--folio-line)",
              borderWidth: activeBankFilter === "carteira" ? 1.5 : 1,
            }}
          >
            <div className="flex items-center gap-2 mb-2">
              <span className="w-6 h-6 rounded-md bg-folio-subtle text-folio-text-sec flex items-center justify-center shrink-0">
                <Wallet className="w-3.5 h-3.5" />
              </span>
              <span className="text-xs font-bold text-folio-text truncate">Carteira</span>
            </div>
            <div className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(walletAcc.balanceCents)}</div>
            <div className="text-[11px] text-folio-muted mt-0.5 truncate">Dinheiro vivo</div>
          </button>
        )}
      </div>

      {/* Painel de Lançamentos: Abas + Busca + Chips de Banco + Lista */}
      <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-folio-subtle rounded-xl">
            {([
              ["all", `Todos (${transactions.length})`],
              ["expense", `Despesas (${transactions.filter((t) => t.kind === "expense").length})`],
              ["income", `Receitas (${transactions.filter((t) => t.kind === "income").length})`],
              ["transfer", `Transferências (${transactions.filter((t) => t.kind === "transfer").length})`],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`min-h-[28px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer tabular-nums ${
                  tab === id ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted hover:text-folio-text"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-1 max-w-md justify-end">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-folio-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar lançamento, categoria ou #etiqueta..."
                className="w-full h-9 pl-9 pr-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text focus:border-folio-accent"
              />
            </div>
            <select
              aria-label="Ordenar por"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "date" | "amount")}
              className="h-9 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs font-semibold text-folio-text-sec"
            >
              <option value="date">Mais recentes</option>
              <option value="amount">Maior valor</option>
            </select>
          </div>
        </div>

        {/* Chips de filtro rápido por banco */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <BankChip slug="todos" label="Todos" selected={activeBankFilter === "todos"} onClick={() => setActiveBankFilter("todos")} />
          {banks.map((b) => (
            <BankChip
              key={b.id}
              slug={b.slug}
              monogram={b.monogram}
              label={b.name}
              selected={activeBankFilter === b.slug}
              onClick={() => setActiveBankFilter(b.slug)}
            />
          ))}
          <BankChip slug="carteira" label="Carteira" selected={activeBankFilter === "carteira"} onClick={() => setActiveBankFilter("carteira")} />
        </div>

        {/* Lista */}
        {filtered.length === 0 ? (
          <EmptyState
            title="Nenhum lançamento neste filtro"
            description="Registre seu primeiro gasto, receita ou transferência neste mês, ou limpe os filtros de banco/busca."
            actionLabel="Criar primeiro lançamento"
            onAction={onNewTransaction}
          />
        ) : (
          <div className="flex flex-col">
            {filtered.map((tx) => {
              const acc = accById.get(tx.accountId);
              const bank = acc?.bankId ? bankById.get(acc.bankId) : null;
              const cat = tx.categoryId ? catById.get(tx.categoryId) : null;
              const slug = bank?.slug || "carteira";
              const st = BANK_STYLES[slug] || BANK_STYLES.custom;
              const isAiHighlight = highlightedAiTxId === tx.id || (tx.aiCreated && !tx.userCorrected);

              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => onSelectTransaction(tx)}
                  className={`w-full min-h-[56px] text-left flex items-center justify-between gap-3 px-4 py-3.5 transition-colors duration-150 cursor-pointer hover:bg-folio-elevated ${
                    isAiHighlight
                      ? "rounded-xl bg-folio-ia-soft border border-folio-ia animate-ai-row my-1"
                      : "bg-folio-surface border-b border-folio-line last:border-b-0"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: st.softVar, color: st.textVar }}
                    >
                      <ShoppingBag className="w-[18px] h-[18px]" />
                    </div>
                    <div className="min-w-0">
                      <div className={`text-sm font-semibold text-folio-text truncate ${tx.refunded ? "line-through opacity-60" : ""}`}>
                        {tx.description}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-xs">
                        <span className="text-folio-muted tabular-nums">{tx.date.split("-").reverse().join("/")}</span>
                        {cat && <span className="font-semibold text-folio-text-sec truncate max-w-[160px]">{cat.name}</span>}
                        <span
                          className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                          style={{ backgroundColor: st.softVar, color: st.textVar }}
                        >
                          {bank ? `${bank.name} · ${acc?.type === "card" ? "Cartão" : tx.isPix ? "Pix" : "Corrente"}` : "Carteira"}
                        </span>
                        {tx.installmentTotal && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-folio-subtle text-folio-muted">
                            {tx.installmentNumber}/{tx.installmentTotal}
                          </span>
                        )}
                        {tx.recurrenceActive && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-folio-subtle text-folio-text-sec">
                            Recorrente
                          </span>
                        )}
                        {tx.refunded && <StatusBadge kind="estornado" />}
                        {isAiHighlight && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-folio-ia">
                            <Sparkles className="w-3 h-3" />
                            Alterado pela IA
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-[15px] font-bold tabular-nums ${
                        tx.kind === "income"
                          ? "text-folio-receita"
                          : tx.kind === "expense"
                          ? "text-folio-despesa"
                          : "text-folio-text-sec"
                      } ${tx.refunded ? "line-through opacity-55" : ""}`}
                    >
                      {tx.kind === "income" ? "+ " : tx.kind === "expense" ? "- " : ""}
                      {formatBRL(tx.amountCents)}
                    </span>
                    <ChevronRight className="w-4 h-4 text-folio-muted" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

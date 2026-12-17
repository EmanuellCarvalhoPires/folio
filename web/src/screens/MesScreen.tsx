import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  Filter,
  Landmark,
  Layers,
  Pencil,
  PiggyBank,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tag,
  Trash2,
  TriangleAlert,
  Wallet,
  X,
} from "lucide-react";
import {
  formatBRL,
  isTransactionNeutralizedInView,
  type BankSlug,
  type Transaction,
} from "@folio/shared";
import { api } from "../api/client";
import { useApp } from "../context/AppContext";
import { BANK_STYLES } from "../components/BankCard";
import { DonutChart } from "../components/DonutChart";
import { EmptyState, ErrorCard, MonthSkeleton } from "../components/States";
import { YearMonthBar } from "../components/YearMonthBar";
import {
  buildAllocationDonut,
  buildMonthTableView,
  computeNextInternalTransferOverride,
  formatShortDate,
  getBankFilterKey,
  getModeLabel,
  isInternalTransferTx,
  isOpenFinanceTx,
  nextSortLevels,
  type FilterGroup,
  type SortCol,
  type SortLevel,
} from "../domain/monthView";

const MONTH_FULL = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

const COL_LABELS: Record<SortCol, string> = {
  date: "Data",
  description: "Lançamento",
  bank: "Origem / Banco",
  mode: "Modalidade",
  amount: "Valor",
};

const BANK_CHIP_STYLE: Record<BankSlug | "wallet", { bg: string; text: string }> = {
  nubank: { bg: "var(--bank-nubank-soft)", text: "var(--bank-nubank)" },
  itau: { bg: "var(--bank-itau-soft)", text: "var(--bank-itau)" },
  picpay: { bg: "var(--bank-picpay-soft)", text: "var(--bank-picpay)" },
  mp: { bg: "var(--bank-mp-soft)", text: "var(--bank-mp)" },
  custom: { bg: "var(--folio-accent-soft)", text: "var(--folio-accent-text)" },
  wallet: { bg: "var(--bank-wallet-soft)", text: "var(--bank-wallet)" },
};

function GroupIcon({ group }: { group: FilterGroup }) {
  switch (group) {
    case "banco":
      return <Landmark className="w-3 h-3 shrink-0" />;
    case "categoria":
      return <Tag className="w-3 h-3 shrink-0" />;
    case "modalidade":
      return <SlidersHorizontal className="w-3 h-3 shrink-0" />;
    default:
      return <Layers className="w-3 h-3 shrink-0" />;
  }
}

export function MesScreen({
  onNewTransaction,
  onNewTransfer,
  onSelectTransaction,
  onEditTransaction,
}: {
  onNewTransaction: () => void;
  onNewTransfer: () => void;
  onSelectTransaction: (tx: Transaction) => void;
  onEditTransaction: (tx: Transaction) => void;
}) {
  const {
    activeBookId,
    overview,
    loadingOverview,
    overviewError,
    refresh,
    year,
    setYear,
    month,
    setMonth,
    activeBankFilter,
    setActiveBankFilter,
    openBankDetail,
    showToast,
  } = useApp();

  // 3 seções principais: Receitas, Despesas e Transferências (clicar na ativa mostra todas)
  const [section, setSection] = useState<"income" | "expense" | "transfer" | null>("expense");
  const [includePending, setIncludePending] = useState(true);
  const [selectedFilters, setSelectedFilters] = useState<string[]>([]);
  const [filterQuery, setFilterQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [showSortPanel, setShowSortPanel] = useState(false);
  const [query, setQuery] = useState("");
  const [sortLevels, setSortLevels] = useState<SortLevel[]>([{ col: "date", dir: "desc" }]);
  const [groupDepth, setGroupDepth] = useState<0 | 1 | 2>(0);
  const [hasOpenFinanceMappings, setHasOpenFinanceMappings] = useState(false);
  const [syncingOpenFinance, setSyncingOpenFinance] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getOpenFinanceStatus()
      .then((res) => {
        if (active) setHasOpenFinanceMappings(res.config.configured && res.mappings.length > 0);
      })
      .catch(() => {
        if (active) setHasOpenFinanceMappings(false);
      });
    return () => {
      active = false;
    };
  }, [activeBookId]);

  const handleSyncOpenFinance = async () => {
    setSyncingOpenFinance(true);
    try {
      const res = await api.syncOpenFinance();
      await refresh();
      showToast({
        text:
          res.errors.length > 0
            ? `Open Finance: ${res.errors[0]}`
            : `Open Finance sincronizado: ${res.importedCount} novo(s), ${res.updatedCount} atualizado(s).`,
        tone: res.errors.length > 0 ? "error" : "success",
      });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setSyncingOpenFinance(false);
    }
  };

  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const sortWrapRef = useRef<HTMLDivElement | null>(null);
  const filterSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (showFilters) {
      setTimeout(() => filterSearchRef.current?.focus(), 0);
    }
  }, [showFilters]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (showFilters && filterWrapRef.current && !filterWrapRef.current.contains(target)) {
        setShowFilters(false);
      }
      if (showSortPanel && sortWrapRef.current && !sortWrapRef.current.contains(target)) {
        setShowSortPanel(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowFilters(false);
        setShowSortPanel(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showFilters, showSortPanel]);

  const banks = overview?.banks || [];
  const accounts = overview?.accounts || [];
  const categories = overview?.categories || [];
  const transactions = overview?.transactions || [];
  const investments = overview?.investments || [];

  const bankById = useMemo(() => new Map(banks.map((b) => [b.id, b])), [banks]);
  const accById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const walletAcc = useMemo(() => accounts.find((a) => a.type === "wallet"), [accounts]);

  const monthView = useMemo(
    () =>
      buildMonthTableView({
        banks,
        accounts,
        categories,
        transactions,
        activeBankFilter,
        includePending,
        selectedFilters,
        query,
        section,
        sortLevels,
        groupDepth,
      }),
    [
      banks,
      accounts,
      categories,
      transactions,
      activeBankFilter,
      includePending,
      selectedFilters,
      query,
      section,
      sortLevels,
      groupDepth,
    ]
  );

  const {
    viewScope,
    allFilterOptions,
    negativeAccounts,
    bankScopedAllStatus,
    tableBaseTransactions,
    filtered,
    groupedRows,
  } = monthView;

  const filterOptById = useMemo(() => new Map(allFilterOptions.map((o) => [o.id, o])), [allFilterOptions]);

  const toggleFilterId = (id: string) => {
    setSelectedFilters((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const clearAllFilters = () => {
    setSelectedFilters([]);
    setActiveBankFilter("todos");
  };

  const handleHeaderSort = (col: SortCol, multi: boolean) => {
    setSortLevels((prev) => nextSortLevels(prev, col, multi));
  };

  // Opções visíveis no popover de filtros (selecionados no topo, depois os demais)
  const popoverFilterLists = useMemo(() => {
    const fq = filterQuery.trim().toLowerCase();
    const matches = allFilterOptions.filter(
      (o) => !fq || o.label.toLowerCase().includes(fq) || o.groupLabel.toLowerCase().includes(fq)
    );
    const chosen = matches.filter((o) => selectedFilters.includes(o.id));
    const rest = matches.filter((o) => !selectedFilters.includes(o.id));
    return { chosen, rest };
  }, [allFilterOptions, filterQuery, selectedFilters]);

  const handleDelete = async (tx: Transaction) => {
    if (isOpenFinanceTx(tx)) return;
    try {
      await api.deleteTransaction(activeBookId, tx.id);
      await refresh();
      showToast({ text: `Lançamento "${tx.description}" removido.`, tone: "success" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    }
  };

  const handleToggleStatus = async (tx: Transaction) => {
    if (isOpenFinanceTx(tx)) return;
    const next = tx.status === "realized" ? "pending" : "realized";
    try {
      await api.setTransactionStatus(activeBookId, tx.id, next);
      await refresh();
      showToast({
        text: next === "realized" ? `"${tx.description}" efetivado.` : `"${tx.description}" marcado como previsto.`,
        tone: "success",
      });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    }
  };

  const handleToggleInternalTransfer = async (tx: Transaction) => {
    if (tx.kind === "transfer") return;
    const isNeutralizedHere = isTransactionNeutralizedInView(tx, viewScope);
    const nextOverride = computeNextInternalTransferOverride(tx, viewScope);
    try {
      await api.setTransactionInternalTransfer(activeBookId, tx.id, nextOverride);
      await refresh();
      showToast({
        text: isNeutralizedHere
          ? `"${tx.description}" voltou para ${tx.kind === "income" ? "Receitas" : "Despesas"}.`
          : viewScope === "bank"
            ? `"${tx.description}" movido para Neutros (não conta neste banco nem em Minhas Finanças).`
            : `"${tx.description}" movido para Neutros em Minhas Finanças.`,
        tone: "success",
      });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    }
  };

  const handleStopRecurrence = async (tx: Transaction) => {
    if (!tx.recurrenceGroupId) return;
    try {
      await api.stopRecurrence(activeBookId, tx.recurrenceGroupId);
      await refresh();
      showToast({
        text: `Recorrência "${tx.description}" encerrada para os próximos meses.`,
        tone: "success",
      });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    }
  };

  const renderInternalTransferButton = (tx: Transaction, isCardAccount: boolean) => {
    if (tx.kind === "transfer" || isCardAccount) return null;
    const isNeutralizedHere = isTransactionNeutralizedInView(tx, viewScope);
    const isInternal = isInternalTransferTx(tx);
    const tooltip = isNeutralizedHere
      ? "Desmarcar neutro (voltar para Receitas/Despesas)"
      : viewScope === "bank"
        ? isInternal
          ? "Já neutro em Minhas Finanças — clique para neutralizar também neste banco"
          : "Marcar como neutro (tira de Receitas/Despesas neste banco e em Minhas Finanças)"
        : "Marcar como transferência interna (tira de Receitas/Despesas em Minhas Finanças)";
    return (
      <button
        type="button"
        onClick={() => handleToggleInternalTransfer(tx)}
        title={tooltip}
        aria-label={
          isNeutralizedHere
            ? `Desmarcar neutro de ${tx.description}`
            : `Marcar ${tx.description} como neutro`
        }
        className={`p-1 rounded cursor-pointer transition-colors ${
          isNeutralizedHere || isInternal
            ? "text-folio-accent-text bg-folio-accent-soft hover:opacity-85"
            : "text-folio-muted hover:text-folio-text hover:bg-folio-subtle"
        }`}
      >
        <ArrowLeftRight className="w-3.5 h-3.5" />
      </button>
    );
  };

  if (overviewError) return <ErrorCard message={overviewError} onRetry={refresh} />;
  if (loadingOverview && !overview) return <MonthSkeleton />;
  if (!overview) return null;

  const { patrimony } = overview;

  // KPIs espelham exatamente as seções Receitas e Despesas da tabela do mês (ADR-0009: transferências internas neutralizadas por escopo)
  const tableIncomeTxs = tableBaseTransactions.filter(
    (t) => t.kind === "income" && !isTransactionNeutralizedInView(t, viewScope)
  );
  const tableExpenseTxs = tableBaseTransactions.filter(
    (t) => t.kind === "expense" && !isTransactionNeutralizedInView(t, viewScope)
  );
  const tableTransferTxs = tableBaseTransactions.filter((t) => isTransactionNeutralizedInView(t, viewScope));
  const incomeCents = tableIncomeTxs.reduce((s, t) => s + t.amountCents, 0);
  const expenseCents = tableExpenseTxs.reduce((s, t) => s + t.amountCents, 0);
  const netCents = incomeCents - expenseCents;
  const savingsPct = incomeCents > 0 ? Math.round((netCents / incomeCents) * 100) : 0;
  const expenseRatio = incomeCents > 0 ? Math.round((expenseCents / incomeCents) * 100) : 0;
  const pendingCount = bankScopedAllStatus.filter((t) => t.status === "pending").length;

  const bankStrip = banks.map((b) => {
    const bankAccs = accounts.filter((a) => a.bankId === b.id);
    const cc = bankAccs.find((a) => a.type === "checking");
    const card = bankAccs.find((a) => a.type === "card");
    const inv = overview.invoices.find((i) => i.cardId === card?.id);
    const accIds = new Set(bankAccs.map((a) => a.id));
    const reserveCents = overview.reserves
      .filter((r) => accIds.has(r.checkingAccountId))
      .reduce((s, r) => s + r.balanceCents, 0);
    return { bank: b, cc, card, inv, reserveCents, filterKey: getBankFilterKey(b) };
  });

  const selectedBankEntry =
    activeBankFilter !== "todos"
      ? bankStrip.find((entry) => entry.filterKey === activeBankFilter || entry.bank.id === activeBankFilter) ?? null
      : null;

  // Card "Minhas Finanças": soma consolidada de todas as contas cadastradas no livro
  const totalAllCashCents = accounts
    .filter((a) => a.type !== "card")
    .reduce((s, a) => s + a.balanceCents, 0);
  const totalAllInvoicesCents = overview.invoices.reduce((s, i) => s + i.totalCents, 0);
  const totalAllReservesCents = overview.reserves.reduce((s, r) => s + r.balanceCents, 0);
  const isAllFinancesSelected = activeBankFilter === "todos";

  const scopedFreeBalanceCents = selectedBankEntry
    ? (selectedBankEntry.cc?.balanceCents ?? 0) -
      (selectedBankEntry.inv && selectedBankEntry.inv.status !== "paid" ? selectedBankEntry.inv.remainingCents : 0)
    : patrimony?.freeBalanceAfterInvoicesCents ?? null;

  // Card Investimentos e Reservas: agrupa por tipo de investimento + categoria "Reservas", coloridos pela paleta do banco
  const allocationDonut = buildAllocationDonut({
    banks,
    accounts,
    investments,
    reserves: overview.reserves,
    activeBankFilter,
  });

  const incomeCount = tableIncomeTxs.length;
  const expenseCount = tableExpenseTxs.length;
  const transferCount = tableTransferTxs.length;
  const totalActiveFilters = selectedFilters.length + (activeBankFilter !== "todos" ? 1 : 0);

  const renderSortIcon = (col: SortCol) => {
    const idx = sortLevels.findIndex((s) => s.col === col);
    if (idx === -1) return <ArrowUpDown className="w-3 h-3 opacity-35" />;
    const Icon = sortLevels[idx].dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <span className="inline-flex items-center gap-0.5 text-folio-accent-text">
        <Icon className="w-3 h-3" />
        {sortLevels.length > 1 && <span className="text-[9px] font-extrabold">{idx + 1}</span>}
      </span>
    );
  };

  return (
    <div className="space-y-5">
      {/* Cabeçalho limpo */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl font-bold tracking-tight text-folio-text">
            {MONTH_FULL[month - 1]} {year}
          </h1>
          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-folio-accent-soft text-folio-accent-text">
            Livro {overview.book.name}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {negativeAccounts.map((acc) => {
            const b = acc.bankId ? bankById.get(acc.bankId) : null;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => (b ? openBankDetail(b.id) : undefined)}
                className="inline-flex items-center gap-2 min-h-[32px] px-3 py-1.5 rounded-full bg-folio-aviso-soft border border-folio-aviso/40 text-folio-aviso text-xs font-semibold cursor-pointer hover:opacity-90 transition-opacity duration-150"
              >
                <TriangleAlert className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate tabular-nums">{b?.name || acc.name} · {formatBRL(acc.balanceCents)}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setIncludePending((v) => !v)}
            aria-pressed={includePending}
            className={`min-h-[34px] px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer inline-flex items-center gap-1.5 ${
              includePending
                ? "bg-folio-accent-soft border-folio-accent text-folio-accent-text"
                : "bg-folio-surface border-folio-line text-folio-text-sec hover:border-folio-line-strong"
            }`}
          >
            <span>{includePending ? "Efetivados + Previstos" : "Só Efetivados"}</span>
            {pendingCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-folio-subtle text-[10px] font-bold tabular-nums">
                {pendingCount}
              </span>
            )}
          </button>

          {hasOpenFinanceMappings && (
            <button
              type="button"
              disabled={syncingOpenFinance}
              onClick={handleSyncOpenFinance}
              className="folio-btn min-h-[34px] px-3.5 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs hover:bg-folio-elevated"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingOpenFinance ? "animate-spin" : ""}`} />
              {syncingOpenFinance ? "Sincronizando..." : "Sincronizar"}
            </button>
          )}

          <button
            type="button"
            onClick={onNewTransfer}
            className="folio-btn px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-sm hover:bg-folio-elevated"
          >
            <ArrowLeftRight className="w-4 h-4" />
            Transferir
          </button>

          <button
            type="button"
            onClick={onNewTransaction}
            className="folio-btn px-5 py-2 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
          >
            <Plus className="w-4 h-4" />
            Novo lançamento
          </button>
        </div>
      </div>

      {/* Faixa de Ano (dropdown) e 12 Meses ocupando 100% da largura */}
      <div className="bg-folio-surface border border-folio-line rounded-2xl px-4 py-2.5">
        <YearMonthBar year={year} month={month} onYearChange={setYear} onMonthChange={setMonth} />
      </div>

      {/* 4 Cards de Resumo com tamanho e proporção idênticos */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-folio-muted">Receitas</span>
            <span className="w-8 h-8 rounded-lg bg-folio-receita-soft text-folio-receita flex items-center justify-center">
              <ArrowUpRight className="w-4 h-4" />
            </span>
          </div>
          <div className="text-[22px] font-bold tracking-tight tabular-nums text-folio-receita">
            {formatBRL(incomeCents)}
          </div>
          <div className="text-xs text-folio-muted tabular-nums">
            {incomeCount} {incomeCount === 1 ? "entrada" : "entradas"}
          </div>
        </div>

        <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-folio-muted">Despesas</span>
            <span className="w-8 h-8 rounded-lg bg-folio-despesa-soft text-folio-despesa flex items-center justify-center">
              <ArrowDownRight className="w-4 h-4" />
            </span>
          </div>
          <div className="text-[22px] font-bold tracking-tight tabular-nums text-folio-despesa">
            {formatBRL(expenseCents)}
          </div>
          <div className="text-xs text-folio-muted tabular-nums">{expenseRatio}% das receitas</div>
        </div>

        <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-folio-muted">Saldo</span>
            <span className="w-8 h-8 rounded-lg bg-folio-accent-soft text-folio-accent-text flex items-center justify-center">
              <PiggyBank className="w-4 h-4" />
            </span>
          </div>
          <div className={`text-[22px] font-bold tracking-tight tabular-nums ${netCents >= 0 ? "text-folio-accent-text" : "text-folio-despesa"}`}>
            {formatBRL(netCents)}
          </div>
          <div className="text-xs font-semibold text-folio-receita tabular-nums flex items-center justify-between gap-2">
            <span>{savingsPct >= 0 ? `+${savingsPct}% economizado` : `${savingsPct}% déficit`}</span>
            {scopedFreeBalanceCents !== null && (
              <span className="text-[11px] font-medium text-folio-muted" title="Liquidez menos faturas em aberto">
                Livre: {formatBRL(scopedFreeBalanceCents)}
              </span>
            )}
          </div>
        </div>

        <div className="bg-folio-surface border border-folio-line rounded-2xl p-3 flex items-center min-w-0">
          <DonutChart
            slices={allocationDonut.slices}
            totalCents={allocationDonut.totalCents}
            compact
            title="Investimentos e Reservas"
            emptyLabel="Nenhum investimento ou reserva."
            centerEmptyLabel="Alocação"
            centerEmptyValue="R$ 0,00"
            unitSingular="tipo"
            unitPlural="tipos"
            maxLegendItems={4}
            showValues
          />
        </div>
      </div>

      {/* Strip Minhas Finanças (todas as contas) + Bancos: 1 clique filtra, 2 cliques abre a tela do banco */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => setActiveBankFilter("todos")}
          aria-pressed={isAllFinancesSelected}
          className="text-left bg-folio-surface rounded-xl p-3.5 border transition duration-150 cursor-pointer hover:-translate-y-0.5"
          style={{
            borderColor: isAllFinancesSelected
              ? "var(--folio-accent)"
              : totalAllCashCents < 0
                ? "var(--folio-aviso)"
                : "var(--folio-line)",
            borderWidth: isAllFinancesSelected || totalAllCashCents < 0 ? 1.5 : 1,
            backgroundColor: isAllFinancesSelected ? "var(--folio-accent-soft)" : "var(--folio-surface)",
          }}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-md bg-folio-accent text-folio-on-accent flex items-center justify-center shrink-0">
                <Wallet className="w-3.5 h-3.5" />
              </span>
              <span className="text-xs font-bold text-folio-text truncate">Minhas Finanças</span>
            </div>
            {totalAllCashCents < 0 && <TriangleAlert className="w-3.5 h-3.5 text-folio-aviso shrink-0" />}
          </div>
          <div className={`text-sm font-bold tabular-nums ${totalAllCashCents < 0 ? "text-folio-aviso" : "text-folio-text"}`}>
            {formatBRL(totalAllCashCents)}
          </div>
          <div className="text-[11px] text-folio-muted mt-0.5 truncate tabular-nums">
            {totalAllInvoicesCents > 0 ? `Faturas ${formatBRL(totalAllInvoicesCents)}` : "Todas as contas"}
          </div>
          {totalAllReservesCents > 0 && (
            <div className="text-[11px] font-semibold text-folio-receita mt-0.5 truncate tabular-nums">
              Reservas {formatBRL(totalAllReservesCents)}
            </div>
          )}
        </button>

        {bankStrip.map(({ bank, cc, inv, reserveCents, filterKey }) => {
          const st = BANK_STYLES[bank.slug] || BANK_STYLES.custom;
          const isNeg = (cc?.balanceCents ?? 0) < 0;
          const isSelected = activeBankFilter === filterKey || activeBankFilter === bank.id;
          return (
            <button
              key={bank.id}
              type="button"
              onClick={() => setActiveBankFilter(isSelected ? "todos" : filterKey)}
              onDoubleClick={() => openBankDetail(bank.id)}
              aria-pressed={isSelected}
              className="text-left bg-folio-surface rounded-xl p-3.5 border transition duration-150 cursor-pointer hover:-translate-y-0.5"
              style={{
                borderColor: isSelected ? st.ring : isNeg ? "var(--folio-aviso)" : "var(--folio-line)",
                borderWidth: isSelected || isNeg ? 1.5 : 1,
                backgroundColor: isSelected ? st.softVar : "var(--folio-surface)",
              }}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-6 h-6 rounded-md text-[10px] font-bold text-white flex items-center justify-center shrink-0"
                    style={{ backgroundColor: bank.slug === "custom" && bank.color ? bank.color : st.badgeBg }}
                  >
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
                {inv ? `Fatura ${formatBRL(inv.totalCents)}` : "Conta corrente"}
              </div>
              {reserveCents > 0 && (
                <div className="text-[11px] font-semibold text-folio-receita mt-0.5 truncate tabular-nums">
                  Reservas {formatBRL(reserveCents)}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Tabela Compacta: 2 seções (Receitas / Despesas) + Popover Filtros estilo checklist + Popover Ordenar/Agrupar */}
      <section className="bg-folio-surface border border-folio-line rounded-2xl">
        <div className="px-4 py-3 border-b border-folio-line flex flex-wrap items-center justify-between gap-3">
          {/* Esquerda: 2 seções + chips dos filtros ativos */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-folio-subtle rounded-xl" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={section === "income"}
                onClick={() => setSection((curr) => (curr === "income" ? null : "income"))}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer tabular-nums ${
                  section === "income"
                    ? "bg-folio-surface text-folio-receita shadow-xs"
                    : "text-folio-muted hover:text-folio-text"
                }`}
              >
                Receitas ({incomeCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={section === "expense"}
                onClick={() => setSection((curr) => (curr === "expense" ? null : "expense"))}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer tabular-nums ${
                  section === "expense"
                    ? "bg-folio-surface text-folio-despesa shadow-xs"
                    : "text-folio-muted hover:text-folio-text"
                }`}
              >
                Despesas ({expenseCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={section === "transfer"}
                onClick={() => setSection((curr) => (curr === "transfer" ? null : "transfer"))}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer tabular-nums ${
                  section === "transfer"
                    ? "bg-folio-surface text-folio-accent-text shadow-xs"
                    : "text-folio-muted hover:text-folio-text"
                }`}
              >
                Neutros ({transferCount})
              </button>
            </div>

            {activeBankFilter !== "todos" && (
              <button
                type="button"
                onClick={() => setActiveBankFilter("todos")}
                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-folio-accent-soft border border-folio-accent/40 text-folio-accent-text hover:opacity-85 cursor-pointer"
              >
                <span>
                  {activeBankFilter === "carteira"
                    ? "Carteira"
                    : selectedBankEntry?.bank.name || activeBankFilter}
                </span>
                <X className="w-3 h-3" />
              </button>
            )}

            {selectedFilters.map((id) => {
              const opt = filterOptById.get(id);
              if (!opt) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleFilterId(id)}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-folio-accent-soft border border-folio-accent/40 text-folio-accent-text hover:opacity-85 cursor-pointer"
                >
                  <span>{opt.label}</span>
                  <X className="w-3 h-3" />
                </button>
              );
            })}

            {totalActiveFilters > 0 && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="text-xs font-semibold text-folio-muted hover:text-folio-text px-1 cursor-pointer"
              >
                Limpar filtros
              </button>
            )}
          </div>

          {/* Direita: Busca + Popover Filtros + Popover Ordenar/Agrupar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search className="w-3.5 h-3.5 text-folio-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar..."
                className="w-full h-8 pl-8 pr-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
              />
            </div>

            {/* Botão + Popover ancorado de Filtros (padrão checklist com busca e rodapé X de Y) */}
            <div className="relative" ref={filterWrapRef}>
              <button
                type="button"
                aria-expanded={showFilters}
                aria-haspopup="listbox"
                onClick={() => {
                  setShowFilters((v) => !v);
                  setShowSortPanel(false);
                }}
                className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border cursor-pointer transition ${
                  showFilters || selectedFilters.length > 0
                    ? "bg-folio-accent-soft border-folio-accent text-folio-accent-text"
                    : "bg-folio-elevated border-folio-line-strong text-folio-text-sec hover:text-folio-text"
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                <span>Filtros{selectedFilters.length > 0 ? ` (${selectedFilters.length})` : ""}</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-150 ${showFilters ? "rotate-180" : ""}`} />
              </button>

              {showFilters && (
                <div
                  role="dialog"
                  aria-label="Mais filtros"
                  className="absolute right-0 mt-2 z-50 w-72 rounded-xl bg-folio-surface border border-folio-line-strong shadow-2xl overflow-hidden flex flex-col"
                >
                  {/* Busca interna do popover */}
                  <div className="p-2.5 border-b border-folio-line">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-folio-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        ref={filterSearchRef}
                        type="text"
                        value={filterQuery}
                        onChange={(e) => setFilterQuery(e.target.value)}
                        placeholder="Buscar filtros..."
                        className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-folio-elevated border border-folio-accent text-xs text-folio-text placeholder:text-folio-muted focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Lista rolável com selecionados fixados no topo */}
                  <div className="max-h-72 overflow-y-auto py-1" role="listbox" aria-multiselectable="true">
                    {popoverFilterLists.chosen.length > 0 && (
                      <div className="pb-1 mb-1 border-b border-folio-line">
                        {popoverFilterLists.chosen.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            role="option"
                            aria-selected="true"
                            onClick={() => toggleFilterId(opt.id)}
                            className="w-full px-3 py-2 flex items-start gap-2.5 text-left bg-folio-elevated/80 border-l-2 border-folio-accent hover:bg-folio-subtle transition cursor-pointer"
                          >
                            <span className="mt-0.5 w-4 h-4 rounded flex items-center justify-center bg-folio-accent text-folio-on-accent shrink-0">
                              <Check className="w-3 h-3 stroke-[3]" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-folio-text truncate">{opt.label}</div>
                              <div className="text-[11px] text-folio-muted flex items-center gap-1 mt-0.5">
                                <GroupIcon group={opt.group} />
                                <span>{opt.groupLabel}</span>
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}

                    {popoverFilterLists.rest.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="option"
                        aria-selected="false"
                        onClick={() => toggleFilterId(opt.id)}
                        className="w-full px-3 py-2 flex items-start gap-2.5 text-left border-l-2 border-transparent hover:bg-folio-elevated transition cursor-pointer"
                      >
                        <span className="mt-0.5 w-4 h-4 rounded border border-folio-line-strong bg-folio-surface shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-folio-text truncate">{opt.label}</div>
                          <div className="text-[11px] text-folio-muted flex items-center gap-1 mt-0.5">
                            <GroupIcon group={opt.group} />
                            <span>{opt.groupLabel}</span>
                          </div>
                        </div>
                      </button>
                    ))}

                    {popoverFilterLists.chosen.length === 0 && popoverFilterLists.rest.length === 0 && (
                      <div className="px-3 py-6 text-center text-xs text-folio-muted">Nenhum filtro encontrado.</div>
                    )}
                  </div>

                  {/* Rodapé fixo: Limpar seleção + contador X de Y */}
                  <div className="px-3 py-2.5 border-t border-folio-line bg-folio-elevated/60 flex items-center justify-between text-xs">
                    <button
                      type="button"
                      disabled={selectedFilters.length === 0}
                      onClick={() => setSelectedFilters([])}
                      className="font-semibold text-folio-text-sec hover:text-folio-text disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Limpar seleção
                    </button>
                    <span className="text-folio-muted tabular-nums font-medium">
                      {selectedFilters.length} de {allFilterOptions.length}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Botão + Popover ancorado de Ordenar / Agrupar */}
            <div className="relative" ref={sortWrapRef}>
              <button
                type="button"
                aria-expanded={showSortPanel}
                onClick={() => {
                  setShowSortPanel((v) => !v);
                  setShowFilters(false);
                }}
                className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border cursor-pointer transition ${
                  showSortPanel || groupDepth > 0 || sortLevels.length > 1
                    ? "bg-folio-accent-soft border-folio-accent text-folio-accent-text"
                    : "bg-folio-elevated border-folio-line-strong text-folio-text-sec hover:text-folio-text"
                }`}
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>Ordenar / Agrupar</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-150 ${showSortPanel ? "rotate-180" : ""}`} />
              </button>

              {showSortPanel && (
                <div
                  role="dialog"
                  aria-label="Ordenar e agrupar"
                  className="absolute right-0 mt-2 z-50 w-80 rounded-xl bg-folio-surface border border-folio-line-strong shadow-2xl overflow-hidden"
                >
                  <div className="p-3.5 space-y-3.5 text-xs">
                    <div className="space-y-1.5">
                      <label className="block font-semibold text-folio-muted uppercase tracking-wider text-[10px]">
                        Nível 1
                      </label>
                      <div className="flex items-center gap-1.5">
                        <select
                          value={sortLevels[0]?.col || "date"}
                          onChange={(e) => {
                            const col = e.target.value as SortCol;
                            setSortLevels((prev) => [
                              { col, dir: prev[0]?.dir || "desc" },
                              ...(prev[1] && prev[1].col !== col ? [prev[1]] : []),
                            ]);
                          }}
                          className="flex-1 h-8 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
                        >
                          {Object.entries(COL_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>{lbl}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setSortLevels((prev) => [
                              { col: prev[0].col, dir: prev[0].dir === "asc" ? "desc" : "asc" },
                              ...prev.slice(1),
                            ])
                          }
                          className="h-8 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-folio-text font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          {sortLevels[0]?.dir === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
                          {sortLevels[0]?.dir === "asc" ? "Asc" : "Desc"}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block font-semibold text-folio-muted uppercase tracking-wider text-[10px]">
                        Nível 2
                      </label>
                      <div className="flex items-center gap-1.5">
                        <select
                          value={sortLevels[1]?.col || ""}
                          onChange={(e) => {
                            const v = e.target.value as SortCol | "";
                            if (!v) {
                              setSortLevels((prev) => [prev[0]]);
                              if (groupDepth === 2) setGroupDepth(1);
                            } else {
                              setSortLevels((prev) => [prev[0], { col: v, dir: prev[1]?.dir || "desc" }]);
                            }
                          }}
                          className="flex-1 h-8 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
                        >
                          <option value="">Nenhum</option>
                          {Object.entries(COL_LABELS)
                            .filter(([k]) => k !== sortLevels[0]?.col)
                            .map(([k, lbl]) => (
                              <option key={k} value={k}>{lbl}</option>
                            ))}
                        </select>
                        {sortLevels[1] && (
                          <button
                            type="button"
                            onClick={() =>
                              setSortLevels((prev) => [
                                prev[0],
                                { col: prev[1].col, dir: prev[1].dir === "asc" ? "desc" : "asc" },
                              ])
                            }
                            className="h-8 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-folio-text font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            {sortLevels[1].dir === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
                            {sortLevels[1].dir === "asc" ? "Asc" : "Desc"}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-semibold text-folio-muted uppercase tracking-wider text-[10px]">
                        Agrupar por coluna
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {([0, 1, 2] as const).map((d) => {
                          const disabled = d === 2 && sortLevels.length < 2;
                          return (
                            <button
                              key={d}
                              type="button"
                              disabled={disabled}
                              onClick={() => setGroupDepth(d)}
                              className={`h-8 rounded-lg font-semibold border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                groupDepth === d
                                  ? "bg-folio-accent text-folio-on-accent border-folio-accent"
                                  : "bg-folio-elevated border-folio-line text-folio-text-sec hover:border-folio-line-strong"
                              }`}
                            >
                              {d === 0 ? "Sem grupo" : `${d} nível${d > 1 ? "s" : ""}`}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="px-3.5 py-2.5 border-t border-folio-line bg-folio-elevated/60 flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setSortLevels([{ col: "date", dir: "desc" }]);
                        setGroupDepth(0);
                      }}
                      className="font-semibold text-folio-text-sec hover:text-folio-text cursor-pointer"
                    >
                      Restaurar padrão
                    </button>
                    <span className="text-folio-muted tabular-nums font-medium">
                      {sortLevels.length} {sortLevels.length === 1 ? "nível" : "níveis"}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Tabela compacta */}
        {filtered.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="Nenhum lançamento neste filtro"
              description="Altere os filtros ou crie um novo lançamento."
              actionLabel="Novo lançamento"
              onAction={onNewTransaction}
            />
          </div>
        ) : (
          <div className="overflow-x-auto rounded-b-2xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="text-[11px] uppercase tracking-wider border-b border-folio-line bg-folio-elevated text-folio-muted">
                  {(["date", "description", "bank", "mode", "amount"] as SortCol[]).map((col) => (
                    <th
                      key={col}
                      onClick={(e) => handleHeaderSort(col, e.shiftKey)}
                      className={`py-2 px-3 font-semibold cursor-pointer select-none hover:text-folio-text ${
                        col === "amount" ? "text-right" : ""
                      }`}
                    >
                      <span className={`inline-flex items-center gap-1 ${col === "amount" ? "justify-end" : ""}`}>
                        {COL_LABELS[col]}
                        {renderSortIcon(col)}
                      </span>
                    </th>
                  ))}
                  <th className="py-2 px-3 font-semibold text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-folio-line/70">
                {groupedRows.map((g1) => (
                  <Fragment key={g1.key}>
                    {g1.label && (
                      <tr className="bg-folio-subtle/80">
                        <td colSpan={6} className="py-1.5 px-3 text-[11px] font-bold text-folio-text">
                          {COL_LABELS[sortLevels[0].col]}: {g1.label} ({g1.subGroups.reduce((s, sg) => s + sg.items.length, 0)})
                        </td>
                      </tr>
                    )}
                    {g1.subGroups.map((g2) => (
                      <Fragment key={g2.key}>
                        {g2.label && (
                          <tr className="bg-folio-elevated/90">
                            <td colSpan={6} className="py-1 pl-6 pr-3 text-[11px] font-semibold text-folio-muted">
                              {COL_LABELS[sortLevels[1].col]}: {g2.label} ({g2.items.length})
                            </td>
                          </tr>
                        )}
                        {g2.items.map((tx) => {
                          const acc = accById.get(tx.accountId);
                          const bank = acc?.bankId ? bankById.get(acc.bankId) : undefined;
                          const cat = tx.categoryId ? catById.get(tx.categoryId) : undefined;
                          const slug: BankSlug | "wallet" = bank ? bank.slug : "wallet";
                          const colors = BANK_CHIP_STYLE[slug] || BANK_CHIP_STYLE.custom;
                          const isOF = isOpenFinanceTx(tx);
                          return (
                            <tr
                              key={tx.id}
                              onClick={() => onSelectTransaction(tx)}
                              className={`hover:bg-folio-elevated transition-colors duration-150 cursor-pointer ${
                                tx.refunded ? "opacity-55" : ""
                              }`}
                            >
                              <td className="py-2 px-3 tabular-nums font-semibold text-folio-muted whitespace-nowrap">
                                {formatShortDate(tx.date)}
                              </td>
                              <td className="py-2 px-3 font-semibold text-folio-text">
                                <span className={tx.refunded ? "line-through" : ""}>{tx.description}</span>
                                {cat && (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ml-1.5 bg-folio-subtle text-folio-text-sec"
                                    title={`Categoria: ${cat.name}`}
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: cat.color }} />
                                    {cat.name}
                                  </span>
                                )}
                                {tx.tags.slice(0, 2).map((tg) => (
                                  <span
                                    key={tg}
                                    className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium ml-1 bg-folio-accent-soft text-folio-accent-text"
                                  >
                                    #{tg}
                                  </span>
                                ))}
                                {tx.tags.length > 2 && (
                                  <span
                                    className="inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium ml-1 text-folio-muted"
                                    title={tx.tags.map((tg) => `#${tg}`).join(" ")}
                                  >
                                    +{tx.tags.length - 2}
                                  </span>
                                )}
                                {tx.status === "pending" && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold ml-1.5 bg-folio-aviso-soft text-folio-aviso">
                                    Previsto
                                  </span>
                                )}
                                {tx.refunded && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold ml-1.5 bg-folio-subtle text-folio-muted">
                                    Estornado
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1.5 font-semibold text-folio-text-sec">
                                  <span
                                    className="w-4 h-4 rounded inline-flex items-center justify-center text-[9px] font-extrabold shrink-0"
                                    style={{ background: colors.bg, color: colors.text }}
                                  >
                                    {bank ? bank.monogram : "CT"}
                                  </span>
                                  <span className="truncate max-w-[160px]">{bank ? bank.name : acc?.name || "Carteira"}</span>
                                </span>
                              </td>
                              <td className="py-2 px-3 text-folio-muted whitespace-nowrap">{getModeLabel(tx)}</td>
                              <td
                                className={`py-2 px-3 text-right font-bold tabular-nums whitespace-nowrap ${
                                  tx.kind === "income"
                                    ? "text-folio-receita"
                                    : tx.kind === "expense"
                                    ? "text-folio-despesa"
                                    : "text-folio-text-sec"
                                }`}
                              >
                                {tx.kind === "income" ? "+ " : tx.kind === "expense" ? "- " : ""}
                                {formatBRL(tx.amountCents)}
                              </td>
                              <td className="py-1.5 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                {isOF ? (
                                  <div className="inline-flex items-center gap-1">
                                    {tx.recurrenceGroupId && tx.recurrenceActive && tx.status === "pending" && (
                                      <button
                                        type="button"
                                        onClick={() => handleStopRecurrence(tx)}
                                        title="Encerrar recorrência (cancelar esta assinatura nos meses futuros)"
                                        aria-label={`Encerrar recorrência de ${tx.description}`}
                                        className="p-1 rounded cursor-pointer text-folio-despesa hover:bg-folio-despesa-soft transition-colors"
                                      >
                                        <Ban className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    {renderInternalTransferButton(tx, acc?.type === "card")}
                                    <button
                                      type="button"
                                      onClick={() => onSelectTransaction(tx)}
                                      title="Classificar (descrição, Categoria e Etiquetas) — dados bancários imutáveis"
                                      aria-label={`Classificar ${tx.description}`}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-folio-subtle hover:bg-folio-accent-soft hover:text-folio-accent-text text-folio-muted transition-colors cursor-pointer"
                                    >
                                      <Tag className="w-2.5 h-2.5" />
                                      {tx.externalId?.startsWith("pluggy_rec:") ? "Projetado" : "Classificar"}
                                    </button>
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center gap-0.5">
                                    {renderInternalTransferButton(tx, acc?.type === "card")}
                                    <button
                                      type="button"
                                      onClick={() => handleToggleStatus(tx)}
                                      title={tx.status === "realized" ? "Efetivado (clique para marcar previsto)" : "Previsto (clique para efetivar)"}
                                      aria-label={`Alternar status de ${tx.description}`}
                                      className={`p-1 rounded cursor-pointer ${
                                        tx.status === "realized"
                                          ? "text-folio-receita hover:bg-folio-receita-soft"
                                          : "text-folio-aviso hover:bg-folio-aviso-soft"
                                      }`}
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onEditTransaction(tx)}
                                      aria-label={`Editar ${tx.description}`}
                                      className="p-1 rounded text-folio-text-sec hover:bg-folio-subtle cursor-pointer"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDelete(tx)}
                                      aria-label={`Apagar ${tx.description}`}
                                      className="p-1 rounded text-folio-despesa hover:bg-folio-despesa-soft cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

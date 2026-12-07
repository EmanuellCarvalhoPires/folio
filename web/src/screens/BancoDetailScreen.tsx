import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Landmark,
  PiggyBank,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  TrendingUp,
  X,
} from "lucide-react";
import {
  computeReserveMonthlyGrossYieldCents,
  formatBRL,
  type Account,
  type Investment,
  type InvestmentType,
  type InvoiceCycle,
  type Reserve,
  type Transaction,
} from "@folio/shared";
import { api } from "../api/client";
import { useApp } from "../context/AppContext";
import { BANK_STYLES, BankCard } from "../components/BankCard";
import { StatusBadge } from "../components/StatusBadge";

const CYCLES = [
  { key: "2026-10", label: "Out 2026" },
  { key: "2026-11", label: "Nov 2026" },
  { key: "2026-12", label: "Dez 2026" },
  { key: "2027-01", label: "Jan 2027" },
];

const MONTHS_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

const INVESTMENT_TYPE_LABELS: Record<InvestmentType, string> = {
  cdb: "CDB / RDB",
  tesouro: "Tesouro Direto",
  lci_lca: "LCI / LCA",
  acoes: "Ações",
  fiis: "FIIs",
  fundos: "Fundos",
  cripto: "Cripto",
  outros: "Outros",
};

type BankPanel =
  | { kind: "card"; cardId: string }
  | { kind: "checking" }
  | { kind: "reserves" }
  | { kind: "investments" };

interface BancoDetailProps {
  bankId: string;
  onNewTransaction: () => void;
  onSelectTransaction: (tx: Transaction) => void;
}

export function BancoDetailScreen({ bankId, onNewTransaction, onSelectTransaction }: BancoDetailProps) {
  const { overview, activeBookId, refresh, goBack, showToast } = useApp();
  const [cycle, setCycle] = useState("2026-12");
  const [cycleInvoices, setCycleInvoices] = useState<InvoiceCycle[]>(overview?.invoices || []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(2026);
  const [monthTransactions, setMonthTransactions] = useState<Transaction[] | null>(null);
  const [activePanel, setActivePanel] = useState<BankPanel>({ kind: "checking" });
  const [flippedCardId, setFlippedCardId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [busyInvoice, setBusyInvoice] = useState(false);
  const [payInvoiceModal, setPayInvoiceModal] = useState<InvoiceCycle | null>(null);
  const [showNewReserve, setShowNewReserve] = useState(false);
  const [moveModal, setMoveModal] = useState<{ reserve: Reserve; action: "aporte" | "resgate" } | null>(null);
  const [reconcileModal, setReconcileModal] = useState<
    { kind: "reserve"; item: Reserve } | { kind: "investment"; item: Investment } | null
  >(null);
  const [redeemInvModal, setRedeemInvModal] = useState<Investment | null>(null);
  const [showNewInvestment, setShowNewInvestment] = useState(false);

  const bank = overview?.banks.find((b) => b.id === bankId) || null;

  const loadCycle = async (c: string) => {
    if (!activeBookId) return;
    const res = await api.getInvoices(activeBookId, c);
    setCycleInvoices(res.invoices);
  };

  useEffect(() => {
    loadCycle(cycle);
  }, [activeBookId, cycle, overview?.transactions.length]);

  useEffect(() => {
    if (!activeBookId) return;
    const [yStr, mStr] = cycle.split("-");
    const y = Number(yStr);
    const m = Number(mStr);
    const lastDay = new Date(y, m, 0).getDate();
    const from = `${yStr}-${mStr}-01`;
    const to = `${yStr}-${mStr}-${String(lastDay).padStart(2, "0")}`;
    let cancelled = false;
    api.getTransactionsRange(activeBookId, from, to).then((res) => {
      if (!cancelled) setMonthTransactions(res.transactions);
    }).catch(() => {
      if (!cancelled) setMonthTransactions(null);
    });
    return () => {
      cancelled = true;
    };
  }, [activeBookId, cycle, overview?.transactions.length]);

  const data = useMemo(() => {
    if (!overview || !bank) return null;
    const accounts = overview.accounts.filter((a) => a.bankId === bank.id);
    const accIds = new Set(accounts.map((a) => a.id));
    const checkingAccounts = accounts.filter((a) => a.type === "checking");
    const checkingIds = new Set(checkingAccounts.map((a) => a.id));
    const cards = accounts.filter((a) => a.type === "card");
    const cardIds = new Set(cards.map((c) => c.id));
    const bankInvoices = cycleInvoices.filter((inv) => cardIds.has(inv.cardId));
    const invoiceByCard = new Map(bankInvoices.map((i) => [i.cardId, i]));
    const reserves = overview.reserves.filter((r) => accIds.has(r.checkingAccountId));
    const investments = (overview.investments || []).filter((inv) => inv.bankId === bank.id);
    const sourceTxs = monthTransactions ?? overview.transactions;
    const checkingTransactions = sourceTxs.filter((t) => checkingIds.has(t.accountId));

    const checkingTotalCents = checkingAccounts.reduce((s, a) => s + a.balanceCents, 0);
    const reservesTotalCents = reserves.reduce((s, r) => s + r.balanceCents, 0);
    const investmentsTotalCents = investments.reduce((s, i) => s + i.currentCents, 0);
    const cardDebtTotalCents = cards.reduce((s, c) => s + Math.max(0, c.totalDebtCents ?? 0), 0);
    const totalAssetsCents = Math.max(0, checkingTotalCents) + reservesTotalCents + investmentsTotalCents;
    const netBankCents = checkingTotalCents + reservesTotalCents + investmentsTotalCents - cardDebtTotalCents;

    return {
      accounts,
      checkingAccounts,
      cards,
      bankInvoices,
      invoiceByCard,
      reserves,
      investments,
      checkingTransactions,
      checkingTotalCents,
      reservesTotalCents,
      investmentsTotalCents,
      cardDebtTotalCents,
      totalAssetsCents,
      netBankCents,
    };
  }, [overview, bank, cycleInvoices, monthTransactions]);

  useEffect(() => {
    if (!data) return;
    if (data.cards.length > 0) {
      setActivePanel({ kind: "card", cardId: data.cards[0].id });
    } else {
      setActivePanel({ kind: "checking" });
    }
    setSearch("");
  }, [bankId]);

  if (!overview || !bank || !data) {
    return (
      <div className="bg-folio-surface border border-folio-line rounded-2xl p-8 text-center space-y-3">
        <div className="text-sm font-bold text-folio-text">Banco não encontrado neste livro.</div>
        <button
          type="button"
          onClick={goBack}
          className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
        >
          <ArrowLeft className="w-4 h-4" />
          Voltar
        </button>
      </div>
    );
  }

  const st = BANK_STYLES[bank.slug] || BANK_STYLES.custom;
  const isNeg = data.checkingTotalCents < 0;
  const primaryChecking = data.checkingAccounts[0] || null;
  const selectedCardId = activePanel.kind === "card" ? activePanel.cardId : data.cards[0]?.id;
  const activeInvoice = selectedCardId ? data.invoiceByCard.get(selectedCardId) || null : null;
  const selectedCard = selectedCardId ? data.cards.find((c) => c.id === selectedCardId) || null : null;

  const cashAccountsInBook = useMemo(
    () => (overview?.accounts || []).filter((a) => a.type !== "card"),
    [overview?.accounts]
  );

  const handleReopenInvoice = async (inv: InvoiceCycle) => {
    setBusyInvoice(true);
    try {
      await api.reopenInvoice(activeBookId, inv.cardId, inv.cycleKey);
      await loadCycle(cycle);
      await refresh();
      showToast({ text: `Fatura ${inv.cardName} reaberta e pagamentos estornados à conta pagadora.`, tone: "info" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setBusyInvoice(false);
    }
  };

  const handleUndoPayment = async (paymentId: string) => {
    setBusyInvoice(true);
    try {
      await api.undoInvoicePayment(activeBookId, paymentId);
      await loadCycle(cycle);
      await refresh();
      showToast({ text: "Pagamento desfeito e valor devolvido à conta pagadora.", tone: "success" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setBusyInvoice(false);
    }
  };

  const handleRefund = async (txId: string) => {
    await api.toggleRefund(activeBookId, txId);
    await loadCycle(cycle);
    await refresh();
    showToast({ text: "Estorno atualizado" });
  };

  const handleDeleteInvestment = async (id: string, name: string) => {
    try {
      await api.deleteInvestment(activeBookId, id);
      await refresh();
      showToast({ text: `Investimento "${name}" removido.`, tone: "success" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    }
  };

  const segments = [
    { key: "cc", label: "Conta", cents: Math.max(0, data.checkingTotalCents), color: st.badgeBg },
    { key: "res", label: "Reservas", cents: data.reservesTotalCents, color: "#157347" },
    { key: "inv", label: "Investimentos", cents: data.investmentsTotalCents, color: "#0069A8" },
  ];

  const q = search.trim().toLowerCase();

  return (
    <div className="space-y-5">
      {/* Cabeçalho estilo Faturas adaptado ao Banco */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span
            className="w-10 h-10 rounded-xl flex items-center justify-center text-sm font-extrabold text-white shrink-0"
            style={{ backgroundColor: st.badgeBg }}
          >
            {bank.monogram}
          </span>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-folio-text">{bank.name}</h1>
            {isNeg && <StatusBadge kind="negativo" />}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Seletor de mês e ano personalizado (ícone de calendário) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setPickerYear(Number(cycle.split("-")[0]) || 2026);
                setPickerOpen((v) => !v);
              }}
              aria-label="Selecionar mês e ano"
              aria-expanded={pickerOpen}
              title={`Selecionar mês e ano (${cycle})`}
              className={`h-[38px] w-[38px] rounded-xl border inline-flex items-center justify-center transition cursor-pointer ${
                !CYCLES.some((c) => c.key === cycle) || pickerOpen
                  ? "bg-folio-accent border-folio-accent text-folio-on-accent"
                  : "bg-folio-surface border-folio-line text-folio-text-sec hover:border-folio-line-strong hover:text-folio-text"
              }`}
            >
              <Calendar className="w-4 h-4" />
            </button>

            {pickerOpen && (
              <div className="absolute right-0 mt-2 z-40 w-64 bg-folio-surface border border-folio-line rounded-2xl shadow-xl p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setPickerYear((y) => y - 1)}
                    aria-label="Ano anterior"
                    className="h-7 w-7 rounded-lg bg-folio-elevated border border-folio-line text-folio-text-sec hover:text-folio-text inline-flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-sm font-extrabold tabular-nums text-folio-text">{pickerYear}</span>
                  <button
                    type="button"
                    onClick={() => setPickerYear((y) => y + 1)}
                    aria-label="Próximo ano"
                    className="h-7 w-7 rounded-lg bg-folio-elevated border border-folio-line text-folio-text-sec hover:text-folio-text inline-flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {MONTHS_SHORT.map((label, idx) => {
                    const key = `${pickerYear}-${String(idx + 1).padStart(2, "0")}`;
                    const active = cycle === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setCycle(key);
                          setPickerOpen(false);
                        }}
                        className={`h-8 rounded-lg font-bold transition cursor-pointer ${
                          active
                            ? "bg-folio-accent text-folio-on-accent"
                            : "bg-folio-elevated text-folio-text-sec hover:bg-folio-subtle hover:text-folio-text"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-folio-surface border border-folio-line rounded-xl">
            {CYCLES.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  setCycle(c.key);
                  setPickerOpen(false);
                }}
                className={`min-h-[28px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer ${
                  cycle === c.key ? "bg-folio-accent text-folio-on-accent" : "text-folio-muted hover:text-folio-text"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onNewTransaction}
            className="folio-btn min-h-[32px] px-4 py-2 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-xs font-bold"
          >
            <Plus className="w-3.5 h-3.5" />
            Novo lançamento
          </button>
        </div>
      </div>

      {/* Layout 2 colunas fiel à tela de Faturas */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Coluna Esquerda (5 cols): Patrimônio segmentado + Cartão principal + Módulos do banco */}
        <div className="xl:col-span-5 space-y-4">
          {/* Card Consolidado do Banco com barra segmentada */}
          <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-folio-muted">Patrimônio líquido em {bank.name}</span>
              <span className="text-xs text-folio-muted tabular-nums">
                {data.cards.length} cartão(ões) · {data.reserves.length} reserva(s)
              </span>
            </div>
            <div className={`text-2xl font-bold tabular-nums ${data.netBankCents < 0 ? "text-folio-despesa" : "text-folio-text"}`}>
              {formatBRL(data.netBankCents)}
            </div>
            {data.cardDebtTotalCents > 0 && (
              <div className="text-[11px] font-semibold text-folio-muted tabular-nums flex items-center justify-between">
                <span>Ativos: {formatBRL(data.checkingTotalCents + data.reservesTotalCents + data.investmentsTotalCents)}</span>
                <span className="text-folio-despesa">Passivos cartões: -{formatBRL(data.cardDebtTotalCents)}</span>
              </div>
            )}
            <div className="w-full h-2.5 rounded-full bg-folio-subtle overflow-hidden flex gap-0.5">
              {segments.map((seg) => {
                const pct = data.totalAssetsCents > 0 ? Math.round((seg.cents / data.totalAssetsCents) * 100) : 0;
                if (pct <= 0) return null;
                return (
                  <div
                    key={seg.key}
                    style={{ width: `${Math.max(4, pct)}%`, backgroundColor: seg.color }}
                    title={`${seg.label}: ${formatBRL(seg.cents)}`}
                  />
                );
              })}
            </div>
            <div className="flex flex-wrap gap-3 text-[11px] font-semibold text-folio-muted tabular-nums">
              {segments.map((seg) => (
                <span key={seg.key} className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: seg.color }} />
                  {seg.label} {data.totalAssetsCents > 0 ? `${Math.round((seg.cents / data.totalAssetsCents) * 100)}%` : "0%"}
                </span>
              ))}
            </div>
          </div>

          {/* Cartão em destaque (se houver) */}
          {selectedCard && activeInvoice && (
            <div className="space-y-2">
              <BankCard
                bankSlug={bank.slug}
                monogram={bank.monogram}
                title={selectedCard.name}
                last4={`•••• ${selectedCard.last4 || "0000"}`}
                valueLabel={`Fatura ${activeInvoice.cycleKey}`}
                valueCents={activeInvoice.totalCents}
                limitCents={selectedCard.limitCents ?? 0}
                closingDay={selectedCard.closingDay}
                dueDay={selectedCard.dueDay}
                metaText={`Fecha ${selectedCard.closingDay || 10} · Vence ${selectedCard.dueDay || 17}`}
                selected={activePanel.kind === "card"}
                flipped={flippedCardId === selectedCard.id}
                onSelect={() => {
                  setActivePanel({ kind: "card", cardId: selectedCard.id });
                  setSearch("");
                }}
                onDoubleClick={() => setFlippedCardId((curr) => (curr === selectedCard.id ? null : selectedCard.id))}
              />
              <div className="flex items-center justify-between px-2">
                <StatusBadge
                  kind={
                    activeInvoice.status === "paid"
                      ? "paga"
                      : activeInvoice.status === "overdue"
                      ? "atrasada"
                      : "aberto"
                  }
                />
                <span className="text-xs font-semibold text-folio-muted tabular-nums">
                  Vencimento: {activeInvoice.dueDate.split("-").reverse().join("/")}
                </span>
              </div>
            </div>
          )}

          {/* Lista clicável das 4 áreas do banco (mesmo estilo da coluna esquerda de Faturas) */}
          <div className="space-y-2.5">
            {data.cards.slice(1).map((c) => {
              const inv = data.invoiceByCard.get(c.id);
              const isSelected = activePanel.kind === "card" && activePanel.cardId === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setActivePanel({ kind: "card", cardId: c.id });
                    setSearch("");
                  }}
                  className={`w-full text-left bg-folio-surface rounded-xl p-3.5 border flex items-center justify-between gap-3 cursor-pointer transition ${
                    isSelected ? "border-folio-accent ring-1 ring-folio-accent/30" : "border-folio-line hover:border-folio-line-strong"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: st.softVar, color: st.textVar }}>
                      <CreditCard className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-folio-text truncate">{c.name}</div>
                      <div className="text-[11px] text-folio-muted">•••• {c.last4 || "0000"}</div>
                    </div>
                  </div>
                  <div className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(inv?.totalCents ?? 0)}</div>
                </button>
              );
            })}

            {/* Conta Corrente */}
            <button
              type="button"
              onClick={() => {
                setActivePanel({ kind: "checking" });
                setSearch("");
              }}
              className={`w-full text-left bg-folio-surface rounded-xl p-3.5 border flex items-center justify-between gap-3 cursor-pointer transition ${
                activePanel.kind === "checking"
                  ? "border-folio-accent ring-1 ring-folio-accent/30"
                  : isNeg
                  ? "border-folio-aviso/70"
                  : "border-folio-line hover:border-folio-line-strong"
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: st.softVar, color: st.textVar }}>
                  <Landmark className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-folio-text truncate">Conta corrente</div>
                  <div className="text-[11px] text-folio-muted truncate">{primaryChecking?.agencyInfo || bank.name}</div>
                </div>
              </div>
              <div className={`text-sm font-bold tabular-nums ${isNeg ? "text-folio-aviso" : "text-folio-text"}`}>
                {formatBRL(data.checkingTotalCents)}
              </div>
            </button>

            {/* Reservas do Banco */}
            <button
              type="button"
              onClick={() => {
                setActivePanel({ kind: "reserves" });
                setSearch("");
              }}
              className={`w-full text-left bg-folio-surface rounded-xl p-3.5 border flex items-center justify-between gap-3 cursor-pointer transition ${
                activePanel.kind === "reserves"
                  ? "border-folio-accent ring-1 ring-folio-accent/30"
                  : "border-folio-line hover:border-folio-line-strong"
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-folio-receita-soft text-folio-receita">
                  <PiggyBank className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-folio-text truncate">Reservas</div>
                  <div className="text-[11px] text-folio-muted">
                    {data.reserves.length} {data.reserves.length === 1 ? "reserva ativa" : "reservas ativas"}
                  </div>
                </div>
              </div>
              <div className="text-sm font-bold tabular-nums text-folio-receita">{formatBRL(data.reservesTotalCents)}</div>
            </button>

            {/* Investimentos do Banco */}
            <button
              type="button"
              onClick={() => {
                setActivePanel({ kind: "investments" });
                setSearch("");
              }}
              className={`w-full text-left bg-folio-surface rounded-xl p-3.5 border flex items-center justify-between gap-3 cursor-pointer transition ${
                activePanel.kind === "investments"
                  ? "border-folio-accent ring-1 ring-folio-accent/30"
                  : "border-folio-line hover:border-folio-line-strong"
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-folio-accent-soft text-folio-accent-text">
                  <TrendingUp className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-folio-text truncate">Investimentos</div>
                  <div className="text-[11px] text-folio-muted">
                    {data.investments.length} {data.investments.length === 1 ? "ativo" : "ativos"}
                  </div>
                </div>
              </div>
              <div className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(data.investmentsTotalCents)}</div>
            </button>
          </div>
        </div>

        {/* Coluna Direita (7 cols): Detalhe da área selecionada */}
        <div className="xl:col-span-7 bg-folio-surface border border-folio-line rounded-2xl overflow-hidden">
          {activePanel.kind === "card" && activeInvoice ? (
            <>
              <div className="p-5 border-b border-folio-line space-y-3" style={{ backgroundColor: st.softVar }}>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="w-7 h-7 rounded-lg text-xs font-bold text-white flex items-center justify-center"
                        style={{ backgroundColor: st.badgeBg }}
                      >
                        {bank.monogram}
                      </span>
                      <span className="text-lg font-bold text-folio-text">{activeInvoice.cardName}</span>
                      <span className="text-xs text-folio-muted tabular-nums">•••• {activeInvoice.last4}</span>
                      <StatusBadge
                        kind={
                          activeInvoice.status === "paid"
                            ? "paga"
                            : activeInvoice.status === "overdue"
                            ? "atrasada"
                            : "aberto"
                        }
                      />
                    </div>
                    <div className="text-xs text-folio-muted tabular-nums">
                      Ciclo: {activeInvoice.periodStart.split("-").reverse().join("/")} → {activeInvoice.periodEnd.split("-").reverse().join("/")} · Vencimento {activeInvoice.dueDate.split("-").reverse().join("/")}
                    </div>
                    <div className="text-[11px] font-semibold text-folio-text-sec tabular-nums flex flex-wrap items-center gap-3 pt-0.5">
                      <span>Dívida total cartão: {formatBRL(Math.max(0, activeInvoice.totalCardDebtCents))}</span>
                      <span>· Limite disponível: <strong className="text-folio-text">{formatBRL(activeInvoice.availableLimitCents)}</strong></span>
                      {activeInvoice.paidCents > 0 && (
                        <span className="text-folio-receita">· Pago no ciclo: {formatBRL(activeInvoice.paidCents)}</span>
                      )}
                      {activeInvoice.creditBalanceCents > 0 && (
                        <span className="text-folio-receita">· Crédito positivo: +{formatBRL(activeInvoice.creditBalanceCents)}</span>
                      )}
                    </div>
                  </div>

                  <div className="text-right space-y-2">
                    <div className="text-2xl font-extrabold tabular-nums text-folio-text">
                      {formatBRL(activeInvoice.status === "paid" ? activeInvoice.totalCents : activeInvoice.remainingCents)}
                    </div>
                    {activeInvoice.paidCents > 0 && activeInvoice.status !== "paid" && (
                      <div className="text-[11px] text-folio-muted tabular-nums">
                        Total {formatBRL(activeInvoice.totalCents)} · Restante {formatBRL(activeInvoice.remainingCents)}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      {activeInvoice.status === "paid" ? (
                        <button
                          type="button"
                          disabled={busyInvoice}
                          onClick={() => handleReopenInvoice(activeInvoice)}
                          className="folio-btn min-h-[30px] px-3.5 py-1.5 text-xs font-bold bg-folio-surface border border-folio-line-strong text-folio-text"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reabrir fatura
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyInvoice}
                          onClick={() => setPayInvoiceModal(activeInvoice)}
                          className="folio-btn min-h-[30px] px-3.5 py-1.5 text-xs font-bold bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {activeInvoice.paidCents > 0 ? "Pagar restante / antecipar" : "Pagar fatura"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {activeInvoice.payments.length > 0 && (
                  <div className="pt-2 border-t border-folio-line/70 space-y-1.5">
                    <div className="text-[11px] font-bold text-folio-muted">Pagamentos registrados neste ciclo</div>
                    {activeInvoice.payments.map((p) => (
                      <div key={p.id} className="flex items-center justify-between text-xs bg-folio-surface/80 rounded-lg px-3 py-1.5 border border-folio-line">
                        <span className="text-folio-text-sec tabular-nums">
                          {p.date.split("-").reverse().join("/")} · via <strong className="text-folio-text">{p.sourceAccountName}</strong>
                        </span>
                        <div className="flex items-center gap-2.5">
                          <span className="font-bold tabular-nums text-folio-receita">-{formatBRL(p.amountCents)}</span>
                          <button
                            type="button"
                            disabled={busyInvoice}
                            onClick={() => handleUndoPayment(p.id)}
                            className="text-[11px] font-semibold text-folio-despesa hover:underline cursor-pointer"
                          >
                            Desfazer
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="px-5 py-3 border-b border-folio-line flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-semibold text-folio-muted tabular-nums">
                  {activeInvoice.transactions.length} lançamentos
                  {activeInvoice.refundedCents > 0 && (
                    <span className="ml-2 text-folio-receita">
                      · Estornos: -{formatBRL(activeInvoice.refundedCents)}
                    </span>
                  )}
                </div>
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-folio-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar no ciclo..."
                    className="w-full h-8 pl-8 pr-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
                  />
                </div>
              </div>

              <div className="divide-y divide-folio-line/70">
                {activeInvoice.transactions
                  .filter((tx) => !q || tx.description.toLowerCase().includes(q))
                  .map((tx) => (
                    <div
                      key={tx.id}
                      onClick={() => onSelectTransaction(tx)}
                      className={`px-5 py-2.5 flex items-center justify-between gap-3 hover:bg-folio-elevated transition cursor-pointer ${
                        tx.refunded ? "opacity-60" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-folio-text flex items-center gap-2">
                          <span className={tx.refunded ? "line-through" : ""}>{tx.description}</span>
                          {tx.installmentNumber && tx.installmentTotal && (
                            <span className="px-1.5 py-0.5 rounded bg-folio-subtle text-[10px] text-folio-muted tabular-nums">
                              {tx.installmentNumber}/{tx.installmentTotal}
                            </span>
                          )}
                          {tx.refunded && (
                            <span className="px-1.5 py-0.5 rounded bg-folio-subtle text-[10px] text-folio-muted">
                              Estornado
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-folio-muted tabular-nums">
                          {tx.date.split("-").reverse().join("/")}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <span className={`text-xs font-bold tabular-nums ${tx.kind === "income" ? "text-folio-receita" : "text-folio-text"}`}>
                          {tx.kind === "income" ? "- " : ""}{formatBRL(tx.amountCents)}
                        </span>
                        {tx.kind === "expense" && (
                          <button
                            type="button"
                            onClick={() => handleRefund(tx.id)}
                            className="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-folio-elevated border border-folio-line-strong text-folio-text-sec hover:text-folio-text inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            {tx.refunded ? "Restaurar" : "Estornar"}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </>
          ) : activePanel.kind === "checking" ? (
            <>
              <div className="p-5 border-b border-folio-line flex items-center justify-between gap-4" style={{ backgroundColor: st.softVar }}>
                <div>
                  <div className="text-xs font-semibold text-folio-muted">Conta corrente · {bank.name}</div>
                  <div className={`text-2xl font-extrabold tabular-nums mt-0.5 ${isNeg ? "text-folio-aviso" : "text-folio-text"}`}>
                    {formatBRL(data.checkingTotalCents)}
                  </div>
                </div>
                <div className="relative w-52">
                  <Search className="w-3.5 h-3.5 text-folio-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar..."
                    className="w-full h-8 pl-8 pr-3 rounded-lg bg-folio-surface border border-folio-line-strong text-xs text-folio-text"
                  />
                </div>
              </div>

              {data.checkingTransactions.length === 0 ? (
                <div className="p-8 text-center text-xs text-folio-muted">Nenhum lançamento na conta corrente neste mês.</div>
              ) : (
                <div className="divide-y divide-folio-line/70">
                  {data.checkingTransactions
                    .filter((tx) => !q || tx.description.toLowerCase().includes(q))
                    .map((tx) => (
                      <button
                        key={tx.id}
                        type="button"
                        onClick={() => onSelectTransaction(tx)}
                        className="w-full px-5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-folio-elevated transition cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-folio-text truncate">{tx.description}</div>
                          <div className="text-[11px] text-folio-muted tabular-nums">
                            {tx.date.split("-").reverse().join("/")} {tx.isPix ? "· Pix" : ""}
                          </div>
                        </div>
                        <span
                          className={`text-xs font-bold tabular-nums shrink-0 ${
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
                    ))}
                </div>
              )}
            </>
          ) : activePanel.kind === "reserves" ? (
            <>
              <div className="p-5 border-b border-folio-line flex items-center justify-between gap-4" style={{ backgroundColor: st.softVar }}>
                <div>
                  <div className="text-xs font-semibold text-folio-muted">Reservas em {bank.name}</div>
                  <div className="text-2xl font-extrabold tabular-nums text-folio-receita mt-0.5">
                    {formatBRL(data.reservesTotalCents)}
                  </div>
                </div>
                {primaryChecking && (
                  <button
                    type="button"
                    onClick={() => setShowNewReserve(true)}
                    className="folio-btn min-h-[30px] px-3.5 py-1.5 bg-folio-accent text-folio-on-accent text-xs font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Nova reserva
                  </button>
                )}
              </div>

              <div className="p-5 space-y-3">
                {data.reserves.length === 0 ? (
                  <div className="p-6 text-center text-xs text-folio-muted border border-dashed border-folio-line rounded-xl">
                    Nenhuma reserva criada em {bank.name}.
                  </div>
                ) : (
                  data.reserves.map((r) => {
                    const pct = r.goalCents > 0 ? Math.min(100, Math.round((r.balanceCents / r.goalCents) * 100)) : 0;
                    const monthlyYield = computeReserveMonthlyGrossYieldCents(r.balanceCents, r.cdiAnnualPct, r.mode);
                    return (
                      <div key={r.id} className="rounded-xl bg-folio-elevated border border-folio-line p-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-folio-text flex items-center gap-2">
                              <span>{r.name}</span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-folio-subtle text-folio-text-sec">
                                {r.mode === "turbo" ? "CDI Turbo 115%" : "CDI Comum 100%"}
                              </span>
                            </div>
                            <div className="text-[11px] text-folio-muted mt-0.5 tabular-nums">
                              Meta {formatBRL(r.goalCents)} ({pct}%) · +{formatBRL(monthlyYield)}/mês
                            </div>
                          </div>
                          <div className="text-sm font-extrabold tabular-nums text-folio-text">{formatBRL(r.balanceCents)}</div>
                        </div>
                        <div className="h-1.5 rounded-full bg-folio-subtle overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: st.badgeBg }} />
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setReconcileModal({ kind: "reserve", item: r })}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-folio-surface border border-folio-line-strong text-folio-text-sec hover:text-folio-text cursor-pointer"
                          >
                            Atualizar saldo
                          </button>
                          <button
                            type="button"
                            onClick={() => setMoveModal({ reserve: r, action: "resgate" })}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-folio-surface border border-folio-line-strong text-folio-text hover:bg-folio-subtle cursor-pointer"
                          >
                            Resgatar
                          </button>
                          <button
                            type="button"
                            onClick={() => setMoveModal({ reserve: r, action: "aporte" })}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-folio-accent text-folio-on-accent hover:bg-folio-accent-hover cursor-pointer"
                          >
                            Aportar
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <>
              <div className="p-5 border-b border-folio-line flex items-center justify-between gap-4" style={{ backgroundColor: st.softVar }}>
                <div>
                  <div className="text-xs font-semibold text-folio-muted">Investimentos em {bank.name}</div>
                  <div className="text-2xl font-extrabold tabular-nums text-folio-text mt-0.5">
                    {formatBRL(data.investmentsTotalCents)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewInvestment(true)}
                  className="folio-btn min-h-[30px] px-3.5 py-1.5 bg-folio-accent text-folio-on-accent text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Novo investimento
                </button>
              </div>

              {data.investments.length === 0 ? (
                <div className="p-8 text-center text-xs text-folio-muted">
                  Nenhum investimento registrado em {bank.name}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="text-[11px] uppercase tracking-wider border-b border-folio-line bg-folio-elevated text-folio-muted">
                        <th className="py-2 px-4 font-semibold">Ativo</th>
                        <th className="py-2 px-3 font-semibold">Tipo</th>
                        <th className="py-2 px-3 font-semibold">Info</th>
                        <th className="py-2 px-3 font-semibold text-right">Aplicado</th>
                        <th className="py-2 px-3 font-semibold text-right">Atual</th>
                        <th className="py-2 px-3 font-semibold text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-folio-line/70">
                      {data.investments.map((inv) => {
                        const diff = inv.currentCents - inv.appliedCents;
                        const pct = inv.appliedCents > 0 ? Math.round((diff / inv.appliedCents) * 1000) / 10 : 0;
                        return (
                          <tr key={inv.id} className="hover:bg-folio-elevated">
                            <td className="py-2.5 px-4 font-bold text-folio-text">{inv.name}</td>
                            <td className="py-2.5 px-3 text-folio-muted">{INVESTMENT_TYPE_LABELS[inv.type] || inv.type}</td>
                            <td className="py-2.5 px-3 text-folio-muted">{inv.yieldInfo || "—"}</td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-folio-muted">{formatBRL(inv.appliedCents)}</td>
                            <td className="py-2.5 px-3 text-right font-bold tabular-nums text-folio-text">
                              <span>{formatBRL(inv.currentCents)}</span>
                              <span className={`ml-1.5 text-[10px] ${diff >= 0 ? "text-folio-receita" : "text-folio-despesa"}`}>
                                {diff >= 0 ? "+" : ""}{pct}%
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setReconcileModal({ kind: "investment", item: inv })}
                                  className="px-2 py-1 rounded text-[11px] font-semibold bg-folio-elevated border border-folio-line-strong text-folio-text-sec hover:text-folio-text cursor-pointer"
                                >
                                  Atualizar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRedeemInvModal(inv)}
                                  disabled={inv.currentCents <= 0}
                                  className="px-2 py-1 rounded text-[11px] font-semibold bg-folio-elevated border border-folio-line-strong text-folio-text hover:bg-folio-subtle disabled:opacity-40 cursor-pointer"
                                >
                                  Resgatar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteInvestment(inv.id, inv.name)}
                                  aria-label={`Remover ${inv.name}`}
                                  className="p-1 rounded text-folio-despesa hover:bg-folio-despesa-soft cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modais */}
      {showNewReserve && primaryChecking && (
        <NewBankReserveModal
          bookId={activeBookId}
          bankName={bank.name}
          checkingAccountId={primaryChecking.id}
          onClose={() => setShowNewReserve(false)}
          onSaved={async () => {
            setShowNewReserve(false);
            await refresh();
            showToast({ text: `Reserva criada em ${bank.name}.`, tone: "success" });
          }}
        />
      )}

      {moveModal && (
        <MoveReserveModal
          bookId={activeBookId}
          reserve={moveModal.reserve}
          action={moveModal.action}
          onClose={() => setMoveModal(null)}
          onSaved={async () => {
            const label = moveModal.action === "aporte" ? "Aporte realizado" : "Resgate realizado";
            setMoveModal(null);
            await refresh();
            showToast({ text: label, tone: "success" });
          }}
        />
      )}

      {payInvoiceModal && (
        <PayInvoiceModal
          bookId={activeBookId}
          invoice={payInvoiceModal}
          cashAccounts={cashAccountsInBook}
          defaultSourceAccountId={primaryChecking?.id || cashAccountsInBook[0]?.id || ""}
          onClose={() => setPayInvoiceModal(null)}
          onSaved={async () => {
            setPayInvoiceModal(null);
            await loadCycle(cycle);
            await refresh();
            showToast({ text: "Pagamento da fatura registrado na conta pagadora.", tone: "success" });
          }}
        />
      )}

      {reconcileModal && (
        <ReconcileBalanceModal
          bookId={activeBookId}
          target={reconcileModal}
          onClose={() => setReconcileModal(null)}
          onSaved={async () => {
            setReconcileModal(null);
            await refresh();
            showToast({ text: "Saldo/rendimento atualizado no Patrimônio Líquido.", tone: "success" });
          }}
        />
      )}

      {redeemInvModal && (
        <RedeemInvestmentModal
          bookId={activeBookId}
          investment={redeemInvModal}
          cashAccounts={cashAccountsInBook}
          defaultCheckingId={redeemInvModal.checkingAccountId || primaryChecking?.id || cashAccountsInBook[0]?.id || ""}
          onClose={() => setRedeemInvModal(null)}
          onSaved={async () => {
            setRedeemInvModal(null);
            await refresh();
            showToast({ text: "Resgate transferido para a Conta corrente.", tone: "success" });
          }}
        />
      )}

      {showNewInvestment && (
        <NewInvestmentModal
          bookId={activeBookId}
          bankId={bank.id}
          bankName={bank.name}
          cashAccounts={cashAccountsInBook}
          defaultCheckingId={primaryChecking?.id || cashAccountsInBook[0]?.id || ""}
          onClose={() => setShowNewInvestment(false)}
          onSaved={async () => {
            setShowNewInvestment(false);
            await refresh();
            showToast({ text: `Investimento cadastrado em ${bank.name}.`, tone: "success" });
          }}
        />
      )}
    </div>
  );
}

function NewBankReserveModal({
  bookId,
  bankName,
  checkingAccountId,
  onClose,
  onSaved,
}: {
  bookId: string;
  bankName: string;
  checkingAccountId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [goalReais, setGoalReais] = useState("5000");
  const [mode, setMode] = useState<"comum" | "turbo">("comum");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const goalCents = Math.round((parseFloat(goalReais.replace(",", ".")) || 0) * 100);
      await api.createReserve(bookId, {
        checkingAccountId,
        name: name.trim(),
        goalCents,
        mode,
        cdiAnnualPct: 12.15,
      });
      await onSaved();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Nova Reserva em {bankName}</h3>
          <button type="button" onClick={onClose} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={submit} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Nome da reserva</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Emergência, Viagem, Reserva CDI"
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Meta (R$)</label>
              <input
                required
                type="number"
                step="0.01"
                value={goalReais}
                onChange={(e) => setGoalReais(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
              />
            </div>
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Rendimento</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as "comum" | "turbo")}
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
              >
                <option value="comum">CDI Comum (100%)</option>
                <option value="turbo">CDI Turbo (115%)</option>
              </select>
            </div>
          </div>
          {err && <div className="text-xs text-folio-despesa font-semibold">{err}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
              {busy ? "Salvando..." : "Criar reserva"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function MoveReserveModal({
  bookId,
  reserve,
  action,
  onClose,
  onSaved,
}: {
  bookId: string;
  reserve: Reserve;
  action: "aporte" | "resgate";
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [valReais, setValReais] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const amountCents = Math.round((parseFloat(valReais.replace(",", ".")) || 0) * 100);
      if (amountCents <= 0) throw new Error("Informe um valor maior que zero.");
      await api.moveReserve(bookId, reserve.id, action, amountCents);
      await onSaved();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-sm p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">
            {action === "aporte" ? "Aportar na Reserva" : "Resgatar da Reserva"}
          </h3>
          <button type="button" onClick={onClose} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="text-xs text-folio-muted tabular-nums">
          <strong className="text-folio-text">{reserve.name}</strong> · {formatBRL(reserve.balanceCents)}
        </div>
        <form onSubmit={submit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Valor (R$)</label>
            <input
              required
              type="number"
              step="0.01"
              value={valReais}
              onChange={(e) => setValReais(e.target.value)}
              placeholder="250.00"
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
            />
          </div>
          {err && <div className="text-xs text-folio-despesa font-semibold">{err}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
              {busy ? "Salvando..." : action === "aporte" ? "Confirmar aporte" : "Confirmar resgate"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function NewInvestmentModal({
  bookId,
  bankId,
  bankName,
  cashAccounts,
  defaultCheckingId,
  onClose,
  onSaved,
}: {
  bookId: string;
  bankId: string;
  bankName: string;
  cashAccounts: Account[];
  defaultCheckingId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<InvestmentType>("cdb");
  const [fundingMode, setFundingMode] = useState<"apply_from_checking" | "initial_balance">("apply_from_checking");
  const [checkingAccountId, setCheckingAccountId] = useState(defaultCheckingId);
  const [appliedReais, setAppliedReais] = useState("");
  const [currentReais, setCurrentReais] = useState("");
  const [yieldInfo, setYieldInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const appliedCents = Math.round((parseFloat(appliedReais.replace(",", ".")) || 0) * 100);
      const currentCents = Math.round((parseFloat((currentReais || appliedReais).replace(",", ".")) || 0) * 100);
      await api.createInvestment(bookId, {
        bankId,
        name: name.trim(),
        type,
        appliedCents,
        currentCents,
        yieldInfo: yieldInfo.trim() || null,
        fundingMode,
        checkingAccountId: fundingMode === "apply_from_checking" ? checkingAccountId : null,
      });
      await onSaved();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Novo Investimento em {bankName}</h3>
          <button type="button" onClick={onClose} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={submit} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-folio-subtle">
            <button
              type="button"
              onClick={() => setFundingMode("apply_from_checking")}
              className={`py-2 px-2.5 rounded-lg font-bold transition cursor-pointer ${
                fundingMode === "apply_from_checking" ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted"
              }`}
            >
              Nova aplicação (debita CC)
            </button>
            <button
              type="button"
              onClick={() => setFundingMode("initial_balance")}
              className={`py-2 px-2.5 rounded-lg font-bold transition cursor-pointer ${
                fundingMode === "initial_balance" ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted"
              }`}
            >
              Já possuía (saldo inicial)
            </button>
          </div>
          {fundingMode === "apply_from_checking" && cashAccounts.length > 0 && (
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Conta de origem</label>
              <select
                value={checkingAccountId}
                onChange={(e) => setCheckingAccountId(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
              >
                {cashAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({formatBRL(acc.balanceCents)})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Nome do ativo</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: CDB Liquidez Diária, Tesouro Selic 2029"
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Tipo</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as InvestmentType)}
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
              >
                {Object.entries(INVESTMENT_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Rentabilidade / Info</label>
              <input
                value={yieldInfo}
                onChange={(e) => setYieldInfo(e.target.value)}
                placeholder="Ex.: 110% CDI"
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Valor aplicado (R$)</label>
              <input
                required
                type="number"
                step="0.01"
                value={appliedReais}
                onChange={(e) => setAppliedReais(e.target.value)}
                placeholder="1000.00"
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
              />
            </div>
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Valor atual (R$)</label>
              <input
                type="number"
                step="0.01"
                value={currentReais}
                onChange={(e) => setCurrentReais(e.target.value)}
                placeholder="Opcional"
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
              />
            </div>
          </div>
          {err && <div className="text-xs text-folio-despesa font-semibold">{err}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
              {busy ? "Salvando..." : "Salvar investimento"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function PayInvoiceModal({
  bookId,
  invoice,
  cashAccounts,
  defaultSourceAccountId,
  onClose,
  onSaved,
}: {
  bookId: string;
  invoice: InvoiceCycle;
  cashAccounts: Account[];
  defaultSourceAccountId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [sourceAccountId, setSourceAccountId] = useState(defaultSourceAccountId);
  const [amountReais, setAmountReais] = useState(((invoice.remainingCents || invoice.totalCents) / 100).toFixed(2));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const amountCents = Math.round((parseFloat(amountReais.replace(",", ".")) || 0) * 100);
      if (amountCents <= 0) throw new Error("Informe um valor maior que zero.");
      await api.payInvoice(bookId, invoice.cardId, invoice.cycleKey, {
        sourceAccountId,
        amountCents,
        date,
      });
      await onSaved();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Pagar fatura · {invoice.cardName}</h3>
          <button type="button" onClick={onClose} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="text-xs text-folio-muted tabular-nums">
          Ciclo {invoice.cycleKey} · Restante <strong className="text-folio-text">{formatBRL(invoice.remainingCents)}</strong> (transferência neutra, sem duplicar despesas)
        </div>
        <form onSubmit={submit} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Conta pagadora</label>
            <select
              required
              value={sourceAccountId}
              onChange={(e) => setSourceAccountId(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
            >
              {cashAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({formatBRL(acc.balanceCents)})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Valor (R$) — total, parcial ou antecipado</label>
              <input
                required
                type="number"
                step="0.01"
                value={amountReais}
                onChange={(e) => setAmountReais(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
              />
            </div>
            <div>
              <label className="block font-semibold text-folio-text-sec mb-1">Data do pagamento</label>
              <input
                required
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
              />
            </div>
          </div>
          {err && <div className="text-xs text-folio-despesa font-semibold">{err}</div>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
              {busy ? "Pagando..." : "Confirmar pagamento"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ReconcileBalanceModal({
  bookId,
  target,
  onClose,
  onSaved,
}: {
  bookId: string;
  target: { kind: "reserve"; item: Reserve } | { kind: "investment"; item: Investment };
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const currentCents = target.kind === "reserve" ? target.item.balanceCents : target.item.currentCents;
  const [valReais, setValReais] = useState((currentCents / 100).toFixed(2));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const nextCents = Math.round((parseFloat(valReais.replace(",", ".")) || 0) * 100);
      if (target.kind === "reserve") {
        await api.reconcileReserve(bookId, target.item.id, { newBalanceCents: nextCents, note: note.trim() || undefined });
      } else {
        await api.reconcileInvestment(bookId, target.item.id, { newCurrentCents: nextCents, note: note.trim() || undefined });
      }
      await onSaved();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-sm p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Atualizar saldo / rendimento</h3>
          <button type="button" onClick={onClose} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="text-xs text-folio-muted tabular-nums">
          <strong className="text-folio-text">{target.item.name}</strong> · Atual {formatBRL(currentCents)} (diferença entra como Ganho Patrimonial sem inflar Receitas)
        </div>
        <form onSubmit={submit} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Novo saldo real no banco (R$)</label>
            <input
              required
              type="number"
              step="0.01"
              value={valReais}
              onChange={(e) => setValReais(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
            />
          </div>
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Observação (opcional)</label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ex.: Rendimento CDI do mês"
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
            />
          </div>
          {err && <div className="text-xs text-folio-despesa font-semibold">{err}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
              {busy ? "Salvando..." : "Atualizar saldo"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function RedeemInvestmentModal({
  bookId,
  investment,
  cashAccounts,
  defaultCheckingId,
  onClose,
  onSaved,
}: {
  bookId: string;
  investment: Investment;
  cashAccounts: Account[];
  defaultCheckingId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [checkingAccountId, setCheckingAccountId] = useState(defaultCheckingId);
  const [valReais, setValReais] = useState((investment.currentCents / 100).toFixed(2));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const amountCents = Math.round((parseFloat(valReais.replace(",", ".")) || 0) * 100);
      if (amountCents <= 0) throw new Error("Informe um valor maior que zero.");
      await api.redeemInvestment(bookId, investment.id, { amountCents, checkingAccountId });
      await onSaved();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-sm p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Resgatar · {investment.name}</h3>
          <button type="button" onClick={onClose} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="text-xs text-folio-muted tabular-nums">
          Disponível: <strong className="text-folio-text">{formatBRL(investment.currentCents)}</strong>
        </div>
        <form onSubmit={submit} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Conta de destino</label>
            <select
              required
              value={checkingAccountId}
              onChange={(e) => setCheckingAccountId(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
            >
              {cashAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({formatBRL(acc.balanceCents)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-folio-text-sec mb-1">Valor do resgate (R$)</label>
            <input
              required
              type="number"
              step="0.01"
              value={valReais}
              onChange={(e) => setValReais(e.target.value)}
              className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
            />
          </div>
          {err && <div className="text-xs text-folio-despesa font-semibold">{err}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
              Cancelar
            </button>
            <button type="submit" disabled={busy} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
              {busy ? "Resgatando..." : "Confirmar resgate"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

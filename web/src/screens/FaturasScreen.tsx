import { useEffect, useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, Info, Lock, Plus, RotateCcw, Search, TriangleAlert } from "lucide-react";
import { formatBRL, type InvoiceCycle, type InvoiceStatus } from "@folio/shared";
import { api } from "../api/client";
import { useApp } from "../context/AppContext";
import { BANK_STYLES, BankCard } from "../components/BankCard";
import { BankChip } from "../components/BankChip";
import { StatusBadge } from "../components/StatusBadge";
import { EmptyState } from "../components/States";

const CYCLES = [
  { key: "2026-10", label: "Out 2026" },
  { key: "2026-11", label: "Nov 2026" },
  { key: "2026-12", label: "Dez 2026" },
  { key: "2027-01", label: "Jan 2027" },
];

export function FaturasScreen({ onNewExpense }: { onNewExpense: () => void }) {
  const { activeBookId, overview, refresh, showToast } = useApp();
  const [cycle, setCycle] = useState("2026-12");
  const [invoices, setInvoices] = useState<InvoiceCycle[]>(overview?.invoices || []);
  const [selectedCardId, setSelectedCardId] = useState<string>("");
  const [bankFilter, setBankFilter] = useState<string>("todos");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const loadCycle = async (c: string) => {
    if (!activeBookId) return;
    const res = await api.getInvoices(activeBookId, c);
    setInvoices(res.invoices);
  };

  useEffect(() => {
    loadCycle(cycle);
  }, [activeBookId, cycle, overview?.transactions.length]);

  const visibleInvoices = invoices.filter((inv) => bankFilter === "todos" || inv.bankSlug === bankFilter);
  const activeInvoice = visibleInvoices.find((i) => i.cardId === selectedCardId) || visibleInvoices[0];
  const activeIndex = visibleInvoices.findIndex((i) => i.cardId === activeInvoice?.cardId);
  const totalAll = invoices.reduce((s, i) => s + i.totalCents, 0);
  const overdueInvoices = invoices.filter((i) => i.status === "overdue");

  const handleSelectRelativeCard = (delta: -1 | 1) => {
    if (visibleInvoices.length <= 1) return;
    const base = activeIndex >= 0 ? activeIndex : 0;
    const nextIdx = (base + delta + visibleInvoices.length) % visibleInvoices.length;
    setSelectedCardId(visibleInvoices[nextIdx].cardId);
  };

  const handleTogglePaid = async (inv: InvoiceCycle) => {
    setBusy(true);
    const prevStatus = inv.status;
    const nextStatus: InvoiceStatus = inv.status === "paid" ? "open" : "paid";
    try {
      await api.setInvoiceStatus(activeBookId, inv.cardId, inv.cycleKey, nextStatus);
      await loadCycle(cycle);
      await refresh();
      showToast({
        text: nextStatus === "paid" ? `Fatura ${inv.cardName} marcada como paga` : `Fatura ${inv.cardName} reaberta`,
        undoLabel: "Desfazer",
        onUndo: async () => {
          await api.setInvoiceStatus(activeBookId, inv.cardId, inv.cycleKey, prevStatus);
          await loadCycle(cycle);
          await refresh();
        },
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRefund = async (txId: string) => {
    try {
      await api.toggleRefund(activeBookId, txId);
      await loadCycle(cycle);
      await refresh();
      showToast({ text: "Estado de estorno atualizado e total da fatura recalculado", tone: "success" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    }
  };

  if (!overview) return null;

  const activeSt = activeInvoice ? (BANK_STYLES[activeInvoice.bankSlug] || BANK_STYLES.custom) : BANK_STYLES.custom;

  return (
    <div className="space-y-5">
      {/* Cabeçalho + Seletor de Ciclo */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-folio-text">Faturas</h1>
          <p className="text-xs text-folio-muted mt-0.5">Agrupadas pelo ciclo de fechamento de cada cartão · Livro {overview.book.name}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-1 p-1 bg-folio-surface border border-folio-line rounded-xl">
            {CYCLES.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setCycle(c.key)}
                className={`min-h-[28px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer ${
                  cycle === c.key ? "bg-folio-accent text-folio-on-accent" : "text-folio-muted hover:text-folio-text"
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={onNewExpense} className="folio-btn min-h-[32px] px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs">
            <Plus className="w-3.5 h-3.5" />
            Novo gasto
          </button>
        </div>
      </div>

      {/* Filtro por Banco + Pill de Fatura Atrasada */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto">
          <BankChip slug="todos" label="Todos" selected={bankFilter === "todos"} onClick={() => setBankFilter("todos")} />
          {overview.banks.map((b) => (
            <BankChip key={b.id} slug={b.slug} monogram={b.monogram} label={b.name} selected={bankFilter === b.slug} onClick={() => setBankFilter(b.slug)} />
          ))}
        </div>

        {overdueInvoices.length > 0 && (
          <button
            type="button"
            onClick={() => setSelectedCardId(overdueInvoices[0].cardId)}
            className="inline-flex items-center gap-2 min-h-[28px] px-3 py-1.5 rounded-full bg-folio-despesa-soft border border-folio-despesa/40 text-folio-despesa text-xs font-bold cursor-pointer tabular-nums"
          >
            <TriangleAlert className="w-3.5 h-3.5" />
            <span>{overdueInvoices.length} fatura atrasada · {overdueInvoices[0].bankName} ({formatBRL(overdueInvoices[0].totalCents)})</span>
          </button>
        )}
      </div>

      {visibleInvoices.length === 0 ? (
        <EmptyState title="Nenhum cartão neste filtro" description="Cadastre um cartão em Contas e Bancos ou selecione Todos os bancos." />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Coluna Esquerda: Consolidado Segmentado + Deck Interativo de Cartões */}
          <div className="xl:col-span-5 space-y-4">
            <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-folio-muted">Total em faturas ({cycle})</span>
                <span className="text-xs text-folio-muted">{invoices.length} cartões</span>
              </div>
              <div className="text-2xl font-bold tabular-nums text-folio-text">{formatBRL(totalAll)}</div>
              {/* Barra segmentada colorida por banco */}
              <div className="w-full h-2.5 rounded-full bg-folio-subtle overflow-hidden flex gap-0.5">
                {invoices.map((inv) => {
                  const pct = totalAll > 0 ? Math.max(4, Math.round((inv.totalCents / totalAll) * 100)) : 25;
                  const st = BANK_STYLES[inv.bankSlug] || BANK_STYLES.custom;
                  return <div key={inv.cardId} style={{ width: `${pct}%`, backgroundColor: st.badgeBg }} title={`${inv.bankName}: ${formatBRL(inv.totalCents)}`} />;
                })}
              </div>
              <div className="flex flex-wrap gap-3 text-[11px] font-semibold text-folio-muted">
                {invoices.map((inv) => {
                  const st = BANK_STYLES[inv.bankSlug] || BANK_STYLES.custom;
                  return (
                    <span key={inv.cardId} className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: st.badgeBg }} />
                      {inv.bankName} {totalAll > 0 ? `${Math.round((inv.totalCents / totalAll) * 100)}%` : "0%"}
                    </span>
                  );
                })}
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="min-w-0">
                  <span className="text-xs font-bold text-folio-text">Deck de cartões</span>
                  <span className="ml-2 text-[11px] text-folio-muted">Clique num cartão para abrir o ciclo</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    aria-label="Cartão anterior"
                    disabled={visibleInvoices.length <= 1}
                    onClick={() => handleSelectRelativeCard(-1)}
                    className="folio-btn min-w-[28px] min-h-[28px] p-1 bg-folio-surface border border-folio-line-strong text-folio-text-sec hover:bg-folio-elevated"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Próximo cartão"
                    disabled={visibleInvoices.length <= 1}
                    onClick={() => handleSelectRelativeCard(1)}
                    className="folio-btn min-w-[28px] min-h-[28px] p-1 bg-folio-surface border border-folio-line-strong text-folio-text-sec hover:bg-folio-elevated"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {visibleInvoices.map((inv) => {
                const isSelected = activeInvoice?.cardId === inv.cardId;
                const st = BANK_STYLES[inv.bankSlug] || BANK_STYLES.custom;
                const badgeKind = inv.status === "paid" ? "paga" : inv.status === "overdue" ? "atrasada" : "aberto";

                if (isSelected) {
                  return (
                    <div key={inv.cardId} className="space-y-2">
                      <BankCard
                        bankSlug={inv.bankSlug}
                        title={inv.cardName}
                        last4={`•••• ${inv.last4}`}
                        valueLabel={`Fatura ${inv.cycleKey}`}
                        valueCents={inv.totalCents}
                        limitCents={inv.limitCents}
                        closingDay={inv.closingDay}
                        dueDay={inv.dueDay}
                        metaText={`Fecha ${inv.closingDay} · Vence ${inv.dueDay}`}
                        selected
                      />
                      <div className="flex items-center justify-between px-2">
                        <StatusBadge kind={badgeKind} />
                        <span className="text-xs font-semibold text-folio-muted">Vencimento: {inv.dueDate.split("-").reverse().join("/")}</span>
                      </div>
                    </div>
                  );
                }

                return (
                  <button
                    key={inv.cardId}
                    type="button"
                    onClick={() => setSelectedCardId(inv.cardId)}
                    className={`w-full text-left bg-folio-surface rounded-xl p-3.5 border flex items-center justify-between gap-3 cursor-pointer transition-transform duration-150 hover:-translate-y-0.5 ${
                      inv.status === "overdue" ? "border-folio-despesa/70" : "border-folio-line hover:border-folio-line-strong"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-10 h-7 rounded-lg text-[10px] font-bold text-white flex items-center justify-center shrink-0" style={{ backgroundImage: st.grad }}>
                        {st.mono}
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-folio-text truncate">{inv.cardName}</div>
                        <div className="text-[11px] text-folio-muted">•••• {inv.last4} · Vence {inv.dueDate.split("-").reverse().join("/")}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 space-y-1">
                      <div className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(inv.totalCents)}</div>
                      <StatusBadge kind={badgeKind} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Coluna Direita: Detalhe do Ciclo Selecionado */}
          {activeInvoice && (
            <div className="xl:col-span-7 bg-folio-surface border border-folio-line rounded-2xl overflow-hidden transition-colors duration-200">
              {/* Header dinâmico na cor suave do banco selecionado */}
              <div className="p-6 border-b border-folio-line space-y-4" style={{ backgroundColor: activeSt.softVar }}>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2.5">
                      <span className="w-8 h-8 rounded-lg text-xs font-bold text-white flex items-center justify-center" style={{ backgroundColor: activeSt.badgeBg }}>
                        {activeSt.mono}
                      </span>
                      <h2 className="text-lg font-bold text-folio-text">{activeInvoice.cardName}</h2>
                      <span className="text-xs font-medium text-folio-muted">•••• {activeInvoice.last4}</span>
                      <StatusBadge kind={activeInvoice.status === "paid" ? "paga" : activeInvoice.status === "overdue" ? "atrasada" : "aberto"} />
                    </div>
                    <div className="text-xs font-medium text-folio-text-sec">
                      Ciclo: {activeInvoice.periodStart.split("-").reverse().join("/")} → {activeInvoice.periodEnd.split("-").reverse().join("/")} · Vencimento {activeInvoice.dueDate.split("-").reverse().join("/")}
                    </div>
                  </div>

                  <div className="text-right space-y-2">
                    <div className="text-2xl font-bold tabular-nums text-folio-text">{formatBRL(activeInvoice.totalCents)}</div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleTogglePaid(activeInvoice)}
                      className={`folio-btn px-4 py-2 text-xs ${
                        activeInvoice.status === "paid"
                          ? "bg-folio-surface border border-folio-line-strong text-folio-text"
                          : "bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent"
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {activeInvoice.status === "paid" ? "Reabrir fatura" : "Marcar como paga"}
                    </button>
                  </div>
                </div>

                {/* Nota ADR-0002 */}
                <div className="flex items-center gap-2 text-[11px] font-medium text-folio-text-sec">
                  <Info className="w-3.5 h-3.5 shrink-0" style={{ color: activeSt.textVar }} />
                  <span>O botão altera apenas o estado da fatura (Paga / Em aberto / Atrasada). Não gera lançamento nem mexe na conta corrente.</span>
                </div>
              </div>

              {/* Barra de contagem e busca no ciclo */}
              <div className="px-6 py-3.5 border-b border-folio-line flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-semibold text-folio-text-sec">
                  {activeInvoice.transactions.length} lançamentos
                  {activeInvoice.refundedCents > 0 && (
                    <span className="text-folio-receita ml-2">
                      · Estornos descontados: - {formatBRL(activeInvoice.refundedCents)}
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
                    className="w-full h-9 pl-8 pr-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
                  />
                </div>
              </div>

              {/* Lista de gastos do ciclo */}
              <div className="divide-y divide-folio-line">
                {activeInvoice.transactions.filter((t) => !search.trim() || t.description.toLowerCase().includes(search.toLowerCase())).length === 0 ? (
                  <div className="p-8 text-center text-xs text-folio-muted">Nenhum gasto registrado neste ciclo.</div>
                ) : (
                  activeInvoice.transactions
                    .filter((t) => !search.trim() || t.description.toLowerCase().includes(search.toLowerCase()))
                    .map((tx) => {
                      const isCanceled =
                        tx.refunded ||
                        (tx.kind === "expense" &&
                          (tx.internalTransferScope === "offset" || tx.internalTransferScope === "same_bank"));
                      const isRefundCredit = tx.kind === "income" && tx.internalTransferScope === "offset";
                      return (
                        <div key={tx.id} className={`px-6 py-3.5 flex items-center justify-between gap-3 ${isCanceled ? "opacity-60 bg-folio-subtle/40" : ""}`}>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`text-sm font-semibold text-folio-text ${isCanceled ? "line-through" : ""}`}>{tx.description}</span>
                              {tx.installmentTotal && (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-folio-subtle text-folio-muted">
                                  {tx.installmentNumber}/{tx.installmentTotal}
                                </span>
                              )}
                              {isCanceled && <StatusBadge kind="estornado" />}
                              {isRefundCredit && (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-folio-receita-soft text-folio-receita">
                                  Estorno
                                </span>
                              )}
                              {tx.userCorrected && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-folio-ia-soft text-folio-ia">
                                  <Lock className="w-3 h-3" />
                                  Trava IA
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-folio-muted mt-0.5">{tx.date.split("-").reverse().join("/")}</div>
                          </div>

                          <div className="flex items-center gap-4 shrink-0">
                            <span
                              className={`text-sm font-bold tabular-nums ${
                                tx.kind === "income" ? "text-folio-receita" : "text-folio-text"
                              } ${isCanceled ? "line-through" : ""}`}
                            >
                              {tx.kind === "income" ? "- " : ""}{formatBRL(tx.amountCents)}
                            </span>
                            {tx.kind === "expense" && tx.source !== "open_finance" && (
                              <button
                                type="button"
                                onClick={() => handleRefund(tx.id)}
                                className="folio-btn min-h-[28px] px-3 py-1.5 bg-folio-surface border border-folio-line-strong text-folio-text-sec hover:bg-folio-elevated text-xs"
                              >
                                <RotateCcw className="w-3 h-3" />
                                {tx.refunded ? "Restaurar" : "Estornar"}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useState } from "react";
import { ArrowLeft, ArrowUpRight, Info, Landmark, PiggyBank, Plus, Sparkles, TrendingUp, X } from "lucide-react";
import {
  computeReserveMonthlyGrossYieldCents,
  computeReserveSixMonthProjection,
  formatBRL,
  type Reserve,
} from "@folio/shared";
import { api } from "../api/client";
import { useApp } from "../context/AppContext";
import { BANK_STYLES } from "../components/BankCard";
import { BankChip } from "../components/BankChip";
import { EmptyState } from "../components/States";

export function ReservasScreen() {
  const { overview, activeBookId, refresh, showToast } = useApp();
  const [selectedReserveId, setSelectedReserveId] = useState<string | null>(null);
  const [bankFilter, setBankFilter] = useState("todos");
  const [historyFilter, setHistoryFilter] = useState<"todos" | "aporte" | "resgate">("todos");
  const [moveModal, setMoveModal] = useState<{ reserve: Reserve; action: "aporte" | "resgate" } | null>(null);
  const [reconcileReserve, setReconcileReserve] = useState<Reserve | null>(null);
  const [reconcileVal, setReconcileVal] = useState("");
  const [showNewReserve, setShowNewReserve] = useState(false);

  if (!overview) return null;

  const banks = overview.banks;
  const accounts = overview.accounts;
  const reserves = overview.reserves;
  const bankById = new Map(banks.map((b) => [b.id, b]));
  const accById = new Map(accounts.map((a) => [a.id, a]));

  const getReserveBank = (r: Reserve) => {
    const acc = accById.get(r.checkingAccountId);
    return acc?.bankId ? bankById.get(acc.bankId) : null;
  };

  const selectedReserve = reserves.find((r) => r.id === selectedReserveId) || null;
  const filteredReserves = reserves.filter((r) => {
    if (bankFilter === "todos") return true;
    return getReserveBank(r)?.slug === bankFilter;
  });

  const totalSaved = reserves.reduce((s, r) => s + r.balanceCents, 0);
  const totalGoal = reserves.reduce((s, r) => s + r.goalCents, 0);
  const totalYield = reserves.reduce((s, r) => s + computeReserveMonthlyGrossYieldCents(r.balanceCents, r.cdiAnnualPct, r.mode), 0);
  const overallPct = totalGoal > 0 ? Math.min(100, Math.round((totalSaved / totalGoal) * 100)) : 0;

  // === DETALHE DA RESERVA ===
  if (selectedReserve) {
    const bank = getReserveBank(selectedReserve);
    const checking = accById.get(selectedReserve.checkingAccountId);
    const st = BANK_STYLES[bank?.slug || "custom"] || BANK_STYLES.custom;
    const pct = selectedReserve.goalCents > 0 ? Math.min(100, Math.round((selectedReserve.balanceCents / selectedReserve.goalCents) * 100)) : 0;
    const monthlyYield = computeReserveMonthlyGrossYieldCents(selectedReserve.balanceCents, selectedReserve.cdiAnnualPct, selectedReserve.mode);
    const projection = computeReserveSixMonthProjection(selectedReserve.balanceCents, selectedReserve.cdiAnnualPct, selectedReserve.mode);
    const maxProj = projection[projection.length - 1]?.balanceCents || 1;
    const history = overview.transactions.filter((t) => {
      if (t.reserveId !== selectedReserve.id) return false;
      if (historyFilter === "todos") return true;
      return t.transferSubtype === historyFilter;
    });

    const ringRadius = 56;
    const ringCirc = 2 * Math.PI * ringRadius;
    const ringDash = (pct / 100) * ringCirc;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => {
              setSelectedReserveId(null);
              setHistoryFilter("todos");
            }}
            className="min-h-8 px-2 -ml-2 rounded-lg inline-flex items-center gap-2 text-sm font-semibold text-folio-text-sec hover:text-folio-text cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>Voltar para Reservas · <strong className="text-folio-text">{selectedReserve.name}</strong> ({bank?.name || "Banco"})</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setReconcileReserve(selectedReserve);
                setReconcileVal((selectedReserve.balanceCents / 100).toFixed(2));
              }}
              className="folio-btn min-h-9 px-3.5 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text-sec text-xs"
            >
              Atualizar saldo
            </button>
            <button
              type="button"
              onClick={() => setMoveModal({ reserve: selectedReserve, action: "resgate" })}
              className="folio-btn min-h-9 px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-sm"
            >
              Resgatar
            </button>
            <button
              type="button"
              onClick={() => setMoveModal({ reserve: selectedReserve, action: "aporte" })}
              className="folio-btn min-h-9 px-5 py-2 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
            >
              Aportar
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Coluna Principal */}
          <div className="xl:col-span-8 space-y-5">
            <div className="bg-folio-surface border border-folio-line rounded-2xl p-6 flex flex-wrap items-center gap-6">
              {/* Anel Circular animado */}
              <div className="relative w-36 h-36 shrink-0">
                <svg width="144" height="144" viewBox="0 0 144 144" className="-rotate-90">
                  <circle cx="72" cy="72" r={ringRadius} fill="none" stroke="var(--folio-subtle)" strokeWidth="12" />
                  <circle
                    cx="72"
                    cy="72"
                    r={ringRadius}
                    fill="none"
                    stroke={st.badgeBg}
                    strokeWidth="12"
                    strokeDasharray={`${ringDash} ${ringCirc}`}
                    strokeLinecap="round"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-2xl font-bold tabular-nums text-folio-text">{pct}%</span>
                  <span className="text-[11px] font-medium text-folio-muted">da meta</span>
                </div>
              </div>

              <div className="flex-1 min-w-[240px] space-y-3">
                <div>
                  <div className="text-xs font-semibold text-folio-muted">Saldo guardado na Reserva</div>
                  <div className="text-3xl font-bold tracking-tight tabular-nums text-folio-text">{formatBRL(selectedReserve.balanceCents)}</div>
                  <div className="text-xs text-folio-muted tabular-nums mt-0.5">
                    Meta {formatBRL(selectedReserve.goalCents)} {selectedReserve.goalDate ? `até ${selectedReserve.goalDate.split("-").reverse().join("/")}` : ""}
                  </div>
                </div>

                {/* Switch Comum (100% CDI) <-> Turbo (115% CDI) */}
                <div className="inline-flex items-center gap-1 p-1 bg-folio-subtle rounded-xl">
                  {(["comum", "turbo"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={async () => {
                        await api.updateReserve(activeBookId, selectedReserve.id, { mode: m });
                        await refresh();
                        showToast({ text: `Modalidade alterada para ${m === "turbo" ? "Turbo (115% CDI)" : "Comum (100% CDI)"}` });
                      }}
                      className={`min-h-8 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors duration-150 motion-reduce:transition-none cursor-pointer inline-flex items-center gap-1.5 ${
                        selectedReserve.mode === m ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted"
                      }`}
                    >
                      {m === "turbo" && <Sparkles className="w-3.5 h-3.5 text-folio-ia" />}
                      <span className="tabular-nums">{m === "turbo" ? "Turbo (115% CDI)" : "Comum (100% CDI)"}</span>
                    </button>
                  ))}
                </div>

                <div className="text-xs text-folio-receita font-semibold tabular-nums">
                  CDI {selectedReserve.cdiAnnualPct.toFixed(2).replace(".", ",")}% a.a. · Rendimento bruto estimado: + {formatBRL(monthlyYield)}/mês (sem IR e sem IOF)
                </div>
              </div>
            </div>

            {/* Histórico de Aportes e Resgates */}
            <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-folio-text">Histórico de aportes e resgates</h3>
                <div className="inline-flex items-center gap-1 p-1 bg-folio-subtle rounded-xl">
                  {([
                    ["todos", "Todos"],
                    ["aporte", "Aportes"],
                    ["resgate", "Resgates"],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setHistoryFilter(id)}
                      className={`min-h-8 px-3 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none cursor-pointer ${
                        historyFilter === id ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted hover:text-folio-text"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {history.length === 0 ? (
                <div className="text-xs text-folio-muted py-4">Nenhum aporte ou resgate registrado neste filtro.</div>
              ) : (
                <div className="divide-y divide-folio-line">
                  {history.map((h) => (
                    <div key={h.id} className="py-3 flex items-center justify-between text-sm">
                      <div>
                        <div className="font-semibold text-folio-text">{h.description}</div>
                        <div className="text-xs text-folio-muted tabular-nums">{h.date.split("-").reverse().join("/")}</div>
                      </div>
                      <span className={`font-bold tabular-nums ${h.transferSubtype === "aporte" ? "text-folio-receita" : "text-folio-aviso"}`}>
                        {h.transferSubtype === "aporte" ? "+ " : "- "}{formatBRL(h.amountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Coluna Lateral: Conta corrente vinculada + Projeção 6 meses */}
          <div className="xl:col-span-4 space-y-4">
            <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-lg text-xs font-bold text-white flex items-center justify-center" style={{ backgroundColor: st.badgeBg }}>
                  {bank?.monogram || "BK"}
                </span>
                <div>
                  <div className="text-xs font-bold text-folio-text">Conta corrente vinculada</div>
                  <div className="text-[11px] text-folio-muted">{checking?.name}</div>
                </div>
              </div>
              <div className="text-xl font-bold tabular-nums text-folio-text">{checking ? formatBRL(checking.balanceCents) : "—"}</div>
              <div className="p-3 rounded-xl bg-folio-elevated border border-folio-line text-[11px] text-folio-muted flex items-start gap-2">
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-folio-accent-text" />
                <span>O aporte é sempre uma transferência manual. O que sobra na conta corrente não vai sozinho para a Reserva.</span>
              </div>
            </div>

            <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-folio-text">Projeção bruta (6 meses)</span>
                <TrendingUp className="w-4 h-4 text-folio-receita" />
              </div>
              <div className="grid grid-cols-6 gap-2 items-end h-28 pt-4">
                {projection.map((p) => {
                  const hPct = Math.max(24, Math.round((p.balanceCents / maxProj) * 100));
                  return (
                    <div key={p.monthOffset} className="flex flex-col items-center gap-1.5 h-full justify-end">
                      <div
                        className="w-full rounded-t-md transition-opacity duration-200 motion-reduce:transition-none"
                        style={{ height: `${hPct}%`, backgroundColor: st.badgeBg, opacity: 0.45 + p.monthOffset * 0.09 }}
                        title={`+${p.monthOffset}m: ${formatBRL(p.balanceCents)}`}
                      />
                      <span className="text-[10px] font-semibold tabular-nums text-folio-muted">+{p.monthOffset}m</span>
                    </div>
                  );
                })}
              </div>
              <div className="text-xs font-semibold text-folio-text-sec flex justify-between">
                <span>Em 6 meses (sem novos aportes)</span>
                <span className="tabular-nums font-bold text-folio-receita">{formatBRL(projection[5]?.balanceCents || 0)}</span>
              </div>
            </div>
          </div>
        </div>

        {moveModal && (
          <MoveReserveModal
            bookId={activeBookId}
            reserve={moveModal.reserve}
            checkingBalance={checking?.balanceCents ?? 0}
            action={moveModal.action}
            onClose={() => setMoveModal(null)}
            onDone={async () => {
              await refresh();
              showToast({ text: moveModal.action === "aporte" ? "Aporte registrado na Reserva" : "Resgate devolvido à conta corrente" });
              setMoveModal(null);
            }}
          />
        )}

        {reconcileReserve && (
          <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
            <div className="bg-folio-surface border border-folio-line rounded-2xl w-full max-w-sm p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-folio-text">Atualizar saldo / rendimento</h3>
                <button type="button" onClick={() => setReconcileReserve(null)} className="p-1 text-folio-muted hover:text-folio-text cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="text-xs text-folio-muted tabular-nums">
                <strong className="text-folio-text">{reconcileReserve.name}</strong> · Atual {formatBRL(reconcileReserve.balanceCents)}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const nextCents = Math.round((parseFloat(reconcileVal.replace(",", ".")) || 0) * 100);
                  await api.reconcileReserve(activeBookId, reconcileReserve.id, { newBalanceCents: nextCents });
                  await refresh();
                  setReconcileReserve(null);
                  showToast({ text: "Saldo/rendimento atualizado no Patrimônio Líquido." });
                }}
                className="space-y-3.5 text-xs"
              >
                <div>
                  <label className="block font-semibold text-folio-text-sec mb-1">Novo saldo real no banco (R$)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={reconcileVal}
                    onChange={(e) => setReconcileVal(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl bg-folio-elevated border border-folio-line-strong text-sm tabular-nums text-folio-text"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button type="button" onClick={() => setReconcileReserve(null)} className="folio-btn px-4 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs">
                    Cancelar
                  </button>
                  <button type="submit" className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs font-bold">
                    Atualizar saldo
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // === VISÃO GERAL RESERVAS ===
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-folio-text">Reservas</h1>
        </div>
        <button
          type="button"
          onClick={() => setShowNewReserve(true)}
          className="folio-btn px-5 py-2.5 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
        >
          <Plus className="w-4 h-4" />
          Nova reserva
        </button>
      </div>

      {/* KPIs consolidados */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-folio-muted">
            <span>Total guardado</span>
            <PiggyBank className="w-4 h-4 text-folio-accent-text" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-folio-text">{formatBRL(totalSaved)}</div>
          <div className="text-xs text-folio-muted">{reserves.length} reservas ativas</div>
        </div>
        <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-semibold text-folio-muted">
            <span>Rendimento bruto estimado / mês</span>
            <ArrowUpRight className="w-4 h-4 text-folio-receita" />
          </div>
          <div className="text-2xl font-bold tabular-nums text-folio-receita">+ {formatBRL(totalYield)}</div>
          <div className="text-xs text-folio-muted">Cálculo bruto sem IR e sem IOF</div>
        </div>
        <div className="bg-folio-surface border border-folio-line rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-folio-muted">
            <span>Progresso geral das metas</span>
            <span className="font-bold tabular-nums text-folio-text">{overallPct}%</span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-folio-subtle overflow-hidden">
            <div className="h-full bg-folio-accent rounded-full" style={{ width: `${overallPct}%` }} />
          </div>
          <div className="text-xs tabular-nums text-folio-muted">{formatBRL(totalSaved)} de {formatBRL(totalGoal)}</div>
        </div>
      </div>

      {/* Filtro por banco */}
      <div className="flex items-center gap-2 overflow-x-auto">
        <BankChip slug="todos" label="Todos" selected={bankFilter === "todos"} onClick={() => setBankFilter("todos")} />
        {banks.map((b) => (
          <BankChip key={b.id} slug={b.slug} monogram={b.monogram} label={b.name} selected={bankFilter === b.slug} onClick={() => setBankFilter(b.slug)} />
        ))}
      </div>

      {/* Grid 2×2 de Cards de Reserva com faixa de identidade do banco */}
      {filteredReserves.length === 0 ? (
        <EmptyState
          title="Sem reservas neste banco"
          description="Crie sua primeira Reserva vinculada a uma conta corrente para acompanhar meta e rendimento."
          actionLabel="Criar primeira reserva"
          onAction={() => setShowNewReserve(true)}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredReserves.map((r) => {
            const bank = getReserveBank(r);
            const st = BANK_STYLES[bank?.slug || "custom"] || BANK_STYLES.custom;
            const pct = r.goalCents > 0 ? Math.min(100, Math.round((r.balanceCents / r.goalCents) * 100)) : 0;
            const yieldMonth = computeReserveMonthlyGrossYieldCents(r.balanceCents, r.cdiAnnualPct, r.mode);

            return (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedReserveId(r.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedReserveId(r.id);
                  }
                }}
                className="bg-folio-surface border border-folio-line hover:border-folio-line-strong rounded-2xl overflow-hidden cursor-pointer transition-transform duration-150 ease-out hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
              >
                <div className="h-1 w-full" style={{ backgroundColor: st.badgeBg }} />
                <div className="p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold" style={{ backgroundColor: st.softVar, color: st.textVar }}>
                        {bank?.monogram || "BK"}
                      </span>
                      <div>
                        <div className="text-base font-bold text-folio-text">{r.name}</div>
                        <div className="text-xs text-folio-muted">Conta corrente {bank?.name || ""}</div>
                      </div>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold inline-flex items-center gap-1 ${r.mode === "turbo" ? "bg-folio-ia-soft text-folio-ia" : "bg-folio-subtle text-folio-text-sec"}`}>
                      {r.mode === "turbo" && <Sparkles className="w-3 h-3" />}
                      {r.mode === "turbo" ? "Turbo · 115% CDI" : "Comum · 100% CDI"}
                    </span>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between">
                      <div>
                        <span className="text-xl font-bold tabular-nums text-folio-text">{formatBRL(r.balanceCents)}</span>
                        <span className="text-xs tabular-nums text-folio-muted ml-2">de {formatBRL(r.goalCents)}</span>
                      </div>
                      <span className="text-xs font-bold tabular-nums" style={{ color: st.textVar }}>{pct}%</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-folio-subtle overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: st.badgeBg }} />
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-folio-line">
                    <div>
                      <div className="text-xs font-semibold tabular-nums text-folio-receita">+ {formatBRL(yieldMonth)}/mês bruto</div>
                      <div className="text-[11px] tabular-nums text-folio-muted">{r.goalDate ? `Meta ${r.goalDate.split("-").reverse().join("/")}` : `CDI ${r.cdiAnnualPct}% a.a.`}</div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoveModal({ reserve: r, action: "aporte" });
                      }}
                      className="folio-btn min-h-8 px-3 py-1.5 bg-folio-accent-soft text-folio-accent-text text-xs"
                    >
                      + Aportar
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {moveModal && (
        <MoveReserveModal
          bookId={activeBookId}
          reserve={moveModal.reserve}
          checkingBalance={accById.get(moveModal.reserve.checkingAccountId)?.balanceCents ?? 0}
          action={moveModal.action}
          onClose={() => setMoveModal(null)}
          onDone={async () => {
            await refresh();
            showToast({ text: moveModal.action === "aporte" ? "Aporte registrado na Reserva" : "Resgate devolvido à conta corrente" });
            setMoveModal(null);
          }}
        />
      )}

      {showNewReserve && (
        <NewReserveModal
          bookId={activeBookId}
          checkingAccounts={accounts.filter((a) => a.type === "checking")}
          onClose={() => setShowNewReserve(false)}
          onDone={async () => {
            await refresh();
            showToast({ text: "Reserva criada" });
            setShowNewReserve(false);
          }}
        />
      )}
    </div>
  );
}

function MoveReserveModal({
  bookId,
  reserve,
  checkingBalance,
  action,
  onClose,
  onDone,
}: {
  bookId: string;
  reserve: Reserve;
  checkingBalance: number;
  action: "aporte" | "resgate";
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [valStr, setValStr] = useState("500,00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cents = Math.round(Number(valStr.replace(/\./g, "").replace(",", ".").replace(/[^\d.]/g, "")) * 100) || 0;
  const nextBal = action === "aporte" ? reserve.balanceCents + cents : Math.max(0, reserve.balanceCents - cents);
  const nextPct = reserve.goalCents > 0 ? Math.min(100, Math.round((nextBal / reserve.goalCents) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4" onClick={onClose}>
      <div className="animate-modal-in w-full max-w-md bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">{action === "aporte" ? "Aportar na Reserva" : "Resgatar da Reserva"}</h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-folio-muted hover:text-folio-text cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-3 rounded-xl bg-folio-elevated border border-folio-line text-xs flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums text-folio-text-sec">
            <Landmark className="w-3.5 h-3.5 shrink-0" />
            {action === "aporte" ? `Conta corrente (${formatBRL(checkingBalance)}) → ${reserve.name}` : `${reserve.name} (${formatBRL(reserve.balanceCents)}) → Conta corrente`}
          </span>
        </div>

        <div>
          <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Valor (R$)</label>
          <input value={valStr} onChange={(e) => setValStr(e.target.value)} className="w-full h-12 px-3.5 rounded-xl bg-folio-elevated border border-folio-line-strong text-xl font-bold tabular-nums text-folio-text" />
          <div className="flex flex-wrap gap-2 mt-2">
            {[100, 200, 500, 1000].map((v) => (
              <button key={v} type="button" onClick={() => setValStr(`${v},00`)} className="min-h-8 px-3 py-1.5 rounded-lg bg-folio-subtle text-folio-text-sec text-xs font-semibold tabular-nums cursor-pointer">
                R$ {v}
              </button>
            ))}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-folio-accent-soft text-folio-accent-text text-xs font-medium flex justify-between">
          <span>Prévia após confirmar</span>
          <span className="font-bold tabular-nums">{formatBRL(nextBal)} ({nextPct}%)</span>
        </div>

        {error && <div className="p-2.5 rounded-lg bg-folio-despesa-soft text-folio-despesa text-xs font-semibold">{error}</div>}

        <div className="flex justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-subtle text-folio-text-sec text-xs">Cancelar</button>
          <button
            type="button"
            disabled={busy || cents <= 0}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await api.moveReserve(bookId, reserve.id, action, cents);
                await onDone();
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
            className="folio-btn px-5 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            {action === "aporte" ? "Confirmar aporte" : "Confirmar resgate"}
          </button>
        </div>
      </div>
    </div>
  );
}

function NewReserveModal({
  bookId,
  checkingAccounts,
  onClose,
  onDone,
}: {
  bookId: string;
  checkingAccounts: { id: string; name: string }[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [checkingAccountId, setCheckingAccountId] = useState(checkingAccounts[0]?.id || "");
  const [goalStr, setGoalStr] = useState("5000,00");
  const [goalDate, setGoalDate] = useState("2027-12-31");
  const [cdi, setCdi] = useState("12.15");
  const [mode, setMode] = useState<"comum" | "turbo">("comum");
  const [saving, setSaving] = useState(false);

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4" onClick={onClose}>
      <div className="animate-modal-in w-full max-w-md bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Nova reserva</h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-folio-muted hover:text-folio-text cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Nome da Reserva</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Reserva de Emergência" className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Conta corrente vinculada</label>
            <select value={checkingAccountId} onChange={(e) => setCheckingAccountId(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text">
              {checkingAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Meta (R$)</label>
              <input value={goalStr} onChange={(e) => setGoalStr(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Data alvo</label>
              <input type="date" value={goalDate} onChange={(e) => setGoalDate(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">CDI anual (%)</label>
              <input value={cdi} onChange={(e) => setCdi(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Modalidade</label>
              <select value={mode} onChange={(e) => setMode(e.target.value as "comum" | "turbo")} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text">
                <option value="comum">Comum (100% CDI)</option>
                <option value="turbo">Turbo (115% CDI)</option>
              </select>
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-subtle text-folio-text-sec text-xs">Cancelar</button>
          <button
            type="button"
            disabled={saving || !name.trim() || !checkingAccountId}
            onClick={async () => {
              setSaving(true);
              try {
                const goalCents = Math.round(Number(goalStr.replace(/\./g, "").replace(",", ".")) * 100);
                await api.createReserve(bookId, { name: name.trim(), checkingAccountId, goalCents, goalDate, cdiAnnualPct: Number(cdi), mode });
                await onDone();
              } finally {
                setSaving(false);
              }
            }}
            className="folio-btn px-5 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            Criar reserva
          </button>
        </div>
      </div>
    </div>
  );
}

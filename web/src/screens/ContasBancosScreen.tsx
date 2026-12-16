import React, { useState } from "react";
import { ArrowUpRight, CreditCard, Landmark, Pencil, Plus, RotateCw, TriangleAlert, Wallet, X } from "lucide-react";
import { formatBRL, type Account, type BankSlug } from "@folio/shared";
import { api } from "../api/client";
import { useApp } from "../context/AppContext";
import { BANK_STYLES, BankCard } from "../components/BankCard";
import { StatusBadge } from "../components/StatusBadge";

export function ContasBancosScreen() {
  const { overview, activeBookId, refresh, setRoute, openBankDetail, showToast } = useApp();
  const [selectedCardId, setSelectedCardId] = useState<string>("");
  const [flippedCardId, setFlippedCardId] = useState<string | null>(null);
  const [showNewBank, setShowNewBank] = useState(false);
  const [showNewAccount, setShowNewAccount] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);

  if (!overview) return null;

  const banks = overview.banks;
  const accounts = overview.accounts;
  const cards = accounts.filter((a) => a.type === "card");
  const wallet = accounts.find((a) => a.type === "wallet");
  const bankById = new Map(banks.map((b) => [b.id, b]));
  const invoiceByCard = new Map(overview.invoices.map((i) => [i.cardId, i]));

  const activeCard = cards.find((c) => c.id === selectedCardId) || cards[0];
  const activeCardBank = activeCard?.bankId ? bankById.get(activeCard.bankId) : null;
  const activeCardInv = activeCard ? invoiceByCard.get(activeCard.id) : null;

  const patrimony = overview.patrimony;
  const totalLiquidity = patrimony.liquidityCents;
  const totalOpenInvoices = patrimony.openInvoicesCents;

  return (
    <div className="space-y-6">
      {/* Cabeçalho fiel ao contas-bancos · v2 aprovado */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-folio-text">Bancos</h1>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-4 px-4 py-2 rounded-xl bg-folio-surface border border-folio-line">
            <div>
              <div className="text-[11px] font-medium text-folio-muted">Patrimônio Líquido</div>
              <div className={`text-sm font-bold tabular-nums ${patrimony.netWorthCents < 0 ? "text-folio-despesa" : "text-folio-text"}`}>
                {formatBRL(patrimony.netWorthCents)}
              </div>
            </div>
            <div className="w-px h-7 bg-folio-line" />
            <div>
              <div className="text-[11px] font-medium text-folio-muted">Liquidez</div>
              <div className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(totalLiquidity)}</div>
            </div>
            <div className="w-px h-7 bg-folio-line" />
            <div>
              <div className="text-[11px] font-medium text-folio-muted">Reservas + Invest.</div>
              <div className="text-sm font-bold tabular-nums text-folio-receita">
                {formatBRL(patrimony.reservesCents + patrimony.investmentsCents)}
              </div>
            </div>
            <div className="w-px h-7 bg-folio-line" />
            <div>
              <div className="text-[11px] font-medium text-folio-muted">Passivos (Cartões)</div>
              <div className="text-sm font-bold tabular-nums text-folio-despesa">{formatBRL(patrimony.liabilitiesCents)}</div>
            </div>
            <div className="w-px h-7 bg-folio-line" />
            <div>
              <div className="text-[11px] font-medium text-folio-muted">Livre após faturas</div>
              <div className={`text-sm font-bold tabular-nums ${patrimony.freeBalanceAfterInvoicesCents < 0 ? "text-folio-aviso" : "text-folio-accent-text"}`} title={`Faturas em aberto: ${formatBRL(totalOpenInvoices)}`}>
                {formatBRL(patrimony.freeBalanceAfterInvoicesCents)}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowNewBank(true)}
            className="folio-btn px-4 py-2.5 bg-folio-surface border border-folio-line-strong text-folio-text text-sm"
          >
            Novo banco
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingAccount(null);
              setShowNewAccount(true);
            }}
            className="folio-btn px-5 py-2.5 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
          >
            <Plus className="w-4 h-4" />
            Nova conta
          </button>
        </div>
      </div>

      {/* Seção 1: Deck Interativo dos Cartões dos Bancos Principais */}
      {cards.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-folio-text">Cartões</h2>
            {activeCard && activeCardBank && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: (BANK_STYLES[activeCardBank.slug] || BANK_STYLES.custom).textVar }}>
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: (BANK_STYLES[activeCardBank.slug] || BANK_STYLES.custom).badgeBg }}
                  aria-hidden="true"
                />
                {activeCard.name} selecionado
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {cards.map((card) => {
              const bank = card.bankId ? bankById.get(card.bankId) : null;
              const inv = invoiceByCard.get(card.id);
              const isSelected = activeCard?.id === card.id;
              return (
                <BankCard
                  key={card.id}
                  bankSlug={bank?.slug || "custom"}
                  monogram={bank?.monogram}
                  title={card.name}
                  last4={`•••• ${card.last4 || "0000"}`}
                  valueLabel="Fatura atual"
                  valueCents={inv?.totalCents ?? 0}
                  usedLimitCents={card.totalDebtCents ?? inv?.totalCardDebtCents ?? inv?.totalCents ?? 0}
                  limitCents={card.limitCents ?? 0}
                  closingDay={card.closingDay}
                  dueDay={card.dueDay}
                  metaText={`Fecha ${String(card.closingDay || 10).padStart(2, "0")} · Vence ${String(card.dueDay || 17).padStart(2, "0")}`}
                  selected={isSelected}
                  flipped={flippedCardId === card.id}
                  onSelect={() => setSelectedCardId(card.id)}
                  onDoubleClick={() => setFlippedCardId((curr) => (curr === card.id ? null : card.id))}
                  onOpenInvoice={() => (bank ? openBankDetail(bank.id) : undefined)}
                />
              );
            })}
          </div>

          {/* Barra contextual do cartão selecionado */}
          {activeCard && activeCardBank && (
            <div className="bg-folio-surface border border-folio-line rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span
                  className="px-2 py-0.5 rounded-md font-bold text-white"
                  style={{ backgroundColor: (BANK_STYLES[activeCardBank.slug] || BANK_STYLES.custom).badgeBg }}
                >
                  {activeCardBank.monogram}
                </span>
                <span className="font-bold text-folio-text">{activeCard.name} •••• {activeCard.last4}</span>
                <span className="text-folio-muted tabular-nums">
                  Limite {formatBRL(activeCard.limitCents || 0)} · Disponível{" "}
                  <strong className="text-folio-text">
                    {formatBRL(activeCard.availableLimitCents ?? Math.max(0, (activeCard.limitCents || 0) - (activeCardInv?.totalCents || 0)))}
                  </strong>
                  {" "}· Dívida total {formatBRL(Math.max(0, activeCard.totalDebtCents ?? activeCardInv?.totalCardDebtCents ?? 0))}
                </span>
                <span className="font-semibold text-folio-accent-text">
                  Melhor dia de compra: {(activeCard.closingDay || 10) + 1}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openBankDetail(activeCardBank.id)}
                  className="folio-btn min-h-[28px] px-3 py-1.5 bg-folio-accent-soft text-folio-accent-text text-xs"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  Ver fatura
                </button>
                <button
                  type="button"
                  onClick={() => setFlippedCardId((curr) => (curr === activeCard.id ? null : activeCard.id))}
                  className="folio-btn min-h-[28px] px-3 py-1.5 bg-folio-elevated border border-folio-line-strong text-folio-text-sec text-xs"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Virar cartão
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingAccount(activeCard);
                    setShowNewAccount(true);
                  }}
                  className="folio-btn min-h-[28px] px-3 py-1.5 bg-folio-elevated border border-folio-line-strong text-folio-text-sec text-xs"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Editar
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Seção 2: Bancos separados por instituição (Grid 2×2) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-folio-text">Bancos</h2>
          <span className="text-xs font-semibold text-folio-muted">{banks.length} bancos</span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {banks.map((bank) => {
            const st = BANK_STYLES[bank.slug] || BANK_STYLES.custom;
            const bankAccs = accounts.filter((a) => a.bankId === bank.id);
            const cc = bankAccs.find((a) => a.type === "checking");
            const bankCards = bankAccs.filter((a) => a.type === "card");
            const bankReserves = overview.reserves.filter((r) => bankAccs.some((a) => a.id === r.checkingAccountId));
            const isNeg = (cc?.balanceCents ?? 0) < 0;

            return (
              <div
                key={bank.id}
                onClick={() => openBankDetail(bank.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openBankDetail(bank.id);
                  }
                }}
                className="bg-folio-surface rounded-2xl p-5 space-y-3.5 border transition duration-150 cursor-pointer hover:border-folio-accent"
                style={{
                  borderColor: isNeg ? "var(--folio-aviso)" : "var(--folio-line)",
                  borderWidth: isNeg ? 1.5 : 1,
                }}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="w-10 h-10 rounded-xl flex items-center justify-center text-sm font-bold text-white" style={{ backgroundColor: st.badgeBg }}>
                      {bank.monogram}
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold text-folio-text">{bank.name}</span>
                        {isNeg && <StatusBadge kind="negativo" />}
                      </div>
                      <div className="text-xs text-folio-muted">
                        {cc ? "Conta corrente" : ""}{bankCards.length ? " · Cartão" : ""}{bankReserves.length ? ` · ${bankReserves.length} Reserva` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-folio-muted">Saldo em conta</div>
                    <div className={`text-base font-bold tabular-nums ${isNeg ? "text-folio-aviso" : "text-folio-text"}`}>
                      {cc ? formatBRL(cc.balanceCents) : "—"}
                    </div>
                  </div>
                </div>

                {/* Linhas internas do banco */}
                <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
                  {cc && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccount(cc);
                        setShowNewAccount(true);
                      }}
                      className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-left cursor-pointer transition-colors duration-150 ${
                        isNeg ? "bg-folio-aviso-soft border-folio-aviso/40" : "bg-folio-elevated border-folio-line hover:border-folio-line-strong"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Landmark className="w-4 h-4 shrink-0" style={{ color: isNeg ? "var(--folio-aviso)" : st.textVar }} />
                        <div>
                          <div className="text-xs font-bold text-folio-text">Conta corrente</div>
                          <div className="text-[11px] text-folio-muted">{cc.agencyInfo || "Pix e receitas"}</div>
                        </div>
                      </div>
                      <span className={`text-sm font-bold tabular-nums ${isNeg ? "text-folio-aviso" : "text-folio-text"}`}>
                        {formatBRL(cc.balanceCents)}
                      </span>
                    </button>
                  )}

                  {bankCards.map((c) => {
                    const inv = invoiceByCard.get(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setSelectedCardId(c.id);
                          openBankDetail(bank.id);
                        }}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-folio-elevated border border-folio-line hover:border-folio-line-strong text-left cursor-pointer transition-colors duration-150"
                      >
                        <div className="flex items-center gap-2.5">
                          <CreditCard className="w-4 h-4 shrink-0" style={{ color: st.textVar }} />
                          <div>
                            <div className="text-xs font-bold text-folio-text">{c.name} •••• {c.last4}</div>
                            <div className="text-[11px] text-folio-muted">Fecha {c.closingDay} · Vence {c.dueDay}</div>
                          </div>
                        </div>
                        <span className="text-xs font-bold tabular-nums text-folio-text">Fatura {formatBRL(inv?.totalCents ?? 0)}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Rodapé contextual do banco */}
                <div className="flex items-center justify-between pt-1 gap-2" onClick={(e) => e.stopPropagation()}>
                  {isNeg && bankReserves.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setRoute("reservas")}
                      className="inline-flex items-center gap-1.5 min-h-[28px] px-3 py-1 rounded-full bg-folio-aviso-soft border border-folio-aviso/40 text-folio-aviso text-xs font-bold cursor-pointer tabular-nums"
                    >
                      <TriangleAlert className="w-3.5 h-3.5 shrink-0" />
                      Resgatar {formatBRL(Math.abs(cc?.balanceCents ?? 0))} da Reserva
                    </button>
                  ) : bankReserves.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setRoute("reservas")}
                      className="inline-flex items-center min-h-[28px] text-xs font-semibold px-2.5 py-1 rounded-full cursor-pointer tabular-nums"
                      style={{ backgroundColor: st.softVar, color: st.textVar }}
                    >
                      {bankReserves.length} Reserva vinculada · {formatBRL(bankReserves.reduce((s, r) => s + r.balanceCents, 0))}
                    </button>
                  ) : (
                    <span className="text-xs text-folio-muted">Sem reserva vinculada</span>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setEditingAccount(null);
                      setShowNewAccount(true);
                    }}
                    className="inline-flex items-center min-h-[28px] px-2.5 rounded-lg text-xs font-bold text-folio-accent-text hover:bg-folio-accent-soft/60 cursor-pointer transition-colors duration-150"
                  >
                    + Conta
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Seção 3: Carteira (Dinheiro vivo — sem banco) */}
      {wallet && (
        <div className="bg-folio-surface border border-folio-line rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-folio-subtle text-folio-text-sec flex items-center justify-center">
              <Wallet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-folio-text">Carteira (Dinheiro vivo)</span>
                <span className="px-2 py-0.5 rounded-full bg-folio-subtle text-folio-muted text-[11px] font-semibold">Sem banco</span>
              </div>
              <div className="text-xs text-folio-muted">Dinheiro em espécie · Saldo nunca fica negativo (mínimo R$ 0,00)</div>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-[11px] text-folio-muted">Saldo disponível</div>
              <div className="text-lg font-bold tabular-nums text-folio-text">{formatBRL(wallet.balanceCents)}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingAccount(wallet);
                setShowNewAccount(true);
              }}
              className="folio-btn px-3.5 py-2 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs"
            >
              Ajustar saldo
            </button>
          </div>
        </div>
      )}

      {/* Modal Novo Banco */}
      {showNewBank && (
        <NewBankModal
          bookId={activeBookId}
          onClose={() => setShowNewBank(false)}
          onSaved={async () => {
            await refresh();
            showToast({ text: "Banco adicionado ao livro" });
            setShowNewBank(false);
          }}
        />
      )}

      {/* Modal Nova / Editar Conta */}
      {showNewAccount && (
        <AccountFormModal
          bookId={activeBookId}
          banks={banks}
          editing={editingAccount}
          onClose={() => {
            setShowNewAccount(false);
            setEditingAccount(null);
          }}
          onSaved={async () => {
            await refresh();
            showToast({ text: editingAccount ? "Conta atualizada" : "Conta criada" });
            setShowNewAccount(false);
            setEditingAccount(null);
          }}
        />
      )}
    </div>
  );
}

function NewBankModal({ bookId, onClose, onSaved }: { bookId: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [monogram, setMonogram] = useState("");
  const [slug, setSlug] = useState<BankSlug>("custom");
  const [color, setColor] = useState("#0D6E6B");
  const [saving, setSaving] = useState(false);

  const presets: { label: string; slug: BankSlug; mono: string; color: string }[] = [
    { label: "Nubank", slug: "nubank", mono: "Nu", color: "#6A11B3" },
    { label: "Itaú", slug: "itau", mono: "It", color: "#A84400" },
    { label: "PicPay", slug: "picpay", mono: "PP", color: "#0D7D47" },
    { label: "Mercado Pago", slug: "mp", mono: "MP", color: "#0069A8" },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4" onClick={onClose}>
      <div className="animate-modal-in w-full max-w-md bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">Novo banco</h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="min-w-[28px] min-h-[28px] rounded-lg inline-flex items-center justify-center text-folio-muted hover:bg-folio-subtle hover:text-folio-text cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <button
              key={p.slug}
              type="button"
              onClick={() => { setName(p.label); setMonogram(p.mono); setSlug(p.slug); setColor(p.color); }}
              className="min-h-[28px] px-3 py-1 rounded-full text-xs font-bold text-white cursor-pointer"
              style={{ backgroundColor: p.color }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Nome do banco</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Inter" className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Sigla</label>
            <input value={monogram} maxLength={3} onChange={(e) => setMonogram(e.target.value)} placeholder="IN" className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text uppercase" />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-subtle text-folio-text-sec text-xs">Cancelar</button>
          <button
            type="button"
            disabled={saving || !name.trim()}
            onClick={async () => {
              setSaving(true);
              try {
                await api.createBank(bookId, { name: name.trim(), monogram: monogram.trim() || name.slice(0, 2), slug, color });
                await onSaved();
              } finally {
                setSaving(false);
              }
            }}
            className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            Criar banco
          </button>
        </div>
      </div>
    </div>
  );
}

function AccountFormModal({
  bookId,
  banks,
  editing,
  onClose,
  onSaved,
}: {
  bookId: string;
  banks: { id: string; name: string; slug: BankSlug; monogram: string }[];
  editing: Account | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [type, setType] = useState<Account["type"]>(editing?.type || "card");
  const [bankId, setBankId] = useState(editing?.bankId || banks[0]?.id || "");
  const [name, setName] = useState(editing?.name || "");
  const [balanceStr, setBalanceStr] = useState(editing ? (editing.balanceCents / 100).toFixed(2).replace(".", ",") : "0,00");
  const [last4, setLast4] = useState(editing?.last4 || "4829");
  const [limitStr, setLimitStr] = useState(editing?.limitCents ? (editing.limitCents / 100).toFixed(2).replace(".", ",") : "5000,00");
  const [closingDay, setClosingDay] = useState(editing?.closingDay || 10);
  const [dueDay, setDueDay] = useState(editing?.dueDay || 17);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const parseCents = (v: string) => Math.round(Number(v.replace(/\./g, "").replace(",", ".").replace(/[^\d.-]/g, "")) * 100);
  const selectedBank = banks.find((b) => b.id === bankId);

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 overflow-y-auto" onClick={onClose}>
      <div className="animate-modal-in w-full max-w-lg bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4 my-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-folio-text">{editing ? "Editar conta" : "Nova conta"}</h3>
          <button type="button" onClick={onClose} aria-label="Fechar" className="min-w-[28px] min-h-[28px] rounded-lg inline-flex items-center justify-center text-folio-muted hover:bg-folio-subtle hover:text-folio-text cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        {!editing && (
          <div className="grid grid-cols-3 gap-1 p-1 bg-folio-subtle rounded-xl">
            {(["checking", "card", "wallet"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setType(t)}
                className={`py-2 rounded-lg text-xs font-bold cursor-pointer ${type === t ? "bg-folio-surface text-folio-text" : "text-folio-muted"}`}
              >
                {t === "checking" ? "Conta corrente" : t === "card" ? "Cartão" : "Carteira"}
              </button>
            ))}
          </div>
        )}

        {type === "card" && (
          <BankCard
            bankSlug={selectedBank?.slug || "custom"}
            monogram={selectedBank?.monogram}
            title={name || `${selectedBank?.name || "Banco"} · Novo Cartão`}
            last4={`•••• ${last4 || "0000"}`}
            valueLabel="Prévia ao vivo · Limite"
            valueCents={parseCents(limitStr) || 0}
            limitCents={parseCents(limitStr) || 0}
            metaText={`Fecha ${closingDay} · Vence ${dueDay}`}
          />
        )}

        {type !== "wallet" && !editing && (
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Banco</label>
            <select value={bankId} onChange={(e) => setBankId(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text">
              {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-folio-text-sec mb-1">Nome</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Nubank Ultravioleta" className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
        </div>

        {type === "card" ? (
          <div className="grid grid-cols-4 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Final</label>
              <input value={last4} maxLength={4} onChange={(e) => setLast4(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Limite (R$)</label>
              <input value={limitStr} onChange={(e) => setLimitStr(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Fecha dia</label>
              <input type="number" min={1} max={31} value={closingDay} onChange={(e) => setClosingDay(Number(e.target.value))} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1">Vence dia</label>
              <input type="number" min={1} max={31} value={dueDay} onChange={(e) => setDueDay(Number(e.target.value))} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text" />
            </div>
          </div>
        ) : (
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Saldo (R$)</label>
            <input value={balanceStr} onChange={(e) => setBalanceStr(e.target.value)} className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm tabular-nums text-folio-text" />
          </div>
        )}

        {error && <div className="p-2.5 rounded-lg bg-folio-despesa-soft text-folio-despesa text-xs font-semibold">{error}</div>}

        <div className="flex justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={onClose} className="folio-btn px-4 py-2 bg-folio-subtle text-folio-text-sec text-xs">Cancelar</button>
          <button
            type="button"
            disabled={saving || !name.trim()}
            onClick={async () => {
              setSaving(true);
              setError("");
              try {
                if (editing) {
                  await api.updateAccount(bookId, editing.id, {
                    name: name.trim(),
                    ...(type === "card"
                      ? { last4, limitCents: parseCents(limitStr), closingDay, dueDay }
                      : { balanceCents: parseCents(balanceStr) }),
                  });
                } else {
                  await api.createAccount(bookId, {
                    name: name.trim(),
                    type,
                    bankId: type === "wallet" ? null : bankId,
                    balanceCents: type === "card" ? 0 : parseCents(balanceStr),
                    ...(type === "card" ? { last4, limitCents: parseCents(limitStr), closingDay, dueDay } : {}),
                  });
                }
                await onSaved();
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setSaving(false);
              }
            }}
            className="folio-btn px-5 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            {editing ? "Salvar conta" : "Criar conta"}
          </button>
        </div>
      </div>
    </div>
  );
}

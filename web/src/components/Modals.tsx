import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Download, Lock, Pencil, Plus, Repeat, RotateCcw, Sparkles, Tag, Trash2, X } from "lucide-react";
import { formatBRL, sanitizeUserTags, type Account, type Bank, type Book, type Category, type Transaction } from "@folio/shared";
import { api, downloadCsv } from "../api/client";
import { useApp } from "../context/AppContext";
import { BANK_STYLES } from "./BankCard";
import { StatusBadge } from "./StatusBadge";

function ModalShell({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="animate-modal-in w-full max-w-lg bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-5 my-auto"
        style={{ boxShadow: "var(--folio-shadow-overlay)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-folio-text">{title}</h2>
            {subtitle && <p className="text-xs text-folio-muted mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-folio-muted hover:bg-folio-subtle hover:text-folio-text cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function TransactionModal({
  editing,
  initialMode = "expense",
  accounts,
  banks,
  categories,
  books,
  activeBookId,
  onClose,
}: {
  editing?: Transaction | null;
  initialMode?: "expense" | "income" | "transfer";
  accounts: Account[];
  banks: Bank[];
  categories: Category[];
  books: Book[];
  activeBookId: string;
  onClose: () => void;
}) {
  const { refresh, showToast } = useApp();
  const [mode, setMode] = useState<"expense" | "income" | "transfer">(editing ? (editing.kind === "transfer" ? "transfer" : editing.kind) : initialMode);
  const [amountStr, setAmountStr] = useState(editing ? (editing.amountCents / 100).toFixed(2).replace(".", ",") : "");
  const [description, setDescription] = useState(editing?.description || "");
  const [date, setDate] = useState(editing?.date || "2026-12-03");
  const [accountId, setAccountId] = useState(editing?.accountId || accounts[0]?.id || "");
  const [destAccountId, setDestAccountId] = useState(accounts.find((a) => a.type !== "card" && a.id !== accountId)?.id || "");
  const [destBookId, setDestBookId] = useState(activeBookId);
  const [categoryId, setCategoryId] = useState(editing?.categoryId || categories[0]?.id || "");
  const [tagsStr, setTagsStr] = useState(editing?.tags.join(", ") || "");
  const [isPix, setIsPix] = useState(editing?.isPix || false);
  const [plan, setPlan] = useState<"single" | "installments" | "recurring">("single");
  const [installments, setInstallments] = useState(3);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const bankById = new Map(banks.map((b) => [b.id, b]));
  const parseCents = (val: string) => Math.round(Number(val.replace(/\./g, "").replace(",", ".").replace(/[^\d.]/g, "")) * 100);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cents = parseCents(amountStr);
    if (!cents || cents <= 0) {
      setError("Informe um valor maior que zero.");
      return;
    }
    if (mode !== "transfer" && !description.trim()) {
      setError("Informe uma descrição para o lançamento.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const tags = tagsStr.split(",").map((s) => s.replace(/^#/, "").trim()).filter(Boolean);
      if (mode === "transfer") {
        await api.createTransfer(activeBookId, {
          sourceAccountId: accountId,
          destinationAccountId: destAccountId || accountId,
          destinationBookId: destBookId,
          amountCents: cents,
          date,
          description: description.trim() || undefined,
        });
        showToast({ text: destBookId !== activeBookId ? "Transferência entre livros registrada" : "Transferência entre contas registrada" });
      } else if (editing) {
        await api.updateTransaction(activeBookId, editing.id, {
          description: description.trim(),
          amountCents: cents,
          date,
          accountId,
          categoryId: categoryId || null,
          tags,
          isPix,
        });
        showToast({ text: "Lançamento atualizado (trava IA ativada)" });
      } else {
        const res = await api.createTransaction(activeBookId, {
          accountId,
          kind: mode,
          description: description.trim(),
          amountCents: cents,
          date,
          categoryId: categoryId || null,
          tags,
          isPix,
          installments: plan === "installments" ? installments : 1,
          recurring: plan === "recurring",
        });
        showToast({ text: res.createdCount > 1 ? `Salvo (${res.createdCount} ocorrências criadas)` : "Lançamento salvo" });
      }
      await refresh();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={editing ? "Editar lançamento" : mode === "transfer" ? "Nova transferência" : "Novo lançamento"}
      subtitle="Valores em reais (BRL) · Dados sincronizados na nuvem"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {!editing && (
          <div className="grid grid-cols-3 gap-1 p-1 bg-folio-subtle rounded-xl">
            {(["expense", "income", "transfer"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`min-h-[32px] py-2 rounded-lg text-xs font-bold transition-colors duration-150 cursor-pointer ${
                  mode === m ? "bg-folio-surface text-folio-text shadow-xs" : "text-folio-muted hover:text-folio-text"
                }`}
              >
                {m === "expense" ? "Despesa" : m === "income" ? "Receita" : "Transferência"}
              </button>
            ))}
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Valor (R$)</label>
          <input
            type="text"
            inputMode="decimal"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            placeholder="0,00"
            className="w-full h-12 px-3.5 rounded-xl bg-folio-elevated border border-folio-line-strong focus:border-folio-accent text-2xl font-bold tabular-nums text-folio-text"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Descrição</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={mode === "transfer" ? "Transferência entre contas" : "Ex.: Supermercado Carrefour"}
              className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong focus:border-folio-accent text-sm text-folio-text"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Data</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong focus:border-folio-accent text-sm text-folio-text tabular-nums"
            />
          </div>
        </div>

        {/* Seletor visual de Conta / Cartão por Banco */}
        <div>
          <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">
            {mode === "transfer" ? "Conta de origem" : "Conta ou Cartão"}
          </label>
          <div className="flex flex-wrap gap-2">
            {accounts
              .filter((a) => (mode === "transfer" || mode === "income" ? a.type !== "card" : true))
              .map((a) => {
                const bank = a.bankId ? bankById.get(a.bankId) : null;
                const slug = bank?.slug || "carteira";
                const st = BANK_STYLES[slug] || BANK_STYLES.custom;
                const active = accountId === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setAccountId(a.id)}
                    className="inline-flex items-center gap-2 min-h-[32px] px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors duration-150 cursor-pointer"
                    style={{
                      backgroundColor: active ? st.softVar : "var(--folio-surface)",
                      borderColor: active ? st.ring : "var(--folio-line)",
                      color: active ? st.textVar : "var(--folio-text-sec)",
                    }}
                  >
                    <span className="w-5 h-5 rounded-md flex items-center justify-center text-[9px] font-bold text-white" style={{ backgroundColor: st.badgeBg }}>
                      {bank?.monogram || "R$"}
                    </span>
                    <span>{a.name}</span>
                  </button>
                );
              })}
          </div>
        </div>

        {mode === "transfer" ? (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Livro de destino</label>
              <select
                value={destBookId}
                onChange={(e) => setDestBookId(e.target.value)}
                className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text"
              >
                {books.map((b) => (
                  <option key={b.id} value={b.id}>{b.name} ({b.type === "comercial" ? "Comercial" : "Individual"})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Conta de destino</label>
              <select
                value={destAccountId}
                onChange={(e) => setDestAccountId(e.target.value)}
                className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text"
              >
                {accounts.filter((a) => a.type !== "card").map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Categoria</label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text"
                >
                  <option value="">Sem categoria</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">Etiquetas (vírgula)</label>
                <input
                  type="text"
                  value={tagsStr}
                  onChange={(e) => setTagsStr(e.target.value)}
                  placeholder="casa, fixo"
                  className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-folio-text-sec cursor-pointer">
                <input type="checkbox" checked={isPix} onChange={(e) => setIsPix(e.target.checked)} className="rounded accent-folio-accent" />
                <span>Pix (despesa na conta corrente)</span>
              </label>

              {!editing && (
                <div className="flex items-center gap-1 bg-folio-subtle p-1 rounded-lg">
                  {(["single", "installments", "recurring"] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPlan(p)}
                      className={`min-h-[28px] px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                        plan === p ? "bg-folio-surface text-folio-text" : "text-folio-muted"
                      }`}
                    >
                      {p === "single" ? "Avulso" : p === "installments" ? "Parcelar" : "Repetir"}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {!editing && plan === "installments" && (
              <div className="p-3 rounded-xl bg-folio-elevated border border-folio-line flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-folio-text-sec">Número de parcelas (1 por mês)</span>
                <input
                  type="number"
                  min={2}
                  max={36}
                  value={installments}
                  onChange={(e) => setInstallments(Number(e.target.value))}
                  className="w-20 h-9 px-2.5 rounded-lg bg-folio-surface border border-folio-line-strong text-sm font-bold text-center text-folio-text"
                />
              </div>
            )}

            {!editing && plan === "recurring" && (
              <div className="p-3 rounded-xl bg-folio-accent-soft text-folio-accent-text text-xs font-medium flex items-center gap-2">
                <Repeat className="w-4 h-4 shrink-0" />
                <span>Cria automaticamente os próximos 12 meses. Você pode encerrar quando quiser.</span>
              </div>
            )}
          </>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-folio-despesa-soft text-folio-despesa text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={onClose} className="folio-btn px-4 py-2.5 bg-folio-subtle text-folio-text-sec text-sm">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="folio-btn min-w-[172px] px-5 py-2.5 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
          >
            {saving ? "Salvando..." : editing ? "Salvar alterações" : mode === "transfer" ? "Confirmar transferência" : "Salvar lançamento"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function TransactionDetailModal({
  tx,
  account,
  bank,
  category,
  onEdit,
  onClose,
}: {
  tx: Transaction;
  account?: Account;
  bank?: Bank;
  category?: Category;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { activeBookId, overview, refresh, showToast } = useApp();
  const [busy, setBusy] = useState(false);
  const [savingClass, setSavingClass] = useState(false);
  const [classError, setClassError] = useState<string | null>(null);

  const isOF = tx.source === "open_finance";
  const initialTags = useMemo(() => sanitizeUserTags(tx.tags), [tx.tags]);
  const [description, setDescription] = useState(tx.description);
  const [categoryId, setCategoryId] = useState(tx.categoryId || "");
  const [selectedTags, setSelectedTags] = useState<string[]>(initialTags);
  const [tagDraft, setTagDraft] = useState("");

  useEffect(() => {
    setDescription(tx.description);
    setCategoryId(tx.categoryId || "");
    setSelectedTags(sanitizeUserTags(tx.tags));
    setTagDraft("");
    setClassError(null);
  }, [tx.id, tx.description, tx.categoryId, tx.tags]);

  const categories = overview?.categories ?? [];
  const bookTags = overview?.tags ?? [];
  const activeCategory = categories.find((c) => c.id === categoryId) ?? category;
  const bankOriginalDesc = isOF ? tx.bankDescription || tx.description : null;

  const isClassificationDirty =
    (isOF && description.trim() !== tx.description) ||
    (categoryId || null) !== (tx.categoryId || null) ||
    selectedTags.length !== initialTags.length ||
    selectedTags.some((t, i) => t.toLowerCase() !== (initialTags[i] || "").toLowerCase());

  const suggestedTags = bookTags
    .map((t) => t.name)
    .filter((name) => !selectedTags.some((s) => s.toLowerCase() === name.toLowerCase()));

  const handleAddTag = (raw?: string) => {
    const candidate = (raw ?? tagDraft).replace(/^#+/, "").trim();
    if (!candidate) return;
    setSelectedTags((prev) => sanitizeUserTags([...prev, candidate]));
    if (!raw) setTagDraft("");
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setSelectedTags((prev) => prev.filter((t) => t.toLowerCase() !== tagToRemove.toLowerCase()));
  };

  const handleSaveClassification = async () => {
    if (isOF && !description.trim()) {
      setClassError("Informe uma descrição válida.");
      return;
    }
    setSavingClass(true);
    setClassError(null);
    try {
      const finalTags = tagDraft.trim() ? sanitizeUserTags([...selectedTags, tagDraft]) : selectedTags;
      const payload: Record<string, unknown> = {
        categoryId: categoryId || null,
        tags: finalTags,
        tagsMode: "replace",
      };
      if (isOF) {
        payload.description = description.trim();
      }
      const res = await api.updateTransaction(activeBookId, tx.id, payload);
      await refresh();
      setSelectedTags(finalTags);
      setTagDraft("");
      const prop = res.propagatedCount ?? 0;
      showToast({
        text:
          prop > 0
            ? `Classificação atualizada · etiqueta replicada em +${prop} ${prop === 1 ? "mês" : "meses"} da mesma série`
            : "Classificação atualizada",
      });
      onClose();
    } catch (err) {
      setClassError(err instanceof Error ? err.message : "Erro ao salvar classificação.");
    } finally {
      setSavingClass(false);
    }
  };

  const handleRefund = async () => {
    setBusy(true);
    try {
      await api.toggleRefund(activeBookId, tx.id);
      await refresh();
      showToast({ text: tx.refunded ? "Estorno removido" : "Gasto estornado e tirado do total da fatura" });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleSettle = async () => {
    if (!tx.installmentGroupId) return;
    setBusy(true);
    try {
      await api.settleInstallments(activeBookId, tx.installmentGroupId);
      await refresh();
      showToast({ text: "Parcelas futuras quitadas" });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleStopRec = async () => {
    if (!tx.recurrenceGroupId) return;
    setBusy(true);
    try {
      await api.stopRecurrence(activeBookId, tx.recurrenceGroupId);
      await refresh();
      showToast({ text: "Recorrência encerrada para meses futuros" });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await api.deleteTransaction(activeBookId, tx.id);
      await refresh();
      showToast({ text: "Lançamento apagado" });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const aiLockedForClassification = Boolean(tx.classificationEditedByUser || tx.refunded);
  const aiLockedForFinancial = Boolean(tx.userCorrected || tx.refunded);

  return (
    <ModalShell title="Detalhe do lançamento" subtitle={`${tx.date.split("-").reverse().join("/")} · ${account?.name || "Conta"}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="p-4 rounded-xl bg-folio-elevated border border-folio-line flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className={`text-base font-bold text-folio-text truncate ${tx.refunded ? "line-through opacity-65" : ""}`}>
              {isOF ? description || tx.description : tx.description}
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-1.5">
              {activeCategory && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-folio-text-sec">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: activeCategory.color }} />
                  {activeCategory.name}
                </span>
              )}
              {bank && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-folio-subtle text-folio-text-sec">{bank.name}</span>}
              {isOF && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-folio-subtle text-folio-muted">
                  <Lock className="w-2.5 h-2.5" />
                  Open Finance
                </span>
              )}
              {tx.installmentTotal && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-folio-subtle text-folio-muted">Parcela {tx.installmentNumber}/{tx.installmentTotal}</span>}
              {tx.recurrenceActive && <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-folio-accent-soft text-folio-accent-text">Recorrente</span>}
              {tx.refunded && <StatusBadge kind="estornado" />}
            </div>
          </div>
          <div className={`text-xl font-bold tabular-nums shrink-0 ${tx.kind === "income" ? "text-folio-receita" : tx.kind === "expense" ? "text-folio-despesa" : "text-folio-text"} ${tx.refunded ? "line-through opacity-60" : ""}`}>
            {tx.kind === "income" ? "+ " : tx.kind === "expense" ? "- " : ""}{formatBRL(tx.amountCents)}
          </div>
        </div>

        {/* Classificação inline (ADR-0012): Categoria e Etiquetas em todos os lançamentos + Descrição no Open Finance */}
        <div className="p-4 rounded-xl bg-folio-surface border border-folio-line space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-folio-text uppercase tracking-wide">
              <Tag className="w-3.5 h-3.5 text-folio-accent-text" />
              Classificação
            </span>
            {isOF && (
              <span className="text-[11px] text-folio-muted">Valor, data e conta são imutáveis</span>
            )}
          </div>

          {isOF && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-semibold text-folio-text-sec">Descrição</label>
                {bankOriginalDesc && description.trim() !== bankOriginalDesc && (
                  <button
                    type="button"
                    onClick={() => setDescription(bankOriginalDesc)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-folio-accent-text hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restaurar do banco
                  </button>
                )}
              </div>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
                placeholder="Nome legível do lançamento"
              />
              {bankOriginalDesc && description.trim() !== bankOriginalDesc && (
                <div className="text-[11px] text-folio-muted mt-1 truncate" title={bankOriginalDesc}>
                  Original do banco: <span className="font-medium text-folio-text-sec">{bankOriginalDesc}</span>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Categoria</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text"
            >
              <option value="">Sem categoria</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Etiquetas</label>
            {selectedTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {selectedTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-folio-accent-soft text-folio-accent-text"
                  >
                    #{tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      aria-label={`Remover etiqueta ${tag}`}
                      className="hover:opacity-75 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
                placeholder="Nova etiqueta (Enter para adicionar)"
                className="flex-1 h-9 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
              />
              <button
                type="button"
                onClick={() => handleAddTag()}
                disabled={!tagDraft.trim()}
                className="folio-btn h-9 px-3 bg-folio-subtle hover:bg-folio-line text-folio-text text-xs disabled:opacity-45"
              >
                <Plus className="w-3.5 h-3.5" />
                Adicionar
              </button>
            </div>
            {suggestedTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                <span className="text-[11px] text-folio-muted">Sugestões:</span>
                {suggestedTags.slice(0, 8).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => handleAddTag(tag)}
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-folio-subtle hover:bg-folio-accent-soft hover:text-folio-accent-text text-folio-text-sec transition cursor-pointer"
                  >
                    +{tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          {classError && (
            <div className="p-2.5 rounded-lg bg-folio-despesa-soft text-folio-despesa text-xs font-semibold flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{classError}</span>
            </div>
          )}

          {(isClassificationDirty || tagDraft.trim().length > 0) && (
            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={savingClass}
                onClick={handleSaveClassification}
                className="folio-btn px-4 py-2 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-xs"
              >
                <Check className="w-3.5 h-3.5" />
                {savingClass ? "Salvando..." : "Salvar classificação"}
              </button>
            </div>
          )}
        </div>

        {/* Status IA / Trava humana (ADR-0005 + ADR-0012) */}
        <div className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${(isOF ? aiLockedForClassification : aiLockedForFinancial) ? "bg-folio-subtle border-folio-line text-folio-text-sec" : "bg-folio-ia-soft border-folio-ia/30 text-folio-ia"}`}>
          {(isOF ? aiLockedForClassification : aiLockedForFinancial) ? <Lock className="w-4 h-4 shrink-0 mt-0.5" /> : <Sparkles className="w-4 h-4 shrink-0 mt-0.5" />}
          <div>
            <div className="font-bold">
              {isOF
                ? aiLockedForClassification
                  ? "Classificação protegida (editada por você)"
                  : "Classificação aberta para a IA (Open Finance)"
                : aiLockedForFinancial
                  ? "Trava IA ativa (corrigido por você)"
                  : tx.aiCreated
                    ? "Criado pelo Grok Bot"
                    : "Disponível para classificação da IA"}
            </div>
            <div className="opacity-85 mt-0.5">
              {isOF
                ? aiLockedForClassification
                  ? "Dados bancários seguem sincronizando; alterar classificação via Grok Bot pede confirmação explícita no chat."
                  : "O Grok Bot pode ajustar descrição, Categoria e Etiquetas (com Desfazer no Log da IA) sem mexer nos dados bancários."
                : aiLockedForFinancial
                  ? "Alterar, apagar ou desfazer via Grok Bot pede confirmação explícita no chat."
                  : "A IA pode classificar este lançamento (Categoria e Etiquetas) com registro no Log da IA e opção de desfazer."}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-folio-line">
          <div className="flex flex-wrap gap-2">
            {!isOF && account?.type === "card" && (
              <button type="button" disabled={busy} onClick={handleRefund} className="folio-btn px-3 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs">
                <RotateCcw className="w-3.5 h-3.5" />
                {tx.refunded ? "Desfazer estorno" : "Estornar"}
              </button>
            )}
            {!isOF && tx.installmentGroupId && (
              <button type="button" disabled={busy} onClick={handleSettle} className="folio-btn px-3 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs">
                Quitar o resto
              </button>
            )}
            {tx.recurrenceGroupId && tx.recurrenceActive && (
              <button type="button" disabled={busy} onClick={handleStopRec} className="folio-btn px-3 py-2 bg-folio-despesa-soft text-folio-despesa text-xs">
                Encerrar recorrência
              </button>
            )}
          </div>

          {!isOF && (
            <div className="flex items-center gap-2">
              <button type="button" disabled={busy} onClick={handleDelete} className="folio-btn px-3.5 py-2 bg-folio-despesa-soft text-folio-despesa text-xs">
                <Trash2 className="w-3.5 h-3.5" />
                Apagar
              </button>
              {tx.kind !== "transfer" && (
                <button type="button" onClick={onEdit} className="folio-btn px-4 py-2 bg-folio-accent text-folio-on-accent text-xs">
                  <Pencil className="w-3.5 h-3.5" />
                  Editar lançamento
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
}

export function ExportModal({ onClose }: { onClose: () => void }) {
  const { activeBookId, year, month, overview, showToast } = useApp();
  const [scope, setScope] = useState<"month" | "all">("month");

  const handleCsv = () => {
    const run = scope === "month" ? downloadCsv(activeBookId, year, month) : downloadCsv(activeBookId);
    void run.then(() => {
      showToast({ text: "Exportação CSV iniciada" });
      onClose();
    }).catch(() => {
      showToast({ text: "Não foi possível exportar o CSV", tone: "error" });
    });
  };

  const handlePdf = () => {
    onClose();
    setTimeout(() => window.print(), 150);
  };

  return (
    <ModalShell title="Exportar dados" subtitle={`Livro ${overview?.book.name || ""} · CSV ou relatório PDF`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setScope("month")}
            className={`p-3 rounded-xl border text-left cursor-pointer ${scope === "month" ? "bg-folio-accent-soft border-folio-accent text-folio-accent-text" : "bg-folio-surface border-folio-line text-folio-text-sec"}`}
          >
            <div className="text-xs font-bold">Mês selecionado</div>
            <div className="text-[11px] opacity-80">{String(month).padStart(2, "0")}/{year}</div>
          </button>
          <button
            type="button"
            onClick={() => setScope("all")}
            className={`p-3 rounded-xl border text-left cursor-pointer ${scope === "all" ? "bg-folio-accent-soft border-folio-accent text-folio-accent-text" : "bg-folio-surface border-folio-line text-folio-text-sec"}`}
          >
            <div className="text-xs font-bold">Livro inteiro</div>
            <div className="text-[11px] opacity-80">Todos os lançamentos</div>
          </button>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={handlePdf} className="folio-btn px-4 py-2.5 bg-folio-surface border border-folio-line-strong text-folio-text text-sm">
            Imprimir / Salvar PDF
          </button>
          <button type="button" onClick={handleCsv} className="folio-btn px-5 py-2.5 bg-folio-accent text-folio-on-accent text-sm">
            <Download className="w-4 h-4" />
            Baixar CSV
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function ConfirmDeleteModal({
  title,
  message,
  confirmWord,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmWord: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <ModalShell title={title} onClose={onClose}>
      <div className="space-y-4">
        <div className="p-3.5 rounded-xl bg-folio-despesa-soft text-folio-despesa text-xs font-medium leading-relaxed">
          {message}
        </div>
        <div>
          <label className="block text-xs font-semibold text-folio-text-sec mb-1.5">
            Digite <strong className="text-folio-text">{confirmWord}</strong> para confirmar:
          </label>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="w-full h-11 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-sm text-folio-text"
          />
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-folio-line">
          <button type="button" onClick={onClose} className="folio-btn px-4 py-2.5 bg-folio-subtle text-folio-text-sec text-sm">
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy || typed.trim().toLowerCase() !== confirmWord.trim().toLowerCase()}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
            className="folio-btn min-w-[188px] px-5 py-2.5 bg-folio-despesa text-white text-sm"
          >
            {busy ? "Apagando..." : "Apagar permanentemente"}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

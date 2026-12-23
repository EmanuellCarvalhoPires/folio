import {
  analyzeInternalTransfers,
  computeInvoiceCompetenceMonth,
  computeInvoiceCycleDates,
  computeInvoiceCycleKey,
  computeInvoicePaymentMonth,
  isTransactionNeutralizedInView,
  resolveIncomeCompetenceOffset,
  resolveInvoiceStatus,
  sanitizeUserTags,
  shiftYearMonth,
  type Account,
  type Bank,
  type Book,
  type BookOverview,
  type BookWithStats,
  type Category,
  type InternalTransferOverride,
  type Investment,
  type InvestmentType,
  type InvoiceCycle,
  type InvoicePayment,
  type InvoiceStatus,
  type MonthCategorySlice,
  type MonthKpiTotals,
  type MonthSummary,
  type PatrimonySummary,
  type RecurringRule,
  type Reserve,
  type ReserveMode,
  type Tag,
  type Transaction,
  type TransactionSource,
  type TransactionStatus,
  type TransferSubtype,
} from "@folio/shared";
import type { DbExecutor } from "./db.js";
import { newId } from "./auth.js";

export class LedgerError extends Error {
  readonly statusCode: number;
  readonly extra?: Record<string, unknown>;

  constructor(message: string, statusCode = 400, extra?: Record<string, unknown>) {
    super(message);
    this.name = "LedgerError";
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

export type Actor =
  | { kind: "human" }
  | { kind: "ai"; confirmedInChat?: boolean; toolName?: string };

export type { BookOverview, BookWithStats };

export function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getMonthEndIso(year: number, month: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

export function addMonthsIso(isoDate: string, offset: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + offset, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export function formatBRLShort(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function resolveEffectiveStatus(
  tx: { date: string; status: TransactionStatus; statusManual: boolean },
  todayIso = getTodayIso()
): TransactionStatus {
  if (tx.statusManual) return tx.status;
  return tx.date.slice(0, 10) <= todayIso ? "realized" : "pending";
}

export function mapBook(r: Record<string, unknown>): Book {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    name: String(r.name),
    type: r.type as Book["type"],
    color: String(r.color),
    createdAt: String(r.created_at),
  };
}

export function mapBank(r: Record<string, unknown>): Bank {
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    name: String(r.name),
    slug: r.slug as Bank["slug"],
    monogram: String(r.monogram),
    color: String(r.color),
    createdAt: String(r.created_at),
  };
}

export function mapAccountRaw(r: Record<string, unknown>): Account {
  const initialBalanceCents =
    r.initial_balance_cents != null ? Number(r.initial_balance_cents) : Number(r.balance_cents);
  const balanceCents = Number(r.balance_cents);
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    bankId: r.bank_id ? String(r.bank_id) : null,
    name: String(r.name),
    type: r.type as Account["type"],
    initialBalanceCents,
    balanceCents,
    projectedBalanceCents: balanceCents,
    last4: r.last4 ? String(r.last4) : null,
    limitCents: r.limit_cents != null ? Number(r.limit_cents) : null,
    closingDay: r.closing_day != null ? Number(r.closing_day) : null,
    dueDay: r.due_day != null ? Number(r.due_day) : null,
    agencyInfo: r.agency_info ? String(r.agency_info) : null,
    createdAt: String(r.created_at),
  };
}

export function mapTransaction(r: Record<string, unknown>, todayIso = getTodayIso()): Transaction {
  const aiCreated = Boolean(Number(r.ai_created));
  const rawSource = r.source ? String(r.source) : aiCreated ? "ai" : "manual";
  const source: TransactionSource =
    rawSource === "ai" || rawSource === "open_finance" ? rawSource : "manual";
  const storedStatus: TransactionStatus = String(r.status || "realized") === "pending" ? "pending" : "realized";
  const statusManual = Boolean(Number(r.status_manual || 0));
  const date = String(r.date);
  const effectiveStatus = resolveEffectiveStatus({ date, status: storedStatus, statusManual }, todayIso);

  const rawOverride = r.internal_transfer_override ? String(r.internal_transfer_override) : null;
  const internalTransferOverride: InternalTransferOverride | null =
    rawOverride === "internal" || rawOverride === "same_bank" || rawOverride === "normal" ? rawOverride : null;

  return {
    id: String(r.id),
    bookId: String(r.book_id),
    accountId: String(r.account_id),
    destinationAccountId: r.destination_account_id ? String(r.destination_account_id) : null,
    linkedBookId: r.linked_book_id ? String(r.linked_book_id) : null,
    linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : null,
    reserveId: r.reserve_id ? String(r.reserve_id) : null,
    investmentId: r.investment_id ? String(r.investment_id) : null,
    refundOfTransactionId: r.refund_of_tx_id ? String(r.refund_of_tx_id) : null,
    invoiceCycleKey: r.invoice_cycle_key ? String(r.invoice_cycle_key) : null,
    kind: r.kind as Transaction["kind"],
    transferSubtype: (r.transfer_subtype as TransferSubtype) ?? null,
    status: effectiveStatus,
    statusManual,
    description: String(r.description),
    bankDescription: r.bank_description ? String(r.bank_description) : null,
    amountCents: Number(r.amount_cents),
    date,
    categoryId: r.category_id ? String(r.category_id) : null,
    tags: sanitizeUserTags(JSON.parse(String(r.tags_json || "[]")) as string[]),
    isPix: Boolean(Number(r.is_pix)),
    refunded: Boolean(Number(r.refunded)),
    installmentGroupId: r.installment_group_id ? String(r.installment_group_id) : null,
    installmentNumber: r.installment_number != null ? Number(r.installment_number) : null,
    installmentTotal: r.installment_total != null ? Number(r.installment_total) : null,
    recurrenceGroupId: r.recurrence_group_id ? String(r.recurrence_group_id) : null,
    recurrenceActive: Boolean(Number(r.recurrence_active)),
    aiCreated,
    aiModifiedAt: r.ai_modified_at ? String(r.ai_modified_at) : null,
    userCorrected: Boolean(Number(r.user_corrected)),
    classificationEditedByUser: Boolean(Number(r.classification_edited_by_user || 0)),
    source,
    externalId: r.external_id ? String(r.external_id) : null,
    internalTransferScope: "none",
    internalTransferOverride,
    competenceOffsetMonths:
      r.competence_offset_months != null ? Number(r.competence_offset_months) : null,
    createdAt: String(r.created_at),
  };
}

export function mapRecurringRule(r: Record<string, unknown>): RecurringRule {
  const rawSource = String(r.source || "manual");
  const source: TransactionSource =
    rawSource === "ai" || rawSource === "open_finance" ? rawSource : "manual";
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    accountId: String(r.account_id),
    kind: r.kind === "income" ? "income" : "expense",
    description: String(r.description),
    amountCents: Number(r.amount_cents),
    dayOfMonth: Number(r.day_of_month),
    startDate: String(r.start_date),
    endDate: r.end_date ? String(r.end_date) : null,
    categoryId: r.category_id ? String(r.category_id) : null,
    tags: JSON.parse(String(r.tags_json || "[]")),
    isPix: Boolean(Number(r.is_pix || 0)),
    competenceOffsetMonths: Number(r.competence_offset_months || 0),
    active: Boolean(Number(r.active ?? 1)),
    source,
    createdAt: String(r.created_at),
  };
}

export function mapReserve(r: Record<string, unknown>): Reserve {
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    checkingAccountId: String(r.checking_account_id),
    name: String(r.name),
    balanceCents: Number(r.balance_cents),
    yieldGainCents: Number(r.yield_gain_cents || 0),
    goalCents: Number(r.goal_cents),
    goalDate: r.goal_date ? String(r.goal_date) : null,
    cdiAnnualPct: Number(r.cdi_annual_pct),
    mode: r.mode as ReserveMode,
    createdAt: String(r.created_at),
  };
}

export function mapInvestment(r: Record<string, unknown>): Investment {
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    bankId: String(r.bank_id),
    checkingAccountId: r.checking_account_id ? String(r.checking_account_id) : null,
    name: String(r.name),
    type: String(r.type) as InvestmentType,
    appliedCents: Number(r.applied_cents),
    currentCents: Number(r.current_cents),
    yieldGainCents: Number(r.yield_gain_cents || 0),
    yieldInfo: r.yield_info ? String(r.yield_info) : null,
    createdAt: String(r.created_at),
  };
}

function normalizeDescForReconcile(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function diffDaysIsoSimple(a: string, b: string): number {
  const msA = Date.parse(`${a.slice(0, 10)}T12:00:00Z`);
  const msB = Date.parse(`${b.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) return Infinity;
  return Math.abs(msA - msB) / 86_400_000;
}

/**
 * Expande regras de recorrência dinâmica (sem data fim) em ocorrências virtuais para [fromYm, toYm],
 * omitindo automaticamente meses que já foram cobertos por um lançamento real (Open Finance ou efetivado).
 */
export function expandRecurringRules(
  rules: RecurringRule[],
  accountsById: ReadonlyMap<string, Account>,
  existingTxs: Transaction[],
  fromYm: string,
  toYm: string
): Transaction[] {
  if (rules.length === 0 || fromYm > toYm) return [];
  const virtuals: Transaction[] = [];

  const months: string[] = [];
  let cursor = fromYm;
  for (let guard = 0; guard < 48 && cursor <= toYm; guard++) {
    months.push(cursor);
    cursor = shiftYearMonth(cursor, 1);
  }

  for (const rule of rules) {
    if (!rule.active) continue;
    const acc = accountsById.get(rule.accountId);
    if (!acc) continue;
    const ruleNorm = normalizeDescForReconcile(rule.description);

    for (const ym of months) {
      const [y, m] = ym.split("-").map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const day = Math.min(Math.max(1, rule.dayOfMonth), lastDay);
      const dt = `${ym}-${String(day).padStart(2, "0")}`;

      if (dt < rule.startDate) continue;
      if (rule.endDate && dt > rule.endDate) continue;

      const invoiceCycleKey =
        acc.type === "card" ? computeInvoiceCycleKey(dt, acc.closingDay ?? 10) : null;

      const alreadyCovered = existingTxs.some((tx) => {
        if (tx.accountId !== rule.accountId || tx.kind !== rule.kind) return false;
        const amountMatch = Math.abs(tx.amountCents - rule.amountCents) <= 10;
        const dayMatch = diffDaysIsoSimple(tx.date, dt) <= 1;
        if (amountMatch && dayMatch) return true;
        if (tx.source === "open_finance" && tx.date.slice(0, 7) === ym) {
          const txNorm = normalizeDescForReconcile(tx.bankDescription || tx.description);
          if (amountMatch && (txNorm.includes(ruleNorm) || ruleNorm.includes(txNorm))) return true;
          if (
            rule.kind === "income" &&
            rule.competenceOffsetMonths === -1 &&
            resolveIncomeCompetenceOffset(tx) === -1 &&
            amountMatch
          ) {
            return true;
          }
        }
        return false;
      });

      if (alreadyCovered) continue;

      virtuals.push({
        id: `vrec_${rule.id}_${ym}`,
        bookId: rule.bookId,
        accountId: rule.accountId,
        destinationAccountId: null,
        linkedBookId: null,
        linkedTransactionId: null,
        reserveId: null,
        investmentId: null,
        refundOfTransactionId: null,
        invoiceCycleKey,
        kind: rule.kind,
        transferSubtype: null,
        status: "pending",
        statusManual: false,
        description: rule.description,
        amountCents: rule.amountCents,
        date: dt,
        categoryId: rule.categoryId ?? null,
        tags: [...rule.tags, "recorrencia-dinamica"],
        isPix: rule.isPix,
        refunded: false,
        installmentGroupId: null,
        installmentNumber: null,
        installmentTotal: null,
        recurrenceGroupId: rule.id,
        recurrenceActive: true,
        aiCreated: rule.source === "ai",
        aiModifiedAt: null,
        userCorrected: false,
        source: rule.source,
        externalId: null,
        internalTransferScope: "none",
        internalTransferOverride: null,
        competenceOffsetMonths: rule.competenceOffsetMonths,
        createdAt: rule.createdAt,
      });
    }
  }

  return virtuals;
}

export function txDeltaForCashAccount(
  tx: Transaction,
  accountId: string,
  hasLinkedRefund: Set<string>
): number {
  if (tx.kind === "income") {
    return tx.accountId === accountId ? tx.amountCents : 0;
  }
  if (tx.kind === "expense") {
    if (tx.accountId !== accountId) return 0;
    if (tx.refunded && !hasLinkedRefund.has(tx.id)) return 0;
    return -tx.amountCents;
  }
  if (tx.kind === "transfer") {
    const sub = tx.transferSubtype;
    if (sub === "accounts" || sub === "invoice_payment") {
      let d = 0;
      if (tx.accountId === accountId) d -= tx.amountCents;
      if (tx.destinationAccountId === accountId) d += tx.amountCents;
      return d;
    }
    if (sub === "books_out") {
      return tx.accountId === accountId ? -tx.amountCents : 0;
    }
    if (sub === "books_in") {
      return tx.accountId === accountId ? tx.amountCents : 0;
    }
    if (sub === "books") {
      if (tx.accountId !== accountId) return 0;
      return tx.description.endsWith("(entrada)") ? tx.amountCents : -tx.amountCents;
    }
    if (sub === "aporte" || sub === "investment_apply") {
      return tx.accountId === accountId ? -tx.amountCents : 0;
    }
    if (sub === "resgate" || sub === "investment_redeem") {
      return tx.accountId === accountId ? tx.amountCents : 0;
    }
  }
  return 0;
}

export function computeKpiTotals(
  txs: Transaction[],
  categories: Category[],
  hasLinkedRefund: Set<string>
): MonthKpiTotals {
  const activeTxs = txs.filter((t) => !isTransactionNeutralizedInView(t, "all"));

  const incomeCents = activeTxs
    .filter((t) => t.kind === "income" && !t.refundOfTransactionId)
    .reduce((s, t) => s + t.amountCents, 0);

  let grossExpenseCents = 0;
  let refundCreditsCents = 0;
  const catTotals = new Map<string, number>();

  for (const t of activeTxs) {
    if (t.kind === "expense") {
      if (t.refunded && !hasLinkedRefund.has(t.id)) continue;
      grossExpenseCents += t.amountCents;
      const key = t.categoryId || "sem_cat";
      catTotals.set(key, (catTotals.get(key) || 0) + t.amountCents);
    } else if (t.kind === "income" && t.refundOfTransactionId) {
      refundCreditsCents += t.amountCents;
      const key = t.categoryId || "sem_cat";
      catTotals.set(key, (catTotals.get(key) || 0) - t.amountCents);
    }
  }

  const expenseCents = Math.max(0, grossExpenseCents - refundCreditsCents);
  const netCents = incomeCents - expenseCents;
  const savingsPct = incomeCents > 0 ? Math.round((netCents / incomeCents) * 100) : 0;

  const catById = new Map(categories.map((c) => [c.id, c]));
  const byCategory: MonthCategorySlice[] = Array.from(catTotals.entries())
    .filter(([, total]) => total > 0)
    .map(([cid, totalCents]) => {
      const cat = catById.get(cid);
      return {
        categoryId: cid,
        name: cat?.name ?? "Geral",
        color: cat?.color ?? "#526275",
        icon: cat?.icon ?? "tags",
        totalCents,
        pct: expenseCents > 0 ? Math.round((totalCents / expenseCents) * 100) : 0,
      };
    })
    .sort((a, b) => b.totalCents - a.totalCents);

  return { incomeCents, expenseCents, netCents, savingsPct, byCategory };
}

// === ASSERTIONS E RESOLUÇÕES INTERNAS (POR ID OU NOME — ATRÁS DA SEAM DO LEDGER) ===

export async function assertBookOwner(exec: DbExecutor, userId: string, bookId: string): Promise<Book> {
  const row = await exec.get<Record<string, unknown>>(
    "SELECT * FROM books WHERE id = $1 AND user_id = $2",
    [bookId, userId]
  );
  if (!row) throw new LedgerError("Livro não encontrado.", 404);
  return mapBook(row);
}

export async function assertAccountInBook(exec: DbExecutor, bookId: string, accountId: string): Promise<Account> {
  const row = await exec.get<Record<string, unknown>>(
    "SELECT * FROM accounts WHERE id = $1 AND book_id = $2",
    [accountId, bookId]
  );
  if (!row) throw new LedgerError("Conta ou cartão não encontrado neste livro.", 404);
  return mapAccountRaw(row);
}

export async function assertBankInBook(exec: DbExecutor, bookId: string, bankId: string): Promise<Bank> {
  const row = await exec.get<Record<string, unknown>>(
    "SELECT * FROM banks WHERE id = $1 AND book_id = $2",
    [bankId, bookId]
  );
  if (!row) throw new LedgerError("Banco não encontrado neste livro.", 404);
  return mapBank(row);
}

export async function assertCategoryInBook(exec: DbExecutor, bookId: string, categoryId: string): Promise<void> {
  const row = await exec.get(
    "SELECT id FROM categories WHERE id = $1 AND book_id = $2",
    [categoryId, bookId]
  );
  if (!row) throw new LedgerError("Categoria não encontrada neste livro.", 404);
}

export async function resolveAccountByRef(
  exec: DbExecutor,
  bookId: string,
  ref: { accountId?: string | null; accountName?: string | null; filterType?: Account["type"] }
): Promise<Account> {
  if (ref.accountId) {
    const acc = await assertAccountInBook(exec, bookId, ref.accountId);
    if (ref.filterType && acc.type !== ref.filterType) {
      throw new LedgerError(
        ref.filterType === "card"
          ? "A conta informada não é um Cartão."
          : ref.filterType === "checking"
            ? "Conta corrente não encontrada neste livro."
            : "Tipo de conta incompatível.",
        ref.filterType === "checking" ? 404 : 400
      );
    }
    return acc;
  }

  const needle = (ref.accountName ?? "").trim();
  if (!needle) {
    throw new LedgerError("Informe o nome da conta ou cartão.", 400);
  }
  const typeClause = ref.filterType ? " AND type = $3" : "";
  const exactParams = ref.filterType ? [bookId, needle, ref.filterType] : [bookId, needle];
  const exactRows = await exec.query<Record<string, unknown>>(
    `SELECT * FROM accounts WHERE book_id = $1 AND lower(name) = lower($2)${typeClause}`,
    exactParams
  );
  if (exactRows.length === 1) {
    return mapAccountRaw(exactRows[0]);
  }

  const partialParams = ref.filterType ? [bookId, `%${needle}%`, ref.filterType] : [bookId, `%${needle}%`];
  const partialRows = await exec.query<Record<string, unknown>>(
    `SELECT * FROM accounts WHERE book_id = $1 AND lower(name) LIKE lower($2)${typeClause} ORDER BY name ASC`,
    partialParams
  );
  if (partialRows.length === 0) {
    throw new LedgerError(`Conta ou cartão '${needle}' não encontrado neste livro.`, 404);
  }
  if (partialRows.length > 1) {
    const candidates = partialRows.map((r) => String(r.name));
    throw new LedgerError(
      `Nome de conta ambíguo ('${needle}'). Especifique exatamente um dos seguintes: ${candidates.join(", ")}.`,
      400,
      { ambiguous: true, candidates }
    );
  }
  return mapAccountRaw(partialRows[0]);
}

export async function resolveBankByRef(
  exec: DbExecutor,
  bookId: string,
  ref: { bankId?: string | null; bankName?: string | null }
): Promise<Bank | null> {
  if (ref.bankId) {
    return assertBankInBook(exec, bookId, ref.bankId);
  }
  const needle = (ref.bankName ?? "").trim();
  if (!needle) return null;

  const exact = await exec.query<Record<string, unknown>>(
    "SELECT * FROM banks WHERE book_id = $1 AND lower(name) = lower($2)",
    [bookId, needle]
  );
  if (exact.length === 1) return mapBank(exact[0]);

  const partial = await exec.query<Record<string, unknown>>(
    "SELECT * FROM banks WHERE book_id = $1 AND lower(name) LIKE lower($2) ORDER BY name ASC",
    [bookId, `%${needle}%`]
  );
  if (partial.length === 0) throw new LedgerError(`Banco '${needle}' não encontrado neste livro.`, 404);
  if (partial.length > 1) {
    const candidates = partial.map((r) => String(r.name));
    throw new LedgerError(`Nome de banco ambíguo ('${needle}'): ${candidates.join(", ")}.`, 400, {
      ambiguous: true,
      candidates,
    });
  }
  return mapBank(partial[0]);
}

export async function resolveReserveByRef(
  exec: DbExecutor,
  bookId: string,
  reserveIdOrName: string
): Promise<Reserve> {
  const byId = await exec.get<Record<string, unknown>>(
    "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
    [reserveIdOrName, bookId]
  );
  if (byId) return mapReserve(byId);

  const needle = reserveIdOrName.trim();
  if (!needle) throw new LedgerError("Informe o nome da Reserva.", 400);

  const exact = await exec.query<Record<string, unknown>>(
    "SELECT * FROM reserves WHERE book_id = $1 AND lower(name) = lower($2)",
    [bookId, needle]
  );
  if (exact.length === 1) return mapReserve(exact[0]);

  const partial = await exec.query<Record<string, unknown>>(
    "SELECT * FROM reserves WHERE book_id = $1 AND lower(name) LIKE lower($2) ORDER BY name ASC",
    [bookId, `%${needle}%`]
  );
  if (partial.length === 0) throw new LedgerError(`Reserva '${needle}' não encontrada neste livro.`, 404);
  if (partial.length > 1) {
    const candidates = partial.map((r) => String(r.name));
    throw new LedgerError(`Nome de Reserva ambíguo ('${needle}'): ${candidates.join(", ")}.`, 400, {
      ambiguous: true,
      candidates,
    });
  }
  return mapReserve(partial[0]);
}

export async function resolveCategoryByRef(
  exec: DbExecutor,
  bookId: string,
  ref: { categoryId?: string | null; categoryName?: string | null },
  opts?: { strict?: boolean }
): Promise<string | null> {
  if (ref.categoryId) {
    await assertCategoryInBook(exec, bookId, ref.categoryId);
    return ref.categoryId;
  }
  const needle = (ref.categoryName ?? "").trim();
  if (!needle) return null;
  const exact = await exec.get<{ id: string }>(
    "SELECT id FROM categories WHERE book_id = $1 AND lower(name) = lower($2) LIMIT 1",
    [bookId, needle]
  );
  if (exact) return exact.id;
  const partial = await exec.get<{ id: string }>(
    "SELECT id FROM categories WHERE book_id = $1 AND lower(name) LIKE lower($2) LIMIT 1",
    [bookId, `%${needle}%`]
  );
  if (partial) return partial.id;
  if (opts?.strict) {
    throw new LedgerError(
      `Categoria '${needle}' não encontrada neste livro. Use uma categoria existente ou crie-a antes com criar_categoria.`,
      400
    );
  }
  return null;
}

/**
 * Garante que todas as Etiquetas informadas existam na tabela `tags` do Livro (auto-criando as novas).
 */
export async function ensureTagsInBook(
  exec: DbExecutor,
  bookId: string,
  tags: readonly string[]
): Promise<string[]> {
  const cleaned = sanitizeUserTags(tags);
  if (cleaned.length === 0) return [];
  const existingRows = await exec.query<{ name: string }>(
    "SELECT name FROM tags WHERE book_id = $1",
    [bookId]
  );
  const existingByKey = new Map(existingRows.map((r) => [String(r.name).toLowerCase(), String(r.name)]));
  const resolved: string[] = [];
  for (const tag of cleaned) {
    const key = tag.toLowerCase();
    const match = existingByKey.get(key);
    if (match) {
      resolved.push(match);
    } else {
      await exec.run("INSERT INTO tags (id, book_id, name) VALUES ($1,$2,$3)", [newId("tag"), bookId, tag]);
      existingByKey.set(key, tag);
      resolved.push(tag);
    }
  }
  return resolved;
}

/**
 * Deriva matematicamente todos os saldos (CC, Carteira, Cartão), faturas e as 5 camadas patrimoniais
 * a partir de initial_balance_cents + lançamentos/transferências reais (ADR-0002 + ADR-0008).
 */
export async function computeBookState(
  exec: DbExecutor,
  bookId: string,
  opts?: { year?: number; month?: number; cycleKey?: string; todayIso?: string; expandUntilYm?: string }
) {
  const todayIso = opts?.todayIso ?? getTodayIso();
  const todayYear = Number(todayIso.slice(0, 4));
  const todayMonth = Number(todayIso.slice(5, 7));
  const year = opts?.year ?? todayYear;
  const month = opts?.month ?? todayMonth;
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;
  const cycleKey = opts?.cycleKey ?? monthPrefix;
  const monthEndIso = getMonthEndIso(year, month);
  const currentCycleKey = todayIso.slice(0, 7);

  const [
    banksR,
    accountsR,
    reservesR,
    investmentsR,
    allTxR,
    invoiceStatesR,
    ofMappingsR,
    ofBillsR,
    recurringRulesR,
    ownerRow,
  ] = await Promise.all([
    exec.query<Record<string, unknown>>("SELECT * FROM banks WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
    exec.query<Record<string, unknown>>("SELECT * FROM accounts WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
    exec.query<Record<string, unknown>>("SELECT * FROM reserves WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
    exec.query<Record<string, unknown>>("SELECT * FROM investments WHERE book_id = $1 ORDER BY created_at DESC", [bookId]),
    exec.query<Record<string, unknown>>(
      "SELECT * FROM transactions WHERE book_id = $1 ORDER BY date DESC, created_at DESC",
      [bookId]
    ),
    exec.query<{ card_id: string; cycle_key: string; status: InvoiceStatus }>(
      "SELECT card_id, cycle_key, status FROM invoice_states"
    ),
    exec.query<{ folio_account_id: string; last_balance_cents: number | null }>(
      "SELECT folio_account_id, last_balance_cents FROM open_finance_mappings WHERE book_id = $1",
      [bookId]
    ),
    exec.query<{ card_id: string; cycle_key: string; due_date: string; total_cents: number }>(
      "SELECT card_id, cycle_key, due_date, total_cents FROM open_finance_bills WHERE book_id = $1",
      [bookId]
    ),
    exec.query<Record<string, unknown>>(
      "SELECT * FROM recurring_rules WHERE book_id = $1 AND active = 1 ORDER BY created_at ASC",
      [bookId]
    ),
    exec.get<{ name: string }>(
      "SELECT u.name FROM books b INNER JOIN users u ON u.id = b.user_id WHERE b.id = $1",
      [bookId]
    ),
  ]);

  const banks = banksR.map(mapBank);
  const rawAccounts = accountsR.map(mapAccountRaw);
  const reserves = reservesR.map(mapReserve);
  const investments = investmentsR.map(mapInvestment);
  const recurringRules = recurringRulesR.map(mapRecurringRule);
  const rawTransactions = allTxR.map((r) => mapTransaction(r, todayIso));
  const accountTypeById = new Map(rawAccounts.map((a) => [a.id, a.type]));
  const rawAccountById = new Map(rawAccounts.map((a) => [a.id, a]));
  const { scopes: internalScopes, pairedCardRefundIds } = analyzeInternalTransfers(rawTransactions, accountTypeById, {
    ownerName: ownerRow?.name ?? null,
  });
  const storedTransactions = rawTransactions.map((t) => ({
    ...t,
    internalTransferScope: internalScopes.get(t.id) ?? "none",
  }));

  const fromYm = [currentCycleKey, monthPrefix, cycleKey].sort()[0];
  const maxYm = [currentCycleKey, monthPrefix, cycleKey, opts?.expandUntilYm ?? monthPrefix].sort().pop()!;
  const expandToYm = shiftYearMonth(maxYm, 1);
  const virtualRecurringTxs = expandRecurringRules(
    recurringRules,
    rawAccountById,
    storedTransactions,
    fromYm,
    expandToYm
  );
  const allTransactions = [...storedTransactions, ...virtualRecurringTxs].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)
  );

  const bankById = new Map(banks.map((b) => [b.id, b]));
  const accNameById = new Map(rawAccounts.map((a) => [a.id, a.name]));
  const hasLinkedRefund = new Set<string>();
  for (const tx of allTransactions) {
    if (tx.refundOfTransactionId) hasLinkedRefund.add(tx.refundOfTransactionId);
  }

  const stateByCardCycle = new Map<string, InvoiceStatus>();
  for (const st of invoiceStatesR) {
    stateByCardCycle.set(`${st.card_id}::${st.cycle_key}`, st.status);
  }

  const ofCardBalanceByAccId = new Map<string, number>();
  for (const m of ofMappingsR) {
    if (m.last_balance_cents != null) {
      ofCardBalanceByAccId.set(String(m.folio_account_id), Math.max(0, Number(m.last_balance_cents)));
    }
  }

  const ofBillByCardCycle = new Map<string, { dueDate: string; totalCents: number }>();
  for (const b of ofBillsR) {
    ofBillByCardCycle.set(`${b.card_id}::${b.cycle_key}`, {
      dueDate: String(b.due_date),
      totalCents: Number(b.total_cents),
    });
  }

  // 1. Deriva saldos de CC e Carteira + métricas reais de Cartão
  const cardDebtById = new Map<string, number>();
  const accounts: Account[] = rawAccounts.map((acc) => {
    if (acc.type === "card") {
      const closingDay = acc.closingDay ?? 10;
      const paidCyclesWithTransfer = new Set<string>();
      let payments = 0;
      for (const tx of allTransactions) {
        if (
          tx.kind === "transfer" &&
          tx.transferSubtype === "invoice_payment" &&
          tx.destinationAccountId === acc.id &&
          tx.status === "realized"
        ) {
          payments += tx.amountCents;
          if (tx.invoiceCycleKey) paidCyclesWithTransfer.add(tx.invoiceCycleKey);
        }
      }

      const isLegacyPaidCycle = (tx: Transaction): boolean => {
        const ck = tx.invoiceCycleKey || computeInvoiceCycleKey(tx.date, closingDay);
        return stateByCardCycle.get(`${acc.id}::${ck}`) === "paid" && !paidCyclesWithTransfer.has(ck);
      };

      let charges = 0;
      let credits = 0;
      for (const tx of allTransactions) {
        if (tx.accountId !== acc.id) continue;
        if (isLegacyPaidCycle(tx)) continue;
        if (tx.kind === "expense") {
          if (tx.refunded && !hasLinkedRefund.has(tx.id)) continue;
          if (tx.internalTransferScope === "offset" || tx.internalTransferScope === "same_bank") continue;
          if (tx.recurrenceGroupId && tx.status === "pending") continue;
          charges += tx.amountCents;
        } else if (tx.kind === "income") {
          if (pairedCardRefundIds.has(tx.id) || tx.internalTransferScope === "same_bank") continue;
          credits += tx.amountCents;
        }
      }
      const derivedDebtCents = charges - credits - payments;
      const ofReportedDebt = ofCardBalanceByAccId.get(acc.id);
      const totalDebtCents = ofReportedDebt !== undefined ? ofReportedDebt : derivedDebtCents;
      const limitCents = acc.limitCents ?? 0;
      const availableLimitCents = limitCents - totalDebtCents;
      cardDebtById.set(acc.id, totalDebtCents);
      return {
        ...acc,
        balanceCents: 0,
        projectedBalanceCents: 0,
        usedLimitCents: totalDebtCents,
        availableLimitCents,
        totalDebtCents,
      };
    }

    let realized = acc.initialBalanceCents;
    let projected = acc.initialBalanceCents;
    for (const tx of allTransactions) {
      const delta = txDeltaForCashAccount(tx, acc.id, hasLinkedRefund);
      if (delta === 0) continue;
      if (tx.status === "realized") {
        realized += delta;
        projected += delta;
      } else if (tx.date <= monthEndIso) {
        projected += delta;
      }
    }

    return {
      ...acc,
      balanceCents: realized,
      projectedBalanceCents: projected,
    };
  });

  // 2. Helper para montar InvoiceCycle de um cartão em qualquer cycleKey
  const buildCardCycle = (card: Account, targetCycleKey: string): InvoiceCycle => {
    const closingDay = card.closingDay ?? 10;
    const dueDay = card.dueDay ?? 17;
    const dates = computeInvoiceCycleDates(targetCycleKey, closingDay, dueDay);
    const bank = card.bankId ? bankById.get(card.bankId) : undefined;

    const cycleTxs = allTransactions.filter(
      (tx) =>
        tx.accountId === card.id &&
        (tx.kind === "expense" || tx.kind === "income") &&
        (tx.invoiceCycleKey || computeInvoiceCycleKey(tx.date, closingDay)) === targetCycleKey
    );

    let grossCharges = 0;
    let credits = 0;
    let legacyRefunded = 0;
    for (const tx of cycleTxs) {
      if (tx.kind === "expense") {
        const isOffsetOrNeutral = tx.internalTransferScope === "offset" || tx.internalTransferScope === "same_bank";
        if ((tx.refunded && !hasLinkedRefund.has(tx.id)) || isOffsetOrNeutral) {
          legacyRefunded += tx.amountCents;
        } else {
          grossCharges += tx.amountCents;
        }
      } else if (tx.kind === "income") {
        if (pairedCardRefundIds.has(tx.id) || tx.internalTransferScope === "same_bank") continue;
        credits += tx.amountCents;
      }
    }

    const cyclePaymentTxs = allTransactions.filter(
      (tx) =>
        tx.kind === "transfer" &&
        tx.transferSubtype === "invoice_payment" &&
        tx.destinationAccountId === card.id &&
        tx.invoiceCycleKey === targetCycleKey &&
        (tx.status === "realized" || (tx.source === "open_finance" && tx.date <= todayIso))
    );

    const payments: InvoicePayment[] = cyclePaymentTxs.map((p) => ({
      id: p.id,
      cardId: card.id,
      cycleKey: targetCycleKey,
      sourceAccountId: p.accountId,
      sourceAccountName: accNameById.get(p.accountId) ?? "Conta",
      amountCents: p.amountCents,
      date: p.date,
      description: p.description,
    }));

    const paidCents = payments.reduce((s, p) => s + p.amountCents, 0);
    const ofBill = ofBillByCardCycle.get(`${card.id}::${targetCycleKey}`);
    const effectiveDueDate = ofBill?.dueDate || dates.dueDate;
    const paymentMonth = computeInvoicePaymentMonth(effectiveDueDate, targetCycleKey, closingDay, dueDay);
    const competenceMonth = computeInvoiceCompetenceMonth(dates.periodStart, dates.periodEnd);
    const totalCardDebtCents = cardDebtById.get(card.id) ?? 0;
    const isOpenFinanceCard = ofCardBalanceByAccId.has(card.id);

    let officialGross = 0;
    let officialCredits = 0;
    let manualGross = 0;
    let manualCredits = 0;
    for (const tx of cycleTxs) {
      const isManualForecast = isOpenFinanceCard && tx.source !== "open_finance";
      if (tx.kind === "expense") {
        const isOffsetOrNeutral = tx.internalTransferScope === "offset" || tx.internalTransferScope === "same_bank";
        if ((tx.refunded && !hasLinkedRefund.has(tx.id)) || isOffsetOrNeutral) continue;
        if (isManualForecast) manualGross += tx.amountCents;
        else officialGross += tx.amountCents;
      } else if (tx.kind === "income") {
        if (pairedCardRefundIds.has(tx.id) || tx.internalTransferScope === "same_bank") continue;
        if (isManualForecast) manualCredits += tx.amountCents;
        else officialCredits += tx.amountCents;
      }
    }

    const officialTxTotalCents = Math.max(0, officialGross - officialCredits);
    const manualForecastCents = isOpenFinanceCard ? Math.max(0, manualGross - manualCredits) : 0;

    const officialTotalCents = ofBill
      ? effectiveDueDate < todayIso && ofBill.totalCents >= 0
        ? ofBill.totalCents
        : Math.max(officialTxTotalCents, ofBill.totalCents)
      : officialTxTotalCents;

    const unlistedOpenFinanceCents =
      isOpenFinanceCard && ofBill ? Math.max(0, officialTotalCents - officialTxTotalCents) : 0;
    const projectedTotalCents = officialTotalCents + manualForecastCents;
    const totalCents = officialTotalCents;

    const refundedCents = credits + legacyRefunded;
    const remainingCents = Math.max(0, totalCents - paidCents);
    const creditBalanceCents = Math.max(0, credits + paidCents - grossCharges);

    let settledByOpenFinance = false;
    if (isOpenFinanceCard && effectiveDueDate < todayIso && totalCents > 0 && paidCents < totalCents) {
      if (totalCardDebtCents <= 0) {
        settledByOpenFinance = true;
      } else {
        const hasCoveringCurrentBill = ofBillsR.some(
          (b) =>
            b.card_id === card.id &&
            String(b.due_date) >= todayIso &&
            Number(b.total_cents) >= totalCardDebtCents
        );
        const hasLaterCyclePayment = allTransactions.some(
          (tx) =>
            tx.kind === "transfer" &&
            tx.transferSubtype === "invoice_payment" &&
            tx.destinationAccountId === card.id &&
            tx.invoiceCycleKey != null &&
            tx.invoiceCycleKey > targetCycleKey &&
            (tx.status === "realized" || (tx.source === "open_finance" && tx.date <= todayIso))
        );
        if (hasCoveringCurrentBill || hasLaterCyclePayment) {
          settledByOpenFinance = true;
        }
      }
    }

    const storedStatus = stateByCardCycle.get(`${card.id}::${targetCycleKey}`);
    let status: InvoiceStatus;
    if ((totalCents > 0 && paidCents >= totalCents) || settledByOpenFinance) {
      status = "paid";
    } else if (storedStatus === "paid" && paidCents === 0) {
      status = "paid";
    } else if (totalCents === 0) {
      status = "open";
    } else {
      status = resolveInvoiceStatus(storedStatus === "paid" ? undefined : storedStatus, effectiveDueDate, todayIso);
    }

    const limitCents = card.limitCents ?? 0;

    return {
      cardId: card.id,
      cardName: card.name,
      bankId: bank?.id ?? "",
      bankName: bank?.name ?? "Banco",
      bankSlug: bank?.slug ?? "custom",
      last4: card.last4 ?? "0000",
      cycleKey: targetCycleKey,
      paymentMonth,
      competenceMonth,
      periodStart: dates.periodStart,
      periodEnd: dates.periodEnd,
      dueDate: effectiveDueDate,
      closingDay,
      dueDay,
      limitCents,
      totalCents,
      officialTotalCents,
      unlistedOpenFinanceCents,
      manualForecastCents,
      projectedTotalCents,
      refundedCents,
      paidCents,
      remainingCents: status === "paid" ? 0 : remainingCents,
      creditBalanceCents,
      totalCardDebtCents,
      availableLimitCents: limitCents - totalCardDebtCents,
      status,
      payments,
      transactions: cycleTxs,
    };
  };

  const cards = accounts.filter((a) => a.type === "card");
  const invoices = cards.map((card) => buildCardCycle(card, cycleKey));

  // 3. Faturas em aberto reais: soma TODOS os ciclos <= ciclo atual que não estão pagos
  let openInvoicesCents = 0;
  for (const card of cards) {
    const closingDay = card.closingDay ?? 10;
    const seenCycles = new Set<string>([currentCycleKey]);
    for (const tx of allTransactions) {
      if (tx.accountId === card.id && (tx.kind === "expense" || tx.kind === "income")) {
        const ck = tx.invoiceCycleKey || computeInvoiceCycleKey(tx.date, closingDay);
        if (ck <= currentCycleKey) seenCycles.add(ck);
      }
    }
    for (const ck of seenCycles) {
      const inv = buildCardCycle(card, ck);
      if (inv.status !== "paid" && inv.remainingCents > 0) {
        openInvoicesCents += inv.remainingCents;
      }
    }
  }

  // 4. Hierarquia patrimonial em 5 camadas + indicador auxiliar (ADR-0008)
  const cashAccounts = accounts.filter((a) => a.type !== "card");
  const liquidityCents = cashAccounts.reduce((s, a) => s + a.balanceCents, 0);
  const projectedLiquidityCents = cashAccounts.reduce((s, a) => s + a.projectedBalanceCents, 0);
  const reservesCents = reserves.reduce((s, r) => s + r.balanceCents, 0);
  const investmentsCents = investments.reduce((s, i) => s + i.currentCents, 0);
  const totalAssetsCents = liquidityCents + reservesCents + investmentsCents;
  const liabilitiesCents = cards.reduce((s, c) => s + Math.max(0, c.totalDebtCents ?? 0), 0);
  const netWorthCents = totalAssetsCents - liabilitiesCents;
  const freeBalanceAfterInvoicesCents = liquidityCents - openInvoicesCents;

  const patrimony: PatrimonySummary = {
    liquidityCents,
    projectedLiquidityCents,
    reservesCents,
    investmentsCents,
    totalAssetsCents,
    openInvoicesCents,
    liabilitiesCents,
    netWorthCents,
    freeBalanceAfterInvoicesCents,
  };

  return {
    banks,
    accounts,
    cards,
    reserves,
    investments,
    recurringRules,
    allTransactions,
    hasLinkedRefund,
    invoices,
    patrimony,
    monthPrefix,
    todayIso,
    buildCardCycle,
  };
}

/**
 * Valida invariante ADR-0003 (Carteira nunca negativa) e sincroniza accounts.balance_cents com o saldo derivado.
 */
export async function syncAccountBalances(exec: DbExecutor, bookId: string): Promise<Account[]> {
  const state = await computeBookState(exec, bookId);
  for (const acc of state.accounts) {
    if (acc.type === "wallet" && acc.balanceCents < 0) {
      throw new LedgerError("A Carteira (dinheiro vivo) não pode ficar com saldo negativo.", 400);
    }
    if (acc.type !== "card") {
      await exec.run("UPDATE accounts SET balance_cents = $1 WHERE id = $2", [acc.balanceCents, acc.id]);
    }
  }
  return state.accounts;
}

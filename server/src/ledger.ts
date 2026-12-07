import {
  computeInvoiceCycleDates,
  computeInvoiceCycleKey,
  resolveInvoiceStatus,
  type Account,
  type AiLogEntry,
  type Bank,
  type Book,
  type Category,
  type Investment,
  type InvestmentType,
  type InvoiceCycle,
  type InvoicePayment,
  type InvoiceStatus,
  type MonthCategorySlice,
  type MonthKpiTotals,
  type MonthSummary,
  type PatrimonySummary,
  type Reserve,
  type ReserveMode,
  type Tag,
  type Transaction,
  type TransactionSource,
  type TransactionStatus,
  type TransferSubtype,
} from "@folio/shared";
import type { DbClient, DbExecutor } from "./db.js";
import { newId, type AiEventBus } from "./auth.js";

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

export interface BookWithStats extends Book {
  totalBalanceCents: number;
  bankCount: number;
  patrimony: PatrimonySummary;
}

export interface BookOverview {
  book: Book;
  banks: Bank[];
  accounts: Account[];
  categories: Category[];
  tags: Tag[];
  reserves: Reserve[];
  investments: Investment[];
  transactions: Transaction[];
  invoices: InvoiceCycle[];
  summary: MonthSummary;
  patrimony: PatrimonySummary;
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getMonthEndIso(year: number, month: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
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
    amountCents: Number(r.amount_cents),
    date,
    categoryId: r.category_id ? String(r.category_id) : null,
    tags: JSON.parse(String(r.tags_json || "[]")),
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
    source,
    externalId: r.external_id ? String(r.external_id) : null,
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

function addMonthsIso(isoDate: string, offset: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + offset, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

function formatBRLShort(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function txDeltaForCashAccount(
  tx: Transaction,
  accountId: string,
  hasLinkedRefund: Set<string>
): number {
  if (tx.kind === "income") {
    return tx.accountId === accountId ? tx.amountCents : 0;
  }
  if (tx.kind === "expense") {
    if (tx.accountId !== accountId) return 0;
    // Estorno legado (sem lançamento de crédito vinculado) anula a despesa diretamente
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

function computeKpiTotals(
  txs: Transaction[],
  categories: Category[],
  hasLinkedRefund: Set<string>
): MonthKpiTotals {
  // Estornos vinculados (refundOfTransactionId != null) abatem Despesas na categoria original, sem inflar Receitas
  const incomeCents = txs
    .filter((t) => t.kind === "income" && !t.refundOfTransactionId)
    .reduce((s, t) => s + t.amountCents, 0);

  let grossExpenseCents = 0;
  let refundCreditsCents = 0;
  const catTotals = new Map<string, number>();

  for (const t of txs) {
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

export function createLedger(db: DbClient, eventBus: AiEventBus) {
  async function assertBookOwner(exec: DbExecutor, userId: string, bookId: string): Promise<Book> {
    const row = await exec.get<Record<string, unknown>>(
      "SELECT * FROM books WHERE id = $1 AND user_id = $2",
      [bookId, userId]
    );
    if (!row) throw new LedgerError("Livro não encontrado.", 404);
    return mapBook(row);
  }

  async function resolveBook(userId: string, bookRef: unknown): Promise<Book | null> {
    if (typeof bookRef !== "string" || !bookRef.trim()) return null;
    const ref = bookRef.trim();
    const row = await db.get<Record<string, unknown>>(
      "SELECT * FROM books WHERE user_id = $1 AND (id = $2 OR lower(name) = lower($2))",
      [userId, ref]
    );
    return row ? mapBook(row) : null;
  }

  async function assertAccountInBook(exec: DbExecutor, bookId: string, accountId: string): Promise<Account> {
    const row = await exec.get<Record<string, unknown>>(
      "SELECT * FROM accounts WHERE id = $1 AND book_id = $2",
      [accountId, bookId]
    );
    if (!row) throw new LedgerError("Conta não encontrada neste livro.", 404);
    return mapAccountRaw(row);
  }

  async function assertBankInBook(exec: DbExecutor, bookId: string, bankId: string): Promise<Bank> {
    const row = await exec.get<Record<string, unknown>>(
      "SELECT * FROM banks WHERE id = $1 AND book_id = $2",
      [bankId, bookId]
    );
    if (!row) throw new LedgerError("Banco não encontrado neste livro.", 404);
    return mapBank(row);
  }

  async function assertCategoryInBook(exec: DbExecutor, bookId: string, categoryId: string): Promise<void> {
    const row = await exec.get<{ id: string }>(
      "SELECT id FROM categories WHERE id = $1 AND book_id = $2",
      [categoryId, bookId]
    );
    if (!row) throw new LedgerError("Categoria não encontrada neste livro.", 404);
  }

  /**
   * Deriva matematicamente todos os saldos (CC, Carteira, Cartão), faturas e as 5 camadas patrimoniais
   * a partir de initial_balance_cents + lançamentos/transferências reais (ADR-0002 + ADR-0008).
   */
  async function computeBookState(
    exec: DbExecutor,
    bookId: string,
    opts?: { year?: number; month?: number; cycleKey?: string; todayIso?: string }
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

    const [banksR, accountsR, reservesR, investmentsR, allTxR, invoiceStatesR] = await Promise.all([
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
    ]);

    const banks = banksR.map(mapBank);
    const rawAccounts = accountsR.map(mapAccountRaw);
    const reserves = reservesR.map(mapReserve);
    const investments = investmentsR.map(mapInvestment);
    const allTransactions = allTxR.map((r) => mapTransaction(r, todayIso));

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

    // 1. Deriva saldos de CC e Carteira + métricas reais de Cartão
    const cardDebtById = new Map<string, number>();
    const accounts: Account[] = rawAccounts.map((acc) => {
      if (acc.type === "card") {
        const closingDay = acc.closingDay ?? 10;
        // Ciclos marcados como 'paid' no modelo legado (sem transferências invoice_payment)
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

        const isLegacyPaidCycle = (txDate: string): boolean => {
          const ck = computeInvoiceCycleKey(txDate, closingDay);
          return stateByCardCycle.get(`${acc.id}::${ck}`) === "paid" && !paidCyclesWithTransfer.has(ck);
        };

        let charges = 0;
        let credits = 0;
        for (const tx of allTransactions) {
          if (tx.accountId !== acc.id) continue;
          if (isLegacyPaidCycle(tx.date)) continue;
          if (tx.kind === "expense") {
            if (tx.refunded && !hasLinkedRefund.has(tx.id)) continue;
            // Assinaturas/recorrências futuras (pending) NÃO comprometem limite nem viram passivo antes da cobrança
            if (tx.recurrenceGroupId && tx.status === "pending") continue;
            charges += tx.amountCents;
          } else if (tx.kind === "income") {
            credits += tx.amountCents;
          }
        }
        // Dívida total real no cartão (faturas não pagas + parcelas futuras - créditos/pagamentos)
        const totalDebtCents = charges - credits - payments;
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
          computeInvoiceCycleKey(tx.date, closingDay) === targetCycleKey
      );

      let grossCharges = 0;
      let credits = 0;
      let legacyRefunded = 0;
      for (const tx of cycleTxs) {
        if (tx.kind === "expense") {
          if (tx.refunded && !hasLinkedRefund.has(tx.id)) {
            legacyRefunded += tx.amountCents;
          } else {
            grossCharges += tx.amountCents;
          }
        } else if (tx.kind === "income") {
          credits += tx.amountCents;
        }
      }

      const cyclePaymentTxs = allTransactions.filter(
        (tx) =>
          tx.kind === "transfer" &&
          tx.transferSubtype === "invoice_payment" &&
          tx.destinationAccountId === card.id &&
          tx.invoiceCycleKey === targetCycleKey &&
          tx.status === "realized"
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
      const netBeforePayments = grossCharges - credits;
      const totalCents = Math.max(0, netBeforePayments);
      const refundedCents = credits + legacyRefunded;
      const remainingCents = Math.max(0, totalCents - paidCents);
      const creditBalanceCents = Math.max(0, credits + paidCents - grossCharges);

      const storedStatus = stateByCardCycle.get(`${card.id}::${targetCycleKey}`);
      let status: InvoiceStatus;
      if (totalCents > 0 && paidCents >= totalCents) {
        status = "paid";
      } else if (storedStatus === "paid" && paidCents === 0) {
        // Compatibilidade com estados marcados manualmente antes da migração
        status = "paid";
      } else if (totalCents === 0) {
        status = "open";
      } else {
        status = resolveInvoiceStatus(storedStatus === "paid" ? undefined : storedStatus, dates.dueDate, todayIso);
      }

      const totalCardDebtCents = cardDebtById.get(card.id) ?? 0;
      const limitCents = card.limitCents ?? 0;

      return {
        cardId: card.id,
        cardName: card.name,
        bankId: bank?.id ?? "",
        bankName: bank?.name ?? "Banco",
        bankSlug: bank?.slug ?? "custom",
        last4: card.last4 ?? "0000",
        cycleKey: targetCycleKey,
        periodStart: dates.periodStart,
        periodEnd: dates.periodEnd,
        dueDate: dates.dueDate,
        closingDay,
        dueDay,
        limitCents,
        totalCents,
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

    // 3. Faturas em aberto reais: soma TODOS os ciclos <= ciclo atual que não estão pagos (inclui atrasadas!)
    let openInvoicesCents = 0;
    for (const card of cards) {
      const closingDay = card.closingDay ?? 10;
      const seenCycles = new Set<string>([currentCycleKey]);
      for (const tx of allTransactions) {
        if (tx.accountId === card.id && (tx.kind === "expense" || tx.kind === "income")) {
          const ck = computeInvoiceCycleKey(tx.date, closingDay);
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
      reserves,
      investments,
      allTransactions,
      hasLinkedRefund,
      invoices,
      patrimony,
      monthPrefix,
      todayIso,
    };
  }

  /**
   * Valida invariante ADR-0003 (Carteira nunca negativa) e sincroniza accounts.balance_cents com o saldo derivado.
   */
  async function syncAccountBalances(exec: DbExecutor, bookId: string): Promise<Account[]> {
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

  async function deleteBookTx(exec: DbExecutor, bookId: string): Promise<void> {
    const cards = await exec.query<{ id: string }>(
      "SELECT id FROM accounts WHERE book_id = $1 AND type = 'card'",
      [bookId]
    );
    for (const c of cards) {
      await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [c.id]);
    }
    for (const tbl of [
      "open_finance_mappings",
      "transactions",
      "reserves",
      "investments",
      "patrimony_adjustments",
      "accounts",
      "banks",
      "categories",
      "tags",
      "ai_logs",
    ]) {
      await exec.run(`DELETE FROM ${tbl} WHERE book_id = $1`, [bookId]);
    }
    await exec.run("DELETE FROM books WHERE id = $1", [bookId]);
  }

  async function deleteBankTx(exec: DbExecutor, bookId: string, bankId: string): Promise<void> {
    await assertBankInBook(exec, bookId, bankId);
    const bankAccounts = await exec.query<{ id: string; type: string }>(
      "SELECT id, type FROM accounts WHERE book_id = $1 AND bank_id = $2",
      [bookId, bankId]
    );
    for (const acc of bankAccounts) {
      if (acc.type === "checking") {
        const activeReserves = await exec.get<{ c: number }>(
          "SELECT COUNT(*) as c FROM reserves WHERE book_id = $1 AND checking_account_id = $2",
          [bookId, acc.id]
        );
        if (Number(activeReserves?.c ?? 0) > 0) {
          throw new LedgerError(
            "Este Banco possui Reservas ativas vinculadas à Conta corrente. Apague ou resgate as Reservas antes de excluir o banco.",
            409
          );
        }
      }
    }
    for (const acc of bankAccounts) {
      await exec.run("DELETE FROM open_finance_mappings WHERE book_id = $1 AND folio_account_id = $2", [bookId, acc.id]);
      if (acc.type === "card") {
        await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [acc.id]);
        await exec.run("DELETE FROM transactions WHERE book_id = $1 AND destination_account_id = $2", [bookId, acc.id]);
      }
      await exec.run("DELETE FROM transactions WHERE book_id = $1 AND account_id = $2", [bookId, acc.id]);
    }
    await exec.run("DELETE FROM investments WHERE book_id = $1 AND bank_id = $2", [bookId, bankId]);
    await exec.run("DELETE FROM accounts WHERE book_id = $1 AND bank_id = $2", [bookId, bankId]);
    await exec.run("DELETE FROM banks WHERE book_id = $1 AND id = $2", [bookId, bankId]);
    await syncAccountBalances(exec, bookId);
  }

  async function deleteAccountTx(exec: DbExecutor, bookId: string, accountId: string): Promise<Account> {
    const acc = await assertAccountInBook(exec, bookId, accountId);
    if (acc.type === "checking") {
      const activeReserves = await exec.get<{ c: number }>(
        "SELECT COUNT(*) as c FROM reserves WHERE book_id = $1 AND checking_account_id = $2",
        [bookId, accountId]
      );
      if (Number(activeReserves?.c ?? 0) > 0) {
        throw new LedgerError(
          "Esta Conta corrente possui Reservas ativas. Apague as Reservas antes de excluir a conta.",
          409
        );
      }
    }
    await exec.run("DELETE FROM open_finance_mappings WHERE book_id = $1 AND folio_account_id = $2", [bookId, accountId]);
    if (acc.type === "card") {
      await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [accountId]);
      await exec.run("DELETE FROM transactions WHERE book_id = $1 AND destination_account_id = $2", [bookId, accountId]);
    }
    await exec.run("DELETE FROM transactions WHERE book_id = $1 AND account_id = $2", [bookId, accountId]);
    await exec.run("DELETE FROM accounts WHERE book_id = $1 AND id = $2", [bookId, accountId]);
    await syncAccountBalances(exec, bookId);
    return acc;
  }

  async function deleteReserveTx(
    exec: DbExecutor,
    bookId: string,
    reserveId: string
  ): Promise<{ reserve: Reserve; returnedCents: number }> {
    const resRow = await exec.get<Record<string, unknown>>(
      "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
      [reserveId, bookId]
    );
    if (!resRow) throw new LedgerError("Reserva não encontrada.", 404);
    const res = mapReserve(resRow);
    if (res.balanceCents > 0) {
      await assertAccountInBook(exec, bookId, res.checkingAccountId);
      const now = new Date().toISOString();
      const dt = now.slice(0, 10);
      await exec.run(
        `INSERT INTO transactions (id, book_id, account_id, reserve_id, kind, transfer_subtype, status, status_manual, description, amount_cents, date, source, created_at)
         VALUES ($1,$2,$3,$4,'transfer','resgate','realized',1,$5,$6,$7,'manual',$8)`,
        [
          newId("tx"),
          bookId,
          res.checkingAccountId,
          reserveId,
          `Resgate de encerramento · ${res.name}`,
          res.balanceCents,
          dt,
          now,
        ]
      );
    }
    await exec.run("DELETE FROM reserves WHERE id = $1 AND book_id = $2", [reserveId, bookId]);
    await syncAccountBalances(exec, bookId);
    return { reserve: res, returnedCents: res.balanceCents };
  }

  return {
    resolveBook,

    async listBooks(userId: string): Promise<BookWithStats[]> {
      const rows = await db.query<Record<string, unknown>>(
        "SELECT * FROM books WHERE user_id = $1 ORDER BY created_at ASC",
        [userId]
      );
      const books = rows.map(mapBook);
      return Promise.all(
        books.map(async (b) => {
          const state = await computeBookState(db, b.id);
          return {
            ...b,
            totalBalanceCents: state.patrimony.liquidityCents,
            bankCount: state.banks.length,
            patrimony: state.patrimony,
          };
        })
      );
    },

    async createBook(userId: string, input: { name: string; type: Book["type"]; color: string }): Promise<Book> {
      const id = newId("book");
      const now = new Date().toISOString();
      await db.withTransaction(async (tx) => {
        await tx.run(
          "INSERT INTO books (id, user_id, name, type, color, created_at) VALUES ($1,$2,$3,$4,$5,$6)",
          [id, userId, input.name, input.type, input.color, now]
        );
        await tx.run(
          "INSERT INTO accounts (id, book_id, bank_id, name, type, initial_balance_cents, balance_cents, agency_info, created_at) VALUES ($1,$2,$3,$4,$5,0,0,$6,$7)",
          [newId("acc"), id, null, "Carteira (Dinheiro vivo)", "wallet", "Sem banco · Saldo não fica negativo", now]
        );
        await tx.run(
          "INSERT INTO categories (id, book_id, name, color, icon) VALUES ($1,$2,$3,$4,$5)",
          [newId("cat"), id, "Geral", "#0D6E6B", "tags"]
        );
      });
      return { id, userId, name: input.name, type: input.type, color: input.color, createdAt: now };
    },

    async deleteBook(userId: string, bookId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await deleteBookTx(tx, bookId);
      });
    },

    async getPatrimonySummary(
      userId: string,
      bookId: string,
      year?: number,
      month?: number
    ): Promise<{ book: Book; patrimony: PatrimonySummary; accounts: Account[]; reserves: Reserve[]; investments: Investment[] }> {
      const book = await assertBookOwner(db, userId, bookId);
      const state = await computeBookState(db, bookId, { year, month });
      return {
        book,
        patrimony: state.patrimony,
        accounts: state.accounts,
        reserves: state.reserves,
        investments: state.investments,
      };
    },

    async getOverview(userId: string, bookId: string, year: number, month: number): Promise<BookOverview> {
      const book = await assertBookOwner(db, userId, bookId);
      const [state, categoriesR, tagsR] = await Promise.all([
        computeBookState(db, bookId, { year, month }),
        db.query<Record<string, unknown>>("SELECT * FROM categories WHERE book_id = $1 ORDER BY name ASC", [bookId]),
        db.query<Record<string, unknown>>("SELECT * FROM tags WHERE book_id = $1 ORDER BY name ASC", [bookId]),
      ]);

      const categories: Category[] = categoriesR.map((c) => ({
        id: String(c.id),
        bookId: String(c.book_id),
        name: String(c.name),
        color: String(c.color),
        icon: String(c.icon),
      }));
      const tags: Tag[] = tagsR.map((t) => ({
        id: String(t.id),
        bookId: String(t.book_id),
        name: String(t.name),
      }));

      const monthTransactions = state.allTransactions.filter((t) => t.date.startsWith(state.monthPrefix));
      const realizedMonthTxs = monthTransactions.filter((t) => t.status === "realized");

      // Padrão (Q10): KPIs principais mostram apenas Efetivados; projected inclui Previstos
      const realizedTotals = computeKpiTotals(realizedMonthTxs, categories, state.hasLinkedRefund);
      const projectedTotals = computeKpiTotals(monthTransactions, categories, state.hasLinkedRefund);

      const summary: MonthSummary = {
        year,
        month,
        ...realizedTotals,
        projected: projectedTotals,
      };

      return {
        book,
        banks: state.banks,
        accounts: state.accounts,
        categories,
        tags,
        reserves: state.reserves,
        investments: state.investments,
        transactions: monthTransactions,
        invoices: state.invoices,
        summary,
        patrimony: state.patrimony,
      };
    },

    async listTransactionsRange(userId: string, bookId: string, from?: string, to?: string): Promise<Transaction[]> {
      await assertBookOwner(db, userId, bookId);
      const todayIso = getTodayIso();
      const rows =
        from && to
          ? await db.query<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE book_id = $1 AND date >= $2 AND date <= $3 ORDER BY date DESC, created_at DESC",
              [bookId, from, to]
            )
          : await db.query<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE book_id = $1 ORDER BY date DESC, created_at DESC",
              [bookId]
            );
      return rows.map((r) => mapTransaction(r, todayIso));
    },

    async createInvestment(
      userId: string,
      bookId: string,
      input: {
        bankId: string;
        name: string;
        type: InvestmentType;
        appliedCents: number;
        currentCents: number;
        yieldInfo?: string | null;
        fundingMode?: "initial_balance" | "apply_from_checking";
        checkingAccountId?: string | null;
        date?: string;
      }
    ): Promise<Investment> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await assertBankInBook(tx, bookId, input.bankId);
        const fundingMode = input.fundingMode ?? "initial_balance";
        let linkedCheckingId = input.checkingAccountId ?? null;

        if (fundingMode === "apply_from_checking") {
          if (!linkedCheckingId) {
            const firstCc = await tx.get<{ id: string }>(
              "SELECT id FROM accounts WHERE book_id = $1 AND bank_id = $2 AND type = 'checking' ORDER BY created_at ASC LIMIT 1",
              [bookId, input.bankId]
            );
            if (!firstCc) {
              throw new LedgerError("Nenhuma Conta corrente encontrada para debitar esta aplicação.", 400);
            }
            linkedCheckingId = firstCc.id;
          } else {
            await assertAccountInBook(tx, bookId, linkedCheckingId);
          }
        }

        const id = newId("inv");
        const now = new Date().toISOString();
        const dt = input.date || now.slice(0, 10);
        const yieldGainCents = Math.max(0, input.currentCents - input.appliedCents);

        await tx.run(
          `INSERT INTO investments (id, book_id, bank_id, checking_account_id, name, type, applied_cents, current_cents, yield_gain_cents, yield_info, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            id,
            bookId,
            input.bankId,
            linkedCheckingId,
            input.name,
            input.type,
            input.appliedCents,
            input.currentCents,
            yieldGainCents,
            input.yieldInfo ?? null,
            now,
          ]
        );

        if (fundingMode === "apply_from_checking" && linkedCheckingId && input.appliedCents > 0) {
          const status: TransactionStatus = dt <= getTodayIso() ? "realized" : "pending";
          await tx.run(
            `INSERT INTO transactions (id, book_id, account_id, investment_id, kind, transfer_subtype, status, status_manual, description, amount_cents, date, source, created_at)
             VALUES ($1,$2,$3,$4,'transfer','investment_apply',$5,0,$6,$7,$8,'manual',$9)`,
            [newId("tx"), bookId, linkedCheckingId, id, status, `Aplicação · ${input.name}`, input.appliedCents, dt, now]
          );
          await syncAccountBalances(tx, bookId);
        }

        const row = await tx.get<Record<string, unknown>>("SELECT * FROM investments WHERE id = $1", [id]);
        return mapInvestment(row!);
      });
    },

    async redeemInvestment(
      userId: string,
      bookId: string,
      investmentId: string,
      input: { amountCents: number; checkingAccountId?: string; date?: string }
    ): Promise<{ investment: Investment; transactionId: string }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM investments WHERE id = $1 AND book_id = $2",
          [investmentId, bookId]
        );
        if (!row) throw new LedgerError("Investimento não encontrado.", 404);
        const inv = mapInvestment(row);

        if (input.amountCents <= 0 || input.amountCents > inv.currentCents) {
          throw new LedgerError("Valor de resgate inválido ou acima do saldo atual do investimento.", 400);
        }

        let targetAccId = input.checkingAccountId || inv.checkingAccountId;
        if (!targetAccId) {
          const cc = await tx.get<{ id: string }>(
            "SELECT id FROM accounts WHERE book_id = $1 AND bank_id = $2 AND type = 'checking' ORDER BY created_at ASC LIMIT 1",
            [bookId, inv.bankId]
          );
          if (!cc) throw new LedgerError("Informe a Conta corrente de destino para o resgate.", 400);
          targetAccId = cc.id;
        } else {
          await assertAccountInBook(tx, bookId, targetAccId);
        }

        const nextCurrent = inv.currentCents - input.amountCents;
        const ratio = inv.currentCents > 0 ? nextCurrent / inv.currentCents : 0;
        const nextApplied = Math.round(inv.appliedCents * ratio);
        await tx.run(
          "UPDATE investments SET current_cents = $1, applied_cents = $2 WHERE id = $3",
          [nextCurrent, nextApplied, investmentId]
        );

        const now = new Date().toISOString();
        const dt = input.date || now.slice(0, 10);
        const status: TransactionStatus = dt <= getTodayIso() ? "realized" : "pending";
        const txId = newId("tx");
        await tx.run(
          `INSERT INTO transactions (id, book_id, account_id, investment_id, kind, transfer_subtype, status, status_manual, description, amount_cents, date, source, created_at)
           VALUES ($1,$2,$3,$4,'transfer','investment_redeem',$5,0,$6,$7,$8,'manual',$9)`,
          [txId, bookId, targetAccId, investmentId, status, `Resgate · ${inv.name}`, input.amountCents, dt, now]
        );
        await syncAccountBalances(tx, bookId);

        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM investments WHERE id = $1", [investmentId]);
        return { investment: mapInvestment(updated!), transactionId: txId };
      });
    },

    async reconcileInvestment(
      userId: string,
      bookId: string,
      investmentId: string,
      input: { newCurrentCents: number; note?: string; date?: string }
    ): Promise<{ investment: Investment; deltaCents: number }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM investments WHERE id = $1 AND book_id = $2",
          [investmentId, bookId]
        );
        if (!row) throw new LedgerError("Investimento não encontrado.", 404);
        const inv = mapInvestment(row);
        const deltaCents = input.newCurrentCents - inv.currentCents;
        const nextYieldGain = inv.yieldGainCents + deltaCents;
        const now = new Date().toISOString();
        const dt = input.date || now.slice(0, 10);

        await tx.run("UPDATE investments SET current_cents = $1, yield_gain_cents = $2 WHERE id = $3", [
          input.newCurrentCents,
          nextYieldGain,
          investmentId,
        ]);
        await tx.run(
          `INSERT INTO patrimony_adjustments (id, book_id, entity_type, entity_id, previous_cents, new_cents, delta_cents, note, date, created_at)
           VALUES ($1,$2,'investment',$3,$4,$5,$6,$7,$8,$9)`,
          [newId("padj"), bookId, investmentId, inv.currentCents, input.newCurrentCents, deltaCents, input.note ?? "Atualização de rendimento/valorização", dt, now]
        );
        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM investments WHERE id = $1", [investmentId]);
        return { investment: mapInvestment(updated!), deltaCents };
      });
    },

    async deleteInvestment(userId: string, bookId: string, investmentId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await tx.run("DELETE FROM patrimony_adjustments WHERE book_id = $1 AND entity_type = 'investment' AND entity_id = $2", [
          bookId,
          investmentId,
        ]);
        await tx.run("DELETE FROM investments WHERE id = $1 AND book_id = $2", [investmentId, bookId]);
      });
    },

    async createBank(
      userId: string,
      bookId: string,
      input: { name: string; slug: Bank["slug"]; monogram: string; color: string }
    ): Promise<Bank> {
      await assertBookOwner(db, userId, bookId);
      const id = newId("bnk");
      const now = new Date().toISOString();
      const monogram = input.monogram.toUpperCase();
      await db.run(
        "INSERT INTO banks (id, book_id, name, slug, monogram, color, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [id, bookId, input.name, input.slug, monogram, input.color, now]
      );
      return { id, bookId, name: input.name, slug: input.slug, monogram, color: input.color, createdAt: now };
    },

    async deleteBank(userId: string, bookId: string, bankId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await deleteBankTx(tx, bookId, bankId);
      });
    },

    async createAccount(
      userId: string,
      bookId: string,
      input: {
        name: string;
        type: Account["type"];
        bankId?: string | null;
        balanceCents: number;
        last4?: string | null;
        limitCents?: number | null;
        closingDay?: number | null;
        dueDay?: number | null;
        agencyInfo?: string | null;
      }
    ): Promise<Account> {
      await assertBookOwner(db, userId, bookId);
      if (input.type === "wallet" && input.balanceCents < 0) {
        throw new LedgerError("Carteira não pode iniciar com saldo negativo.", 400);
      }
      if (input.type !== "wallet" && input.bankId) {
        await assertBankInBook(db, bookId, input.bankId);
      }
      const id = newId("acc");
      const now = new Date().toISOString();
      const bankId = input.type === "wallet" ? null : input.bankId ?? null;
      const initialBalanceCents = input.type === "card" ? 0 : input.balanceCents;
      await db.run(
        `INSERT INTO accounts (id, book_id, bank_id, name, type, initial_balance_cents, balance_cents, last4, limit_cents, closing_day, due_day, agency_info, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          id,
          bookId,
          bankId,
          input.name,
          input.type,
          initialBalanceCents,
          initialBalanceCents,
          input.last4 ?? null,
          input.limitCents ?? null,
          input.closingDay ?? null,
          input.dueDay ?? null,
          input.agencyInfo ?? null,
          now,
        ]
      );
      return {
        id,
        bookId,
        bankId,
        name: input.name,
        type: input.type,
        initialBalanceCents,
        balanceCents: initialBalanceCents,
        projectedBalanceCents: initialBalanceCents,
        last4: input.last4 ?? null,
        limitCents: input.limitCents ?? null,
        closingDay: input.closingDay ?? null,
        dueDay: input.dueDay ?? null,
        agencyInfo: input.agencyInfo ?? null,
        createdAt: now,
      };
    },

    async updateAccount(
      userId: string,
      bookId: string,
      accountId: string,
      patch: {
        name?: string;
        balanceCents?: number;
        limitCents?: number;
        closingDay?: number;
        dueDay?: number;
        last4?: string;
      }
    ): Promise<Account> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const stateBefore = await computeBookState(tx, bookId);
        const existing = stateBefore.accounts.find((a) => a.id === accountId);
        if (!existing) throw new LedgerError("Conta não encontrada neste livro.", 404);

        if (existing.type === "wallet" && patch.balanceCents !== undefined && patch.balanceCents < 0) {
          throw new LedgerError("A Carteira não pode ficar negativa.", 400);
        }

        // Ajusta initial_balance_cents pelo delta para preservar todo o histórico derivado
        let nextInitial = existing.initialBalanceCents;
        if (existing.type !== "card" && patch.balanceCents !== undefined) {
          const diff = patch.balanceCents - existing.balanceCents;
          nextInitial = existing.initialBalanceCents + diff;
        }

        await tx.run(
          `UPDATE accounts SET name = $1, initial_balance_cents = $2, limit_cents = $3, closing_day = $4, due_day = $5, last4 = $6 WHERE id = $7`,
          [
            patch.name ?? existing.name,
            nextInitial,
            patch.limitCents ?? existing.limitCents ?? null,
            patch.closingDay ?? existing.closingDay ?? null,
            patch.dueDay ?? existing.dueDay ?? null,
            patch.last4 ?? existing.last4 ?? null,
            accountId,
          ]
        );
        const updatedAccounts = await syncAccountBalances(tx, bookId);
        return updatedAccounts.find((a) => a.id === accountId)!;
      });
    },

    async deleteAccount(userId: string, bookId: string, accountId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await deleteAccountTx(tx, bookId, accountId);
      });
    },

    async resolveAccountByName(bookId: string, accountName: string, filterType?: Account["type"]): Promise<Account> {
      const needle = accountName.trim();
      if (!needle) {
        throw new LedgerError("Informe o nome da conta ou cartão.", 400);
      }
      const typeClause = filterType ? " AND type = $3" : "";
      const exactParams = filterType ? [bookId, needle, filterType] : [bookId, needle];
      const exactRows = await db.query<Record<string, unknown>>(
        `SELECT * FROM accounts WHERE book_id = $1 AND lower(name) = lower($2)${typeClause}`,
        exactParams
      );
      if (exactRows.length === 1) {
        return mapAccountRaw(exactRows[0]);
      }

      const partialParams = filterType ? [bookId, `%${needle}%`, filterType] : [bookId, `%${needle}%`];
      const partialRows = await db.query<Record<string, unknown>>(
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
    },

    async resolveBankByName(bookId: string, bankName: string): Promise<Bank> {
      const needle = bankName.trim();
      if (!needle) throw new LedgerError("Informe o nome do banco.", 400);
      const exact = await db.query<Record<string, unknown>>(
        "SELECT * FROM banks WHERE book_id = $1 AND lower(name) = lower($2)",
        [bookId, needle]
      );
      if (exact.length === 1) return mapBank(exact[0]);
      const partial = await db.query<Record<string, unknown>>(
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
    },

    async resolveReserveByName(bookId: string, reserveName: string): Promise<Reserve> {
      const needle = reserveName.trim();
      if (!needle) throw new LedgerError("Informe o nome da Reserva.", 400);
      const exact = await db.query<Record<string, unknown>>(
        "SELECT * FROM reserves WHERE book_id = $1 AND lower(name) = lower($2)",
        [bookId, needle]
      );
      if (exact.length === 1) return mapReserve(exact[0]);
      const partial = await db.query<Record<string, unknown>>(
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
    },

    async resolveCategoryByName(bookId: string, categoryName?: string): Promise<string | null> {
      if (!categoryName || !categoryName.trim()) return null;
      const row = await db.get<{ id: string }>(
        "SELECT id FROM categories WHERE book_id = $1 AND lower(name) LIKE lower($2) LIMIT 1",
        [bookId, `%${categoryName.trim()}%`]
      );
      return row?.id ?? null;
    },

    async createTransaction(
      userId: string,
      bookId: string,
      input: {
        accountId: string;
        kind: "income" | "expense";
        description: string;
        amountCents: number;
        date: string;
        categoryId?: string | null;
        tags?: string[];
        isPix?: boolean;
        installments?: number;
        recurring?: boolean;
        status?: TransactionStatus;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; createdCount: number; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const installments = isAi ? 1 : input.installments ?? 1;
      const recurring = isAi ? false : Boolean(input.recurring);
      const tags = input.tags ?? [];
      const isPix = Boolean(input.isPix);
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const acc = await assertAccountInBook(tx, bookId, input.accountId);
        if (input.categoryId) {
          await assertCategoryInBook(tx, bookId, input.categoryId);
        }

        const created: Transaction[] = [];
        const source: TransactionSource = isAi ? "ai" : "manual";

        const resolveInsertStatus = (dt: string): { status: TransactionStatus; manual: number } => {
          if (input.status) {
            return { status: input.status, manual: 1 };
          }
          return { status: dt <= todayIso ? "realized" : "pending", manual: 0 };
        };

        if (installments > 1) {
          const groupId = newId("inst");
          const perPart = Math.round(input.amountCents / installments);
          for (let i = 1; i <= installments; i++) {
            const id = newId("tx");
            const dt = addMonthsIso(input.date, i - 1);
            const st = resolveInsertStatus(dt);
            await tx.run(
              `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, amount_cents, date, category_id, tags_json, is_pix, installment_group_id, installment_number, installment_total, source, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
              [
                id,
                bookId,
                input.accountId,
                input.kind,
                st.status,
                st.manual,
                input.description,
                perPart,
                dt,
                input.categoryId ?? null,
                JSON.stringify(tags),
                isPix ? 1 : 0,
                groupId,
                i,
                installments,
                source,
                now,
              ]
            );
            const row = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
            if (row) created.push(mapTransaction(row, todayIso));
          }
        } else if (recurring) {
          const recGroup = newId("rec");
          for (let i = 0; i < 12; i++) {
            const id = newId("tx");
            const dt = addMonthsIso(input.date, i);
            const st = resolveInsertStatus(dt);
            await tx.run(
              `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, amount_cents, date, category_id, tags_json, is_pix, recurrence_group_id, recurrence_active, source, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
              [
                id,
                bookId,
                input.accountId,
                input.kind,
                st.status,
                st.manual,
                input.description,
                input.amountCents,
                dt,
                input.categoryId ?? null,
                JSON.stringify(tags),
                isPix ? 1 : 0,
                recGroup,
                1,
                source,
                now,
              ]
            );
            const row = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
            if (row) created.push(mapTransaction(row, todayIso));
          }
        } else {
          const id = newId("tx");
          const st = resolveInsertStatus(input.date);
          await tx.run(
            `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, amount_cents, date, category_id, tags_json, is_pix, ai_created, ai_modified_at, user_corrected, source, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,0,$15,$16)`,
            [
              id,
              bookId,
              input.accountId,
              input.kind,
              st.status,
              st.manual,
              input.description,
              input.amountCents,
              input.date,
              input.categoryId ?? null,
              JSON.stringify(tags),
              isPix ? 1 : 0,
              isAi ? 1 : 0,
              isAi ? now : null,
              source,
              now,
            ]
          );
          const row = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
          if (row) created.push(mapTransaction(row, todayIso));
        }

        // Deriva e valida ADR-0003 (Carteira nunca negativa)
        await syncAccountBalances(tx, bookId);

        let logId: string | undefined;
        let summary: string | undefined;
        if (isAi && created[0]) {
          logId = newId("ailog");
          summary = `Criou lançamento '${input.description}' (${input.kind === "income" ? "+" : "-"} R$ ${formatBRLShort(input.amountCents)}) em ${acc.name}`;
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'transaction',$7,$8,0,$9)`,
            [
              logId,
              userId,
              book.id,
              book.name,
              actor.toolName || "criar_lancamento",
              summary,
              created[0].id,
              JSON.stringify({ action: "delete_transaction", transactionId: created[0].id }),
              now,
            ]
          );
        }

        return { transaction: created[0], createdCount: created.length, logId, summary, bookId: book.id };
      });

      if (isAi && out.summary) {
        eventBus.emit({
          type: "ai_transaction_changed",
          userId,
          bookId: out.bookId,
          transactionId: out.transaction.id,
          monthKey: out.transaction.date.slice(0, 7),
          summary: out.summary,
          at: now,
        });
      }

      return {
        transaction: out.transaction,
        createdCount: out.createdCount,
        logId: out.logId,
        summary: out.summary,
      };
    },

    async updateTransaction(
      userId: string,
      bookId: string,
      txId: string,
      patch: {
        description?: string;
        amountCents?: number;
        date?: string;
        accountId?: string;
        categoryId?: string | null;
        tags?: string[];
        isPix?: boolean;
        status?: TransactionStatus;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const existingRow = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!existingRow) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const existing = mapTransaction(existingRow, todayIso);

        if (existing.source === "open_finance") {
          throw new LedgerError("Lançamentos importados do Open Finance são imutáveis (ADR-0007).", 403);
        }

        if (isAi) {
          const requiresConfirmation =
            existing.source === "manual" || !existing.aiCreated || existing.userCorrected || existing.refunded;
          if (requiresConfirmation && !actor.confirmedInChat) {
            throw new LedgerError(
              "Este lançamento foi criado manualmente ou já foi corrigido/estornado pela pessoa. Peça confirmação explícita ('sim') no chat do Grok antes de prosseguir (ADR-0005).",
              409,
              { requiresConfirmationInChat: true, transactionId: txId }
            );
          }
        }

        const nextAmount = patch.amountCents ?? existing.amountCents;
        const nextAcc = patch.accountId ?? existing.accountId;
        await assertAccountInBook(tx, bookId, existing.accountId);
        await assertAccountInBook(tx, bookId, nextAcc);
        if (patch.categoryId) {
          await assertCategoryInBook(tx, bookId, patch.categoryId);
        }

        const nextDesc = patch.description?.trim() ? patch.description.trim() : existing.description;
        const nextDate = patch.date ?? existing.date;
        const nextCategoryId = patch.categoryId !== undefined ? patch.categoryId : existing.categoryId ?? null;
        const nextTags = patch.tags ?? existing.tags;
        const nextIsPix = patch.isPix ?? existing.isPix;
        const nextStatus = patch.status ?? (nextDate <= todayIso ? "realized" : "pending");
        const nextStatusManual = patch.status !== undefined ? 1 : existing.statusManual ? 1 : 0;

        if (isAi) {
          await tx.run(
            `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, status=$8, status_manual=$9, ai_modified_at=$10 WHERE id=$11`,
            [
              nextDesc,
              nextAmount,
              nextDate,
              nextAcc,
              nextCategoryId,
              JSON.stringify(nextTags),
              nextIsPix ? 1 : 0,
              nextStatus,
              nextStatusManual,
              now,
              txId,
            ]
          );
        } else {
          await tx.run(
            `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, status=$8, status_manual=$9, user_corrected=1 WHERE id=$10`,
            [
              nextDesc,
              nextAmount,
              nextDate,
              nextAcc,
              nextCategoryId,
              JSON.stringify(nextTags),
              nextIsPix ? 1 : 0,
              nextStatus,
              nextStatusManual,
              txId,
            ]
          );
        }

        await syncAccountBalances(tx, bookId);
        const updatedRow = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
        const updated = mapTransaction(updatedRow!, todayIso);

        let logId: string | undefined;
        let summary: string | undefined;
        if (isAi) {
          logId = newId("ailog");
          summary = `Alterou lançamento '${nextDesc}' para R$ ${formatBRLShort(nextAmount)}`;
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'transaction',$7,$8,0,$9)`,
            [
              logId,
              userId,
              book.id,
              book.name,
              actor.toolName || "alterar_lancamento",
              summary,
              txId,
              JSON.stringify({ action: "revert_transaction", before: existing }),
              now,
            ]
          );
        }

        return { transaction: updated, logId, summary, bookId: book.id };
      });

      if (isAi && out.summary) {
        eventBus.emit({
          type: "ai_transaction_changed",
          userId,
          bookId: out.bookId,
          transactionId: txId,
          monthKey: out.transaction.date.slice(0, 7),
          summary: out.summary,
          at: now,
        });
      }

      return { transaction: out.transaction, logId: out.logId, summary: out.summary };
    },

    async setTransactionStatus(
      userId: string,
      bookId: string,
      txId: string,
      status: TransactionStatus,
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; summary?: string }> {
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!row) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const existing = mapTransaction(row, todayIso);
        if (existing.source === "open_finance") {
          throw new LedgerError("Lançamentos importados do Open Finance são imutáveis (ADR-0007).", 403);
        }

        await tx.run("UPDATE transactions SET status = $1, status_manual = 1 WHERE id = $2", [status, txId]);
        if (existing.linkedTransactionId && existing.linkedBookId) {
          await tx.run("UPDATE transactions SET status = $1, status_manual = 1 WHERE id = $2", [
            status,
            existing.linkedTransactionId,
          ]);
          await syncAccountBalances(tx, existing.linkedBookId);
        }

        await syncAccountBalances(tx, bookId);
        const updatedRow = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
        const updated = mapTransaction(updatedRow!, todayIso);

        let summary: string | undefined;
        if (actor.kind === "ai") {
          summary = `${status === "realized" ? "Efetivou" : "Marcou como previsto"} '${updated.description}'`;
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,'efetivar_lancamento',$5,'transaction',$6,$7,0,$8)`,
            [
              newId("ailog"),
              userId,
              book.id,
              book.name,
              summary,
              txId,
              JSON.stringify({ action: "revert_transaction", before: existing }),
              now,
            ]
          );
        }

        return { transaction: updated, summary, bookId: book.id };
      });

      if (actor.kind === "ai" && out.summary) {
        eventBus.emit({
          type: "ai_transaction_changed",
          userId,
          bookId: out.bookId,
          transactionId: txId,
          monthKey: out.transaction.date.slice(0, 7),
          summary: out.summary,
          at: now,
        });
      }

      return { transaction: out.transaction, summary: out.summary };
    },

    async deleteTransaction(
      userId: string,
      bookId: string,
      txId: string,
      actor: Actor = { kind: "human" }
    ): Promise<{ logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!row) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const existing = mapTransaction(row, todayIso);

        if (existing.source === "open_finance") {
          throw new LedgerError("Lançamentos importados do Open Finance são imutáveis (ADR-0007).", 403);
        }

        if (isAi) {
          const requiresConfirmation =
            existing.source === "manual" || !existing.aiCreated || existing.userCorrected || existing.refunded;
          if (requiresConfirmation && !actor.confirmedInChat) {
            throw new LedgerError(
              "Este lançamento foi criado manualmente ou já foi corrigido/estornado pela pessoa. Peça confirmação explícita ('sim') no chat do Grok antes de apagar (ADR-0005).",
              409,
              { requiresConfirmationInChat: true, transactionId: txId }
            );
          }
        }

        // Se apagar transferência ligada a Reserva (aporte/resgate), reverte saldo da Reserva
        if (existing.kind === "transfer" && existing.reserveId) {
          const resRow = await tx.get<Record<string, unknown>>(
            "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
            [existing.reserveId, bookId]
          );
          if (resRow) {
            const cur = Number(resRow.balance_cents);
            const next =
              existing.transferSubtype === "aporte"
                ? cur - existing.amountCents
                : existing.transferSubtype === "resgate"
                  ? cur + existing.amountCents
                  : cur;
            if (next < 0) {
              throw new LedgerError("Não é possível apagar este aporte pois a Reserva ficaria negativa.", 400);
            }
            await tx.run("UPDATE reserves SET balance_cents = $1 WHERE id = $2", [next, existing.reserveId]);
          }
        }

        // Se apagar transferência entre livros, apaga também a contraparte no outro livro
        if (existing.linkedTransactionId && existing.linkedBookId) {
          await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [
            existing.linkedTransactionId,
            existing.linkedBookId,
          ]);
        }

        // Se apagar um crédito de estorno, recalcula flag refunded do lançamento original
        if (existing.refundOfTransactionId) {
          await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [txId, bookId]);
          const origRow = await tx.get<Record<string, unknown>>(
            "SELECT amount_cents FROM transactions WHERE id = $1",
            [existing.refundOfTransactionId]
          );
          if (origRow) {
            const remRef = await tx.get<{ total: number }>(
              "SELECT COALESCE(SUM(amount_cents), 0) as total FROM transactions WHERE refund_of_tx_id = $1",
              [existing.refundOfTransactionId]
            );
            const stillFull = Number(remRef?.total ?? 0) >= Number(origRow.amount_cents);
            await tx.run("UPDATE transactions SET refunded = $1 WHERE id = $2", [
              stillFull ? 1 : 0,
              existing.refundOfTransactionId,
            ]);
          }
        } else {
          // Apaga eventuais créditos de estorno vinculados ao lançamento apagado
          await tx.run("DELETE FROM transactions WHERE refund_of_tx_id = $1 AND book_id = $2", [txId, bookId]);
          await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [txId, bookId]);
        }

        await syncAccountBalances(tx, bookId);
        if (existing.linkedBookId) {
          await syncAccountBalances(tx, existing.linkedBookId);
        }

        let logId: string | undefined;
        let summary: string | undefined;
        if (isAi) {
          logId = newId("ailog");
          summary = `Apagou lançamento '${existing.description}' no livro ${book.name}`;
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'transaction',$7,$8,0,$9)`,
            [
              logId,
              userId,
              book.id,
              book.name,
              actor.toolName || "apagar_lancamento",
              summary,
              txId,
              JSON.stringify({ action: "restore_transaction", transaction: existing }),
              now,
            ]
          );
        }

        return { logId, summary, bookId: book.id, monthKey: existing.date.slice(0, 7) };
      });

      if (isAi && out.summary) {
        eventBus.emit({
          type: "ai_transaction_changed",
          userId,
          bookId: out.bookId,
          transactionId: txId,
          monthKey: out.monthKey,
          summary: out.summary,
          at: now,
        });
      }

      return { logId: out.logId, summary: out.summary };
    },

    /**
     * Estorno real como lançamento de crédito vinculado (Q7 + ADR-0002 + ADR-0008).
     * Funciona em Cartão (abate fatura/limite, permite parcial, outro ciclo e saldo positivo)
     * e em Conta Corrente/Carteira (Pix/MED devolvendo saldo).
     */
    async refundTransaction(
      userId: string,
      bookId: string,
      txId: string,
      input?: { amountCents?: number; date?: string; description?: string },
      actor: Actor = { kind: "human" }
    ): Promise<{ original: Transaction; refundTransaction: Transaction; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!row) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const orig = mapTransaction(row, todayIso);

        if (orig.source === "open_finance") {
          throw new LedgerError("Lançamentos importados do Open Finance são imutáveis (ADR-0007).", 403);
        }
        if (orig.kind !== "expense") {
          throw new LedgerError("Apenas lançamentos de despesa podem receber estorno.", 400);
        }

        if (isAi) {
          const requiresConfirmation =
            orig.source === "manual" || !orig.aiCreated || orig.userCorrected || orig.refunded;
          if (requiresConfirmation && !actor.confirmedInChat) {
            throw new LedgerError(
              "Estornar lançamento manual ou já corrigido exige confirmação explícita ('sim') no chat do Grok (ADR-0005).",
              409,
              { requiresConfirmationInChat: true, transactionId: txId }
            );
          }
        }

        const alreadyRow = await tx.get<{ total: number }>(
          "SELECT COALESCE(SUM(amount_cents), 0) as total FROM transactions WHERE refund_of_tx_id = $1 AND book_id = $2",
          [txId, bookId]
        );
        const alreadyRefunded = Number(alreadyRow?.total ?? 0);
        const remaining = orig.amountCents - alreadyRefunded;
        const refundAmount = input?.amountCents ?? remaining;
        if (refundAmount <= 0) {
          throw new LedgerError("Este lançamento já foi totalmente estornado.", 400);
        }

        const refundDate = input?.date || orig.date;
        const refundDesc = input?.description?.trim() || `Estorno · ${orig.description}`;
        const refundId = newId("tx");

        await tx.run(
          `INSERT INTO transactions (
            id, book_id, account_id, refund_of_tx_id, kind, status, status_manual, description, amount_cents, date,
            category_id, tags_json, is_pix, refunded, ai_created, ai_modified_at, user_corrected, source, created_at
          ) VALUES ($1,$2,$3,$4,'income','realized',1,$5,$6,$7,$8,$9,$10,0,$11,$12,1,$13,$14)`,
          [
            refundId,
            bookId,
            orig.accountId,
            orig.id,
            refundDesc,
            refundAmount,
            refundDate,
            orig.categoryId ?? null,
            JSON.stringify(orig.tags ?? []),
            orig.isPix ? 1 : 0,
            isAi ? 1 : 0,
            isAi ? now : null,
            isAi ? "ai" : "manual",
            now,
          ]
        );

        const isFullyRefunded = alreadyRefunded + refundAmount >= orig.amountCents;
        await tx.run("UPDATE transactions SET refunded = $1, user_corrected = 1 WHERE id = $2", [
          isFullyRefunded ? 1 : 0,
          orig.id,
        ]);

        await syncAccountBalances(tx, bookId);

        const [origUpdated, refundRow] = await Promise.all([
          tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [orig.id]),
          tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [refundId]),
        ]);

        let logId: string | undefined;
        let summary: string | undefined;
        if (isAi) {
          logId = newId("ailog");
          summary = `Estornou R$ ${formatBRLShort(refundAmount)} de '${orig.description}'`;
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,'estornar_lancamento',$5,'transaction',$6,$7,0,$8)`,
            [
              logId,
              userId,
              book.id,
              book.name,
              summary,
              refundId,
              JSON.stringify({ action: "delete_transaction", transactionId: refundId }),
              now,
            ]
          );
        }

        return {
          original: mapTransaction(origUpdated!, todayIso),
          refundTransaction: mapTransaction(refundRow!, todayIso),
          logId,
          summary,
          bookId: book.id,
        };
      });

      if (isAi && out.summary) {
        eventBus.emit({
          type: "ai_transaction_changed",
          userId,
          bookId: out.bookId,
          transactionId: out.refundTransaction.id,
          monthKey: out.refundTransaction.date.slice(0, 7),
          summary: out.summary,
          at: now,
        });
      }

      return {
        original: out.original,
        refundTransaction: out.refundTransaction,
        logId: out.logId,
        summary: out.summary,
      };
    },

    /**
     * Atalho 1 clique para estorno total ou remoção de estorno no app (usa lançamento de crédito vinculado).
     */
    async toggleRefund(
      userId: string,
      bookId: string,
      txId: string,
      opts?: { amountCents?: number; date?: string }
    ): Promise<{ transaction: Transaction; refundTransaction?: Transaction }> {
      const todayIso = getTodayIso();
      const row = await db.get<Record<string, unknown>>(
        "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
        [txId, bookId]
      );
      if (!row) throw new LedgerError("Lançamento não encontrado.", 404);
      const existing = mapTransaction(row, todayIso);
      if (existing.source === "open_finance") {
        throw new LedgerError("Lançamentos importados do Open Finance são imutáveis (ADR-0007).", 403);
      }

      // Se passou valor/data específicos OU ainda não está estornado -> cria lançamento de crédito vinculado
      if (opts?.amountCents !== undefined || opts?.date !== undefined || !existing.refunded) {
        const res = await this.refundTransaction(userId, bookId, txId, opts, { kind: "human" });
        return { transaction: res.original, refundTransaction: res.refundTransaction };
      }

      // Restaurar: remove créditos de estorno vinculados e volta refunded = 0
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await tx.run("DELETE FROM transactions WHERE refund_of_tx_id = $1 AND book_id = $2", [txId, bookId]);
        await tx.run("UPDATE transactions SET refunded = 0, user_corrected = 1 WHERE id = $1", [txId]);
        await syncAccountBalances(tx, bookId);
        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
        return { transaction: mapTransaction(updated!, todayIso) };
      });
    },

    async settleInstallments(userId: string, bookId: string, groupId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const today = getTodayIso();
        await tx.run(
          "DELETE FROM transactions WHERE book_id = $1 AND installment_group_id = $2 AND date > $3",
          [bookId, groupId, today]
        );
        await syncAccountBalances(tx, bookId);
      });
    },

    async stopRecurrence(userId: string, bookId: string, groupId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const today = getTodayIso();
        await tx.run(
          "UPDATE transactions SET recurrence_active = 0 WHERE book_id = $1 AND recurrence_group_id = $2",
          [bookId, groupId]
        );
        await tx.run(
          "DELETE FROM transactions WHERE book_id = $1 AND recurrence_group_id = $2 AND date > $3",
          [bookId, groupId, today]
        );
        await syncAccountBalances(tx, bookId);
      });
    },

    async createTransfer(
      userId: string,
      bookId: string,
      input: {
        sourceAccountId: string;
        destinationAccountId: string;
        destinationBookId?: string;
        amountCents: number;
        date: string;
        description?: string;
        status?: TransactionStatus;
      }
    ): Promise<{ id: string; linkedId: string | null }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const targetBookId = input.destinationBookId || bookId;
        if (targetBookId !== bookId) {
          await assertBookOwner(tx, userId, targetBookId);
        }
        await assertAccountInBook(tx, bookId, input.sourceAccountId);
        await assertAccountInBook(tx, targetBookId, input.destinationAccountId);

        const now = new Date().toISOString();
        const todayIso = getTodayIso();
        const status: TransactionStatus = input.status ?? (input.date <= todayIso ? "realized" : "pending");
        const statusManual = input.status ? 1 : 0;
        const outId = newId("tx");
        const isCrossBook = targetBookId !== bookId;
        const inId = isCrossBook ? newId("tx") : null;
        const desc =
          input.description?.trim() ||
          (isCrossBook ? "Transferência entre livros" : "Transferência entre contas");

        await tx.run(
          `INSERT INTO transactions (id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, kind, transfer_subtype, status, status_manual, description, amount_cents, date, source, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,'transfer',$7,$8,$9,$10,$11,$12,'manual',$13)`,
          [
            outId,
            bookId,
            input.sourceAccountId,
            input.destinationAccountId,
            isCrossBook ? targetBookId : null,
            inId,
            isCrossBook ? "books_out" : "accounts",
            status,
            statusManual,
            desc,
            input.amountCents,
            input.date,
            now,
          ]
        );

        if (inId && isCrossBook) {
          await tx.run(
            `INSERT INTO transactions (id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, kind, transfer_subtype, status, status_manual, description, amount_cents, date, source, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'transfer','books_in',$7,$8,$9,$10,$11,'manual',$12)`,
            [
              inId,
              targetBookId,
              input.destinationAccountId,
              input.sourceAccountId,
              bookId,
              outId,
              status,
              statusManual,
              `${desc} (entrada)`,
              input.amountCents,
              input.date,
              now,
            ]
          );
        }

        await syncAccountBalances(tx, bookId);
        if (isCrossBook) {
          await syncAccountBalances(tx, targetBookId);
        }

        return { id: outId, linkedId: inId };
      });
    },

    async getInvoices(userId: string, bookId: string, cycleKey: string): Promise<InvoiceCycle[]> {
      await assertBookOwner(db, userId, bookId);
      const state = await computeBookState(db, bookId, { cycleKey });
      return state.invoices;
    },

    /**
     * Pagar Fatura (ADR-0002 + Q1/Q8): transferência real Conta pagadora -> Cartão.
     * Suporta pagamento total, parcial ou antecipado, de qualquer CC ou Carteira do Livro, sem duplicar despesa.
     */
    async payInvoice(
      userId: string,
      bookId: string,
      input: {
        cardId: string;
        cycleKey: string;
        sourceAccountId?: string;
        amountCents?: number;
        date?: string;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ paymentId: string; invoice: InvoiceCycle; summary: string }> {
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const card = await assertAccountInBook(tx, bookId, input.cardId);
        if (card.type !== "card") throw new LedgerError("A conta informada não é um Cartão.", 400);

        let sourceId = input.sourceAccountId;
        if (!sourceId) {
          const sameBankCc = card.bankId
            ? await tx.get<{ id: string }>(
                "SELECT id FROM accounts WHERE book_id = $1 AND bank_id = $2 AND type = 'checking' ORDER BY created_at ASC LIMIT 1",
                [bookId, card.bankId]
              )
            : undefined;
          const anyCc =
            sameBankCc ??
            (await tx.get<{ id: string }>(
              "SELECT id FROM accounts WHERE book_id = $1 AND type != 'card' ORDER BY created_at ASC LIMIT 1",
              [bookId]
            ));
          if (!anyCc) throw new LedgerError("Nenhuma Conta corrente ou Carteira disponível para pagar a fatura.", 400);
          sourceId = anyCc.id;
        }
        const sourceAcc = await assertAccountInBook(tx, bookId, sourceId);
        if (sourceAcc.type === "card") {
          throw new LedgerError("Escolha uma Conta corrente ou Carteira para pagar a fatura.", 400);
        }

        const beforeState = await computeBookState(tx, bookId, { cycleKey: input.cycleKey, todayIso });
        const beforeInv = beforeState.invoices.find((i) => i.cardId === card.id);
        const amountCents = input.amountCents ?? (beforeInv ? beforeInv.remainingCents : 0);
        if (amountCents <= 0) {
          throw new LedgerError("Informe um valor maior que zero para pagar a fatura.", 400);
        }

        const dt = input.date || todayIso;
        const status: TransactionStatus = dt <= todayIso ? "realized" : "pending";
        const paymentId = newId("tx");
        const desc = `Pagamento fatura ${card.name} (${input.cycleKey})`;

        await tx.run(
          `INSERT INTO transactions (
            id, book_id, account_id, destination_account_id, invoice_cycle_key, kind, transfer_subtype,
            status, status_manual, description, amount_cents, date, ai_created, ai_modified_at, source, created_at
          ) VALUES ($1,$2,$3,$4,$5,'transfer','invoice_payment',$6,0,$7,$8,$9,$10,$11,$12,$13)`,
          [
            paymentId,
            bookId,
            sourceAcc.id,
            card.id,
            input.cycleKey,
            status,
            desc,
            amountCents,
            dt,
            actor.kind === "ai" ? 1 : 0,
            actor.kind === "ai" ? now : null,
            actor.kind === "ai" ? "ai" : "manual",
            now,
          ]
        );

        await syncAccountBalances(tx, bookId);
        const afterState = await computeBookState(tx, bookId, { cycleKey: input.cycleKey, todayIso });
        const afterInv = afterState.invoices.find((i) => i.cardId === card.id)!;

        // Sincroniza invoice_states com o pagamento real
        const existingState = await tx.get(
          "SELECT card_id FROM invoice_states WHERE card_id = $1 AND cycle_key = $2",
          [card.id, input.cycleKey]
        );
        if (afterInv.status === "paid") {
          if (existingState) {
            await tx.run("UPDATE invoice_states SET status = 'paid', updated_at = $1 WHERE card_id = $2 AND cycle_key = $3", [
              now,
              card.id,
              input.cycleKey,
            ]);
          } else {
            await tx.run("INSERT INTO invoice_states (card_id, cycle_key, status, updated_at) VALUES ($1,$2,'paid',$3)", [
              card.id,
              input.cycleKey,
              now,
            ]);
          }
        } else if (existingState) {
          await tx.run("DELETE FROM invoice_states WHERE card_id = $1 AND cycle_key = $2", [card.id, input.cycleKey]);
        }

        const summary = `Pagou R$ ${formatBRLShort(amountCents)} da fatura ${card.name} (${input.cycleKey}) via ${sourceAcc.name}`;
        if (actor.kind === "ai") {
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,'pagar_fatura',$5,'transaction',$6,$7,0,$8)`,
            [
              newId("ailog"),
              userId,
              book.id,
              book.name,
              summary,
              paymentId,
              JSON.stringify({ action: "delete_transaction", transactionId: paymentId }),
              now,
            ]
          );
        }

        return { paymentId, invoice: afterInv, summary, bookId: book.id, monthKey: dt.slice(0, 7) };
      });

      if (actor.kind === "ai") {
        eventBus.emit({
          type: "ai_transaction_changed",
          userId,
          bookId: out.bookId,
          transactionId: out.paymentId,
          monthKey: out.monthKey,
          summary: out.summary,
          at: now,
        });
      }

      return { paymentId: out.paymentId, invoice: out.invoice, summary: out.summary };
    },

    /**
     * Reabrir / desfazer pagamentos de uma fatura (devolve o saldo à conta pagadora).
     */
    async undoInvoicePayment(userId: string, bookId: string, paymentTxId: string): Promise<{ invoice?: InvoiceCycle }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2 AND transfer_subtype = 'invoice_payment'",
          [paymentTxId, bookId]
        );
        if (!row) throw new LedgerError("Pagamento de fatura não encontrado.", 404);
        const cardId = String(row.destination_account_id);
        const cycleKey = String(row.invoice_cycle_key || "");

        await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [paymentTxId, bookId]);
        await tx.run("DELETE FROM invoice_states WHERE card_id = $1 AND cycle_key = $2", [cardId, cycleKey]);
        await syncAccountBalances(tx, bookId);

        const state = await computeBookState(tx, bookId, { cycleKey });
        return { invoice: state.invoices.find((i) => i.cardId === cardId) };
      });
    },

    async reopenInvoice(userId: string, bookId: string, cardId: string, cycleKey: string): Promise<InvoiceCycle> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const card = await assertAccountInBook(tx, bookId, cardId);
        if (card.type !== "card") throw new LedgerError("Cartão não encontrado neste livro.", 404);

        await tx.run(
          "DELETE FROM transactions WHERE book_id = $1 AND transfer_subtype = 'invoice_payment' AND destination_account_id = $2 AND invoice_cycle_key = $3",
          [bookId, cardId, cycleKey]
        );
        await tx.run("DELETE FROM invoice_states WHERE card_id = $1 AND cycle_key = $2", [cardId, cycleKey]);
        await syncAccountBalances(tx, bookId);

        const state = await computeBookState(tx, bookId, { cycleKey });
        return state.invoices.find((i) => i.cardId === cardId)!;
      });
    },

    async setInvoiceStatus(
      userId: string,
      bookId: string,
      cardId: string,
      cycleKey: string,
      status: InvoiceStatus,
      opts?: { sourceAccountId?: string; amountCents?: number; date?: string }
    ): Promise<{ invoice: InvoiceCycle; paymentId?: string }> {
      if (status === "paid") {
        // Se tem valor restante, realiza pagamento real pela CC (padrão mesmo banco)
        const state = await computeBookState(db, bookId, { cycleKey });
        const inv = state.invoices.find((i) => i.cardId === cardId);
        if (!inv) throw new LedgerError("Cartão não encontrado neste livro.", 404);
        if (inv.remainingCents > 0 || (opts?.amountCents && opts.amountCents > 0)) {
          const paid = await this.payInvoice(userId, bookId, {
            cardId,
            cycleKey,
            sourceAccountId: opts?.sourceAccountId,
            amountCents: opts?.amountCents ?? inv.remainingCents,
            date: opts?.date,
          });
          return { invoice: paid.invoice, paymentId: paid.paymentId };
        }
      }
      if (status === "open") {
        const reopened = await this.reopenInvoice(userId, bookId, cardId, cycleKey);
        return { invoice: reopened };
      }
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const card = await tx.get<{ id: string }>(
          "SELECT id FROM accounts WHERE id = $1 AND book_id = $2 AND type = 'card'",
          [cardId, bookId]
        );
        if (!card) throw new LedgerError("Cartão não encontrado neste livro.", 404);
        const now = new Date().toISOString();
        const exists = await tx.get(
          "SELECT card_id FROM invoice_states WHERE card_id = $1 AND cycle_key = $2",
          [cardId, cycleKey]
        );
        if (exists) {
          await tx.run(
            "UPDATE invoice_states SET status = $1, updated_at = $2 WHERE card_id = $3 AND cycle_key = $4",
            [status, now, cardId, cycleKey]
          );
        } else {
          await tx.run(
            "INSERT INTO invoice_states (card_id, cycle_key, status, updated_at) VALUES ($1,$2,$3,$4)",
            [cardId, cycleKey, status, now]
          );
        }
        const state = await computeBookState(tx, bookId, { cycleKey });
        return { invoice: state.invoices.find((i) => i.cardId === cardId)! };
      });
    },

    // === RESERVAS ===
    async createReserve(
      userId: string,
      bookId: string,
      input: {
        name: string;
        checkingAccountId: string;
        goalCents: number;
        goalDate?: string | null;
        cdiAnnualPct: number;
        mode: ReserveMode;
      }
    ): Promise<Reserve> {
      await assertBookOwner(db, userId, bookId);
      const checking = await db.get<{ id: string }>(
        "SELECT id FROM accounts WHERE id = $1 AND book_id = $2 AND type = 'checking'",
        [input.checkingAccountId, bookId]
      );
      if (!checking) throw new LedgerError("Conta corrente não encontrada neste livro.", 404);
      const id = newId("res");
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO reserves (id, book_id, checking_account_id, name, balance_cents, yield_gain_cents, goal_cents, goal_date, cdi_annual_pct, mode, created_at)
         VALUES ($1,$2,$3,$4,0,0,$5,$6,$7,$8,$9)`,
        [id, bookId, input.checkingAccountId, input.name, input.goalCents, input.goalDate ?? null, input.cdiAnnualPct, input.mode, now]
      );
      const row = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [id]);
      return mapReserve(row!);
    },

    async updateReserve(
      userId: string,
      bookId: string,
      reserveId: string,
      patch: {
        name?: string;
        goalCents?: number;
        goalDate?: string | null;
        cdiAnnualPct?: number;
        mode?: ReserveMode;
      }
    ): Promise<Reserve> {
      await assertBookOwner(db, userId, bookId);
      const existing = await db.get<Record<string, unknown>>(
        "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
        [reserveId, bookId]
      );
      if (!existing) throw new LedgerError("Reserva não encontrada.", 404);
      await db.run(
        "UPDATE reserves SET name=$1, goal_cents=$2, goal_date=$3, cdi_annual_pct=$4, mode=$5 WHERE id=$6",
        [
          patch.name ?? existing.name,
          patch.goalCents ?? existing.goal_cents,
          patch.goalDate !== undefined ? patch.goalDate : existing.goal_date,
          patch.cdiAnnualPct ?? existing.cdi_annual_pct,
          patch.mode ?? existing.mode,
          reserveId,
        ]
      );
      const updated = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [reserveId]);
      return mapReserve(updated!);
    },

    async reconcileReserve(
      userId: string,
      bookId: string,
      reserveId: string,
      input: { newBalanceCents: number; note?: string; date?: string }
    ): Promise<{ reserve: Reserve; deltaCents: number }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
          [reserveId, bookId]
        );
        if (!row) throw new LedgerError("Reserva não encontrada.", 404);
        const res = mapReserve(row);
        if (input.newBalanceCents < 0) {
          throw new LedgerError("A Reserva não pode ter saldo negativo.", 400);
        }
        const deltaCents = input.newBalanceCents - res.balanceCents;
        const nextYieldGain = res.yieldGainCents + deltaCents;
        const now = new Date().toISOString();
        const dt = input.date || now.slice(0, 10);

        await tx.run("UPDATE reserves SET balance_cents = $1, yield_gain_cents = $2 WHERE id = $3", [
          input.newBalanceCents,
          nextYieldGain,
          reserveId,
        ]);
        await tx.run(
          `INSERT INTO patrimony_adjustments (id, book_id, entity_type, entity_id, previous_cents, new_cents, delta_cents, note, date, created_at)
           VALUES ($1,$2,'reserve',$3,$4,$5,$6,$7,$8,$9)`,
          [newId("padj"), bookId, reserveId, res.balanceCents, input.newBalanceCents, deltaCents, input.note ?? "Atualização de rendimento CDI", dt, now]
        );
        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [reserveId]);
        return { reserve: mapReserve(updated!), deltaCents };
      });
    },

    async moveReserve(
      userId: string,
      bookId: string,
      reserveId: string,
      input: { action: "aporte" | "resgate"; amountCents: number; date?: string }
    ): Promise<{ reserve: Reserve; transactionId: string }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const resRow = await tx.get<Record<string, unknown>>(
          "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
          [reserveId, bookId]
        );
        if (!resRow) throw new LedgerError("Reserva não encontrada.", 404);
        const res = mapReserve(resRow);
        await assertAccountInBook(tx, bookId, res.checkingAccountId);

        if (input.action === "resgate" && input.amountCents > res.balanceCents) {
          throw new LedgerError("Valor acima do saldo disponível na Reserva.", 400);
        }

        const nextReserveBal =
          input.action === "aporte" ? res.balanceCents + input.amountCents : res.balanceCents - input.amountCents;
        await tx.run("UPDATE reserves SET balance_cents = $1 WHERE id = $2", [nextReserveBal, reserveId]);

        const txId = newId("tx");
        const dt = input.date || getTodayIso();
        const status: TransactionStatus = dt <= getTodayIso() ? "realized" : "pending";
        const now = new Date().toISOString();
        await tx.run(
          `INSERT INTO transactions (id, book_id, account_id, reserve_id, kind, transfer_subtype, status, status_manual, description, amount_cents, date, source, created_at)
           VALUES ($1,$2,$3,$4,'transfer',$5,$6,0,$7,$8,$9,'manual',$10)`,
          [
            txId,
            bookId,
            res.checkingAccountId,
            reserveId,
            input.action,
            status,
            `${input.action === "aporte" ? "Aporte" : "Resgate"} · ${res.name}`,
            input.amountCents,
            dt,
            now,
          ]
        );
        await syncAccountBalances(tx, bookId);
        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [reserveId]);
        return { reserve: mapReserve(updated!), transactionId: txId };
      });
    },

    async deleteReserve(userId: string, bookId: string, reserveId: string): Promise<{ returnedCents: number }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const { returnedCents } = await deleteReserveTx(tx, bookId, reserveId);
        return { returnedCents };
      });
    },

    async deleteStructureFromAi(
      userId: string,
      bookId: string,
      entityType: "book" | "bank" | "account" | "reserve",
      entityId: string,
      confirmedInChat: boolean
    ): Promise<{ summary: string; returnedCents?: number }> {
      if (!confirmedInChat) {
        throw new LedgerError(
          "Apagar livro, banco, conta ou reserva exige confirmação explícita ('sim') no chat do Grok (ADR-0005).",
          409,
          { requiresConfirmationInChat: true, entityType, entityId }
        );
      }

      const now = new Date().toISOString();
      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        let summary = "";
        let returnedCents: number | undefined;

        if (entityType === "reserve") {
          const res = await deleteReserveTx(tx, bookId, entityId);
          returnedCents = res.returnedCents;
          summary = `Apagou Reserva '${res.reserve.name}' (devolveu R$ ${formatBRLShort(res.returnedCents)} à Conta corrente)`;
        } else if (entityType === "account") {
          const acc = await deleteAccountTx(tx, bookId, entityId);
          summary = `Apagou conta '${acc.name}' no livro ${book.name}`;
        } else if (entityType === "bank") {
          const bank = await assertBankInBook(tx, bookId, entityId);
          await deleteBankTx(tx, bookId, entityId);
          summary = `Apagou banco '${bank.name}' e seus dados no livro ${book.name}`;
        } else if (entityType === "book") {
          const target = await assertBookOwner(tx, userId, entityId);
          await deleteBookTx(tx, entityId);
          summary = `Apagou livro '${target.name}'`;
        }

        await tx.run(
          `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
           VALUES ($1,$2,$3,$4,'apagar_estrutura',$5,$6,$7,$8,0,$9)`,
          [
            newId("ailog"),
            userId,
            book.id,
            book.name,
            summary,
            entityType,
            entityId,
            JSON.stringify({ action: "structure_deleted", entityType, entityId, returnedCents }),
            now,
          ]
        );

        return { summary, returnedCents, bookId: book.id };
      });

      eventBus.emit({
        type: "ai_transaction_changed",
        userId,
        bookId: out.bookId,
        summary: out.summary,
        at: now,
      });

      return { summary: out.summary, returnedCents: out.returnedCents };
    },

    async createCategory(
      userId: string,
      bookId: string,
      input: { name: string; color: string; icon: string }
    ): Promise<Category> {
      await assertBookOwner(db, userId, bookId);
      const id = newId("cat");
      await db.run(
        "INSERT INTO categories (id, book_id, name, color, icon) VALUES ($1,$2,$3,$4,$5)",
        [id, bookId, input.name, input.color, input.icon]
      );
      return { id, bookId, ...input };
    },

    async deleteCategory(userId: string, bookId: string, catId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await tx.run("UPDATE transactions SET category_id = NULL WHERE book_id = $1 AND category_id = $2", [bookId, catId]);
        await tx.run("DELETE FROM categories WHERE book_id = $1 AND id = $2", [bookId, catId]);
      });
    },

    async createTag(userId: string, bookId: string, name: string): Promise<Tag> {
      await assertBookOwner(db, userId, bookId);
      const id = newId("tag");
      const clean = name.replace(/^#/, "").trim().toLowerCase();
      await db.run("INSERT INTO tags (id, book_id, name) VALUES ($1,$2,$3)", [id, bookId, clean]);
      return { id, bookId, name: clean };
    },

    async deleteTag(userId: string, bookId: string, tagId: string): Promise<void> {
      await assertBookOwner(db, userId, bookId);
      await db.run("DELETE FROM tags WHERE book_id = $1 AND id = $2", [bookId, tagId]);
    },

    async listAiLogs(userId: string): Promise<AiLogEntry[]> {
      const rows = await db.query<Record<string, unknown>>(
        "SELECT * FROM ai_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 60",
        [userId]
      );
      return Promise.all(
        rows.map(async (r) => {
          const undone = Boolean(Number(r.undone));
          let canUndoDirect = !undone && r.entity_type === "transaction";
          let requiresChatReason: string | null = null;
          const snapshot = r.snapshot_json ? JSON.parse(String(r.snapshot_json)) : null;

          if (canUndoDirect && snapshot?.action !== "restore_transaction") {
            const tx = await db.get<Record<string, unknown>>(
              "SELECT user_corrected, refunded FROM transactions WHERE id = $1",
              [r.entity_id]
            );
            if (tx && (Number(tx.user_corrected) === 1 || Number(tx.refunded) === 1)) {
              canUndoDirect = false;
              requiresChatReason = "Lançamento corrigido ou estornado por você — pede confirmação no chat do Grok.";
            }
          }
          return {
            id: String(r.id),
            userId: String(r.user_id),
            bookId: String(r.book_id),
            bookName: String(r.book_name),
            toolName: String(r.tool_name),
            summary: String(r.summary),
            entityType: String(r.entity_type),
            entityId: String(r.entity_id),
            canUndoDirect,
            requiresChatReason,
            undone,
            createdAt: String(r.created_at),
          };
        })
      );
    },

    async undoAiLog(userId: string, logId: string): Promise<void> {
      const now = new Date().toISOString();
      const todayIso = getTodayIso();
      const undoneMeta = await db.withTransaction(async (tx) => {
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM ai_logs WHERE id = $1 AND user_id = $2",
          [logId, userId]
        );
        if (!row) throw new LedgerError("Entrada de log não encontrada.", 404);
        if (Number(row.undone) === 1) throw new LedgerError("Chamada já desfeita.", 400);

        const logBookId = String(row.book_id);
        const snapshot = row.snapshot_json ? JSON.parse(String(row.snapshot_json)) : null;

        if (row.entity_type === "transaction") {
          if (snapshot?.action === "restore_transaction" && snapshot.transaction) {
            const orig = snapshot.transaction as Transaction;
            await assertAccountInBook(tx, logBookId, orig.accountId);
            await tx.run(
              `INSERT INTO transactions (
                id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, reserve_id,
                investment_id, refund_of_tx_id, invoice_cycle_key, kind, transfer_subtype, status, status_manual,
                description, amount_cents, date, category_id, tags_json, is_pix, refunded,
                installment_group_id, installment_number, installment_total, recurrence_group_id, recurrence_active,
                ai_created, ai_modified_at, user_corrected, source, external_id, created_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32)`,
              [
                orig.id,
                orig.bookId,
                orig.accountId,
                orig.destinationAccountId ?? null,
                orig.linkedBookId ?? null,
                orig.linkedTransactionId ?? null,
                orig.reserveId ?? null,
                orig.investmentId ?? null,
                orig.refundOfTransactionId ?? null,
                orig.invoiceCycleKey ?? null,
                orig.kind,
                orig.transferSubtype ?? null,
                orig.status ?? "realized",
                orig.statusManual ? 1 : 0,
                orig.description,
                orig.amountCents,
                orig.date,
                orig.categoryId ?? null,
                JSON.stringify(orig.tags ?? []),
                orig.isPix ? 1 : 0,
                orig.refunded ? 1 : 0,
                orig.installmentGroupId ?? null,
                orig.installmentNumber ?? null,
                orig.installmentTotal ?? null,
                orig.recurrenceGroupId ?? null,
                orig.recurrenceActive ? 1 : 0,
                orig.aiCreated ? 1 : 0,
                orig.aiModifiedAt ?? null,
                orig.userCorrected ? 1 : 0,
                orig.source ?? (orig.aiCreated ? "ai" : "manual"),
                orig.externalId ?? null,
                orig.createdAt,
              ]
            );
          } else if (snapshot?.action === "revert_transaction" && snapshot.before) {
            const before = snapshot.before as Transaction;
            const currentRow = await tx.get<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
              [row.entity_id, logBookId]
            );
            if (currentRow) {
              const current = mapTransaction(currentRow, todayIso);
              if (current.userCorrected || current.refunded) {
                throw new LedgerError(
                  "Este lançamento teve correção humana. Confirme o desfazer no chat do Grok.",
                  409,
                  { requiresConfirmationInChat: true }
                );
              }
              await tx.run(
                `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, status=$8, status_manual=$9, ai_modified_at=$10 WHERE id=$11`,
                [
                  before.description,
                  before.amountCents,
                  before.date,
                  before.accountId,
                  before.categoryId ?? null,
                  JSON.stringify(before.tags ?? []),
                  before.isPix ? 1 : 0,
                  before.status ?? "realized",
                  before.statusManual ? 1 : 0,
                  before.aiModifiedAt ?? null,
                  before.id,
                ]
              );
            }
          } else {
            const currentRow = await tx.get<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
              [row.entity_id, logBookId]
            );
            if (currentRow) {
              const current = mapTransaction(currentRow, todayIso);
              if (current.userCorrected || current.refunded) {
                throw new LedgerError(
                  "Este lançamento teve correção humana. Confirme o desfazer no chat do Grok.",
                  409,
                  { requiresConfirmationInChat: true }
                );
              }
              await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [current.id, logBookId]);
              if (current.transferSubtype === "invoice_payment" && current.destinationAccountId && current.invoiceCycleKey) {
                await tx.run("DELETE FROM invoice_states WHERE card_id = $1 AND cycle_key = $2", [
                  current.destinationAccountId,
                  current.invoiceCycleKey,
                ]);
              }
            }
          }
          await syncAccountBalances(tx, logBookId);
        }

        await tx.run("UPDATE ai_logs SET undone = 1 WHERE id = $1", [logId]);
        return { bookId: logBookId, summary: String(row.summary) };
      });

      eventBus.emit({
        type: "ai_undo",
        userId,
        bookId: undoneMeta.bookId,
        summary: `Desfez: ${undoneMeta.summary}`,
        at: now,
      });
    },

    async exportBookCsv(
      userId: string,
      bookId: string,
      year?: string,
      month?: string
    ): Promise<{ filename: string; content: string }> {
      const book = await assertBookOwner(db, userId, bookId);
      const prefix = year && month ? `${year}-${String(Number(month)).padStart(2, "0")}%` : "%";
      const todayIso = getTodayIso();
      const rows = (
        await db.query<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE book_id = $1 AND date LIKE $2 ORDER BY date DESC",
          [bookId, prefix]
        )
      ).map((r) => mapTransaction(r, todayIso));

      const header = "Data,Tipo,Status,Descricao,Valor_BRL,Pix,Estornado\n";
      const lines = rows.map((t) => {
        const val = (t.amountCents / 100).toFixed(2);
        const safeDesc = `"${t.description.replace(/"/g, '""')}"`;
        return `${t.date},${t.kind},${t.status === "realized" ? "Efetivado" : "Previsto"},${safeDesc},${val},${t.isPix ? "Sim" : "Nao"},${t.refunded ? "Sim" : "Nao"}`;
      });
      return {
        filename: `folio-${book.name.toLowerCase()}.csv`,
        content: "\uFEFF" + header + lines.join("\n"),
      };
    },

    /**
     * Seam interno para o adaptador Open Finance (ADR-0007):
     * reconcilia o saldo real reportado pelo banco na conta vinculada (ajustando initial_balance_cents
     * para preservar a derivação matemática do livro) e atualiza metadados de limite/fechamento de cartão.
     */
    async reconcileOpenFinanceAccount(
      bookId: string,
      accountId: string,
      opts: {
        realBalanceCents?: number;
        limitCents?: number | null;
        closingDay?: number | null;
        dueDay?: number | null;
      }
    ): Promise<Account> {
      return db.withTransaction(async (tx) => {
        const stateBefore = await computeBookState(tx, bookId);
        const current = stateBefore.accounts.find((a) => a.id === accountId);
        if (!current) {
          throw new LedgerError("Conta vinculada ao Open Finance não encontrada.", 404);
        }

        if (current.type === "checking" && opts.realBalanceCents !== undefined) {
          const delta = opts.realBalanceCents - current.balanceCents;
          if (delta !== 0) {
            const nextInitial = current.initialBalanceCents + delta;
            await tx.run("UPDATE accounts SET initial_balance_cents = $1, balance_cents = $2 WHERE id = $3", [
              nextInitial,
              opts.realBalanceCents,
              accountId,
            ]);
          }
        } else if (current.type === "card") {
          const nextLimit =
            opts.limitCents != null && opts.limitCents > 0 ? opts.limitCents : current.limitCents ?? null;
          const nextClosing = current.closingDay ?? opts.closingDay ?? null;
          const nextDue = current.dueDay ?? opts.dueDay ?? null;
          await tx.run("UPDATE accounts SET limit_cents = $1, closing_day = $2, due_day = $3 WHERE id = $4", [
            nextLimit,
            nextClosing,
            nextDue,
            accountId,
          ]);
        }

        const synced = await syncAccountBalances(tx, bookId);
        return synced.find((a) => a.id === accountId)!;
      });
    },
  };
}

export type Ledger = ReturnType<typeof createLedger>;

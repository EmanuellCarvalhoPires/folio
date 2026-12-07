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
  type InvoiceStatus,
  type MonthSummary,
  type Reserve,
  type ReserveMode,
  type Tag,
  type Transaction,
  type TransactionSource,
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

export function mapAccount(r: Record<string, unknown>): Account {
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    bankId: r.bank_id ? String(r.bank_id) : null,
    name: String(r.name),
    type: r.type as Account["type"],
    balanceCents: Number(r.balance_cents),
    last4: r.last4 ? String(r.last4) : null,
    limitCents: r.limit_cents != null ? Number(r.limit_cents) : null,
    closingDay: r.closing_day != null ? Number(r.closing_day) : null,
    dueDay: r.due_day != null ? Number(r.due_day) : null,
    agencyInfo: r.agency_info ? String(r.agency_info) : null,
    createdAt: String(r.created_at),
  };
}

export function mapTransaction(r: Record<string, unknown>): Transaction {
  const aiCreated = Boolean(Number(r.ai_created));
  const rawSource = r.source ? String(r.source) : aiCreated ? "ai" : "manual";
  const source: TransactionSource =
    rawSource === "ai" || rawSource === "open_finance" ? rawSource : "manual";

  return {
    id: String(r.id),
    bookId: String(r.book_id),
    accountId: String(r.account_id),
    destinationAccountId: r.destination_account_id ? String(r.destination_account_id) : null,
    linkedBookId: r.linked_book_id ? String(r.linked_book_id) : null,
    linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : null,
    reserveId: r.reserve_id ? String(r.reserve_id) : null,
    kind: r.kind as Transaction["kind"],
    transferSubtype: (r.transfer_subtype as Transaction["transferSubtype"]) ?? null,
    description: String(r.description),
    amountCents: Number(r.amount_cents),
    date: String(r.date),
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
    name: String(r.name),
    type: String(r.type) as InvestmentType,
    appliedCents: Number(r.applied_cents),
    currentCents: Number(r.current_cents),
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
    return mapAccount(row);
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

  function isRealized(dateIso: string): boolean {
    const todayIso = new Date().toISOString().slice(0, 10);
    return dateIso.slice(0, 10) <= todayIso;
  }

  async function applyBalanceDelta(exec: DbExecutor, accountId: string, deltaCents: number): Promise<void> {
    if (deltaCents === 0) return;
    let acc = await exec.get<Record<string, unknown>>("SELECT * FROM accounts WHERE id = $1", [accountId]);
    if (!acc) return;
    if (acc.type === "card") {
      if (!acc.bank_id) return;
      acc = await exec.get<Record<string, unknown>>(
        "SELECT * FROM accounts WHERE book_id = $1 AND bank_id = $2 AND type = 'checking' ORDER BY created_at ASC LIMIT 1",
        [acc.book_id, acc.bank_id]
      );
      if (!acc) return;
    }
    const next = Number(acc.balance_cents) + deltaCents;
    if (acc.type === "wallet" && next < 0) {
      throw new LedgerError("A Carteira (dinheiro vivo) não pode ficar com saldo negativo.", 400);
    }
    await exec.run("UPDATE accounts SET balance_cents = $1 WHERE id = $2", [next, String(acc.id)]);
  }

  async function buildInvoices(exec: DbExecutor, bookId: string, cycleKey: string): Promise<InvoiceCycle[]> {
    const cards = (
      await exec.query<Record<string, unknown>>(
        "SELECT * FROM accounts WHERE book_id = $1 AND type = 'card' ORDER BY created_at ASC",
        [bookId]
      )
    ).map(mapAccount);

    const banks = (
      await exec.query<Record<string, unknown>>("SELECT * FROM banks WHERE book_id = $1", [bookId])
    ).map(mapBank);
    const bankById = new Map(banks.map((b) => [b.id, b]));

    const allCardTxs = (
      await exec.query<Record<string, unknown>>(
        "SELECT * FROM transactions WHERE book_id = $1 AND kind = 'expense' ORDER BY date DESC, created_at DESC",
        [bookId]
      )
    ).map(mapTransaction);

    const states = await exec.query<{ card_id: string; cycle_key: string; status: InvoiceStatus }>(
      "SELECT card_id, cycle_key, status FROM invoice_states WHERE cycle_key = $1",
      [cycleKey]
    );
    const stateMap = new Map(states.map((s) => [s.card_id, s.status]));
    const todayIso = new Date().toISOString().slice(0, 10);

    return cards.map((card) => {
      const closingDay = card.closingDay ?? 10;
      const dueDay = card.dueDay ?? 17;
      const dates = computeInvoiceCycleDates(cycleKey, closingDay, dueDay);
      const txs = allCardTxs.filter(
        (tx) => tx.accountId === card.id && computeInvoiceCycleKey(tx.date, closingDay) === cycleKey
      );
      const totalCents = txs.filter((t) => !t.refunded).reduce((s, t) => s + t.amountCents, 0);
      const refundedCents = txs.filter((t) => t.refunded).reduce((s, t) => s + t.amountCents, 0);
      const bank = card.bankId ? bankById.get(card.bankId) : undefined;
      const status = resolveInvoiceStatus(stateMap.get(card.id), dates.dueDate, todayIso);

      return {
        cardId: card.id,
        cardName: card.name,
        bankId: bank?.id ?? "",
        bankName: bank?.name ?? "Banco",
        bankSlug: bank?.slug ?? "custom",
        last4: card.last4 ?? "0000",
        cycleKey,
        periodStart: dates.periodStart,
        periodEnd: dates.periodEnd,
        dueDate: dates.dueDate,
        closingDay,
        dueDay,
        limitCents: card.limitCents ?? 0,
        totalCents,
        refundedCents,
        status,
        transactions: txs,
      };
    });
  }

  async function deleteBookTx(exec: DbExecutor, bookId: string): Promise<void> {
    const cards = await exec.query<{ id: string }>(
      "SELECT id FROM accounts WHERE book_id = $1 AND type = 'card'",
      [bookId]
    );
    for (const c of cards) {
      await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [c.id]);
    }
    for (const tbl of ["transactions", "reserves", "investments", "accounts", "banks", "categories", "tags", "ai_logs"]) {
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
      if (acc.type === "card") {
        await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [acc.id]);
      }
      await exec.run("DELETE FROM transactions WHERE book_id = $1 AND account_id = $2", [bookId, acc.id]);
    }
    await exec.run("DELETE FROM investments WHERE book_id = $1 AND bank_id = $2", [bookId, bankId]);
    await exec.run("DELETE FROM accounts WHERE book_id = $1 AND bank_id = $2", [bookId, bankId]);
    await exec.run("DELETE FROM banks WHERE book_id = $1 AND id = $2", [bookId, bankId]);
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
    if (acc.type === "card") {
      await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [accountId]);
    }
    await exec.run("DELETE FROM transactions WHERE book_id = $1 AND account_id = $2", [bookId, accountId]);
    await exec.run("DELETE FROM accounts WHERE book_id = $1 AND id = $2", [bookId, accountId]);
    return acc;
  }

  async function deleteReserveTx(exec: DbExecutor, bookId: string, reserveId: string): Promise<{ reserve: Reserve; returnedCents: number }> {
    const resRow = await exec.get<Record<string, unknown>>(
      "SELECT * FROM reserves WHERE id = $1 AND book_id = $2",
      [reserveId, bookId]
    );
    if (!resRow) throw new LedgerError("Reserva não encontrada.", 404);
    const res = mapReserve(resRow);
    if (res.balanceCents > 0) {
      await assertAccountInBook(exec, bookId, res.checkingAccountId);
      await applyBalanceDelta(exec, res.checkingAccountId, res.balanceCents);
    }
    await exec.run("DELETE FROM reserves WHERE id = $1 AND book_id = $2", [reserveId, bookId]);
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
          const accs = await db.query<{ balance_cents: number }>(
            "SELECT balance_cents FROM accounts WHERE book_id = $1 AND type != 'card'",
            [b.id]
          );
          const bankCount = await db.get<{ c: number }>(
            "SELECT COUNT(*) as c FROM banks WHERE book_id = $1",
            [b.id]
          );
          return {
            ...b,
            totalBalanceCents: accs.reduce((s, a) => s + Number(a.balance_cents), 0),
            bankCount: Number(bankCount?.c ?? 0),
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
          "INSERT INTO accounts (id, book_id, bank_id, name, type, balance_cents, agency_info, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [newId("acc"), id, null, "Carteira (Dinheiro vivo)", "wallet", 0, "Sem banco · Saldo não fica negativo", now]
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

    async getOverview(userId: string, bookId: string, year: number, month: number): Promise<BookOverview> {
      const book = await assertBookOwner(db, userId, bookId);
      const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;

      const [banksR, accountsR, categoriesR, tagsR, reservesR, investmentsR, txMonthR, invoices] =
        await Promise.all([
          db.query<Record<string, unknown>>("SELECT * FROM banks WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
          db.query<Record<string, unknown>>("SELECT * FROM accounts WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
          db.query<Record<string, unknown>>("SELECT * FROM categories WHERE book_id = $1 ORDER BY name ASC", [bookId]),
          db.query<Record<string, unknown>>("SELECT * FROM tags WHERE book_id = $1 ORDER BY name ASC", [bookId]),
          db.query<Record<string, unknown>>("SELECT * FROM reserves WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
          db.query<Record<string, unknown>>("SELECT * FROM investments WHERE book_id = $1 ORDER BY created_at DESC", [bookId]),
          db.query<Record<string, unknown>>(
            "SELECT * FROM transactions WHERE book_id = $1 AND date LIKE $2 ORDER BY date DESC, created_at DESC",
            [bookId, `${monthPrefix}%`]
          ),
          buildInvoices(db, bookId, monthPrefix),
        ]);

      const banks = banksR.map(mapBank);
      const accounts = accountsR.map(mapAccount);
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
      const reserves = reservesR.map(mapReserve);
      const investments = investmentsR.map(mapInvestment);
      const transactions = txMonthR.map(mapTransaction);

      const incomeCents = transactions.filter((t) => t.kind === "income").reduce((s, t) => s + t.amountCents, 0);
      const expenseCents = transactions
        .filter((t) => t.kind === "expense" && !t.refunded)
        .reduce((s, t) => s + t.amountCents, 0);
      const netCents = incomeCents - expenseCents;
      const savingsPct = incomeCents > 0 ? Math.round((netCents / incomeCents) * 100) : 0;

      const catTotals = new Map<string, number>();
      for (const t of transactions) {
        if (t.kind === "expense" && !t.refunded) {
          const key = t.categoryId || "sem_cat";
          catTotals.set(key, (catTotals.get(key) || 0) + t.amountCents);
        }
      }
      const catById = new Map(categories.map((c) => [c.id, c]));
      const byCategory = Array.from(catTotals.entries())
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

      const summary: MonthSummary = { year, month, incomeCents, expenseCents, netCents, savingsPct, byCategory };
      return { book, banks, accounts, categories, tags, reserves, investments, transactions, invoices, summary };
    },

    async listTransactionsRange(userId: string, bookId: string, from?: string, to?: string): Promise<Transaction[]> {
      await assertBookOwner(db, userId, bookId);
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
      return rows.map(mapTransaction);
    },

    async createInvestment(
      userId: string,
      bookId: string,
      input: { bankId: string; name: string; type: InvestmentType; appliedCents: number; currentCents: number; yieldInfo?: string | null }
    ): Promise<Investment> {
      await assertBookOwner(db, userId, bookId);
      await assertBankInBook(db, bookId, input.bankId);
      const id = newId("inv");
      const now = new Date().toISOString();
      await db.run(
        "INSERT INTO investments (id, book_id, bank_id, name, type, applied_cents, current_cents, yield_info, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [id, bookId, input.bankId, input.name, input.type, input.appliedCents, input.currentCents, input.yieldInfo ?? null, now]
      );
      return {
        id,
        bookId,
        bankId: input.bankId,
        name: input.name,
        type: input.type,
        appliedCents: input.appliedCents,
        currentCents: input.currentCents,
        yieldInfo: input.yieldInfo ?? null,
        createdAt: now,
      };
    },

    async deleteInvestment(userId: string, bookId: string, investmentId: string): Promise<void> {
      await assertBookOwner(db, userId, bookId);
      await db.run("DELETE FROM investments WHERE id = $1 AND book_id = $2", [investmentId, bookId]);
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
      const balanceCents = input.type === "card" ? 0 : input.balanceCents;
      await db.run(
        `INSERT INTO accounts (id, book_id, bank_id, name, type, balance_cents, last4, limit_cents, closing_day, due_day, agency_info, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          id,
          bookId,
          bankId,
          input.name,
          input.type,
          balanceCents,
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
        balanceCents,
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
      await assertBookOwner(db, userId, bookId);
      const existing = await assertAccountInBook(db, bookId, accountId);
      if (existing.type === "wallet" && patch.balanceCents !== undefined && patch.balanceCents < 0) {
        throw new LedgerError("A Carteira não pode ficar negativa.", 400);
      }
      await db.run(
        `UPDATE accounts SET name = $1, balance_cents = $2, limit_cents = $3, closing_day = $4, due_day = $5, last4 = $6 WHERE id = $7`,
        [
          patch.name ?? existing.name,
          patch.balanceCents ?? existing.balanceCents,
          patch.limitCents ?? existing.limitCents ?? null,
          patch.closingDay ?? existing.closingDay ?? null,
          patch.dueDay ?? existing.dueDay ?? null,
          patch.last4 ?? existing.last4 ?? null,
          accountId,
        ]
      );
      const updated = await assertAccountInBook(db, bookId, accountId);
      return updated;
    },

    async deleteAccount(userId: string, bookId: string, accountId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        await deleteAccountTx(tx, bookId, accountId);
      });
    },

    async resolveAccountByName(bookId: string, accountName: string): Promise<Account> {
      const needle = accountName.trim();
      if (!needle) {
        throw new LedgerError("Informe o nome da conta ou cartão.", 400);
      }
      const exactRows = await db.query<Record<string, unknown>>(
        "SELECT * FROM accounts WHERE book_id = $1 AND lower(name) = lower($2)",
        [bookId, needle]
      );
      if (exactRows.length === 1) {
        return mapAccount(exactRows[0]);
      }

      const partialRows = await db.query<Record<string, unknown>>(
        "SELECT * FROM accounts WHERE book_id = $1 AND lower(name) LIKE lower($2) ORDER BY name ASC",
        [bookId, `%${needle}%`]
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
      return mapAccount(partialRows[0]);
    },

    async resolveCategoryByName(bookId: string, categoryName?: string): Promise<string | null> {
      if (!categoryName || !categoryName.trim()) return null;
      const exact = await db.get<{ id: string }>(
        "SELECT id FROM categories WHERE book_id = $1 AND lower(name) = lower($2) LIMIT 1",
        [bookId, categoryName.trim()]
      );
      if (exact) return exact.id;
      const row = await db.get<{ id: string }>(
        "SELECT id FROM categories WHERE book_id = $1 AND lower(name) LIKE lower($2) LIMIT 1",
        [bookId, `%${categoryName.trim()}%`]
      );
      return row?.id ?? null;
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
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; createdCount: number; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const installments = isAi ? 1 : input.installments ?? 1;
      const recurring = isAi ? false : Boolean(input.recurring);
      const tags = input.tags ?? [];
      const isPix = Boolean(input.isPix);
      const now = new Date().toISOString();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const acc = await assertAccountInBook(tx, bookId, input.accountId);
        if (input.categoryId) {
          await assertCategoryInBook(tx, bookId, input.categoryId);
        }

        const created: Transaction[] = [];
        const source: TransactionSource = isAi ? "ai" : "manual";

        if (installments > 1) {
          const groupId = newId("inst");
          const perPart = Math.round(input.amountCents / installments);
          for (let i = 1; i <= installments; i++) {
            const id = newId("tx");
            const dt = addMonthsIso(input.date, i - 1);
            if (isRealized(dt)) {
              await applyBalanceDelta(tx, input.accountId, input.kind === "income" ? perPart : -perPart);
            }
            await tx.run(
              `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, tags_json, is_pix, installment_group_id, installment_number, installment_total, source, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
              [id, bookId, input.accountId, input.kind, input.description, perPart, dt, input.categoryId ?? null, JSON.stringify(tags), isPix ? 1 : 0, groupId, i, installments, source, now]
            );
            const row = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
            if (row) created.push(mapTransaction(row));
          }
        } else if (recurring) {
          const recGroup = newId("rec");
          for (let i = 0; i < 12; i++) {
            const id = newId("tx");
            const dt = addMonthsIso(input.date, i);
            if (isRealized(dt)) {
              await applyBalanceDelta(tx, input.accountId, input.kind === "income" ? input.amountCents : -input.amountCents);
            }
            await tx.run(
              `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, tags_json, is_pix, recurrence_group_id, recurrence_active, source, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
              [id, bookId, input.accountId, input.kind, input.description, input.amountCents, dt, input.categoryId ?? null, JSON.stringify(tags), isPix ? 1 : 0, recGroup, 1, source, now]
            );
            const row = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
            if (row) created.push(mapTransaction(row));
          }
        } else {
          if (isRealized(input.date)) {
            await applyBalanceDelta(tx, input.accountId, input.kind === "income" ? input.amountCents : -input.amountCents);
          }
          const id = newId("tx");
          await tx.run(
            `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, tags_json, is_pix, ai_created, ai_modified_at, user_corrected, source, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0,$13,$14)`,
            [
              id,
              bookId,
              input.accountId,
              input.kind,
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
          if (row) created.push(mapTransaction(row));
        }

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
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const now = new Date().toISOString();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const existingRow = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!existingRow) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const existing = mapTransaction(existingRow);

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

        if (existing.kind !== "transfer") {
          const oldActive = isRealized(existing.date) && !existing.refunded;
          const newActive = isRealized(nextDate) && !existing.refunded;
          if (oldActive) {
            const oldUndo = existing.kind === "income" ? -existing.amountCents : existing.amountCents;
            await applyBalanceDelta(tx, existing.accountId, oldUndo);
          }
          if (newActive) {
            const newApply = existing.kind === "income" ? nextAmount : -nextAmount;
            await applyBalanceDelta(tx, nextAcc, newApply);
          }
        }

        if (isAi) {
          await tx.run(
            `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, ai_modified_at=$8 WHERE id=$9`,
            [nextDesc, nextAmount, nextDate, nextAcc, nextCategoryId, JSON.stringify(nextTags), nextIsPix ? 1 : 0, now, txId]
          );
        } else {
          // ADR-0005: edição humana marca user_corrected = 1
          await tx.run(
            `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, user_corrected=1 WHERE id=$8`,
            [nextDesc, nextAmount, nextDate, nextAcc, nextCategoryId, JSON.stringify(nextTags), nextIsPix ? 1 : 0, txId]
          );
        }

        const updatedRow = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
        const updated = mapTransaction(updatedRow!);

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

    async deleteTransaction(
      userId: string,
      bookId: string,
      txId: string,
      actor: Actor = { kind: "human" }
    ): Promise<{ logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const now = new Date().toISOString();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!row) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const existing = mapTransaction(row);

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

        if (isRealized(existing.date) && !existing.refunded) {
          if (existing.kind === "income") await applyBalanceDelta(tx, existing.accountId, -existing.amountCents);
          if (existing.kind === "expense") await applyBalanceDelta(tx, existing.accountId, existing.amountCents);
        }
        await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [txId, bookId]);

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

    async toggleRefund(userId: string, bookId: string, txId: string): Promise<Transaction> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );
        if (!row) throw new LedgerError("Lançamento não encontrado.", 404);
        const existing = mapTransaction(row);
        if (existing.source === "open_finance") {
          throw new LedgerError("Lançamentos importados do Open Finance são imutáveis (ADR-0007).", 403);
        }
        const nextRefund = existing.refunded ? 0 : 1;
        if (isRealized(existing.date) && existing.kind !== "transfer") {
          const sign = existing.kind === "expense" ? 1 : -1;
          await applyBalanceDelta(tx, existing.accountId, nextRefund === 1 ? sign * existing.amountCents : -sign * existing.amountCents);
        }
        await tx.run("UPDATE transactions SET refunded = $1, user_corrected = 1 WHERE id = $2", [nextRefund, txId]);
        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
        return mapTransaction(updated!);
      });
    },

    async settleInstallments(userId: string, bookId: string, groupId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const today = new Date().toISOString().slice(0, 10);
        await tx.run(
          "DELETE FROM transactions WHERE book_id = $1 AND installment_group_id = $2 AND date > $3",
          [bookId, groupId, today]
        );
      });
    },

    async stopRecurrence(userId: string, bookId: string, groupId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const today = new Date().toISOString().slice(0, 10);
        await tx.run(
          "UPDATE transactions SET recurrence_active = 0 WHERE book_id = $1 AND recurrence_group_id = $2",
          [bookId, groupId]
        );
        await tx.run(
          "DELETE FROM transactions WHERE book_id = $1 AND recurrence_group_id = $2 AND date > $3",
          [bookId, groupId, today]
        );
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

        await applyBalanceDelta(tx, input.sourceAccountId, -input.amountCents);
        await applyBalanceDelta(tx, input.destinationAccountId, input.amountCents);

        const now = new Date().toISOString();
        const outId = newId("tx");
        const inId = targetBookId !== bookId ? newId("tx") : null;
        const desc =
          input.description?.trim() ||
          (targetBookId !== bookId ? "Transferência entre livros" : "Transferência entre contas");

        await tx.run(
          `INSERT INTO transactions (id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, kind, transfer_subtype, description, amount_cents, date, source, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,'transfer',$7,$8,$9,$10,'manual',$11)`,
          [
            outId,
            bookId,
            input.sourceAccountId,
            input.destinationAccountId,
            targetBookId !== bookId ? targetBookId : null,
            inId,
            targetBookId !== bookId ? "books" : "accounts",
            desc,
            input.amountCents,
            input.date,
            now,
          ]
        );

        if (inId && targetBookId !== bookId) {
          await tx.run(
            `INSERT INTO transactions (id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, kind, transfer_subtype, description, amount_cents, date, source, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'transfer','books',$7,$8,$9,'manual',$10)`,
            [inId, targetBookId, input.destinationAccountId, input.sourceAccountId, bookId, outId, `${desc} (entrada)`, input.amountCents, input.date, now]
          );
        }

        return { id: outId, linkedId: inId };
      });
    },

    async getInvoices(userId: string, bookId: string, cycleKey: string): Promise<InvoiceCycle[]> {
      await assertBookOwner(db, userId, bookId);
      return buildInvoices(db, bookId, cycleKey);
    },

    async setInvoiceStatus(
      userId: string,
      bookId: string,
      cardId: string,
      cycleKey: string,
      status: InvoiceStatus
    ): Promise<void> {
      await db.withTransaction(async (tx) => {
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
      });
    },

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
        `INSERT INTO reserves (id, book_id, checking_account_id, name, balance_cents, goal_cents, goal_date, cdi_annual_pct, mode, created_at)
         VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9)`,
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
        await applyBalanceDelta(
          tx,
          res.checkingAccountId,
          input.action === "aporte" ? -input.amountCents : input.amountCents
        );

        const txId = newId("tx");
        const dt = input.date || new Date().toISOString().slice(0, 10);
        const now = new Date().toISOString();
        await tx.run(
          `INSERT INTO transactions (id, book_id, account_id, reserve_id, kind, transfer_subtype, description, amount_cents, date, source, created_at)
           VALUES ($1,$2,$3,$4,'transfer',$5,$6,$7,$8,'manual',$9)`,
          [
            txId,
            bookId,
            res.checkingAccountId,
            reserveId,
            input.action,
            `${input.action === "aporte" ? "Aporte" : "Resgate"} · ${res.name}`,
            input.amountCents,
            dt,
            now,
          ]
        );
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
          if (entityId !== bookId) {
            await assertBookOwner(tx, userId, entityId);
          }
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
            if (isRealized(orig.date) && !orig.refunded) {
              if (orig.kind === "income") await applyBalanceDelta(tx, orig.accountId, orig.amountCents);
              if (orig.kind === "expense") await applyBalanceDelta(tx, orig.accountId, -orig.amountCents);
            }
            await tx.run(
              `INSERT INTO transactions (
                id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, reserve_id,
                kind, transfer_subtype, description, amount_cents, date, category_id, tags_json,
                is_pix, refunded, installment_group_id, installment_number, installment_total,
                recurrence_group_id, recurrence_active, ai_created, ai_modified_at, user_corrected, source, external_id, created_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)`,
              [
                orig.id,
                orig.bookId,
                orig.accountId,
                orig.destinationAccountId ?? null,
                orig.linkedBookId ?? null,
                orig.linkedTransactionId ?? null,
                orig.reserveId ?? null,
                orig.kind,
                orig.transferSubtype ?? null,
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
              const current = mapTransaction(currentRow);
              if (current.userCorrected || current.refunded) {
                throw new LedgerError(
                  "Este lançamento teve correção humana. Confirme o desfazer no chat do Grok.",
                  409,
                  { requiresConfirmationInChat: true }
                );
              }
              if (current.kind !== "transfer") {
                if (isRealized(current.date) && !current.refunded) {
                  const undoCurrent = current.kind === "income" ? -current.amountCents : current.amountCents;
                  await applyBalanceDelta(tx, current.accountId, undoCurrent);
                }
                if (isRealized(before.date) && !before.refunded) {
                  const applyBefore = before.kind === "income" ? before.amountCents : -before.amountCents;
                  await applyBalanceDelta(tx, before.accountId, applyBefore);
                }
              }
              await tx.run(
                `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, ai_modified_at=$8 WHERE id=$9`,
                [
                  before.description,
                  before.amountCents,
                  before.date,
                  before.accountId,
                  before.categoryId ?? null,
                  JSON.stringify(before.tags ?? []),
                  before.isPix ? 1 : 0,
                  before.aiModifiedAt ?? null,
                  before.id,
                ]
              );
            }
          } else {
            // Desfazer criar_lancamento
            const currentRow = await tx.get<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
              [row.entity_id, logBookId]
            );
            if (currentRow) {
              const current = mapTransaction(currentRow);
              if (current.userCorrected || current.refunded) {
                throw new LedgerError(
                  "Este lançamento teve correção humana. Confirme o desfazer no chat do Grok.",
                  409,
                  { requiresConfirmationInChat: true }
                );
              }
              const accExists = await tx.get<{ id: string }>(
                "SELECT id FROM accounts WHERE id = $1 AND book_id = $2",
                [current.accountId, logBookId]
              );
              if (accExists && isRealized(current.date) && !current.refunded) {
                if (current.kind === "income") await applyBalanceDelta(tx, current.accountId, -current.amountCents);
                if (current.kind === "expense") await applyBalanceDelta(tx, current.accountId, current.amountCents);
              }
              await tx.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [current.id, logBookId]);
            }
          }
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

    async exportBookCsv(userId: string, bookId: string, year?: string, month?: string): Promise<{ filename: string; content: string }> {
      const book = await assertBookOwner(db, userId, bookId);
      const prefix = year && month ? `${year}-${String(Number(month)).padStart(2, "0")}%` : "%";
      const rows = (
        await db.query<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE book_id = $1 AND date LIKE $2 ORDER BY date DESC",
          [bookId, prefix]
        )
      ).map(mapTransaction);

      const header = "Data,Tipo,Descricao,Valor_BRL,Pix,Estornado\n";
      const lines = rows.map((t) => {
        const val = (t.amountCents / 100).toFixed(2);
        const safeDesc = `"${t.description.replace(/"/g, '""')}"`;
        return `${t.date},${t.kind},${safeDesc},${val},${t.isPix ? "Sim" : "Nao"},${t.refunded ? "Sim" : "Nao"}`;
      });
      return {
        filename: `folio-${book.name.toLowerCase()}.csv`,
        content: "\uFEFF" + header + lines.join("\n"),
      };
    },
  };
}

export type Ledger = ReturnType<typeof createLedger>;

import {
  classifyInternalTransfers,
  computeInvoiceCycleKey,
  isTransactionNeutralizedInView,
  mergeTransactionTags,
  resolveIncomeCompetenceOffset,
  sanitizeUserTags,
  shiftYearMonth,
  type Account,
  type Bank,
  type Book,
  type CashFlowProjection,
  type CashFlowProjectionInvoice,
  type CashFlowProjectionMonth,
  type Category,
  type InternalTransferOverride,
  type Investment,
  type InvestmentType,
  type InvoiceCycle,
  type InvoiceStatus,
  type MonthSummary,
  type PatrimonySummary,
  type RecurringRule,
  type Reserve,
  type ReserveMode,
  type Tag,
  type TagUpdateMode,
  type Transaction,
  type TransactionSource,
  type TransactionStatus,
} from "@folio/shared";
import type { DbClient, DbExecutor } from "./db.js";
import { newId, type AiEventBus } from "./auth.js";
import { createLedgerOpenFinanceSeam } from "./ledger-open-finance.js";
import { createLedgerAiSeam } from "./ledger-ai.js";
import { findSeriesSiblingIds, type ClockPort } from "./open-finance-rules.js";
import {
  addMonthsIso,
  assertAccountInBook,
  assertBankInBook,
  assertBookOwner,
  assertCategoryInBook,
  computeBookState,
  computeKpiTotals,
  ensureTagsInBook,
  formatBRLShort,
  getTodayIso,
  LedgerError,
  mapAccountRaw,
  mapBank,
  mapBook,
  mapInvestment,
  mapRecurringRule,
  mapReserve,
  mapTransaction,
  resolveAccountByRef,
  resolveBankByRef,
  resolveCategoryByRef,
  resolveEffectiveStatus,
  resolveReserveByRef,
  syncAccountBalances,
  type Actor,
  type BookOverview,
  type BookWithStats,
} from "./ledger-state.js";

export {
  LedgerError,
  mapAccountRaw,
  mapBank,
  mapBook,
  mapInvestment,
  mapRecurringRule,
  mapReserve,
  mapTransaction,
  resolveEffectiveStatus,
  type Actor,
  type BookOverview,
  type BookWithStats,
};

export function createLedger(db: DbClient, eventBus: AiEventBus, opts?: { clock?: ClockPort }) {
  async function resolveBook(userId: string, bookRef: unknown): Promise<Book | null> {
    if (typeof bookRef !== "string" || !bookRef.trim()) return null;
    const ref = bookRef.trim();
    const row = await db.get<Record<string, unknown>>(
      "SELECT * FROM books WHERE user_id = $1 AND (id = $2 OR lower(name) = lower($2))",
      [userId, ref]
    );
    return row ? mapBook(row) : null;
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
      "open_finance_bills",
      "open_finance_suppressed_recurrences",
      "open_finance_mappings",
      "recurring_rules",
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
        await exec.run("DELETE FROM open_finance_bills WHERE book_id = $1 AND card_id = $2", [bookId, acc.id]);
        await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [acc.id]);
        await exec.run("DELETE FROM transactions WHERE book_id = $1 AND destination_account_id = $2", [bookId, acc.id]);
      }
      await exec.run("DELETE FROM recurring_rules WHERE book_id = $1 AND account_id = $2", [bookId, acc.id]);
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
      await exec.run("DELETE FROM open_finance_bills WHERE book_id = $1 AND card_id = $2", [bookId, accountId]);
      await exec.run("DELETE FROM invoice_states WHERE card_id = $1", [accountId]);
      await exec.run("DELETE FROM transactions WHERE book_id = $1 AND destination_account_id = $2", [bookId, accountId]);
    }
    await exec.run("DELETE FROM recurring_rules WHERE book_id = $1 AND account_id = $2", [bookId, accountId]);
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
      const [rows, accRows] = await Promise.all([
        from && to
          ? db.query<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE book_id = $1 AND date >= $2 AND date <= $3 ORDER BY date DESC, created_at DESC",
              [bookId, from, to]
            )
          : db.query<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE book_id = $1 ORDER BY date DESC, created_at DESC",
              [bookId]
            ),
        db.query<{ id: string; type: Account["type"] }>("SELECT id, type FROM accounts WHERE book_id = $1", [bookId]),
      ]);
      const mapped = rows.map((r) => mapTransaction(r, todayIso));
      const accTypes = new Map(accRows.map((a) => [String(a.id), a.type]));
      const scopes = classifyInternalTransfers(mapped, accTypes);
      return mapped.map((t) => ({ ...t, internalTransferScope: scopes.get(t.id) ?? "none" }));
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
        bankName?: string | null;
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
      const resolvedBank =
        input.type !== "wallet" && (input.bankId || input.bankName)
          ? await resolveBankByRef(db, bookId, { bankId: input.bankId, bankName: input.bankName })
          : null;
      const id = newId("acc");
      const now = new Date().toISOString();
      const bankId = input.type === "wallet" ? null : resolvedBank?.id ?? null;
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

    async createTransaction(
      userId: string,
      bookId: string,
      input: {
        accountId?: string;
        accountName?: string;
        kind: "income" | "expense";
        description: string;
        amountCents: number;
        date: string;
        categoryId?: string | null;
        categoryName?: string | null;
        tags?: string[];
        isPix?: boolean;
        installments?: number;
        recurring?: boolean;
        status?: TransactionStatus;
        competenceOffsetMonths?: number | null;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; createdCount: number; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const installments = isAi ? 1 : input.installments ?? 1;
      const recurring = isAi ? false : Boolean(input.recurring);
      const isPix = Boolean(input.isPix);
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const acc = await resolveAccountByRef(tx, bookId, {
          accountId: input.accountId,
          accountName: input.accountName,
        });
        const resolvedCategoryId = await resolveCategoryByRef(tx, bookId, {
          categoryId: input.categoryId,
          categoryName: input.categoryName,
        });
        const tags = await ensureTagsInBook(tx, bookId, input.tags ?? []);

        const created: Transaction[] = [];
        const source: TransactionSource = isAi ? "ai" : "manual";
        const cardClosingDay = acc.type === "card" ? acc.closingDay ?? 10 : null;
        const resolveCycleKey = (dt: string): string | null =>
          cardClosingDay != null ? computeInvoiceCycleKey(dt, cardClosingDay) : null;
        const compOffset = input.competenceOffsetMonths ?? null;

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
            const cyc = resolveCycleKey(dt);
            await tx.run(
              `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, amount_cents, date, category_id, tags_json, is_pix, installment_group_id, installment_number, installment_total, competence_offset_months, source, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
              [
                id,
                bookId,
                acc.id,
                cyc,
                input.kind,
                st.status,
                st.manual,
                input.description,
                perPart,
                dt,
                resolvedCategoryId,
                JSON.stringify(tags),
                isPix ? 1 : 0,
                groupId,
                i,
                installments,
                compOffset,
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
            const cyc = resolveCycleKey(dt);
            await tx.run(
              `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, amount_cents, date, category_id, tags_json, is_pix, recurrence_group_id, recurrence_active, competence_offset_months, source, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
              [
                id,
                bookId,
                acc.id,
                cyc,
                input.kind,
                st.status,
                st.manual,
                input.description,
                input.amountCents,
                dt,
                resolvedCategoryId,
                JSON.stringify(tags),
                isPix ? 1 : 0,
                recGroup,
                1,
                compOffset,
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
          const cyc = resolveCycleKey(input.date);
          await tx.run(
            `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, amount_cents, date, category_id, tags_json, is_pix, ai_created, ai_modified_at, user_corrected, competence_offset_months, source, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,$16,$17,$18)`,
            [
              id,
              bookId,
              acc.id,
              cyc,
              input.kind,
              st.status,
              st.manual,
              input.description,
              input.amountCents,
              input.date,
              resolvedCategoryId,
              JSON.stringify(tags),
              isPix ? 1 : 0,
              isAi ? 1 : 0,
              isAi ? now : null,
              compOffset,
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
        restoreBankDescription?: boolean;
        amountCents?: number;
        date?: string;
        accountId?: string;
        categoryId?: string | null;
        categoryName?: string | null;
        tags?: string[];
        tagsMode?: TagUpdateMode;
        isPix?: boolean;
        status?: TransactionStatus;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ transaction: Transaction; propagatedCount?: number; logId?: string; summary?: string }> {
      const isAi = actor.kind === "ai";
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const existingRow = await tx.get<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
          [txId, bookId]
        );

        // Suporte a ocorrências virtuais de recurring_rules (`vrec_<ruleId>_YYYY-MM`)
        if (!existingRow && txId.startsWith("vrec_") && txId.length > 13) {
          const ym = txId.slice(-7);
          const ruleId = txId.slice(5, -8);
          const ruleRow = await tx.get<Record<string, unknown>>(
            "SELECT * FROM recurring_rules WHERE id = $1 AND book_id = $2",
            [ruleId, bookId]
          );
          if (!ruleRow) throw new LedgerError("Lançamento não encontrado neste livro.", 404);

          const prevRuleTags = sanitizeUserTags(JSON.parse(String(ruleRow.tags_json || "[]")) as string[]);
          let nextCategoryId: string | null = ruleRow.category_id ? String(ruleRow.category_id) : null;
          if (patch.categoryId !== undefined) {
            if (patch.categoryId === null || patch.categoryId === "") {
              nextCategoryId = null;
            } else {
              await assertCategoryInBook(tx, bookId, patch.categoryId);
              nextCategoryId = patch.categoryId;
            }
          } else if (patch.categoryName !== undefined) {
            if (patch.categoryName === null || patch.categoryName.trim() === "") {
              nextCategoryId = null;
            } else {
              nextCategoryId = await resolveCategoryByRef(
                tx,
                bookId,
                { categoryName: patch.categoryName },
                { strict: true }
              );
            }
          }
          const nextDesc = patch.description?.trim() ? patch.description.trim() : String(ruleRow.description);
          const nextTags =
            patch.tags !== undefined
              ? await ensureTagsInBook(
                  tx,
                  bookId,
                  mergeTransactionTags(prevRuleTags, patch.tags, patch.tagsMode ?? "replace")
                )
              : prevRuleTags;

          await tx.run(
            "UPDATE recurring_rules SET description=$1, category_id=$2, tags_json=$3 WHERE id=$4 AND book_id=$5",
            [nextDesc, nextCategoryId, JSON.stringify(nextTags), ruleId, bookId]
          );

          const prevKeys = new Set(prevRuleTags.map((t) => t.toLowerCase()));
          const addedTags = nextTags.filter((t) => !prevKeys.has(t.toLowerCase()));
          let propagatedCount = 0;
          if (addedTags.length > 0) {
            const linkedRows = await tx.query<Record<string, unknown>>(
              "SELECT * FROM transactions WHERE book_id = $1 AND recurrence_group_id = $2",
              [bookId, ruleId]
            );
            for (const lr of linkedRows) {
              const sib = mapTransaction(lr, todayIso);
              const merged = mergeTransactionTags(sib.tags, addedTags, "add");
              if (merged.length !== sib.tags.length) {
                await tx.run(
                  isAi
                    ? "UPDATE transactions SET tags_json=$1, ai_modified_at=$2 WHERE id=$3"
                    : "UPDATE transactions SET tags_json=$1, classification_edited_by_user=1 WHERE id=$2",
                  isAi ? [JSON.stringify(merged), now, sib.id] : [JSON.stringify(merged), sib.id]
                );
                propagatedCount += 1;
              }
            }
          }

          const syntheticTx: Transaction = {
            id: txId,
            bookId,
            accountId: String(ruleRow.account_id),
            kind: ruleRow.kind === "income" ? "income" : "expense",
            status: "pending",
            statusManual: false,
            description: nextDesc,
            amountCents: Number(ruleRow.amount_cents),
            date: `${ym}-${String(Math.min(28, Math.max(1, Number(ruleRow.day_of_month) || 1))).padStart(2, "0")}`,
            categoryId: nextCategoryId,
            tags: nextTags,
            isPix: Boolean(Number(ruleRow.is_pix || 0)),
            refunded: false,
            recurrenceGroupId: ruleId,
            recurrenceActive: Boolean(Number(ruleRow.active ?? 1)),
            aiCreated: String(ruleRow.source) === "ai",
            userCorrected: false,
            classificationEditedByUser: !isAi,
            source: (ruleRow.source === "ai" || ruleRow.source === "open_finance" ? ruleRow.source : "manual") as TransactionSource,
            createdAt: String(ruleRow.created_at),
          };
          return { transaction: syntheticTx, propagatedCount, logId: undefined, summary: undefined, bookId: book.id };
        }

        if (!existingRow) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        const existing = mapTransaction(existingRow, todayIso);

        const hasFinancialPatch =
          patch.amountCents !== undefined ||
          patch.date !== undefined ||
          patch.accountId !== undefined ||
          patch.isPix !== undefined ||
          patch.status !== undefined;
        const hasClassificationPatch =
          patch.description !== undefined ||
          Boolean(patch.restoreBankDescription) ||
          patch.categoryId !== undefined ||
          patch.categoryName !== undefined ||
          patch.tags !== undefined;

        if (existing.source === "open_finance" && hasFinancialPatch) {
          throw new LedgerError(
            "Dados bancários de lançamentos do Open Finance são imutáveis (ADR-0007/ADR-0012). Apenas descrição, Categoria e Etiquetas podem ser editadas.",
            403
          );
        }

        if (isAi) {
          if (hasFinancialPatch) {
            const requiresConfirmation =
              existing.source === "manual" || !existing.aiCreated || existing.userCorrected || existing.refunded;
            if (requiresConfirmation && !actor.confirmedInChat) {
              throw new LedgerError(
                "Este lançamento foi criado manualmente ou já foi corrigido/estornado pela pessoa. Peça confirmação explícita ('sim') no chat do Grok antes de prosseguir (ADR-0005).",
                409,
                { requiresConfirmationInChat: true, transactionId: txId }
              );
            }
          } else if (hasClassificationPatch) {
            const requiresClassificationConfirmation =
              Boolean(existing.classificationEditedByUser) || existing.refunded;
            if (requiresClassificationConfirmation && !actor.confirmedInChat) {
              throw new LedgerError(
                "A classificação deste lançamento já foi editada ou estornada pela pessoa. Peça confirmação explícita ('sim') no chat do Grok antes de prosseguir (ADR-0005/ADR-0012).",
                409,
                { requiresConfirmationInChat: true, transactionId: txId }
              );
            }
          }
        }

        const nextAmount = patch.amountCents ?? existing.amountCents;
        const nextAcc = patch.accountId ?? existing.accountId;
        await assertAccountInBook(tx, bookId, existing.accountId);
        await assertAccountInBook(tx, bookId, nextAcc);

        let nextCategoryId: string | null = existing.categoryId ?? null;
        if (patch.categoryId !== undefined) {
          if (patch.categoryId === null || patch.categoryId === "") {
            nextCategoryId = null;
          } else {
            await assertCategoryInBook(tx, bookId, patch.categoryId);
            nextCategoryId = patch.categoryId;
          }
        } else if (patch.categoryName !== undefined) {
          if (patch.categoryName === null || patch.categoryName.trim() === "") {
            nextCategoryId = null;
          } else {
            nextCategoryId = await resolveCategoryByRef(
              tx,
              bookId,
              { categoryName: patch.categoryName },
              { strict: true }
            );
          }
        }

        const preservedBankDesc =
          existing.source === "open_finance"
            ? existing.bankDescription || existing.description
            : existing.bankDescription ?? null;
        const nextDesc = patch.restoreBankDescription
          ? preservedBankDesc || existing.description
          : patch.description?.trim()
            ? patch.description.trim()
            : existing.description;
        const nextDate = patch.date ?? existing.date;

        const nextTags =
          patch.tags !== undefined
            ? await ensureTagsInBook(
                tx,
                bookId,
                mergeTransactionTags(existing.tags, patch.tags, patch.tagsMode ?? "replace")
              )
            : sanitizeUserTags(existing.tags);
        const nextIsPix = patch.isPix ?? existing.isPix;
        const nextStatus = patch.status ?? (nextDate <= todayIso ? "realized" : "pending");
        const nextStatusManual = patch.status !== undefined ? 1 : existing.statusManual ? 1 : 0;

        if (existing.source === "open_finance") {
          if (isAi) {
            await tx.run(
              `UPDATE transactions
               SET description=$1, bank_description=$2, category_id=$3, tags_json=$4, ai_modified_at=$5
               WHERE id=$6`,
              [nextDesc, preservedBankDesc, nextCategoryId, JSON.stringify(nextTags), now, txId]
            );
          } else {
            await tx.run(
              `UPDATE transactions
               SET description=$1, bank_description=$2, category_id=$3, tags_json=$4, classification_edited_by_user=1
               WHERE id=$5`,
              [nextDesc, preservedBankDesc, nextCategoryId, JSON.stringify(nextTags), txId]
            );
          }
        } else if (isAi) {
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
          const nextClassificationEdited =
            hasClassificationPatch || existing.classificationEditedByUser ? 1 : 0;
          await tx.run(
            `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, status=$8, status_manual=$9, user_corrected=1, classification_edited_by_user=$10 WHERE id=$11`,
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
              nextClassificationEdited,
              txId,
            ]
          );
        }

        if (hasFinancialPatch) {
          await syncAccountBalances(tx, bookId);
        }

        // Propagação automática de novas Etiquetas para todos os meses anteriores e seguintes
        // do mesmo Parcelamento ou Recorrência (manual, IA, recurring_rules e Open Finance)
        const prevTagKeys = new Set(existing.tags.map((t) => t.toLowerCase()));
        const addedTags = nextTags.filter((t) => !prevTagKeys.has(t.toLowerCase()));
        const propagatedBefore: Array<{ id: string; tags: string[] }> = [];
        let propagatedCount = 0;

        if (
          addedTags.length > 0 &&
          (existing.installmentGroupId ||
            (existing.installmentTotal != null && existing.installmentTotal > 1) ||
            existing.recurrenceGroupId ||
            existing.source === "open_finance")
        ) {
          const candidateRows = await tx.query<Record<string, unknown>>(
            "SELECT * FROM transactions WHERE book_id = $1 AND kind = $2 AND id <> $3",
            [bookId, existing.kind, txId]
          );
          const candidates = candidateRows.map((r) => mapTransaction(r, todayIso));
          const siblingIds = findSeriesSiblingIds(existing, candidates);
          if (siblingIds.length > 0) {
            const candById = new Map(candidates.map((c) => [c.id, c]));
            for (const sibId of siblingIds) {
              const sib = candById.get(sibId);
              if (!sib) continue;
              if (isAi && !actor.confirmedInChat && (sib.classificationEditedByUser || sib.refunded)) {
                continue;
              }
              const mergedSibTags = mergeTransactionTags(sib.tags, addedTags, "add");
              if (mergedSibTags.length === sib.tags.length) continue;
              propagatedBefore.push({ id: sib.id, tags: sib.tags });
              if (isAi) {
                await tx.run(
                  "UPDATE transactions SET tags_json=$1, ai_modified_at=$2 WHERE id=$3",
                  [JSON.stringify(mergedSibTags), now, sib.id]
                );
              } else {
                await tx.run(
                  "UPDATE transactions SET tags_json=$1, classification_edited_by_user=1 WHERE id=$2",
                  [JSON.stringify(mergedSibTags), sib.id]
                );
              }
              propagatedCount += 1;
            }
          }

          if (existing.recurrenceGroupId) {
            const ruleRow = await tx.get<Record<string, unknown>>(
              "SELECT id, tags_json FROM recurring_rules WHERE id = $1 AND book_id = $2",
              [existing.recurrenceGroupId, bookId]
            );
            if (ruleRow) {
              const curRuleTags = sanitizeUserTags(JSON.parse(String(ruleRow.tags_json || "[]")) as string[]);
              const nextRuleTags = mergeTransactionTags(curRuleTags, addedTags, "add");
              if (nextRuleTags.length !== curRuleTags.length) {
                await tx.run("UPDATE recurring_rules SET tags_json=$1 WHERE id=$2", [
                  JSON.stringify(nextRuleTags),
                  String(ruleRow.id),
                ]);
              }
            }
          }
        }

        const updatedRow = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
        const updated = mapTransaction(updatedRow!, todayIso);

        let logId: string | undefined;
        let summary: string | undefined;
        if (isAi) {
          logId = newId("ailog");
          const classificationOnly = !hasFinancialPatch;
          const propSuffix = propagatedCount > 0 ? ` (+${propagatedCount} da mesma série)` : "";
          summary = classificationOnly
            ? `Classificou lançamento '${nextDesc}'${propSuffix}`
            : `Alterou lançamento '${nextDesc}' para R$ ${formatBRLShort(nextAmount)}${propSuffix}`;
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
              JSON.stringify({
                action: "revert_transaction",
                classificationOnly,
                before: existing,
                ...(propagatedBefore.length > 0 ? { propagatedBefore } : {}),
              }),
              now,
            ]
          );
        }

        return { transaction: updated, propagatedCount, logId, summary, bookId: book.id };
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

      return {
        transaction: out.transaction,
        propagatedCount: out.propagatedCount,
        logId: out.logId,
        summary: out.summary,
      };
    },

    async setTransactionInternalTransfer(
      userId: string,
      bookId: string,
      txId: string,
      override: InternalTransferOverride | null
    ): Promise<{ transaction: Transaction }> {
      await db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          `SELECT t.id, t.kind, a.type as account_type
           FROM transactions t
           JOIN accounts a ON a.id = t.account_id
           WHERE t.id = $1 AND t.book_id = $2`,
          [txId, bookId]
        );
        if (!row) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
        if (String(row.kind) === "transfer") {
          throw new LedgerError("Transferências manuais já são tratadas como transferências.", 400);
        }
        if (String(row.account_type) === "card") {
          throw new LedgerError("Compras no cartão não podem ser marcadas como transferência interna.", 400);
        }
        // ADR-0009: permite reclassificar lançamento Open Finance preservando valor, data e descrição imutáveis
        await tx.run("UPDATE transactions SET internal_transfer_override = $1 WHERE id = $2", [override, txId]);
      });

      const state = await computeBookState(db, bookId);
      const updated = state.allTransactions.find((t) => t.id === txId);
      if (!updated) throw new LedgerError("Lançamento não encontrado neste livro.", 404);
      return { transaction: updated };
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
     * Com `toggleIfAlreadyRefunded: true` (atalho 1 clique no app) e sem valor/data parciais,
     * desfaz os créditos de estorno quando o lançamento já está estornado.
     */
    async refundTransaction(
      userId: string,
      bookId: string,
      txId: string,
      input?: { amountCents?: number; date?: string; description?: string; toggleIfAlreadyRefunded?: boolean },
      actor: Actor = { kind: "human" }
    ): Promise<{ original: Transaction; refundTransaction?: Transaction; logId?: string; summary?: string }> {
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

        if (
          !isAi &&
          input?.toggleIfAlreadyRefunded &&
          orig.refunded &&
          input.amountCents === undefined &&
          input.date === undefined
        ) {
          await tx.run("DELETE FROM transactions WHERE refund_of_tx_id = $1 AND book_id = $2", [txId, bookId]);
          await tx.run("UPDATE transactions SET refunded = 0, user_corrected = 1 WHERE id = $1", [txId]);
          await syncAccountBalances(tx, bookId);
          const restored = await tx.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
          return {
            original: mapTransaction(restored!, todayIso),
            refundTransaction: undefined as Transaction | undefined,
            logId: undefined as string | undefined,
            summary: undefined as string | undefined,
            bookId: book.id,
          };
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
          refundTransaction: mapTransaction(refundRow!, todayIso) as Transaction | undefined,
          logId,
          summary,
          bookId: book.id,
        };
      });

      if (isAi && out.summary && out.refundTransaction) {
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
        const now = new Date().toISOString();
        await tx.run(
          "UPDATE transactions SET recurrence_active = 0 WHERE book_id = $1 AND recurrence_group_id = $2",
          [bookId, groupId]
        );
        await tx.run(
          "DELETE FROM transactions WHERE book_id = $1 AND recurrence_group_id = $2 AND (date > $3 OR (external_id LIKE 'pluggy_rec:%' AND status = 'pending'))",
          [bookId, groupId, today]
        );
        if (groupId.startsWith("rec_of:")) {
          await tx.run(
            `INSERT INTO open_finance_suppressed_recurrences (book_id, recurrence_group_id, suppressed_at)
             VALUES ($1, $2, $3)
             ON CONFLICT(book_id, recurrence_group_id) DO UPDATE SET suppressed_at = excluded.suppressed_at`,
            [bookId, groupId, now]
          );
        }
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

    async getInvoices(
      userId: string,
      bookId: string,
      cycleOrOpts: string | { paymentMonth?: string; competenceMonth?: string; cycle?: string }
    ): Promise<InvoiceCycle[]> {
      await assertBookOwner(db, userId, bookId);
      if (typeof cycleOrOpts === "string") {
        const state = await computeBookState(db, bookId, { cycleKey: cycleOrOpts });
        return state.invoices;
      }
      if (cycleOrOpts.cycle) {
        const state = await computeBookState(db, bookId, { cycleKey: cycleOrOpts.cycle });
        return state.invoices;
      }
      const targetYm = cycleOrOpts.paymentMonth ?? cycleOrOpts.competenceMonth ?? getTodayIso().slice(0, 7);
      const filterBy: "paymentMonth" | "competenceMonth" = cycleOrOpts.competenceMonth
        ? "competenceMonth"
        : "paymentMonth";
      const [yStr, mStr] = targetYm.split("-");
      const state = await computeBookState(db, bookId, {
        year: Number(yStr),
        month: Number(mStr),
        cycleKey: targetYm,
        expandUntilYm: shiftYearMonth(targetYm, 1),
      });

      const candidateOffsets = [-1, 0, 1];
      return state.cards.map((card) => {
        for (const off of candidateOffsets) {
          const ck = shiftYearMonth(targetYm, off);
          const inv = state.buildCardCycle(card, ck);
          if (inv[filterBy] === targetYm) return inv;
        }
        return state.buildCardCycle(card, targetYm);
      });
    },

    /**
     * Visão de Competência de um mês YYYY-MM:
     * - Receitas alocadas pelo competenceOffsetMonths (auto-detectando -1 para salário nos dias 1-10)
     * - Despesas à vista em conta corrente / carteira do mês
     * - Faturas de cartão cujo competenceMonth (ponto médio [periodStart, periodEnd]) == YYYY-MM
     */
    async getCompetenceOverview(userId: string, bookId: string, year: number, month: number) {
      const book = await assertBookOwner(db, userId, bookId);
      const targetYm = `${year}-${String(month).padStart(2, "0")}`;
      const [state, categoriesR] = await Promise.all([
        computeBookState(db, bookId, {
          year,
          month,
          cycleKey: targetYm,
          expandUntilYm: shiftYearMonth(targetYm, 2),
        }),
        db.query<Record<string, unknown>>("SELECT * FROM categories WHERE book_id = $1 ORDER BY name ASC", [bookId]),
      ]);

      const categories: Category[] = categoriesR.map((c) => ({
        id: String(c.id),
        bookId: String(c.book_id),
        name: String(c.name),
        color: String(c.color),
        icon: String(c.icon),
      }));
      const accountTypeById = new Map(state.accounts.map((a) => [a.id, a.type]));

      const invoices = state.cards.map((card) => {
        for (const off of [-1, 0, 1]) {
          const inv = state.buildCardCycle(card, shiftYearMonth(targetYm, off));
          if (inv.competenceMonth === targetYm) return inv;
        }
        return state.buildCardCycle(card, targetYm);
      });

      const activeTxs = state.allTransactions.filter((t) => !isTransactionNeutralizedInView(t, "all"));

      const competenceIncomes = activeTxs.filter((t) => {
        if (t.kind !== "income" || t.refundOfTransactionId) return false;
        if (accountTypeById.get(t.accountId) === "card") return false;
        const offset = resolveIncomeCompetenceOffset(t);
        const compYm = shiftYearMonth(t.date.slice(0, 7), offset);
        return compYm === targetYm;
      });

      const checkingExpenses = activeTxs.filter((t) => {
        if (accountTypeById.get(t.accountId) === "card") return false;
        if (!t.date.startsWith(targetYm)) return false;
        if (t.kind === "expense") {
          return !(t.refunded && !state.hasLinkedRefund.has(t.id));
        }
        return t.kind === "income" && Boolean(t.refundOfTransactionId);
      });

      const incomeCents = competenceIncomes.reduce((s, t) => s + t.amountCents, 0);
      const checkingExpensesCents = Math.max(
        0,
        checkingExpenses.reduce((s, t) => s + (t.kind === "expense" ? t.amountCents : -t.amountCents), 0)
      );
      const cardInvoicesOfficialCents = invoices.reduce((s, inv) => s + inv.officialTotalCents, 0);
      const cardInvoicesManualForecastCents = invoices.reduce((s, inv) => s + inv.manualForecastCents, 0);
      const cardInvoicesProjectedCents = invoices.reduce((s, inv) => s + inv.projectedTotalCents, 0);

      const totalExpensesOfficialCents = checkingExpensesCents + cardInvoicesOfficialCents;
      const totalExpensesProjectedCents = checkingExpensesCents + cardInvoicesProjectedCents;
      const netProjectedCents = incomeCents - totalExpensesProjectedCents;

      const transactions = [
        ...competenceIncomes,
        ...checkingExpenses,
        ...invoices.flatMap((inv) => inv.transactions),
      ].sort((a, b) => b.date.localeCompare(a.date));

      return {
        book,
        year,
        month,
        competenceMonth: targetYm,
        incomeCents,
        checkingExpensesCents,
        cardInvoicesOfficialCents,
        cardInvoicesManualForecastCents,
        cardInvoicesProjectedCents,
        totalExpensesOfficialCents,
        totalExpensesProjectedCents,
        netProjectedCents,
        patrimony: state.patrimony,
        accounts: state.accounts,
        reserves: state.reserves,
        invoices,
        categories,
        transactions,
      };
    },

    /**
     * Projeção de Fluxo de Caixa (Caixa — paymentMonth) mês a mês, 100% calculada no servidor.
     */
    async getCashFlowProjection(
      userId: string,
      bookId: string,
      opts?: { startMonth?: string; months?: number }
    ): Promise<CashFlowProjection> {
      const book = await assertBookOwner(db, userId, bookId);
      const todayIso = getTodayIso();
      const currentYm = todayIso.slice(0, 7);
      const startMonth = opts?.startMonth ?? shiftYearMonth(currentYm, 1);
      const monthCount = Math.min(24, Math.max(1, Math.trunc(opts?.months ?? 6)));
      const endMonth = shiftYearMonth(startMonth, monthCount - 1);

      const [curY, curM] = currentYm.split("-").map(Number);
      const state = await computeBookState(db, bookId, {
        year: curY,
        month: curM,
        cycleKey: currentYm,
        todayIso,
        expandUntilYm: shiftYearMonth(endMonth, 2),
      });

      const accountTypeById = new Map(state.accounts.map((a) => [a.id, a.type]));
      const activeTxs = state.allTransactions.filter((t) => !isTransactionNeutralizedInView(t, "all"));

      // Saldo inicial de caixa no início de startMonth:
      // Se startMonth > currentYm, parte da liquidez projetada ao fim do mês atual (ou acumula meses intermediários).
      // Se startMonth == currentYm, parte da liquidez atual (efetivada) + pendentes anteriores.
      let runningBalanceCents = state.patrimony.projectedLiquidityCents;
      if (startMonth <= currentYm) {
        runningBalanceCents = state.patrimony.liquidityCents;
      }

      const buildMonthCashFlow = (ym: string, startingBalanceCents: number): CashFlowProjectionMonth => {
        const isCurrent = ym === currentYm;

        const monthInvoices: CashFlowProjectionInvoice[] = state.cards.map((card) => {
          let chosen = state.buildCardCycle(card, ym);
          for (const off of [-1, 0, 1]) {
            const inv = state.buildCardCycle(card, shiftYearMonth(ym, off));
            if (inv.paymentMonth === ym) {
              chosen = inv;
              break;
            }
          }
          // Se a fatura já foi paga no mês atual, não entra novamente como saída pendente de caixa
          const isAlreadyPaid = isCurrent && chosen.status === "paid";
          const officialTotalCents = isAlreadyPaid ? 0 : chosen.status === "paid" ? 0 : Math.max(0, chosen.officialTotalCents - chosen.paidCents);
          const manualForecastCents = isAlreadyPaid ? 0 : chosen.manualForecastCents;
          const projectedTotalCents = officialTotalCents + manualForecastCents;
          return {
            cardId: chosen.cardId,
            cardName: chosen.cardName,
            cycleKey: chosen.cycleKey,
            paymentMonth: chosen.paymentMonth,
            competenceMonth: chosen.competenceMonth,
            closingDate: chosen.periodEnd,
            dueDate: chosen.dueDate,
            status: chosen.status,
            officialTotalCents,
            unlistedOpenFinanceCents: chosen.unlistedOpenFinanceCents,
            manualForecastCents,
            projectedTotalCents,
          };
        });

        const cashMonthTxs = activeTxs.filter((t) => {
          if (accountTypeById.get(t.accountId) === "card") return false;
          if (!t.date.startsWith(ym)) return false;
          // No mês atual, só conta pendentes (efetivados já estão refletidos em liquidityCents)
          if (isCurrent && t.status === "realized") return false;
          return true;
        });

        const incomeCents = cashMonthTxs
          .filter((t) => t.kind === "income" && !t.refundOfTransactionId)
          .reduce((s, t) => s + t.amountCents, 0);

        const checkingExpensesCents = Math.max(
          0,
          cashMonthTxs.reduce((s, t) => {
            if (t.kind === "expense") {
              if (t.refunded && !state.hasLinkedRefund.has(t.id)) return s;
              return s + t.amountCents;
            }
            if (t.kind === "income" && t.refundOfTransactionId) {
              return s - t.amountCents;
            }
            return s;
          }, 0)
        );

        const invoicesOfficialCents = monthInvoices.reduce((s, i) => s + i.officialTotalCents, 0);
        const invoicesManualForecastCents = monthInvoices.reduce((s, i) => s + i.manualForecastCents, 0);
        const invoicesProjectedCents = monthInvoices.reduce((s, i) => s + i.projectedTotalCents, 0);
        const totalExpensesCents = invoicesProjectedCents + checkingExpensesCents;
        const netCents = incomeCents - totalExpensesCents;
        const endingBalanceCents = startingBalanceCents + netCents;

        return {
          month: ym,
          startingBalanceCents,
          incomeCents,
          invoicesOfficialCents,
          invoicesManualForecastCents,
          invoicesProjectedCents,
          checkingExpensesCents,
          totalExpensesCents,
          netCents,
          endingBalanceCents,
          invoices: monthInvoices,
        };
      };

      // Se startMonth > currentYm + 1, avança o saldo pelos meses intermediários
      if (startMonth > shiftYearMonth(currentYm, 1)) {
        let mid = shiftYearMonth(currentYm, 1);
        for (let g = 0; g < 24 && mid < startMonth; g++) {
          runningBalanceCents = buildMonthCashFlow(mid, runningBalanceCents).endingBalanceCents;
          mid = shiftYearMonth(mid, 1);
        }
      }

      const months: CashFlowProjectionMonth[] = [];
      let ymCursor = startMonth;
      for (let i = 0; i < monthCount; i++) {
        const entry = buildMonthCashFlow(ymCursor, runningBalanceCents);
        months.push(entry);
        runningBalanceCents = entry.endingBalanceCents;
        ymCursor = shiftYearMonth(ymCursor, 1);
      }

      let lowestMonth: { month: string; endingBalanceCents: number } | null = null;
      let highestMonth: { month: string; endingBalanceCents: number } | null = null;
      for (const m of months) {
        if (!lowestMonth || m.endingBalanceCents < lowestMonth.endingBalanceCents) {
          lowestMonth = { month: m.month, endingBalanceCents: m.endingBalanceCents };
        }
        if (!highestMonth || m.endingBalanceCents > highestMonth.endingBalanceCents) {
          highestMonth = { month: m.month, endingBalanceCents: m.endingBalanceCents };
        }
      }

      return {
        book: { id: book.id, name: book.name },
        startMonth,
        months,
        lowestMonth,
        highestMonth,
        finalEndingBalanceCents: months.length > 0 ? months[months.length - 1].endingBalanceCents : runningBalanceCents,
      };
    },

    async listRecurringRules(userId: string, bookId: string): Promise<RecurringRule[]> {
      await assertBookOwner(db, userId, bookId);
      const rows = await db.query<Record<string, unknown>>(
        "SELECT * FROM recurring_rules WHERE book_id = $1 AND active = 1 ORDER BY created_at ASC",
        [bookId]
      );
      return rows.map(mapRecurringRule);
    },

    async createRecurringRule(
      userId: string,
      bookId: string,
      input: {
        accountId?: string;
        accountName?: string;
        kind: "income" | "expense";
        description: string;
        amountCents: number;
        dayOfMonth: number;
        startDate: string;
        endDate?: string | null;
        categoryId?: string | null;
        categoryName?: string | null;
        tags?: string[];
        isPix?: boolean;
        competenceOffsetMonths?: number;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ rule: RecurringRule; summary: string }> {
      const now = new Date().toISOString();
      const source: TransactionSource = actor.kind === "ai" ? "ai" : "manual";
      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const acc = await resolveAccountByRef(tx, bookId, {
          accountId: input.accountId,
          accountName: input.accountName,
        });
        const resolvedCategoryId = await resolveCategoryByRef(tx, bookId, {
          categoryId: input.categoryId,
          categoryName: input.categoryName,
        });
        const id = newId("rrule");
        const compOffset =
          input.competenceOffsetMonths !== undefined
            ? input.competenceOffsetMonths
            : resolveIncomeCompetenceOffset({
                kind: input.kind,
                date: input.startDate,
                description: input.description,
              });
        await tx.run(
          `INSERT INTO recurring_rules (
             id, book_id, account_id, kind, description, amount_cents, day_of_month,
             start_date, end_date, category_id, tags_json, is_pix, competence_offset_months,
             active, source, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1,$14,$15)`,
          [
            id,
            bookId,
            acc.id,
            input.kind,
            input.description,
            input.amountCents,
            Math.min(31, Math.max(1, Math.trunc(input.dayOfMonth))),
            input.startDate.slice(0, 10),
            input.endDate ? input.endDate.slice(0, 10) : null,
            resolvedCategoryId,
            JSON.stringify(input.tags ?? []),
            input.isPix ? 1 : 0,
            compOffset,
            source,
            now,
          ]
        );
        const row = await tx.get<Record<string, unknown>>("SELECT * FROM recurring_rules WHERE id = $1", [id]);
        const rule = mapRecurringRule(row!);
        const summary = `Criou recorrência '${rule.description}' (${rule.kind === "income" ? "+" : "-"} R$ ${formatBRLShort(rule.amountCents)} dia ${rule.dayOfMonth}) em ${acc.name}`;
        if (actor.kind === "ai") {
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'recurring_rule',$7,$8,0,$9)`,
            [
              newId("ailog"),
              userId,
              bookId,
              book.name,
              actor.toolName ?? "criar_recorrencia",
              summary,
              rule.id,
              JSON.stringify({ action: "create_recurring_rule", rule }),
              now,
            ]
          );
        }
        return { rule, summary };
      });
      return out;
    },

    async deleteRecurringRule(
      userId: string,
      bookId: string,
      ruleId: string,
      actor: Actor = { kind: "human" }
    ): Promise<{ summary: string }> {
      const now = new Date().toISOString();
      return db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const row = await tx.get<Record<string, unknown>>(
          "SELECT * FROM recurring_rules WHERE id = $1 AND book_id = $2",
          [ruleId, bookId]
        );
        if (!row) throw new LedgerError("Recorrência não encontrada.", 404);
        const rule = mapRecurringRule(row);
        await tx.run("UPDATE recurring_rules SET active = 0 WHERE id = $1", [ruleId]);
        const summary = `Encerrou recorrência '${rule.description}' no livro ${book.name}`;
        if (actor.kind === "ai") {
          await tx.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,'recurring_rule',$7,$8,0,$9)`,
            [
              newId("ailog"),
              userId,
              bookId,
              book.name,
              actor.toolName ?? "apagar_recorrencia",
              summary,
              rule.id,
              JSON.stringify({ action: "delete_recurring_rule", rule }),
              now,
            ]
          );
        }
        return { summary };
      });
    },

    /**
     * Pagar Fatura (ADR-0002 + Q1/Q8): transferência real Conta pagadora -> Cartão.
     * Suporta pagamento total, parcial ou antecipado, de qualquer CC ou Carteira do Livro, sem duplicar despesa.
     */
    async payInvoice(
      userId: string,
      bookId: string,
      input: {
        cardId?: string;
        cardName?: string;
        cycleKey: string;
        sourceAccountId?: string;
        sourceAccountName?: string;
        amountCents?: number;
        date?: string;
      },
      actor: Actor = { kind: "human" }
    ): Promise<{ paymentId: string; invoice: InvoiceCycle; summary: string }> {
      const now = new Date().toISOString();
      const todayIso = getTodayIso();

      const out = await db.withTransaction(async (tx) => {
        const book = await assertBookOwner(tx, userId, bookId);
        const card = await resolveAccountByRef(tx, bookId, {
          accountId: input.cardId,
          accountName: input.cardName,
          filterType: "card",
        });

        let sourceAcc: Account;
        if (input.sourceAccountId || input.sourceAccountName) {
          sourceAcc = await resolveAccountByRef(tx, bookId, {
            accountId: input.sourceAccountId,
            accountName: input.sourceAccountName,
          });
        } else {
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
          sourceAcc = await assertAccountInBook(tx, bookId, anyCc.id);
        }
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
        checkingAccountId?: string;
        checkingAccountName?: string;
        goalCents: number;
        goalDate?: string | null;
        cdiAnnualPct: number;
        mode: ReserveMode;
      }
    ): Promise<Reserve> {
      await assertBookOwner(db, userId, bookId);
      const checking = await resolveAccountByRef(db, bookId, {
        accountId: input.checkingAccountId,
        accountName: input.checkingAccountName,
        filterType: "checking",
      });
      const id = newId("res");
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO reserves (id, book_id, checking_account_id, name, balance_cents, yield_gain_cents, goal_cents, goal_date, cdi_annual_pct, mode, created_at)
         VALUES ($1,$2,$3,$4,0,0,$5,$6,$7,$8,$9)`,
        [id, bookId, checking.id, input.name, input.goalCents, input.goalDate ?? null, input.cdiAnnualPct, input.mode, now]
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
      reserveIdOrName: string,
      input: { action: "aporte" | "resgate"; amountCents: number; date?: string }
    ): Promise<{ reserve: Reserve; transactionId: string }> {
      return db.withTransaction(async (tx) => {
        await assertBookOwner(tx, userId, bookId);
        const res = await resolveReserveByRef(tx, bookId, reserveIdOrName);
        await assertAccountInBook(tx, bookId, res.checkingAccountId);

        if (input.action === "resgate" && input.amountCents > res.balanceCents) {
          throw new LedgerError("Valor acima do saldo disponível na Reserva.", 400);
        }

        const nextReserveBal =
          input.action === "aporte" ? res.balanceCents + input.amountCents : res.balanceCents - input.amountCents;
        await tx.run("UPDATE reserves SET balance_cents = $1 WHERE id = $2", [nextReserveBal, res.id]);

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
            res.id,
            input.action,
            status,
            `${input.action === "aporte" ? "Aporte" : "Resgate"} · ${res.name}`,
            input.amountCents,
            dt,
            now,
          ]
        );
        await syncAccountBalances(tx, bookId);
        const updated = await tx.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [res.id]);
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

    ...createLedgerAiSeam({
      db,
      eventBus,
      deleteBookTx,
      deleteBankTx,
      deleteAccountTx,
      deleteReserveTx,
    }),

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

    ...createLedgerOpenFinanceSeam({
      db,
      eventBus,
      clock: opts?.clock,
      mapTransaction,
      computeBookState,
      syncAccountBalances,
    }),
  };
}

export type Ledger = ReturnType<typeof createLedger>;

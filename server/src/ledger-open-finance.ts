import { sanitizeUserTags, type Account, type AccountType, type Transaction } from "@folio/shared";
import type { DbClient, DbExecutor } from "./db.js";
import { newId, type AiEventBus } from "./auth.js";
import {
  classifyExternalPositions,
  classifyOpenFinanceTransaction,
  detectBillForecastDeltaMonths,
  findSeriesSiblingIds,
  planRecurringExpenseProjections,
  resolveCardMetadataUpdate,
  resolveEffectiveCardDates,
  resolveOfficialBills,
  selectForecastReconciliationCandidate,
  systemClock,
  type ClockPort,
  type LedgerOpenFinanceSeam,
  type OpenFinanceAccountOutcome,
  type OpenFinanceAccountRef,
  type OpenFinanceAccountSnapshot,
  type OpenFinanceApplyResult,
  type OpenFinanceItemPositionsSnapshot,
  type OpenFinanceSyncPayload,
  type OpenFinanceTargetAccount,
  type ResolvedOfficialBill,
} from "./open-finance-rules.js";

export interface LedgerOpenFinanceDeps {
  db: DbClient;
  eventBus: AiEventBus;
  clock?: ClockPort;
  mapTransaction: (row: Record<string, unknown>, todayIso: string) => Transaction;
  computeBookState: (exec: DbExecutor, bookId: string) => Promise<{ accounts: Account[] }>;
  syncAccountBalances: (exec: DbExecutor, bookId: string) => Promise<Account[]>;
}

function formatBRLShort(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/**
 * Implementation interna (privada ao Module Ledger) da Seam Open Finance ↔ Ledger.
 * Centraliza 100% das leituras e escritas contábeis em transações atômicas por Livro.
 */
export function createLedgerOpenFinanceSeam(deps: LedgerOpenFinanceDeps): LedgerOpenFinanceSeam {
  const { db, eventBus, mapTransaction, computeBookState, syncAccountBalances } = deps;
  const clock = deps.clock ?? systemClock;

  return {
    async inspectOpenFinanceTargets(
      userId: string,
      refs?: readonly OpenFinanceAccountRef[]
    ): Promise<readonly OpenFinanceTargetAccount[]> {
      if (refs && refs.length === 0) return [];

      const rows = await db.query<Record<string, unknown>>(
        `SELECT a.id AS account_id, a.name AS account_name, a.type AS account_type, a.bank_id,
                b.id AS book_id, b.name AS book_name
         FROM accounts a
         INNER JOIN books b ON b.id = a.book_id
         WHERE b.user_id = $1`,
        [userId]
      );

      const allowed = refs ? new Set(refs.map((r) => `${r.bookId}::${r.accountId}`)) : null;
      const out: OpenFinanceTargetAccount[] = [];
      for (const r of rows) {
        const bookId = String(r.book_id);
        const accountId = String(r.account_id);
        if (allowed && !allowed.has(`${bookId}::${accountId}`)) continue;
        out.push({
          bookId,
          bookName: String(r.book_name),
          bankId: r.bank_id ? String(r.bank_id) : null,
          accountId,
          accountName: String(r.account_name),
          accountType: String(r.account_type) as AccountType,
        });
      }
      return out;
    },

    async applyOpenFinanceSync(payload: OpenFinanceSyncPayload): Promise<OpenFinanceApplyResult> {
      const { userId } = payload;
      const nowDate = payload.syncedAt ? new Date(payload.syncedAt) : clock.now();
      const syncedAt = payload.syncedAt ?? nowDate.toISOString();
      const todayIso = syncedAt.slice(0, 10);

      let syncedAccounts = 0;
      let importedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      let deletedCount = 0;
      let reconciledForecastCount = 0;
      const touchedBookIds = new Set<string>();
      const accountOutcomes: OpenFinanceAccountOutcome[] = [];
      const errors: string[] = [];

      // 1. Particiona snapshots de conta por Livro
      const accountsByBook = new Map<string, OpenFinanceAccountSnapshot[]>();
      for (const acc of payload.accounts) {
        const list = accountsByBook.get(acc.bookId) ?? [];
        list.push(acc);
        accountsByBook.set(acc.bookId, list);
      }

      // 2. Particiona snapshots de posições (Reservas / Investimentos) pelo Livro de destino
      const positionsByBook = new Map<string, OpenFinanceItemPositionsSnapshot[]>();
      for (const itemPos of payload.itemPositions ?? []) {
        const bookId = itemPos.mappedAccounts[0]?.bookId;
        if (!bookId) continue;
        const list = positionsByBook.get(bookId) ?? [];
        list.push(itemPos);
        positionsByBook.set(bookId, list);
      }

      // 3. Localiza Livros afetados por revogações (webhook transactions/deleted) com isolamento por userId
      const revokedIds = Array.from(new Set((payload.revokedExternalIds ?? []).filter(Boolean)));
      const revokedByBook = new Map<string, string[]>();
      if (revokedIds.length > 0) {
        for (const extId of revokedIds) {
          const rows = await db.query<{ id: string; book_id: string }>(
            `SELECT t.id, t.book_id
             FROM transactions t
             INNER JOIN books b ON b.id = t.book_id
             WHERE b.user_id = $1
               AND t.external_id = $2
               AND t.source = 'open_finance'
               AND t.user_corrected = 0`,
            [userId, extId]
          );
          for (const row of rows) {
            const list = revokedByBook.get(row.book_id) ?? [];
            list.push(row.id);
            revokedByBook.set(row.book_id, list);
          }
        }
      }

      const bookIds = Array.from(
        new Set([...accountsByBook.keys(), ...positionsByBook.keys(), ...revokedByBook.keys()])
      );

      for (const bookId of bookIds) {
        const bookAccounts = accountsByBook.get(bookId) ?? [];
        const bookPositions = positionsByBook.get(bookId) ?? [];
        const bookRevokedTxIds = revokedByBook.get(bookId) ?? [];

        // Uma única transação atômica por Livro
        await db.withTransaction(async (tx) => {
          const bookRow = await tx.get<{ id: string; name: string }>(
            "SELECT id, name FROM books WHERE id = $1 AND user_id = $2",
            [bookId, userId]
          );
          if (!bookRow) {
            for (const snap of bookAccounts) {
              const msg = `Conta Folio vinculada a "${snap.externalAccountName}" não foi encontrada.`;
              errors.push(msg);
              accountOutcomes.push({
                bookId,
                accountId: snap.accountId,
                externalAccountId: snap.externalAccountId,
                status: "not_found",
                importedCount: 0,
                updatedCount: 0,
                skippedCount: 0,
                reconciledForecastCount: 0,
                error: msg,
              });
            }
            return;
          }

          let bookMutated = false;

          // Fase 1: Revogações de Lançamentos (somente source = 'open_finance' AND user_corrected = 0)
          for (const txId of bookRevokedTxIds) {
            await tx.run(
              "DELETE FROM transactions WHERE id = $1 AND book_id = $2 AND source = 'open_finance' AND user_corrected = 0",
              [txId, bookId]
            );
            deletedCount += 1;
            bookMutated = true;
          }

          // Fase 2: Faturas oficiais, Lançamentos idempotentes, auto-reconciliação e projeção de Recorrências
          const checkingToReconcile: Array<{ accountId: string; realBalanceCents: number }> = [];
          const cardsToUpdate: Array<{
            accountId: string;
            current: {
              limitCents: number | null;
              closingDay: number | null;
              dueDay: number | null;
              last4: string | null;
            };
            snap: OpenFinanceAccountSnapshot;
          }> = [];

          for (const snap of bookAccounts) {
            const accRow = await tx.get<Record<string, unknown>>(
              "SELECT * FROM accounts WHERE id = $1 AND book_id = $2",
              [snap.accountId, bookId]
            );
            if (!accRow) {
              const msg = `Conta Folio vinculada a "${snap.externalAccountName}" não foi encontrada.`;
              errors.push(msg);
              accountOutcomes.push({
                bookId,
                accountId: snap.accountId,
                externalAccountId: snap.externalAccountId,
                status: "not_found",
                importedCount: 0,
                updatedCount: 0,
                skippedCount: 0,
                reconciledForecastCount: 0,
                error: msg,
              });
              continue;
            }

            const accountType = String(accRow.type) as AccountType;
            const currentClosing = accRow.closing_day != null ? Number(accRow.closing_day) : null;
            const currentDue = accRow.due_day != null ? Number(accRow.due_day) : null;
            const { closingDay, dueDay } = resolveEffectiveCardDates(
              currentClosing,
              currentDue,
              snap.cardMeta?.closingDay,
              snap.cardMeta?.dueDay
            );

            // 2a. Faturas oficiais (/bills) para Cartão (undefined = preserva existentes; array = upsert)
            const billCycleByBillId = new Map<string, string>();
            let cardBillsList: ResolvedOfficialBill[] = [];

            if (accountType === "card") {
              if (snap.bills !== undefined) {
                cardBillsList = resolveOfficialBills(snap.bills, closingDay, dueDay);
                for (const bill of cardBillsList) {
                  billCycleByBillId.set(bill.externalBillId, bill.cycleKey);
                  const existingBill = await tx.get<{ id: string }>(
                    "SELECT id FROM open_finance_bills WHERE pluggy_bill_id = $1",
                    [bill.externalBillId]
                  );
                  if (existingBill) {
                    await tx.run(
                      `UPDATE open_finance_bills
                       SET book_id = $1, card_id = $2, cycle_key = $3, due_date = $4, total_cents = $5,
                           minimum_payment_cents = $6, updated_at = $7
                       WHERE id = $8`,
                      [
                        bookId,
                        snap.accountId,
                        bill.cycleKey,
                        bill.dueDate,
                        bill.totalCents,
                        bill.minimumPaymentCents,
                        syncedAt,
                        existingBill.id,
                      ]
                    );
                  } else {
                    await tx.run(
                      `INSERT INTO open_finance_bills
                       (id, book_id, card_id, pluggy_bill_id, cycle_key, due_date, total_cents, minimum_payment_cents, updated_at)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                      [
                        newId("ofb"),
                        bookId,
                        snap.accountId,
                        bill.externalBillId,
                        bill.cycleKey,
                        bill.dueDate,
                        bill.totalCents,
                        bill.minimumPaymentCents,
                        syncedAt,
                      ]
                    );
                  }
                }
              } else {
                const storedBills = await tx.query<{
                  pluggy_bill_id: string;
                  cycle_key: string;
                  due_date: string;
                  total_cents: number;
                  minimum_payment_cents: number | null;
                }>(
                  "SELECT pluggy_bill_id, cycle_key, due_date, total_cents, minimum_payment_cents FROM open_finance_bills WHERE book_id = $1 AND card_id = $2",
                  [bookId, snap.accountId]
                );
                cardBillsList = storedBills.map((b) => ({
                  externalBillId: String(b.pluggy_bill_id),
                  cycleKey: String(b.cycle_key),
                  dueDate: String(b.due_date).slice(0, 10),
                  totalCents: Number(b.total_cents),
                  minimumPaymentCents: b.minimum_payment_cents != null ? Number(b.minimum_payment_cents) : null,
                }));
                for (const b of cardBillsList) {
                  billCycleByBillId.set(b.externalBillId, b.cycleKey);
                }
              }
            }

            const forecastDeltaMonths =
              accountType === "card" ? detectBillForecastDeltaMonths(snap.transactions, billCycleByBillId) : null;

            // 2b. Upsert idempotente de Lançamentos + auto-reconciliação previsto × oficial
            let accImported = 0;
            let accUpdated = 0;
            let accSkipped = 0;
            let accReconciled = 0;

            for (const rawTx of snap.transactions) {
              const classified = classifyOpenFinanceTransaction({
                tx: rawTx,
                accountId: snap.accountId,
                accountType,
                closingDay,
                dueDay,
                billCycleByBillId,
                cardBillsList,
                forecastDeltaMonths,
                fallbackDateIso: todayIso,
              });
              if (!classified) {
                accSkipped += 1;
                continue;
              }

              const existing = await tx.get<Record<string, unknown>>(
                "SELECT id, source, user_corrected, kind, transfer_subtype, destination_account_id, refund_of_tx_id, status, amount_cents, description, bank_description, date, invoice_cycle_key FROM transactions WHERE book_id = $1 AND external_id = $2",
                [bookId, classified.externalId]
              );

              if (existing) {
                // Imutabilidade absoluta de Lançamentos manuais/IA ou corrigidos pelo usuário (ADR-0005 + ADR-0007)
                // Edição de Classificação em Open Finance usa classification_edited_by_user (não trava sync — ADR-0012).
                if (String(existing.source) !== "open_finance" || Number(existing.user_corrected) === 1) {
                  accSkipped += 1;
                  continue;
                }
                const existingKind = String(existing.kind);
                const existingTransferSubtype = existing.transfer_subtype ? String(existing.transfer_subtype) : null;
                const existingDestAcc = existing.destination_account_id ? String(existing.destination_account_id) : null;
                const existingRefundOf = existing.refund_of_tx_id ? String(existing.refund_of_tx_id) : null;
                const existingCycle = existing.invoice_cycle_key ? String(existing.invoice_cycle_key) : null;
                const existingBankDesc = existing.bank_description
                  ? String(existing.bank_description)
                  : String(existing.description);
                const descriptionCustomized =
                  Boolean(existing.bank_description) &&
                  String(existing.description) !== String(existing.bank_description);
                const nextDescription = descriptionCustomized
                  ? String(existing.description)
                  : classified.description;

                const changed =
                  existingKind !== classified.kind ||
                  existingTransferSubtype !== classified.transferSubtype ||
                  existingDestAcc !== classified.destinationAccountId ||
                  existingRefundOf !== classified.refundOfTxId ||
                  String(existing.status) !== classified.status ||
                  Number(existing.amount_cents) !== classified.amountCents ||
                  existingBankDesc !== classified.description ||
                  String(existing.description) !== nextDescription ||
                  String(existing.date) !== classified.date ||
                  existingCycle !== classified.invoiceCycleKey ||
                  !existing.bank_description;

                if (changed) {
                  await tx.run(
                    `UPDATE transactions
                     SET kind = $1, transfer_subtype = $2, destination_account_id = $3, refund_of_tx_id = $4,
                         status = $5, status_manual = 1, amount_cents = $6, description = $7, bank_description = $8,
                         date = $9, is_pix = $10, installment_number = $11, installment_total = $12, invoice_cycle_key = $13
                     WHERE id = $14`,
                    [
                      classified.kind,
                      classified.transferSubtype,
                      classified.destinationAccountId,
                      classified.refundOfTxId,
                      classified.status,
                      classified.amountCents,
                      nextDescription,
                      classified.description,
                      classified.date,
                      classified.isPix ? 1 : 0,
                      classified.installmentNumber,
                      classified.installmentTotal,
                      classified.invoiceCycleKey,
                      String(existing.id),
                    ]
                  );
                  accUpdated += 1;
                } else {
                  accSkipped += 1;
                }
                continue;
              }

              const txId = newId("tx");
              // Herda Etiquetas de ocorrências irmãs (mesmo Parcelamento ou Recorrência) já etiquetadas
              const existingAccRows = await tx.query<Record<string, unknown>>(
                "SELECT * FROM transactions WHERE book_id = $1 AND account_id = $2 AND kind = $3",
                [bookId, snap.accountId, classified.kind]
              );
              const existingAccTxs = existingAccRows.map((r) => mapTransaction(r, todayIso));
              const incomingCandidate = {
                id: txId,
                accountId: snap.accountId,
                kind: classified.kind,
                description: classified.description,
                bankDescription: classified.description,
                amountCents: classified.amountCents,
                date: classified.date,
                source: "open_finance",
                installmentNumber: classified.installmentNumber,
                installmentTotal: classified.installmentTotal,
                tags: [] as string[],
              };
              const inheritedSibIds = new Set(findSeriesSiblingIds(incomingCandidate, existingAccTxs));
              const inheritedTags = sanitizeUserTags(
                existingAccTxs
                  .filter((c) => inheritedSibIds.has(c.id))
                  .flatMap((c) => c.tags)
                  .filter((t) => {
                    const k = t.toLowerCase();
                    return k !== "recorrente" && k !== "previsto";
                  })
              );

              await tx.run(
                `INSERT INTO transactions (
                   id, book_id, account_id, destination_account_id, refund_of_tx_id, invoice_cycle_key,
                   kind, transfer_subtype, status, status_manual, description, bank_description, amount_cents, date,
                   tags_json, is_pix, installment_number, installment_total,
                   ai_created, user_corrected, classification_edited_by_user, source, external_id, created_at
                 ) VALUES (
                   $1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12,$13,$14,$15,$16,$17,0,0,0,'open_finance',$18,$19
                 )`,
                [
                  txId,
                  bookId,
                  snap.accountId,
                  classified.destinationAccountId,
                  classified.refundOfTxId,
                  classified.invoiceCycleKey,
                  classified.kind,
                  classified.transferSubtype,
                  classified.status,
                  classified.description,
                  classified.description,
                  classified.amountCents,
                  classified.date,
                  JSON.stringify(inheritedTags),
                  classified.isPix ? 1 : 0,
                  classified.installmentNumber,
                  classified.installmentTotal,
                  classified.externalId,
                  syncedAt,
                ]
              );
              accImported += 1;

              // Auto-reconciliação: remove previsto manual/IA compatível (±R$ 0,10 e ±1 dia) e grava snapshot restaurável
              if (classified.kind === "expense" || classified.kind === "income") {
                const candidateRows = await tx.query<Record<string, unknown>>(
                  `SELECT * FROM transactions
                   WHERE book_id = $1 AND account_id = $2 AND kind = $3
                     AND source IN ('manual', 'ai')
                     AND ABS(amount_cents - $4) <= 10`,
                  [bookId, snap.accountId, classified.kind, classified.amountCents]
                );
                const candidates = candidateRows.map((r) => mapTransaction(r, todayIso));
                const winner = selectForecastReconciliationCandidate(
                  {
                    date: classified.date,
                    amountCents: classified.amountCents,
                    description: classified.description,
                  },
                  candidates
                );

                if (winner) {
                  const reconciledTags = sanitizeUserTags([...inheritedTags, ...winner.tags]);
                  if (winner.categoryId || reconciledTags.length !== inheritedTags.length) {
                    await tx.run(
                      "UPDATE transactions SET category_id = COALESCE(category_id, $1), tags_json = $2 WHERE id = $3",
                      [winner.categoryId ?? null, JSON.stringify(reconciledTags), txId]
                    );
                  }
                  await tx.run("DELETE FROM transactions WHERE id = $1", [winner.id]);
                  accReconciled += 1;
                  const summary = `Reconciliou previsto '${winner.description}' (R$ ${formatBRLShort(winner.amountCents)}) com Open Finance '${classified.description}' (R$ ${formatBRLShort(classified.amountCents)})`;
                  await tx.run(
                    `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
                     VALUES ($1,$2,$3,$4,'reconciliar_open_finance',$5,'transaction',$6,$7,0,$8)`,
                    [
                      newId("ailog"),
                      userId,
                      bookId,
                      bookRow.name,
                      summary,
                      winner.id,
                      JSON.stringify({
                        action: "restore_transaction",
                        reason: "reconcile_open_finance",
                        replacedByTxId: txId,
                        transaction: winner,
                      }),
                      syncedAt,
                    ]
                  );
                }
              }
            }

            // 2c. Projeção de Recorrências (6 meses) respeitando open_finance_suppressed_recurrences
            if (snap.projectRecurrences !== false) {
              const realRows = await tx.query<Record<string, unknown>>(
                `SELECT COALESCE(bank_description, description) AS description, amount_cents, date, invoice_cycle_key
                 FROM transactions
                 WHERE book_id = $1 AND account_id = $2
                   AND kind = 'expense'
                   AND installment_total IS NULL
                   AND source = 'open_finance'
                   AND (external_id IS NULL OR external_id NOT LIKE 'pluggy_rec:%')
                 ORDER BY date DESC`,
                [bookId, snap.accountId]
              );

              const suppressedRows = await tx.query<{ recurrence_group_id: string; suppressed_at: string }>(
                "SELECT recurrence_group_id, suppressed_at FROM open_finance_suppressed_recurrences WHERE book_id = $1",
                [bookId]
              );
              const suppressedByGroupId = new Map(
                suppressedRows.map((r) => [String(r.recurrence_group_id), String(r.suppressed_at).slice(0, 10)])
              );

              const planned = planRecurringExpenseProjections({
                accountId: snap.accountId,
                accountType,
                closingDay,
                nowDate,
                realExpenses: realRows.map((r) => ({
                  description: String(r.description || ""),
                  amountCents: Number(r.amount_cents),
                  date: String(r.date).slice(0, 10),
                  invoiceCycleKey: r.invoice_cycle_key ? String(r.invoice_cycle_key) : null,
                })),
                suppressedByGroupId,
              });

              const activeProjectedExtIds = new Set<string>();
              for (const proj of planned) {
                activeProjectedExtIds.add(proj.externalId);
                const existingProj = await tx.get<Record<string, unknown>>(
                  "SELECT id, user_corrected, description, bank_description, amount_cents, date, invoice_cycle_key FROM transactions WHERE book_id = $1 AND external_id = $2",
                  [bookId, proj.externalId]
                );

                if (existingProj) {
                  if (Number(existingProj.user_corrected) === 1) continue;
                  const projCustomized =
                    Boolean(existingProj.bank_description) &&
                    String(existingProj.description) !== String(existingProj.bank_description);
                  const nextProjDesc = projCustomized ? String(existingProj.description) : proj.description;
                  if (
                    Number(existingProj.amount_cents) !== proj.amountCents ||
                    String(existingProj.date) !== proj.date ||
                    String(existingProj.invoice_cycle_key ?? "") !== String(proj.invoiceCycleKey ?? "") ||
                    String(existingProj.bank_description ?? "") !== proj.description
                  ) {
                    await tx.run(
                      `UPDATE transactions
                       SET description = $1, bank_description = $2, amount_cents = $3, date = $4, invoice_cycle_key = $5,
                           recurrence_group_id = $6, recurrence_active = 1
                       WHERE id = $7`,
                      [
                        nextProjDesc,
                        proj.description,
                        proj.amountCents,
                        proj.date,
                        proj.invoiceCycleKey,
                        proj.recurrenceGroupId,
                        String(existingProj.id),
                      ]
                    );
                    accUpdated += 1;
                  }
                  continue;
                }

                const projId = newId("tx");
                const seriesRows = await tx.query<Record<string, unknown>>(
                  "SELECT * FROM transactions WHERE book_id = $1 AND account_id = $2 AND kind = 'expense'",
                  [bookId, snap.accountId]
                );
                const seriesTxs = seriesRows.map((r) => mapTransaction(r, todayIso));
                const projSibIds = new Set(
                  findSeriesSiblingIds(
                    {
                      id: projId,
                      accountId: snap.accountId,
                      kind: "expense",
                      description: proj.description,
                      bankDescription: proj.description,
                      amountCents: proj.amountCents,
                      date: proj.date,
                      source: "open_finance",
                      recurrenceGroupId: proj.recurrenceGroupId,
                      recurrenceActive: true,
                      tags: [],
                    },
                    seriesTxs
                  )
                );
                const projTags = sanitizeUserTags([
                  "recorrente",
                  "previsto",
                  ...seriesTxs.filter((s) => projSibIds.has(s.id)).flatMap((s) => s.tags),
                ]);

                await tx.run(
                  `INSERT INTO transactions (
                     id, book_id, account_id, destination_account_id, refund_of_tx_id, invoice_cycle_key,
                     kind, transfer_subtype, status, status_manual, description, bank_description, amount_cents, date,
                     tags_json, is_pix, recurrence_group_id, recurrence_active,
                     ai_created, user_corrected, classification_edited_by_user, source, external_id, created_at
                   ) VALUES (
                     $1,$2,$3,NULL,NULL,$4,'expense',NULL,'pending',0,$5,$6,$7,$8,$9,0,$10,1,0,0,0,'open_finance',$11,$12
                   )`,
                  [
                    projId,
                    bookId,
                    snap.accountId,
                    proj.invoiceCycleKey,
                    proj.description,
                    proj.description,
                    proj.amountCents,
                    proj.date,
                    JSON.stringify(projTags),
                    proj.recurrenceGroupId,
                    proj.externalId,
                    syncedAt,
                  ]
                );
                accImported += 1;
              }

              // Poda projeções obsoletas/canceladas que não foram corrigidas pelo usuário
              const allProj = await tx.query<{ id: string; external_id: string }>(
                `SELECT id, external_id FROM transactions
                 WHERE book_id = $1 AND account_id = $2
                   AND source = 'open_finance' AND user_corrected = 0
                   AND external_id LIKE 'pluggy_rec:%'`,
                [bookId, snap.accountId]
              );
              for (const row of allProj) {
                if (!activeProjectedExtIds.has(String(row.external_id))) {
                  await tx.run("DELETE FROM transactions WHERE id = $1", [row.id]);
                }
              }
            }

            if (accountType === "checking") {
              checkingToReconcile.push({
                accountId: snap.accountId,
                realBalanceCents: snap.reportedBalanceCents,
              });
            } else if (accountType === "card") {
              cardsToUpdate.push({
                accountId: snap.accountId,
                current: {
                  limitCents: accRow.limit_cents != null ? Number(accRow.limit_cents) : null,
                  closingDay: currentClosing,
                  dueDay: currentDue,
                  last4: accRow.last4 ? String(accRow.last4) : null,
                },
                snap,
              });
            }

            syncedAccounts += 1;
            importedCount += accImported;
            updatedCount += accUpdated;
            skippedCount += accSkipped;
            reconciledForecastCount += accReconciled;
            bookMutated = true;

            accountOutcomes.push({
              bookId,
              accountId: snap.accountId,
              externalAccountId: snap.externalAccountId,
              status: "synced",
              importedCount: accImported,
              updatedCount: accUpdated,
              skippedCount: accSkipped,
              reconciledForecastCount: accReconciled,
            });
          }

          // Fase 3: Reconciliação de saldo real da Conta corrente e metadados do Cartão
          if (checkingToReconcile.length > 0) {
            const stateBefore = await computeBookState(tx, bookId);
            for (const rec of checkingToReconcile) {
              const current = stateBefore.accounts.find((a) => a.id === rec.accountId);
              if (!current) continue;
              const delta = rec.realBalanceCents - current.balanceCents;
              if (delta !== 0) {
                const nextInitial = current.initialBalanceCents + delta;
                await tx.run("UPDATE accounts SET initial_balance_cents = $1, balance_cents = $2 WHERE id = $3", [
                  nextInitial,
                  rec.realBalanceCents,
                  rec.accountId,
                ]);
              }
            }
          }

          for (const cardUpd of cardsToUpdate) {
            const next = resolveCardMetadataUpdate(cardUpd.current, cardUpd.snap.cardMeta);
            await tx.run(
              "UPDATE accounts SET limit_cents = $1, closing_day = $2, due_day = $3, last4 = $4 WHERE id = $5",
              [next.limitCents, next.closingDay, next.dueDay, next.last4, cardUpd.accountId]
            );
          }

          // Fase 4: Consolidação de Reservas e Investimentos por Item do Banco
          for (const itemPos of bookPositions) {
            let targetBankId: string | null = null;
            let targetCheckingId: string | null = null;

            for (const ref of itemPos.mappedAccounts) {
              if (ref.bookId !== bookId) continue;
              const acc = await tx.get<{ id: string; bank_id: string | null; type: string }>(
                "SELECT id, bank_id, type FROM accounts WHERE id = $1 AND book_id = $2",
                [ref.accountId, bookId]
              );
              if (!acc) continue;
              if (!targetBankId && acc.bank_id) targetBankId = acc.bank_id;
              if (acc.type === "checking" && !targetCheckingId) targetCheckingId = acc.id;
            }

            if (!targetBankId) continue;
            if (!targetCheckingId) {
              const fallbackCc = await tx.get<{ id: string }>(
                "SELECT id FROM accounts WHERE book_id = $1 AND bank_id = $2 AND type = 'checking' LIMIT 1",
                [bookId, targetBankId]
              );
              targetCheckingId = fallbackCc?.id ?? null;
            }

            const classified = classifyExternalPositions({
              externalItemId: itemPos.externalItemId,
              hasCheckingAccount: Boolean(targetCheckingId),
              positions: itemPos.positions,
            });

            const activeInvExtIds = new Set<string>();
            for (const inv of classified.investments) {
              activeInvExtIds.add(inv.externalId);
              const existingInv = await tx.get<{ id: string }>(
                "SELECT id FROM investments WHERE book_id = $1 AND external_id = $2",
                [bookId, inv.externalId]
              );
              if (existingInv) {
                await tx.run(
                  `UPDATE investments
                   SET name = $1, type = $2, applied_cents = $3, current_cents = $4, yield_gain_cents = $5,
                       yield_info = $6, bank_id = $7, checking_account_id = $8
                   WHERE id = $9`,
                  [
                    inv.name,
                    inv.type,
                    inv.appliedCents,
                    inv.currentCents,
                    inv.yieldGainCents,
                    inv.yieldInfo,
                    targetBankId,
                    targetCheckingId,
                    existingInv.id,
                  ]
                );
                updatedCount += 1;
              } else {
                await tx.run(
                  `INSERT INTO investments
                   (id, book_id, bank_id, checking_account_id, name, type, applied_cents, current_cents, yield_gain_cents, yield_info, source, external_id, created_at)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'open_finance',$11,$12)`,
                  [
                    newId("inv"),
                    bookId,
                    targetBankId,
                    targetCheckingId,
                    inv.name,
                    inv.type,
                    inv.appliedCents,
                    inv.currentCents,
                    inv.yieldGainCents,
                    inv.yieldInfo,
                    inv.externalId,
                    syncedAt,
                  ]
                );
                importedCount += 1;
              }
            }

            if (targetCheckingId) {
              const activeResExtIds = new Set<string>();
              for (const res of classified.reserves) {
                activeResExtIds.add(res.externalId);
                const existingRes = await tx.get<{ id: string }>(
                  "SELECT id FROM reserves WHERE book_id = $1 AND external_id = $2",
                  [bookId, res.externalId]
                );
                if (existingRes) {
                  await tx.run(
                    `UPDATE reserves
                     SET name = $1, balance_cents = $2, yield_gain_cents = $3, mode = $4, checking_account_id = $5
                     WHERE id = $6`,
                    [res.name, res.balanceCents, res.yieldGainCents, res.mode, targetCheckingId, existingRes.id]
                  );
                  updatedCount += 1;
                } else {
                  await tx.run(
                    `INSERT INTO reserves
                     (id, book_id, checking_account_id, name, balance_cents, goal_cents, goal_date, cdi_annual_pct, mode, yield_gain_cents, source, external_id, created_at)
                     VALUES ($1,$2,$3,$4,$5,0,NULL,12.15,$6,$7,'open_finance',$8,$9)`,
                    [
                      newId("res"),
                      bookId,
                      targetCheckingId,
                      res.name,
                      res.balanceCents,
                      res.mode,
                      res.yieldGainCents,
                      res.externalId,
                      syncedAt,
                    ]
                  );
                  importedCount += 1;
                }
              }

              // Poda Reservas Open Finance resgatadas desta Conta corrente
              const existingOfReserves = await tx.query<{ id: string; external_id: string | null }>(
                "SELECT id, external_id FROM reserves WHERE book_id = $1 AND checking_account_id = $2 AND source = 'open_finance'",
                [bookId, targetCheckingId]
              );
              for (const row of existingOfReserves) {
                if (!row.external_id || !activeResExtIds.has(String(row.external_id))) {
                  await tx.run("DELETE FROM reserves WHERE id = $1", [row.id]);
                }
              }
            }

            // Poda Investimentos Open Finance resgatados deste Banco
            const existingOfInvs = await tx.query<{ id: string; external_id: string | null }>(
              "SELECT id, external_id FROM investments WHERE book_id = $1 AND bank_id = $2 AND source = 'open_finance'",
              [bookId, targetBankId]
            );
            for (const row of existingOfInvs) {
              if (!row.external_id || !activeInvExtIds.has(String(row.external_id))) {
                await tx.run("DELETE FROM investments WHERE id = $1", [row.id]);
              }
            }

            bookMutated = true;
          }

          // Fase 5: Sincronização matemática única dos saldos do Livro ao final da transação
          if (bookMutated) {
            await syncAccountBalances(tx, bookId);
            touchedBookIds.add(bookId);
          }
        });
      }

      // Emissão de evento SSE somente após o COMMIT de todas as transações de Livro
      if (importedCount > 0 || updatedCount > 0 || deletedCount > 0 || syncedAccounts > 0) {
        for (const bookId of touchedBookIds) {
          eventBus.emit({
            type: "open_finance_synced",
            userId,
            bookId,
            summary: `Open Finance sincronizado: ${importedCount} novo(s), ${updatedCount} atualizado(s).`,
            at: syncedAt,
          });
        }
      }

      return {
        syncedAt,
        syncedAccounts,
        importedCount,
        updatedCount,
        skippedCount,
        deletedCount,
        reconciledForecastCount,
        touchedBookIds: Array.from(touchedBookIds),
        accountOutcomes,
        errors,
      };
    },
  };
}

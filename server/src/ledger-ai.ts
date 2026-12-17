import type { Account, AiLogEntry, Reserve, Transaction } from "@folio/shared";
import type { DbClient, DbExecutor } from "./db.js";
import { newId, type AiEventBus } from "./auth.js";
import {
  assertAccountInBook,
  assertBankInBook,
  assertBookOwner,
  formatBRLShort,
  getTodayIso,
  LedgerError,
  mapTransaction,
  syncAccountBalances,
} from "./ledger-state.js";

export interface LedgerAiDeps {
  db: DbClient;
  eventBus: AiEventBus;
  deleteBookTx: (exec: DbExecutor, bookId: string) => Promise<void>;
  deleteBankTx: (exec: DbExecutor, bookId: string, bankId: string) => Promise<void>;
  deleteAccountTx: (exec: DbExecutor, bookId: string, accountId: string) => Promise<Account>;
  deleteReserveTx: (exec: DbExecutor, bookId: string, reserveId: string) => Promise<{ reserve: Reserve; returnedCents: number }>;
}

/**
 * Implementation interna (privada ao Module Ledger) para auditoria da IA, Desfazer
 * e deleção estrutural protegida por confirmação no chat (ADR-0005).
 */
export function createLedgerAiSeam(deps: LedgerAiDeps) {
  const { db, eventBus, deleteBookTx, deleteBankTx, deleteAccountTx, deleteReserveTx } = deps;

  return {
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
              "SELECT user_corrected, classification_edited_by_user, refunded FROM transactions WHERE id = $1",
              [r.entity_id]
            );
            const classificationOnly = Boolean(snapshot?.classificationOnly);
            const locked = classificationOnly
              ? Boolean(tx && (Number(tx.classification_edited_by_user || 0) === 1 || Number(tx.refunded) === 1))
              : Boolean(tx && (Number(tx.user_corrected) === 1 || Number(tx.refunded) === 1));
            if (locked) {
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
              const classificationOnly = Boolean(snapshot?.classificationOnly);
              const locked = classificationOnly
                ? Boolean(current.classificationEditedByUser || current.refunded)
                : Boolean(current.userCorrected || current.refunded);
              if (locked) {
                throw new LedgerError(
                  "Este lançamento teve correção humana. Confirme o desfazer no chat do Grok.",
                  409,
                  { requiresConfirmationInChat: true }
                );
              }
              if (current.source === "open_finance" || classificationOnly) {
                await tx.run(
                  `UPDATE transactions SET description=$1, category_id=$2, tags_json=$3, ai_modified_at=$4 WHERE id=$5`,
                  [
                    before.description,
                    before.categoryId ?? null,
                    JSON.stringify(before.tags ?? []),
                    before.aiModifiedAt ?? null,
                    before.id,
                  ]
                );
              } else {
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

              if (Array.isArray(snapshot.propagatedBefore)) {
                for (const prop of snapshot.propagatedBefore as Array<{ id: string; tags: string[] }>) {
                  const sibRow = await tx.get<Record<string, unknown>>(
                    "SELECT classification_edited_by_user, refunded FROM transactions WHERE id = $1 AND book_id = $2",
                    [prop.id, logBookId]
                  );
                  if (!sibRow) continue;
                  if (Number(sibRow.classification_edited_by_user || 0) === 1 || Number(sibRow.refunded || 0) === 1) {
                    continue;
                  }
                  await tx.run("UPDATE transactions SET tags_json=$1 WHERE id=$2", [
                    JSON.stringify(prop.tags ?? []),
                    prop.id,
                  ]);
                }
              }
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
  };
}

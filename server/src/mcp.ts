import type { FastifyInstance } from "fastify";
import type { DbClient } from "./db.js";
import { emitAiEvent, newId, sha256 } from "./auth.js";
import { applyBalanceDelta, buildInvoices, mapTransaction } from "./api.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const MCP_TOOLS = [
  {
    name: "listar_livros",
    description: "Lista todos os livros financeiros da conta do usuário (Pessoal, Comercial, etc.).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "resumo_mes",
    description: "Retorna resumo de receitas, despesas, saldo, contas, bancos e lançamentos de um mês. Exige `book` (ID ou nome do livro).",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string", description: "ID ou nome do Livro (obrigatório)." },
        year: { type: "number", description: "Ano (ex.: 2026)." },
        month: { type: "number", description: "Mês 1..12." },
      },
    },
  },
  {
    name: "criar_lancamento",
    description: "Cria um novo lançamento (receita ou despesa) num livro. Livre para a IA, gera entrada no Log da IA e notifica o Windows.",
    inputSchema: {
      type: "object",
      required: ["book", "accountName", "kind", "description", "amountBRL"],
      properties: {
        book: { type: "string" },
        accountName: { type: "string", description: "Nome da conta ou cartão (ex.: Nubank Ultravioleta, Itaú, PicPay)." },
        kind: { type: "string", enum: ["income", "expense"] },
        description: { type: "string" },
        amountBRL: { type: "number" },
        date: { type: "string", description: "YYYY-MM-DD" },
        isPix: { type: "boolean" },
        categoryName: { type: "string" },
      },
    },
  },
  {
    name: "alterar_lancamento",
    description: "Altera lançamento. Se já foi corrigido ou estornado pelo usuário (ADR-0005), retorna requiresConfirmationInChat: true.",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        description: { type: "string" },
        amountBRL: { type: "number" },
        confirmedInChat: { type: "boolean", description: "True somente após confirmação explícita do usuário no chat do Grok." },
      },
    },
  },
  {
    name: "apagar_lancamento",
    description: "Apaga lançamento. Se teve correção humana, exige confirmedInChat: true (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        confirmedInChat: { type: "boolean" },
      },
    },
  },
  {
    name: "listar_faturas",
    description: "Lista faturas por ciclo de fechamento dos cartões de um livro (ADR-0002).",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string" },
        cycle: { type: "string", description: "YYYY-MM (ex.: 2026-12)." },
      },
    },
  },
  {
    name: "apagar_estrutura",
    description: "Apaga livro, banco, conta ou reserva. Sempre exige confirmação explícita no chat do Grok (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "entityType", "entityId"],
      properties: {
        book: { type: "string" },
        entityType: { type: "string", enum: ["book", "bank", "account", "reserve"] },
        entityId: { type: "string" },
        confirmedInChat: { type: "boolean" },
      },
    },
  },
];

async function resolveBook(db: DbClient, userId: string, bookRef: unknown): Promise<{ id: string; name: string } | null> {
  if (typeof bookRef !== "string" || !bookRef.trim()) return null;
  const ref = bookRef.trim();
  const row = await db.get<{ id: string; name: string }>(
    "SELECT id, name FROM books WHERE user_id = $1 AND (id = $2 OR lower(name) = lower($2))",
    [userId, ref]
  );
  return row ?? null;
}

export async function registerMcpRoute(app: FastifyInstance, db: DbClient): Promise<void> {
  app.post("/mcp", async (req, reply) => {
    const auth = req.headers.authorization || "";
    const rawToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!rawToken) {
      return reply.code(401).send({ error: "Token MCP ausente. Envie Authorization: Bearer <token>." });
    }
    const tokenRow = await db.get<{ id: string; user_id: string }>(
      "SELECT id, user_id FROM mcp_tokens WHERE token_hash = $1",
      [sha256(rawToken)]
    );
    if (!tokenRow) {
      return reply.code(401).send({ error: "Token MCP inválido ou revogado." });
    }
    await db.run("UPDATE mcp_tokens SET last_used_at = $1 WHERE id = $2", [new Date().toISOString(), tokenRow.id]);
    const userId = tokenRow.user_id;

    const rpc = (req.body || {}) as JsonRpcRequest;
    const id = rpc.id ?? null;

    if (rpc.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          serverInfo: { name: "folio-mcp", version: "2.0.0" },
          capabilities: { tools: {} },
        },
      };
    }

    if (rpc.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }

    if (rpc.method === "tools/call") {
      const toolName = String(rpc.params?.name || "");
      const args = (rpc.params?.arguments || {}) as Record<string, unknown>;

      const ok = (data: unknown) => ({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data },
      });
      const fail = (message: string, extra?: Record<string, unknown>) => ({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, ...extra }) }] },
      });

      if (toolName === "listar_livros") {
        const books = await db.query("SELECT id, name, type, color FROM books WHERE user_id = $1", [userId]);
        return ok({ books });
      }

      // ADR-0005: Toda chamada operacional informa o livro. Sem livro, a chamada falha.
      const book = await resolveBook(db, userId, args.book ?? args.bookId);
      if (!book) {
        return fail("Livro obrigatório ausente ou não encontrado. Informe `book` (ID ou nome do livro).");
      }

      if (toolName === "resumo_mes") {
        const year = Number(args.year || 2026);
        const month = Number(args.month || 12);
        const prefix = `${year}-${String(month).padStart(2, "0")}`;
        const txs = (await db.query<Record<string, unknown>>(
          "SELECT * FROM transactions WHERE book_id = $1 AND date LIKE $2 ORDER BY date DESC",
          [book.id, `${prefix}%`]
        )).map(mapTransaction);
        const incomeCents = txs.filter((t) => t.kind === "income").reduce((s, t) => s + t.amountCents, 0);
        const expenseCents = txs.filter((t) => t.kind === "expense" && !t.refunded).reduce((s, t) => s + t.amountCents, 0);
        const accounts = await db.query("SELECT id, name, type, balance_cents FROM accounts WHERE book_id = $1", [book.id]);
        return ok({ book, year, month, incomeCents, expenseCents, netCents: incomeCents - expenseCents, accounts, transactions: txs });
      }

      if (toolName === "listar_faturas") {
        const cycle = String(args.cycle || "2026-12");
        const invoices = await buildInvoices(db, book.id, cycle);
        return ok({ book, cycle, invoices });
      }

      if (toolName === "criar_lancamento") {
        const accName = String(args.accountName || "");
        const acc = await db.get<Record<string, unknown>>(
          "SELECT * FROM accounts WHERE book_id = $1 AND lower(name) LIKE lower($2) LIMIT 1",
          [book.id, `%${accName}%`]
        );
        if (!acc) return fail(`Conta ou cartão '${accName}' não encontrado no livro ${book.name}.`);
        const amountCents = Math.round(Number(args.amountBRL || 0) * 100);
        if (amountCents <= 0) return fail("Informe amountBRL maior que zero.");
        const kind = args.kind === "income" ? "income" : "expense";
        const desc = String(args.description || "Lançamento via Grok Bot");
        const date = String(args.date || new Date().toISOString().slice(0, 10));
        const now = new Date().toISOString();

        let categoryId: string | null = null;
        if (typeof args.categoryName === "string" && args.categoryName.trim()) {
          const cat = await db.get<{ id: string }>(
            "SELECT id FROM categories WHERE book_id = $1 AND lower(name) LIKE lower($2) LIMIT 1",
            [book.id, `%${args.categoryName.trim()}%`]
          );
          categoryId = cat?.id ?? null;
        }

        try {
          await applyBalanceDelta(db, String(acc.id), kind === "income" ? amountCents : -amountCents);
        } catch (err) {
          return fail((err as Error).message);
        }

        const txId = newId("tx");
        await db.run(
          `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, is_pix, ai_created, ai_modified_at, user_corrected, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,0,$10)`,
          [txId, book.id, String(acc.id), kind, desc, amountCents, date, categoryId, args.isPix ? 1 : 0, now]
        );

        const logId = newId("ailog");
        const summary = `Criou lançamento '${desc}' (${kind === "income" ? "+" : "-"} R$ ${(amountCents / 100).toFixed(2).replace(".", ",")}) em ${acc.name}`;
        await db.run(
          `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
           VALUES ($1,$2,$3,$4,'criar_lancamento',$5,'transaction',$6,$7,0,$8)`,
          [logId, userId, book.id, book.name, summary, txId, JSON.stringify({ action: "delete_transaction", transactionId: txId }), now]
        );

        emitAiEvent({ type: "ai_transaction_changed", userId, bookId: book.id, transactionId: txId, monthKey: date.slice(0, 7), summary, at: now });
        return ok({ ok: true, transactionId: txId, logId, summary });
      }

      if (toolName === "alterar_lancamento" || toolName === "apagar_lancamento") {
        const txId = String(args.transactionId || "");
        const row = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1 AND book_id = $2", [txId, book.id]);
        if (!row) return fail("Lançamento não encontrado neste livro.");
        const tx = mapTransaction(row);

        // ADR-0005: após correção humana (ou estorno), pede sim no chat do Grok
        if ((tx.userCorrected || tx.refunded) && !args.confirmedInChat) {
          return fail("Este lançamento já foi corrigido ou estornado pela pessoa. Peça confirmação explícita ('sim') no chat do Grok antes de prosseguir.", {
            requiresConfirmationInChat: true,
            transactionId: txId,
          });
        }

        const now = new Date().toISOString();
        if (toolName === "apagar_lancamento") {
          if (tx.kind === "income") await applyBalanceDelta(db, tx.accountId, -tx.amountCents);
          if (tx.kind === "expense") await applyBalanceDelta(db, tx.accountId, tx.amountCents);
          await db.run("DELETE FROM transactions WHERE id = $1", [txId]);
          const summary = `Apagou lançamento '${tx.description}' no livro ${book.name}`;
          await db.run(
            `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, undone, created_at)
             VALUES ($1,$2,$3,$4,'apagar_lancamento',$5,'transaction',$6,0,$7)`,
            [newId("ailog"), userId, book.id, book.name, summary, txId, now]
          );
          emitAiEvent({ type: "ai_transaction_changed", userId, bookId: book.id, transactionId: txId, monthKey: tx.date.slice(0, 7), summary, at: now });
          return ok({ ok: true, summary });
        }

        const nextDesc = typeof args.description === "string" && args.description.trim() ? args.description.trim() : tx.description;
        const nextCents = typeof args.amountBRL === "number" && args.amountBRL > 0 ? Math.round(args.amountBRL * 100) : tx.amountCents;
        if (nextCents !== tx.amountCents && tx.kind !== "transfer") {
          const diff = nextCents - tx.amountCents;
          await applyBalanceDelta(db, tx.accountId, tx.kind === "income" ? diff : -diff);
        }
        await db.run("UPDATE transactions SET description=$1, amount_cents=$2, ai_modified_at=$3 WHERE id=$4", [nextDesc, nextCents, now, txId]);
        const summary = `Alterou lançamento '${nextDesc}' para R$ ${(nextCents / 100).toFixed(2).replace(".", ",")}`;
        await db.run(
          `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, undone, created_at)
           VALUES ($1,$2,$3,$4,'alterar_lancamento',$5,'transaction',$6,0,$7)`,
          [newId("ailog"), userId, book.id, book.name, summary, txId, now]
        );
        emitAiEvent({ type: "ai_transaction_changed", userId, bookId: book.id, transactionId: txId, monthKey: tx.date.slice(0, 7), summary, at: now });
        return ok({ ok: true, transactionId: txId, summary });
      }

      if (toolName === "apagar_estrutura") {
        if (!args.confirmedInChat) {
          return fail("Apagar livro, banco, conta ou reserva exige confirmação explícita ('sim') no chat do Grok (ADR-0005).", {
            requiresConfirmationInChat: true,
          });
        }
        return ok({ ok: true, note: "Estrutura autorizada no chat do Grok." });
      }

      return fail(`Tool MCP desconhecida: ${toolName}`);
    }

    return reply.code(400).send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Método MCP não suportado." } });
  });
}

import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DbClient } from "./db.js";
import type { ServerConfig } from "./config.js";
import { sha256 } from "./auth.js";
import { LedgerError, type Ledger } from "./ledger.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

const MCP_TOOLS = [
  {
    name: "listar_livros",
    description: "Lista todos os livros financeiros da conta do usuário (Pessoal, Comercial, etc.).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "criar_livro",
    description: "Cria um novo Livro financeiro (individual ou comercial) com Carteira e categoria Geral (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        type: { type: "string", enum: ["individual", "comercial"] },
        color: { type: "string" },
      },
    },
  },
  {
    name: "criar_banco",
    description: "Cria um Banco dentro de um Livro (ex.: Nubank, Itaú, PicPay, Mercado Pago) (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "name", "monogram"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        slug: { type: "string", enum: ["nubank", "itau", "picpay", "mp", "custom"] },
        monogram: { type: "string", description: "Sigla de 1 a 3 letras (ex.: Nu, It, PP, MP)." },
        color: { type: "string" },
      },
    },
  },
  {
    name: "criar_conta",
    description: "Cria uma Conta corrente, Cartão ou Carteira dentro de um Livro (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "name", "type"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        type: { type: "string", enum: ["checking", "card", "wallet"] },
        bankName: { type: "string", description: "Nome do banco ao qual a conta/cartão pertence." },
        bankId: { type: "string" },
        balanceBRL: { type: "number", description: "Saldo inicial em reais (para Conta corrente ou Carteira)." },
        last4: { type: "string", description: "Últimos 4 dígitos do cartão." },
        limitBRL: { type: "number", description: "Limite do cartão em reais." },
        closingDay: { type: "number", description: "Dia de fechamento da fatura (1..31)." },
        dueDay: { type: "number", description: "Dia de vencimento da fatura (1..31)." },
        agencyInfo: { type: "string" },
      },
    },
  },
  {
    name: "criar_categoria",
    description: "Cria uma Categoria de lançamentos em um Livro.",
    inputSchema: {
      type: "object",
      required: ["book", "name"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        color: { type: "string" },
        icon: { type: "string" },
      },
    },
  },
  {
    name: "criar_etiqueta",
    description: "Cria uma Etiqueta em um Livro.",
    inputSchema: {
      type: "object",
      required: ["book", "name"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
      },
    },
  },
  {
    name: "criar_reserva",
    description: "Cria uma Reserva vinculada a uma Conta corrente do Livro (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "name", "checkingAccountName", "goalBRL"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        checkingAccountName: { type: "string", description: "Nome da Conta corrente vinculada." },
        goalBRL: { type: "number" },
        goalDate: { type: "string", description: "YYYY-MM-DD" },
        cdiAnnualPct: { type: "number" },
        mode: { type: "string", enum: ["comum", "turbo"] },
      },
    },
  },
  {
    name: "movimentar_reserva",
    description: "Faz Aporte ou Resgate entre a Conta corrente e uma Reserva do Livro (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "reserveName", "action", "amountBRL"],
      properties: {
        book: { type: "string" },
        reserveName: { type: "string" },
        action: { type: "string", enum: ["aporte", "resgate"] },
        amountBRL: { type: "number" },
        date: { type: "string", description: "YYYY-MM-DD" },
      },
    },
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
        accountName: { type: "string", description: "Nome exato ou inequívoco da conta ou cartão (ex.: Nubank Ultravioleta, Itaú · Conta corrente)." },
        kind: { type: "string", enum: ["income", "expense"] },
        description: { type: "string" },
        amountBRL: { type: "number" },
        date: { type: "string", description: "YYYY-MM-DD" },
        isPix: { type: "boolean" },
        categoryName: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "alterar_lancamento",
    description: "Altera lançamento. Se foi criado manualmente pela pessoa ou já foi corrigido/estornado (ADR-0005), retorna requiresConfirmationInChat: true.",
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
    description: "Apaga lançamento salvando snapshot para Desfazer. Lançamento manual ou corrigido/estornado exige confirmedInChat: true (ADR-0005).",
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
    description: "Apaga livro, banco, conta ou reserva de verdade. Sempre exige confirmação explícita no chat do Grok (ADR-0005). Apagar Reserva devolve saldo à Conta corrente.",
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
  {
    name: "pagar_fatura",
    description: "Paga fatura de cartão (total, parcial ou antecipado) via transferência real da Conta corrente ou Carteira para o Cartão, sem duplicar despesa (ADR-0002).",
    inputSchema: {
      type: "object",
      required: ["book", "cardName"],
      properties: {
        book: { type: "string" },
        cardName: { type: "string", description: "Nome do cartão (ex.: Nubank Ultravioleta)." },
        cycle: { type: "string", description: "Ciclo YYYY-MM (padrão: mês atual)." },
        sourceAccountName: { type: "string", description: "Conta pagadora (padrão: Conta corrente do mesmo banco)." },
        amountBRL: { type: "number", description: "Valor em reais (omita para pagar o restante total da fatura)." },
        date: { type: "string", description: "YYYY-MM-DD (padrão: hoje)." },
      },
    },
  },
  {
    name: "estornar_lancamento",
    description: "Cria lançamento de crédito/estorno vinculado (total ou parcial, no Cartão ou na Conta corrente/Pix) abatendo a categoria original sem inflar Receitas (ADR-0002 + ADR-0008).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        amountBRL: { type: "number", description: "Valor parcial em reais (omita para estorno total)." },
        date: { type: "string", description: "YYYY-MM-DD do crédito/estorno (permite estorno em ciclo posterior)." },
        confirmedInChat: { type: "boolean" },
      },
    },
  },
  {
    name: "efetivar_lancamento",
    description: "Alterna status de um lançamento ou transferência entre Efetivado (realized) e Previsto (pending) (ADR-0008).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId", "realized"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        realized: { type: "boolean", description: "true = Efetivado; false = Previsto." },
      },
    },
  },
  {
    name: "resumo_patrimonio",
    description: "Retorna a hierarquia patrimonial real em 5 camadas (Liquidez, Reservas, Investimentos, Passivos, Patrimônio Líquido) + Saldo livre após faturas e limites dos cartões (ADR-0008).",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string" },
      },
    },
  },
];

const criarLivroSchema = z.object({
  name: z.string().min(1, "Informe o nome do livro."),
  type: z.enum(["individual", "comercial"]).default("individual"),
  color: z.string().default("#0D6E6B"),
});

const criarBancoSchema = z.object({
  name: z.string().min(1, "Informe o nome do banco."),
  slug: z.enum(["nubank", "itau", "picpay", "mp", "custom"]).default("custom"),
  monogram: z.string().min(1).max(3),
  color: z.string().default("#0D6E6B"),
});

const criarContaSchema = z.object({
  name: z.string().min(1, "Informe o nome da conta."),
  type: z.enum(["checking", "card", "wallet"]),
  bankName: z.string().optional(),
  bankId: z.string().nullable().optional(),
  balanceBRL: z.coerce.number().default(0),
  last4: z.string().max(4).nullable().optional(),
  limitBRL: z.coerce.number().positive().nullable().optional(),
  closingDay: z.coerce.number().int().min(1).max(31).nullable().optional(),
  dueDay: z.coerce.number().int().min(1).max(31).nullable().optional(),
  agencyInfo: z.string().nullable().optional(),
});

const criarCategoriaSchema = z.object({
  name: z.string().min(1, "Informe o nome da categoria."),
  color: z.string().default("#0D6E6B"),
  icon: z.string().default("tags"),
});

const criarEtiquetaSchema = z.object({
  name: z.string().min(1, "Informe o nome da etiqueta."),
});

const criarReservaSchema = z.object({
  name: z.string().min(1, "Informe o nome da Reserva."),
  checkingAccountName: z.string().min(1, "Informe o nome da Conta corrente."),
  goalBRL: z.coerce.number().positive("Informe goalBRL maior que zero."),
  goalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  cdiAnnualPct: z.coerce.number().positive().default(12.15),
  mode: z.enum(["comum", "turbo"]).default("comum"),
});

const movimentarReservaSchema = z.object({
  reserveName: z.string().min(1, "Informe o nome da Reserva."),
  action: z.enum(["aporte", "resgate"]),
  amountBRL: z.coerce.number().positive("Informe amountBRL maior que zero."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const resumoMesSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

const listarFaturasSchema = z.object({
  cycle: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

const criarLancamentoSchema = z.object({
  accountName: z.string().min(1, "Informe accountName."),
  kind: z.enum(["income", "expense"]),
  description: z.string().min(1, "Informe description."),
  amountBRL: z.coerce.number().positive("Informe amountBRL maior que zero."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use formato YYYY-MM-DD em date.").optional(),
  isPix: z.boolean().optional(),
  categoryName: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const alterarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  description: z.string().min(1).optional(),
  amountBRL: z.coerce.number().positive().optional(),
  confirmedInChat: z.boolean().optional(),
});

const apagarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  confirmedInChat: z.boolean().optional(),
});

const apagarEstruturaSchema = z.object({
  entityType: z.enum(["book", "bank", "account", "reserve"]),
  entityId: z.string().min(1, "Informe entityId."),
  confirmedInChat: z.boolean().optional(),
});

const pagarFaturaSchema = z.object({
  cardName: z.string().min(1, "Informe cardName."),
  cycle: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  sourceAccountName: z.string().optional(),
  amountBRL: z.coerce.number().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const estornarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  amountBRL: z.coerce.number().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  confirmedInChat: z.boolean().optional(),
});

const efetivarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  realized: z.boolean(),
});

export async function registerMcpRoute(
  app: FastifyInstance,
  deps: { db: DbClient; ledger: Ledger; config: ServerConfig }
): Promise<void> {
  const { db, ledger, config } = deps;
  const sessions = new Map<string, { userId: string; createdAt: number }>();

  const mcpRateLimit = config.rateLimitEnabled
    ? { config: { rateLimit: { max: config.rateLimitMaxMcp, timeWindow: "1 minute" } } }
    : {};

  async function authenticateMcp(req: FastifyRequest, reply: FastifyReply): Promise<{ userId: string } | null> {
    const auth = req.headers.authorization || "";
    const rawToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!rawToken) {
      reply.code(401).send({ error: "Token MCP ausente. Envie Authorization: Bearer <token>." });
      return null;
    }
    const tokenRow = await db.get<{ id: string; user_id: string }>(
      "SELECT id, user_id FROM mcp_tokens WHERE token_hash = $1",
      [sha256(rawToken)]
    );
    if (!tokenRow) {
      reply.code(401).send({ error: "Token MCP inválido ou revogado." });
      return null;
    }
    await db.run("UPDATE mcp_tokens SET last_used_at = $1 WHERE id = $2", [new Date().toISOString(), tokenRow.id]);
    return { userId: tokenRow.user_id };
  }

  app.get("/mcp", mcpRateLimit, async (req, reply) => {
    const authUser = await authenticateMcp(req, reply);
    if (!authUser) return;

    const accept = String(req.headers.accept || "");
    if (!accept.includes("text/event-stream")) {
      reply.header("Allow", "POST, GET, DELETE");
      return reply.code(405).send({ error: "Use POST /mcp com JSON-RPC 2.0 ou GET /mcp com Accept: text/event-stream." });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.flushHeaders?.();
    reply.raw.write(`: folio-mcp stream ready\n\n`);
    const keepAlive = setInterval(() => {
      if (!reply.raw.writableEnded) reply.raw.write(`: ping\n\n`);
    }, 25000);
    req.raw.on("close", () => clearInterval(keepAlive));
    req.raw.on("error", () => clearInterval(keepAlive));
  });

  app.delete("/mcp", mcpRateLimit, async (req, reply) => {
    const authUser = await authenticateMcp(req, reply);
    if (!authUser) return;
    const sessionId = String(req.headers["mcp-session-id"] || "");
    if (sessionId) {
      sessions.delete(sessionId);
    }
    return reply.code(204).send();
  });

  app.post("/mcp", mcpRateLimit, async (req, reply) => {
    const authUser = await authenticateMcp(req, reply);
    if (!authUser) return;
    const { userId } = authUser;

    const rpc = (req.body || {}) as JsonRpcRequest;
    const id = rpc.id ?? null;
    const method = rpc.method;

    if (!method || typeof method !== "string") {
      return reply.code(400).send({
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Requisição JSON-RPC inválida." },
      });
    }

    if (method.startsWith("notifications/") || (rpc.id === undefined && method === "initialized")) {
      return reply.code(202).send();
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "initialize") {
      const requestedVersion = String(rpc.params?.protocolVersion || "");
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion) ? requestedVersion : "2025-03-26";
      const sessionId = `mcp_${crypto.randomBytes(16).toString("hex")}`;
      sessions.set(sessionId, { userId, createdAt: Date.now() });
      reply.header("Mcp-Session-Id", sessionId);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          serverInfo: { name: "folio-mcp", version: "2.0.0" },
          capabilities: { tools: { listChanged: false } },
        },
      };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }

    if (method === "tools/call") {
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

      try {
        if (toolName === "listar_livros") {
          const books = await ledger.listBooks(userId);
          return ok({
            books: books.map(({ id: bid, name, type, color, totalBalanceCents, bankCount }) => ({
              id: bid,
              name,
              type,
              color,
              totalBalanceCents,
              bankCount,
            })),
          });
        }

        if (toolName === "criar_livro") {
          const parsed = criarLivroSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const book = await ledger.createBook(userId, parsed.data);
          return ok({ ok: true, book });
        }

        // ADR-0005: Toda chamada operacional informa o livro. Sem livro, a chamada falha.
        const book = await ledger.resolveBook(userId, args.book ?? args.bookId);
        if (!book) {
          return fail("Livro obrigatório ausente ou não encontrado. Informe `book` (ID ou nome do livro).");
        }

        if (toolName === "criar_banco") {
          const parsed = criarBancoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const bank = await ledger.createBank(userId, book.id, parsed.data);
          return ok({ ok: true, bank });
        }

        if (toolName === "criar_conta") {
          const parsed = criarContaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          let bankId = parsed.data.bankId ?? null;
          if (!bankId && parsed.data.bankName) {
            const bank = await ledger.resolveBankByName(book.id, parsed.data.bankName);
            bankId = bank.id;
          }
          const account = await ledger.createAccount(userId, book.id, {
            name: parsed.data.name,
            type: parsed.data.type,
            bankId,
            balanceCents: Math.round(parsed.data.balanceBRL * 100),
            last4: parsed.data.last4 ?? null,
            limitCents: parsed.data.limitBRL != null ? Math.round(parsed.data.limitBRL * 100) : null,
            closingDay: parsed.data.closingDay ?? null,
            dueDay: parsed.data.dueDay ?? null,
            agencyInfo: parsed.data.agencyInfo ?? null,
          });
          return ok({ ok: true, account });
        }

        if (toolName === "criar_categoria") {
          const parsed = criarCategoriaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const category = await ledger.createCategory(userId, book.id, parsed.data);
          return ok({ ok: true, category });
        }

        if (toolName === "criar_etiqueta") {
          const parsed = criarEtiquetaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const tag = await ledger.createTag(userId, book.id, parsed.data.name);
          return ok({ ok: true, tag });
        }

        if (toolName === "criar_reserva") {
          const parsed = criarReservaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const checking = await ledger.resolveAccountByName(book.id, parsed.data.checkingAccountName);
          const reserve = await ledger.createReserve(userId, book.id, {
            name: parsed.data.name,
            checkingAccountId: checking.id,
            goalCents: Math.round(parsed.data.goalBRL * 100),
            goalDate: parsed.data.goalDate ?? null,
            cdiAnnualPct: parsed.data.cdiAnnualPct,
            mode: parsed.data.mode,
          });
          return ok({ ok: true, reserve });
        }

        if (toolName === "movimentar_reserva") {
          const parsed = movimentarReservaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const reserve = await ledger.resolveReserveByName(book.id, parsed.data.reserveName);
          const moved = await ledger.moveReserve(userId, book.id, reserve.id, {
            action: parsed.data.action,
            amountCents: Math.round(parsed.data.amountBRL * 100),
            date: parsed.data.date,
          });
          return ok({ ok: true, reserve: moved.reserve, transactionId: moved.transactionId });
        }

        if (toolName === "resumo_mes") {
          const parsed = resumoMesSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const now = new Date();
          const year = parsed.data.year ?? now.getUTCFullYear();
          const month = parsed.data.month ?? now.getUTCMonth() + 1;
          const ov = await ledger.getOverview(userId, book.id, year, month);
          return ok({
            book: { id: ov.book.id, name: ov.book.name },
            year,
            month,
            incomeCents: ov.summary.incomeCents,
            expenseCents: ov.summary.expenseCents,
            netCents: ov.summary.netCents,
            projected: ov.summary.projected,
            patrimony: ov.patrimony,
            accounts: ov.accounts.map((a) => ({
              id: a.id,
              name: a.name,
              type: a.type,
              balanceCents: a.balanceCents,
              projectedBalanceCents: a.projectedBalanceCents,
              totalDebtCents: a.totalDebtCents,
              availableLimitCents: a.availableLimitCents,
            })),
            reserves: ov.reserves.map((r) => ({ id: r.id, name: r.name, balanceCents: r.balanceCents })),
            transactions: ov.transactions,
          });
        }

        if (toolName === "listar_faturas") {
          const parsed = listarFaturasSchema.safeParse(args);
          if (!parsed.success) return fail("Informe `cycle` no formato YYYY-MM.");
          const cycle = parsed.data.cycle ?? new Date().toISOString().slice(0, 7);
          const invoices = await ledger.getInvoices(userId, book.id, cycle);
          return ok({ book: { id: book.id, name: book.name }, cycle, invoices });
        }

        if (toolName === "criar_lancamento") {
          const parsed = criarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const acc = await ledger.resolveAccountByName(book.id, parsed.data.accountName);
          const categoryId = await ledger.resolveCategoryByName(book.id, parsed.data.categoryName);
          const amountCents = Math.round(parsed.data.amountBRL * 100);
          const date = parsed.data.date || new Date().toISOString().slice(0, 10);

          const created = await ledger.createTransaction(
            userId,
            book.id,
            {
              accountId: acc.id,
              kind: parsed.data.kind,
              description: parsed.data.description,
              amountCents,
              date,
              categoryId,
              tags: parsed.data.tags ?? [],
              isPix: parsed.data.isPix,
            },
            { kind: "ai", toolName: "criar_lancamento" }
          );
          return ok({
            ok: true,
            transactionId: created.transaction.id,
            logId: created.logId,
            summary: created.summary,
          });
        }

        if (toolName === "alterar_lancamento") {
          const parsed = alterarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const updated = await ledger.updateTransaction(
            userId,
            book.id,
            parsed.data.transactionId,
            {
              description: parsed.data.description,
              amountCents: parsed.data.amountBRL !== undefined ? Math.round(parsed.data.amountBRL * 100) : undefined,
            },
            { kind: "ai", confirmedInChat: Boolean(parsed.data.confirmedInChat), toolName: "alterar_lancamento" }
          );
          return ok({
            ok: true,
            transactionId: updated.transaction.id,
            logId: updated.logId,
            summary: updated.summary,
          });
        }

        if (toolName === "apagar_lancamento") {
          const parsed = apagarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const deleted = await ledger.deleteTransaction(userId, book.id, parsed.data.transactionId, {
            kind: "ai",
            confirmedInChat: Boolean(parsed.data.confirmedInChat),
            toolName: "apagar_lancamento",
          });
          return ok({ ok: true, logId: deleted.logId, summary: deleted.summary });
        }

        if (toolName === "apagar_estrutura") {
          const parsed = apagarEstruturaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const deleted = await ledger.deleteStructureFromAi(
            userId,
            book.id,
            parsed.data.entityType,
            parsed.data.entityId,
            Boolean(parsed.data.confirmedInChat)
          );
          return ok({ ok: true, summary: deleted.summary, returnedCents: deleted.returnedCents });
        }

        if (toolName === "pagar_fatura") {
          const parsed = pagarFaturaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const card = await ledger.resolveAccountByName(book.id, parsed.data.cardName, "card");
          const sourceAcc = parsed.data.sourceAccountName
            ? await ledger.resolveAccountByName(book.id, parsed.data.sourceAccountName)
            : undefined;
          const cycle = parsed.data.cycle ?? new Date().toISOString().slice(0, 7);
          const paid = await ledger.payInvoice(
            userId,
            book.id,
            {
              cardId: card.id,
              cycleKey: cycle,
              sourceAccountId: sourceAcc?.id,
              amountCents: parsed.data.amountBRL !== undefined ? Math.round(parsed.data.amountBRL * 100) : undefined,
              date: parsed.data.date,
            },
            { kind: "ai", toolName: "pagar_fatura" }
          );
          return ok({
            ok: true,
            paymentId: paid.paymentId,
            summary: paid.summary,
            invoiceStatus: paid.invoice.status,
            remainingCents: paid.invoice.remainingCents,
            availableLimitCents: paid.invoice.availableLimitCents,
          });
        }

        if (toolName === "estornar_lancamento") {
          const parsed = estornarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const ref = await ledger.refundTransaction(
            userId,
            book.id,
            parsed.data.transactionId,
            {
              amountCents: parsed.data.amountBRL !== undefined ? Math.round(parsed.data.amountBRL * 100) : undefined,
              date: parsed.data.date,
            },
            { kind: "ai", confirmedInChat: Boolean(parsed.data.confirmedInChat), toolName: "estornar_lancamento" }
          );
          return ok({
            ok: true,
            refundTransactionId: ref.refundTransaction.id,
            originalRefunded: ref.original.refunded,
            summary: ref.summary,
          });
        }

        if (toolName === "efetivar_lancamento") {
          const parsed = efetivarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const res = await ledger.setTransactionStatus(
            userId,
            book.id,
            parsed.data.transactionId,
            parsed.data.realized ? "realized" : "pending",
            { kind: "ai", toolName: "efetivar_lancamento" }
          );
          return ok({
            ok: true,
            transactionId: res.transaction.id,
            status: res.transaction.status,
            summary: res.summary,
          });
        }

        if (toolName === "resumo_patrimonio") {
          const res = await ledger.getPatrimonySummary(userId, book.id);
          return ok({
            book: { id: res.book.id, name: res.book.name },
            patrimony: res.patrimony,
            cards: res.accounts
              .filter((a) => a.type === "card")
              .map((c) => ({
                id: c.id,
                name: c.name,
                limitCents: c.limitCents ?? 0,
                totalDebtCents: c.totalDebtCents ?? 0,
                availableLimitCents: c.availableLimitCents ?? 0,
              })),
          });
        }

        return fail(`Tool MCP desconhecida: ${toolName}`);
      } catch (err) {
        if (err instanceof LedgerError) {
          return fail(err.message, err.extra);
        }
        return fail((err as Error).message || "Erro interno na chamada MCP.");
      }
    }

    return reply.code(400).send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Método MCP não suportado: ${method}` },
    });
  });
}

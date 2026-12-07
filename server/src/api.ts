import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DbClient } from "./db.js";
import type { ServerConfig } from "./config.js";
import {
  generateMcpToken,
  generateRecoveryKey,
  hashPassword,
  newId,
  verifyPassword,
  verifyRecoveryKey,
  type AiEvent,
  type AiEventBus,
  type AuthService,
} from "./auth.js";
import { LedgerError, type Ledger } from "./ledger.js";
import { PluggyError, type PluggyService } from "./pluggy.js";

function handleLedgerError(reply: FastifyReply, err: unknown) {
  if (err instanceof LedgerError) {
    return reply.code(err.statusCode).send({ error: err.message, ...(err.extra ?? {}) });
  }
  if (err instanceof PluggyError) {
    return reply.code(err.statusCode).send({ error: err.message });
  }
  throw err;
}

function resolveAllowedOrigin(origin: string | undefined, corsOrigins: string[] | true): string | null {
  if (!origin) return null;
  if (corsOrigins === true) return origin;
  return corsOrigins.includes(origin) ? origin : null;
}

export async function registerApiRoutes(
  app: FastifyInstance,
  deps: {
    db: DbClient;
    ledger: Ledger;
    pluggy: PluggyService;
    auth: AuthService;
    config: ServerConfig;
    eventBus: AiEventBus;
  }
): Promise<void> {
  const { db, ledger, pluggy, auth, config, eventBus } = deps;

  const authRateLimit = config.rateLimitEnabled
    ? { config: { rateLimit: { max: config.rateLimitMaxAuth, timeWindow: "1 minute" } } }
    : {};

  async function requireUser(
    req: FastifyRequest,
    reply: FastifyReply
  ): Promise<{ id: string; name: string; email: string; theme: string } | null> {
    const authHeader = req.headers.authorization || "";
    const raw = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const payload = auth.verifySessionToken(raw);
    if (!payload) {
      reply.code(401).send({ error: "Sessão expirada ou ausente. Entre novamente." });
      return null;
    }
    const user = await db.get<{ id: string; name: string; email: string; theme: string }>(
      "SELECT id, name, email, theme FROM users WHERE id = $1",
      [payload.sub]
    );
    if (!user) {
      reply.code(401).send({ error: "Usuário não encontrado." });
      return null;
    }
    return user;
  }

  // === CONFIG PÚBLICA MÍNIMA ===
  app.get("/api/config", async () => ({
    allowRegistration: config.allowRegistration,
    demoMode: config.seedDemo && Boolean(config.demoPassword),
  }));

  // === AUTH ===
  app.post("/api/auth/login", authRateLimit, async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(4) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe e-mail e senha válidos." });
    const row = await db.get<Record<string, unknown>>(
      "SELECT * FROM users WHERE lower(email) = lower($1)",
      [body.data.email]
    );
    if (!row || !verifyPassword(body.data.password, String(row.password_hash))) {
      return reply.code(401).send({ error: "E-mail ou senha incorretos." });
    }
    const token = auth.signSessionToken(String(row.id), String(row.email));
    return {
      token,
      user: { id: String(row.id), name: String(row.name), email: String(row.email), theme: String(row.theme) },
    };
  });

  app.post("/api/auth/register", authRateLimit, async (req, reply) => {
    if (!config.allowRegistration) {
      return reply.code(403).send({ error: "Cadastro público desativado nesta instância." });
    }
    const body = z
      .object({ name: z.string().min(2), email: z.string().email(), password: z.string().min(6) })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Preencha nome, e-mail e senha (mín. 6 caracteres)." });
    const exists = await db.get("SELECT id FROM users WHERE lower(email) = lower($1)", [body.data.email]);
    if (exists) return reply.code(409).send({ error: "Já existe uma conta com este e-mail." });
    const id = newId("usr");
    const now = new Date().toISOString();
    const recovery = generateRecoveryKey();
    const email = body.data.email.toLowerCase();
    await db.run(
      "INSERT INTO users (id, name, email, password_hash, recovery_key_hash, theme, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [id, body.data.name, email, hashPassword(body.data.password), recovery.hash, "light", now]
    );
    const token = auth.signSessionToken(id, email);
    return reply.code(201).send({
      token,
      user: { id, name: body.data.name, email, theme: "light" },
      recoveryKey: recovery.raw,
    });
  });

  // Redefinição de senha real via chave aleatória de recuperação (sem stub)
  app.post("/api/auth/reset-with-key", authRateLimit, async (req, reply) => {
    const body = z
      .object({
        email: z.string().email(),
        recoveryKey: z.string().min(16),
        newPassword: z.string().min(6),
      })
      .safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "Informe e-mail, chave de recuperação e nova senha (mín. 6 caracteres)." });
    }
    const row = await db.get<Record<string, unknown>>(
      "SELECT id, email, recovery_key_hash FROM users WHERE lower(email) = lower($1)",
      [body.data.email]
    );
    if (!row || !verifyRecoveryKey(body.data.recoveryKey, row.recovery_key_hash as string | null)) {
      return reply.code(401).send({ error: "E-mail ou chave de recuperação inválidos." });
    }
    const nextRecovery = generateRecoveryKey();
    await db.run("UPDATE users SET password_hash = $1, recovery_key_hash = $2 WHERE id = $3", [
      hashPassword(body.data.newPassword),
      nextRecovery.hash,
      String(row.id),
    ]);
    return {
      ok: true,
      message: "Senha redefinida com sucesso. Guarde a nova chave de recuperação exibida.",
      newRecoveryKey: nextRecovery.raw,
    };
  });

  app.post("/api/auth/recovery-key/rotate", authRateLimit, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const nextRecovery = generateRecoveryKey();
    await db.run("UPDATE users SET recovery_key_hash = $1 WHERE id = $2", [nextRecovery.hash, user.id]);
    return { ok: true, recoveryKey: nextRecovery.raw };
  });

  app.get("/api/auth/me", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return { user };
  });

  app.patch("/api/auth/preferences", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const body = z
      .object({
        theme: z.enum(["light", "dark", "system"]).optional(),
        name: z.string().min(2).optional(),
        newPassword: z.string().min(6).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    if (body.data.theme) await db.run("UPDATE users SET theme = $1 WHERE id = $2", [body.data.theme, user.id]);
    if (body.data.name) await db.run("UPDATE users SET name = $1 WHERE id = $2", [body.data.name, user.id]);
    if (body.data.newPassword) {
      await db.run("UPDATE users SET password_hash = $1 WHERE id = $2", [hashPassword(body.data.newPassword), user.id]);
    }
    const updated = await db.get("SELECT id, name, email, theme FROM users WHERE id = $1", [user.id]);
    return { user: updated };
  });

  // === SSE (Windows IA live highlight — proxy-safe) ===
  app.get("/api/events", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;

    reply.hijack();
    const allowedOrigin = resolveAllowedOrigin(req.headers.origin, config.corsOrigins);
    const headers: Record<string, string> = {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    };
    if (allowedOrigin) {
      headers["Access-Control-Allow-Origin"] = allowedOrigin;
      headers["Access-Control-Allow-Credentials"] = "true";
      headers["Vary"] = "Origin";
    }

    reply.raw.writeHead(200, headers);
    reply.raw.flushHeaders?.();
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    const listener = (ev: AiEvent) => {
      if (ev.userId === user.id && !reply.raw.writableEnded) {
        reply.raw.write(`event: ai\ndata: ${JSON.stringify(ev)}\n\n`);
      }
    };
    eventBus.on(listener);

    const keepAlive = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(`: ping\n\n`);
      }
    }, 25000);

    const cleanup = () => {
      clearInterval(keepAlive);
      eventBus.off(listener);
    };
    req.raw.on("close", cleanup);
    req.raw.on("error", cleanup);
  });

  // === LIVROS ===
  app.get("/api/books", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return { books: await ledger.listBooks(user.id) };
  });

  app.post("/api/books", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const body = z
      .object({
        name: z.string().min(1),
        type: z.enum(["individual", "comercial"]).default("individual"),
        color: z.string().default("#0D6E6B"),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o nome do livro." });
    try {
      const book = await ledger.createBook(user.id, body.data);
      return reply.code(201).send({ book });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    try {
      await ledger.deleteBook(user.id, bookId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === OVERVIEW & TRANSAÇÕES POR PERÍODO ===
  app.get("/api/books/:bookId/overview", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const q = req.query as { year?: string; month?: string };
    const year = Number(q.year || 2026);
    const month = Number(q.month || 12);
    try {
      return await ledger.getOverview(user.id, bookId, year, month);
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.get("/api/books/:bookId/transactions", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const q = req.query as { from?: string; to?: string };
    try {
      const transactions = await ledger.listTransactionsRange(user.id, bookId, q.from?.trim(), q.to?.trim());
      return { transactions };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === PATRIMÔNIO (5 camadas + indicador auxiliar, ADR-0008) ===
  app.get("/api/books/:bookId/patrimony", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const q = req.query as { year?: string; month?: string };
    try {
      return await ledger.getPatrimonySummary(
        user.id,
        bookId,
        q.year ? Number(q.year) : undefined,
        q.month ? Number(q.month) : undefined
      );
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === INVESTIMENTOS ===
  app.post("/api/books/:bookId/investments", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({
        bankId: z.string().min(1),
        name: z.string().min(1),
        type: z.enum(["cdb", "tesouro", "lci_lca", "acoes", "fiis", "fundos", "cripto", "outros"]).default("cdb"),
        appliedCents: z.number().int().min(0),
        currentCents: z.number().int().min(0),
        yieldInfo: z.string().nullable().optional(),
        fundingMode: z.enum(["initial_balance", "apply_from_checking"]).default("initial_balance"),
        checkingAccountId: z.string().nullable().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados do investimento inválidos." });
    try {
      const investment = await ledger.createInvestment(user.id, bookId, body.data);
      return reply.code(201).send({ investment });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/investments/:investmentId/redeem", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, investmentId } = req.params as { bookId: string; investmentId: string };
    const body = z
      .object({
        amountCents: z.number().int().positive(),
        checkingAccountId: z.string().min(1).optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe um valor de resgate maior que zero." });
    try {
      return await ledger.redeemInvestment(user.id, bookId, investmentId, body.data);
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/investments/:investmentId/reconcile", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, investmentId } = req.params as { bookId: string; investmentId: string };
    const body = z
      .object({
        newCurrentCents: z.number().int().min(0),
        note: z.string().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o saldo atual do investimento." });
    try {
      return await ledger.reconcileInvestment(user.id, bookId, investmentId, body.data);
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/investments/:investmentId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, investmentId } = req.params as { bookId: string; investmentId: string };
    try {
      await ledger.deleteInvestment(user.id, bookId, investmentId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === BANCOS & CONTAS ===
  app.post("/api/books/:bookId/banks", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({
        name: z.string().min(1),
        slug: z.enum(["nubank", "itau", "picpay", "mp", "custom"]).default("custom"),
        monogram: z.string().min(1).max(3),
        color: z.string().default("#0D6E6B"),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe nome e sigla do banco." });
    try {
      const bank = await ledger.createBank(user.id, bookId, body.data);
      return reply.code(201).send({ bank });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/banks/:bankId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, bankId } = req.params as { bookId: string; bankId: string };
    try {
      await ledger.deleteBank(user.id, bookId, bankId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/accounts", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({
        name: z.string().min(1),
        type: z.enum(["checking", "card", "wallet"]),
        bankId: z.string().nullable().optional(),
        balanceCents: z.number().int().default(0),
        last4: z.string().max(4).nullable().optional(),
        limitCents: z.number().int().nullable().optional(),
        closingDay: z.number().int().min(1).max(31).nullable().optional(),
        dueDay: z.number().int().min(1).max(31).nullable().optional(),
        agencyInfo: z.string().nullable().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados da conta inválidos." });
    try {
      const account = await ledger.createAccount(user.id, bookId, body.data);
      return reply.code(201).send({ account });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.patch("/api/books/:bookId/accounts/:accountId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, accountId } = req.params as { bookId: string; accountId: string };
    const body = z
      .object({
        name: z.string().min(1).optional(),
        balanceCents: z.number().int().optional(),
        limitCents: z.number().int().optional(),
        closingDay: z.number().int().min(1).max(31).optional(),
        dueDay: z.number().int().min(1).max(31).optional(),
        last4: z.string().max(4).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    try {
      const account = await ledger.updateAccount(user.id, bookId, accountId, body.data);
      return { account };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/accounts/:accountId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, accountId } = req.params as { bookId: string; accountId: string };
    try {
      await ledger.deleteAccount(user.id, bookId, accountId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === LANÇAMENTOS ===
  app.post("/api/books/:bookId/transactions", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({
        accountId: z.string().min(1),
        kind: z.enum(["income", "expense"]),
        description: z.string().min(1),
        amountCents: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        categoryId: z.string().nullable().optional(),
        tags: z.array(z.string()).default([]),
        isPix: z.boolean().default(false),
        installments: z.number().int().min(1).max(48).default(1),
        recurring: z.boolean().default(false),
        status: z.enum(["realized", "pending"]).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Verifique valor, descrição, data e conta." });
    try {
      const res = await ledger.createTransaction(user.id, bookId, body.data, { kind: "human" });
      return reply.code(201).send({ transaction: res.transaction, createdCount: res.createdCount });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.patch("/api/books/:bookId/transactions/:txId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    const body = z
      .object({
        description: z.string().min(1).optional(),
        amountCents: z.number().int().positive().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        accountId: z.string().optional(),
        categoryId: z.string().nullable().optional(),
        tags: z.array(z.string()).optional(),
        isPix: z.boolean().optional(),
        status: z.enum(["realized", "pending"]).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    try {
      const res = await ledger.updateTransaction(user.id, bookId, txId, body.data, { kind: "human" });
      return { transaction: res.transaction };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/transactions/:txId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    try {
      await ledger.deleteTransaction(user.id, bookId, txId, { kind: "human" });
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.patch("/api/books/:bookId/transactions/:txId/status", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    const body = z.object({ status: z.enum(["realized", "pending"]) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Status inválido (use realized ou pending)." });
    try {
      const res = await ledger.setTransactionStatus(user.id, bookId, txId, body.data.status, { kind: "human" });
      return { transaction: res.transaction };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/transactions/:txId/refund", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    const body = z
      .object({
        amountCents: z.number().int().positive().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .optional()
      .safeParse(req.body ?? undefined);
    if (!body.success) return reply.code(400).send({ error: "Dados de estorno inválidos." });
    try {
      const res = await ledger.toggleRefund(user.id, bookId, txId, body.data);
      return { transaction: res.transaction, refundTransaction: res.refundTransaction };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/installments/:groupId/settle", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, groupId } = req.params as { bookId: string; groupId: string };
    try {
      await ledger.settleInstallments(user.id, bookId, groupId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/recurrences/:groupId/stop", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, groupId } = req.params as { bookId: string; groupId: string };
    try {
      await ledger.stopRecurrence(user.id, bookId, groupId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === TRANSFERÊNCIAS ===
  app.post("/api/books/:bookId/transfers", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({
        sourceAccountId: z.string().min(1),
        destinationAccountId: z.string().min(1),
        destinationBookId: z.string().optional(),
        amountCents: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        description: z.string().optional(),
        status: z.enum(["realized", "pending"]).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados de transferência inválidos." });
    try {
      const res = await ledger.createTransfer(user.id, bookId, body.data);
      return reply.code(201).send({ ok: true, id: res.id, linkedId: res.linkedId });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === FATURAS (ADR-0002) ===
  app.get("/api/books/:bookId/invoices", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const cycle = (req.query as { cycle?: string }).cycle || "2026-12";
    try {
      const invoices = await ledger.getInvoices(user.id, bookId, cycle);
      return { cycle, invoices };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/invoices/:cardId/:cycleKey/pay", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, cardId, cycleKey } = req.params as { bookId: string; cardId: string; cycleKey: string };
    const body = z
      .object({
        sourceAccountId: z.string().min(1).optional(),
        amountCents: z.number().int().positive().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: "Dados de pagamento da fatura inválidos." });
    try {
      return await ledger.payInvoice(user.id, bookId, { cardId, cycleKey, ...body.data }, { kind: "human" });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/invoices/:cardId/:cycleKey/reopen", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, cardId, cycleKey } = req.params as { bookId: string; cardId: string; cycleKey: string };
    try {
      const invoice = await ledger.reopenInvoice(user.id, bookId, cardId, cycleKey);
      return { ok: true, invoice };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/invoices/payments/:paymentId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, paymentId } = req.params as { bookId: string; paymentId: string };
    try {
      const res = await ledger.undoInvoicePayment(user.id, bookId, paymentId);
      return { ok: true, invoice: res.invoice };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.patch("/api/books/:bookId/invoices/:cardId/:cycleKey", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, cardId, cycleKey } = req.params as { bookId: string; cardId: string; cycleKey: string };
    const body = z
      .object({
        status: z.enum(["open", "paid", "overdue"]),
        sourceAccountId: z.string().min(1).optional(),
        amountCents: z.number().int().positive().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Estado de fatura inválido." });
    try {
      const res = await ledger.setInvoiceStatus(user.id, bookId, cardId, cycleKey, body.data.status, body.data);
      return { ok: true, cardId, cycleKey, status: res.invoice.status, invoice: res.invoice, paymentId: res.paymentId };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === RESERVAS ===
  app.post("/api/books/:bookId/reserves", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({
        name: z.string().min(1),
        checkingAccountId: z.string().min(1),
        goalCents: z.number().int().positive(),
        goalDate: z.string().nullable().optional(),
        cdiAnnualPct: z.number().positive().default(12.15),
        mode: z.enum(["comum", "turbo"]).default("comum"),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe nome, conta corrente e meta da Reserva." });
    try {
      const reserve = await ledger.createReserve(user.id, bookId, body.data);
      return reply.code(201).send({ reserve });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.patch("/api/books/:bookId/reserves/:reserveId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    const body = z
      .object({
        name: z.string().min(1).optional(),
        goalCents: z.number().int().positive().optional(),
        goalDate: z.string().nullable().optional(),
        cdiAnnualPct: z.number().positive().optional(),
        mode: z.enum(["comum", "turbo"]).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    try {
      const reserve = await ledger.updateReserve(user.id, bookId, reserveId, body.data);
      return { reserve };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/reserves/:reserveId/reconcile", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    const body = z
      .object({
        newBalanceCents: z.number().int().min(0),
        note: z.string().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o novo saldo da Reserva." });
    try {
      return await ledger.reconcileReserve(user.id, bookId, reserveId, body.data);
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/reserves/:reserveId/move", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    const body = z
      .object({
        action: z.enum(["aporte", "resgate"]),
        amountCents: z.number().int().positive(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe um valor maior que zero." });
    try {
      return await ledger.moveReserve(user.id, bookId, reserveId, body.data);
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/reserves/:reserveId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    try {
      const res = await ledger.deleteReserve(user.id, bookId, reserveId);
      return { ok: true, returnedCents: res.returnedCents };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === CATEGORIAS & ETIQUETAS ===
  app.post("/api/books/:bookId/categories", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z
      .object({ name: z.string().min(1), color: z.string().default("#0D6E6B"), icon: z.string().default("tags") })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o nome da categoria." });
    try {
      const category = await ledger.createCategory(user.id, bookId, body.data);
      return reply.code(201).send({ category });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/categories/:catId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, catId } = req.params as { bookId: string; catId: string };
    try {
      await ledger.deleteCategory(user.id, bookId, catId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.post("/api/books/:bookId/tags", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const body = z.object({ name: z.string().min(1) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o nome da etiqueta." });
    try {
      const tag = await ledger.createTag(user.id, bookId, body.data.name);
      return reply.code(201).send({ tag });
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.delete("/api/books/:bookId/tags/:tagId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId, tagId } = req.params as { bookId: string; tagId: string };
    try {
      await ledger.deleteTag(user.id, bookId, tagId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === LOG DA IA & TOKENS MCP ===
  app.get("/api/ai/logs", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return { logs: await ledger.listAiLogs(user.id) };
  });

  app.post("/api/ai/logs/:logId/undo", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { logId } = req.params as { logId: string };
    try {
      await ledger.undoAiLog(user.id, logId);
      return { ok: true };
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  app.get("/api/mcp/tokens", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const rows = await db.query<Record<string, unknown>>(
      "SELECT id, label, prefix, last4, created_at, last_used_at FROM mcp_tokens WHERE user_id = $1 ORDER BY created_at DESC",
      [user.id]
    );
    return {
      tokens: rows.map((r) => ({
        id: String(r.id),
        label: String(r.label),
        prefix: String(r.prefix),
        last4: String(r.last4),
        createdAt: String(r.created_at),
        lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      })),
    };
  });

  app.post("/api/mcp/tokens", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const body = z.object({ label: z.string().min(1).default("Grok Bot") }).safeParse(req.body);
    const label = body.success ? body.data.label : "Grok Bot";
    const generated = generateMcpToken();
    const id = newId("tok");
    const now = new Date().toISOString();
    await db.run(
      "INSERT INTO mcp_tokens (id, user_id, label, token_hash, prefix, last4, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [id, user.id, label, generated.hash, generated.prefix, generated.last4, now]
    );
    return reply.code(201).send({
      token: { id, label, prefix: generated.prefix, last4: generated.last4, createdAt: now, lastUsedAt: null },
      rawToken: generated.raw,
    });
  });

  app.delete("/api/mcp/tokens/:tokenId", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { tokenId } = req.params as { tokenId: string };
    await db.run("DELETE FROM mcp_tokens WHERE id = $1 AND user_id = $2", [tokenId, user.id]);
    return { ok: true };
  });

  // === EXPORTAÇÃO CSV ===
  app.get("/api/books/:bookId/export/csv", async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const q = req.query as { year?: string; month?: string };
    try {
      const csv = await ledger.exportBookCsv(user.id, bookId, q.year, q.month);
      reply.header("Content-Type", "text/csv; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="${csv.filename}"`);
      return csv.content;
    } catch (err) {
      return handleLedgerError(reply, err);
    }
  });

  // === OPEN FINANCE BRASIL (MEU PLUGGY — ADR-0007) ===
  await app.register(async (ofApp) => {
    const parseRawJson = (
      req: FastifyRequest,
      body: string,
      done: (err: Error | null, parsed?: unknown) => void
    ) => {
      (req as FastifyRequest & { rawBody?: string }).rawBody = body;
      if (!body || !body.trim()) {
        return done(null, {});
      }
      try {
        done(null, JSON.parse(body));
      } catch {
        done(null, body);
      }
    };
    ofApp.removeAllContentTypeParsers();
    ofApp.addContentTypeParser("application/json", { parseAs: "string" }, parseRawJson);
    ofApp.addContentTypeParser("*", { parseAs: "string" }, parseRawJson);

    // Status geral: credenciais (sem segredos), conexões (items) e mapeamentos 1-para-1
    ofApp.get("/api/open-finance/status", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      try {
        return await pluggy.getStatus(user.id);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Salva Client ID / Client Secret (criptografado AES-256-GCM) / Webhook Secret
    ofApp.put("/api/open-finance/config", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const body = z
        .object({
          clientId: z.string().uuid("Client ID deve ser um UUID válido."),
          clientSecret: z.string().min(8).optional(),
          webhookSecret: z.string().min(8).optional(),
          webhookUrl: z.string().url().nullable().optional(),
          autoSyncEnabled: z.boolean().optional(),
        })
        .safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: body.error.issues[0]?.message || "Configuração Open Finance inválida." });
      }
      try {
        const saved = await pluggy.saveConfig(user.id, body.data);
        return { ok: true, config: saved };
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Gera token de uso único (10 min) para provisionar Client Secret via AI Ecosystem / script seguro
    ofApp.post("/api/open-finance/provision-token", authRateLimit, async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      return pluggy.createProvisionToken(user.id);
    });

    // Consome token de uso único e grava Client Secret criptografado + testa /auth no Pluggy
    ofApp.post("/api/open-finance/provision", authRateLimit, async (req, reply) => {
      const body = z
        .object({
          provisionToken: z.string().min(16),
          clientId: z.string().uuid("Client ID deve ser um UUID válido."),
          clientSecret: z.string().min(8),
          webhookSecret: z.string().min(8).optional(),
          webhookUrl: z.string().url().nullable().optional(),
        })
        .safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: "Dados de provisionamento inválidos." });
      }
      try {
        const res = await pluggy.provisionConfigWithToken(body.data);
        return { ok: true, ...res };
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Testa autenticação real contra POST https://api.pluggy.ai/auth
    ofApp.post("/api/open-finance/test", authRateLimit, async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      try {
        return await pluggy.testConnection(user.id);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Gera connect_token temporário (30 min) para abrir o Pluggy Connect Widget
    ofApp.post("/api/open-finance/connect-token", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const body = z
        .object({
          itemId: z.string().uuid().optional(),
          webhookUrl: z.string().url().optional(),
        })
        .optional()
        .safeParse(req.body ?? undefined);
      if (!body.success) return reply.code(400).send({ error: "Parâmetros inválidos para connect_token." });
      try {
        return await pluggy.createConnectToken(user.id, body.data);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Registra webhook em tempo real no Pluggy apontando para esta instância do Folio
    ofApp.post("/api/open-finance/webhook/register", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const body = z
        .object({
          webhookUrl: z.string().url().optional(),
        })
        .optional()
        .safeParse(req.body ?? undefined);
      if (!body.success) return reply.code(400).send({ error: "URL do webhook inválida." });
      try {
        return await pluggy.registerWebhook(user.id, body.data?.webhookUrl);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Vincula um Item ID do Meu Pluggy e lista as contas bancárias/cartões disponíveis nele
    ofApp.post("/api/open-finance/items", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const body = z
        .object({
          pluggyItemId: z.string().uuid("Informe um Item ID (UUID) válido do Pluggy."),
        })
        .safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: body.error.issues[0]?.message || "Item ID inválido." });
      }
      try {
        const res = await pluggy.addItem(user.id, body.data.pluggyItemId);
        return reply.code(201).send(res);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    ofApp.delete("/api/open-finance/items/:itemId", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const { itemId } = req.params as { itemId: string };
      try {
        await pluggy.removeItem(user.id, itemId);
        return { ok: true };
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    ofApp.get("/api/open-finance/items/:itemId/accounts", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const { itemId } = req.params as { itemId: string };
      try {
        const accounts = await pluggy.listRemoteAccounts(user.id, itemId);
        return { accounts };
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Mapeamento explícito 1-para-1 (ADR-0007)
    ofApp.put("/api/open-finance/mappings", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const body = z
        .object({
          pluggyItemId: z.string().uuid(),
          pluggyAccountId: z.string().min(1),
          pluggyAccountName: z.string().min(1),
          pluggyAccountType: z.enum(["BANK", "CREDIT"]),
          bookId: z.string().min(1),
          folioAccountId: z.string().min(1),
        })
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "Dados de mapeamento inválidos." });
      try {
        const mapping = await pluggy.saveMapping(user.id, body.data);
        return { mapping };
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    ofApp.delete("/api/open-finance/mappings/:mappingId", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const { mappingId } = req.params as { mappingId: string };
      try {
        await pluggy.deleteMapping(user.id, mappingId);
        return { ok: true };
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Botão "Sincronizar agora" (ADR-0007)
    ofApp.post("/api/open-finance/sync", async (req, reply) => {
      const user = await requireUser(req, reply);
      if (!user) return;
      const body = z
        .object({
          itemId: z.string().uuid().optional(),
          mappingId: z.string().min(1).optional(),
          fromDays: z.number().int().min(1).max(365).optional(),
          triggerRefresh: z.boolean().optional(),
        })
        .optional()
        .safeParse(req.body ?? undefined);
      if (!body.success) return reply.code(400).send({ error: "Parâmetros de sincronização inválidos." });
      try {
        return await pluggy.sync(user.id, body.data);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });

    // Webhook em tempo real do Pluggy (rota pública autenticada via HMAC X-Pluggy-Signature ou X-Folio-Webhook-Token)
    ofApp.post("/api/open-finance/webhook", authRateLimit, async (req, reply) => {
      const rawBody =
        (req as FastifyRequest & { rawBody?: string }).rawBody ??
        (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));
      try {
        return await pluggy.handleWebhook(rawBody, req.headers);
      } catch (err) {
        return handleLedgerError(reply, err);
      }
    });
  });
}

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import {
  computeInvoiceCycleDates,
  computeInvoiceCycleKey,
  resolveInvoiceStatus,
  type Account,
  type Bank,
  type Book,
  type Category,
  type InvoiceCycle,
  type InvoiceStatus,
  type MonthSummary,
  type Reserve,
  type Tag,
  type Transaction,
} from "@folio/shared";
import type { DbClient } from "./db.js";
import {
  aiEventBus,
  generateMcpToken,
  hashPassword,
  newId,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
  type AiEvent,
} from "./auth.js";

function mapBook(r: Record<string, unknown>): Book {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    name: String(r.name),
    type: r.type as Book["type"],
    color: String(r.color),
    createdAt: String(r.created_at),
  };
}

function mapBank(r: Record<string, unknown>): Bank {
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

function mapAccount(r: Record<string, unknown>): Account {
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
    aiCreated: Boolean(Number(r.ai_created)),
    aiModifiedAt: r.ai_modified_at ? String(r.ai_modified_at) : null,
    userCorrected: Boolean(Number(r.user_corrected)),
    createdAt: String(r.created_at),
  };
}

function mapReserve(r: Record<string, unknown>): Reserve {
  return {
    id: String(r.id),
    bookId: String(r.book_id),
    checkingAccountId: String(r.checking_account_id),
    name: String(r.name),
    balanceCents: Number(r.balance_cents),
    goalCents: Number(r.goal_cents),
    goalDate: r.goal_date ? String(r.goal_date) : null,
    cdiAnnualPct: Number(r.cdi_annual_pct),
    mode: r.mode as Reserve["mode"],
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

async function requireUser(req: FastifyRequest, reply: FastifyReply, db: DbClient): Promise<{ id: string; name: string; email: string; theme: string } | null> {
  const authHeader = req.headers.authorization || "";
  const raw = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const payload = verifySessionToken(raw);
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

async function assertBookOwner(db: DbClient, userId: string, bookId: string): Promise<Book | null> {
  const row = await db.get<Record<string, unknown>>(
    "SELECT * FROM books WHERE id = $1 AND user_id = $2",
    [bookId, userId]
  );
  return row ? mapBook(row) : null;
}

async function assertAccountInBook(db: DbClient, bookId: string, accountId: string): Promise<boolean> {
  const row = await db.get<{ id: string }>("SELECT id FROM accounts WHERE id = $1 AND book_id = $2", [accountId, bookId]);
  return Boolean(row);
}

async function assertBankInBook(db: DbClient, bookId: string, bankId: string): Promise<boolean> {
  const row = await db.get<{ id: string }>("SELECT id FROM banks WHERE id = $1 AND book_id = $2", [bankId, bookId]);
  return Boolean(row);
}

async function assertCategoryInBook(db: DbClient, bookId: string, categoryId: string): Promise<boolean> {
  const row = await db.get<{ id: string }>("SELECT id FROM categories WHERE id = $1 AND book_id = $2", [categoryId, bookId]);
  return Boolean(row);
}

export async function applyBalanceDelta(db: DbClient, accountId: string, deltaCents: number): Promise<void> {
  const acc = await db.get<Record<string, unknown>>("SELECT * FROM accounts WHERE id = $1", [accountId]);
  if (!acc || acc.type === "card") return;
  const next = Number(acc.balance_cents) + deltaCents;
  if (acc.type === "wallet" && next < 0) {
    throw new Error("A Carteira (dinheiro vivo) não pode ficar com saldo negativo.");
  }
  await db.run("UPDATE accounts SET balance_cents = $1 WHERE id = $2", [next, accountId]);
}

export async function buildInvoices(db: DbClient, bookId: string, cycleKey: string): Promise<InvoiceCycle[]> {
  const cards = (await db.query<Record<string, unknown>>(
    "SELECT * FROM accounts WHERE book_id = $1 AND type = 'card' ORDER BY created_at ASC",
    [bookId]
  )).map(mapAccount);

  const banks = (await db.query<Record<string, unknown>>("SELECT * FROM banks WHERE book_id = $1", [bookId])).map(mapBank);
  const bankById = new Map(banks.map((b) => [b.id, b]));

  const allCardTxs = (await db.query<Record<string, unknown>>(
    "SELECT * FROM transactions WHERE book_id = $1 AND kind = 'expense' ORDER BY date DESC, created_at DESC",
    [bookId]
  )).map(mapTransaction);

  const states = await db.query<{ card_id: string; cycle_key: string; status: InvoiceStatus }>(
    "SELECT card_id, cycle_key, status FROM invoice_states WHERE cycle_key = $1",
    [cycleKey]
  );
  const stateMap = new Map(states.map((s) => [s.card_id, s.status]));
  const todayIso = new Date().toISOString().slice(0, 10);

  return cards.map((card) => {
    const closingDay = card.closingDay ?? 10;
    const dueDay = card.dueDay ?? 17;
    const dates = computeInvoiceCycleDates(cycleKey, closingDay, dueDay);
    const txs = allCardTxs.filter((tx) => tx.accountId === card.id && computeInvoiceCycleKey(tx.date, closingDay) === cycleKey);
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

export async function registerApiRoutes(app: FastifyInstance, db: DbClient): Promise<void> {
  // === AUTH ===
  app.post("/api/auth/login", async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(4) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe e-mail e senha válidos." });
    const row = await db.get<Record<string, unknown>>("SELECT * FROM users WHERE lower(email) = lower($1)", [body.data.email]);
    if (!row || !verifyPassword(body.data.password, String(row.password_hash))) {
      return reply.code(401).send({ error: "E-mail ou senha incorretos." });
    }
    const token = signSessionToken(String(row.id), String(row.email));
    return {
      token,
      user: { id: String(row.id), name: String(row.name), email: String(row.email), theme: String(row.theme) },
    };
  });

  app.post("/api/auth/register", async (req, reply) => {
    const body = z.object({ name: z.string().min(2), email: z.string().email(), password: z.string().min(6) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Preencha nome, e-mail e senha (mín. 6 caracteres)." });
    const exists = await db.get("SELECT id FROM users WHERE lower(email) = lower($1)", [body.data.email]);
    if (exists) return reply.code(409).send({ error: "Já existe uma conta com este e-mail." });
    const id = newId("usr");
    const now = new Date().toISOString();
    await db.run(
      "INSERT INTO users (id, name, email, password_hash, theme, created_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [id, body.data.name, body.data.email.toLowerCase(), hashPassword(body.data.password), "light", now]
    );
    const token = signSessionToken(id, body.data.email.toLowerCase());
    return reply.code(201).send({ token, user: { id, name: body.data.name, email: body.data.email.toLowerCase(), theme: "light" } });
  });

  app.post("/api/auth/recover", async (req, reply) => {
    const body = z.object({ email: z.string().email() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe um e-mail válido." });
    return { ok: true, message: "Se o e-mail estiver cadastrado, enviamos o link de recuperação." };
  });

  app.get("/api/auth/me", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    return { user };
  });

  app.patch("/api/auth/preferences", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const body = z.object({
      theme: z.enum(["light", "dark", "system"]).optional(),
      name: z.string().min(2).optional(),
      newPassword: z.string().min(6).optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    if (body.data.theme) await db.run("UPDATE users SET theme = $1 WHERE id = $2", [body.data.theme, user.id]);
    if (body.data.name) await db.run("UPDATE users SET name = $1 WHERE id = $2", [body.data.name, user.id]);
    if (body.data.newPassword) await db.run("UPDATE users SET password_hash = $1 WHERE id = $2", [hashPassword(body.data.newPassword), user.id]);
    const updated = await db.get("SELECT id, name, email, theme FROM users WHERE id = $1", [user.id]);
    return { user: updated };
  });

  // === SSE (Windows IA live highlight) ===
  app.get("/api/events", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    const listener = (ev: AiEvent) => {
      if (ev.userId === user.id) {
        reply.raw.write(`event: ai\ndata: ${JSON.stringify(ev)}\n\n`);
      }
    };
    aiEventBus.on("ai", listener);
    const keepAlive = setInterval(() => {
      reply.raw.write(`: ping\n\n`);
    }, 25000);
    req.raw.on("close", () => {
      clearInterval(keepAlive);
      aiEventBus.off("ai", listener);
    });
  });

  // === LIVROS ===
  app.get("/api/books", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const rows = await db.query<Record<string, unknown>>("SELECT * FROM books WHERE user_id = $1 ORDER BY created_at ASC", [user.id]);
    const books = rows.map(mapBook);
    const enriched = await Promise.all(books.map(async (b) => {
      const accs = await db.query<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE book_id = $1 AND type != 'card'", [b.id]);
      const bankCount = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM banks WHERE book_id = $1", [b.id]);
      return {
        ...b,
        totalBalanceCents: accs.reduce((s, a) => s + Number(a.balance_cents), 0),
        bankCount: Number(bankCount?.c ?? 0),
      };
    }));
    return { books: enriched };
  });

  app.post("/api/books", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const body = z.object({
      name: z.string().min(1),
      type: z.enum(["individual", "comercial"]).default("individual"),
      color: z.string().default("#0D6E6B"),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o nome do livro." });
    const id = newId("book");
    const now = new Date().toISOString();
    await db.run("INSERT INTO books (id, user_id, name, type, color, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [
      id, user.id, body.data.name, body.data.type, body.data.color, now,
    ]);
    // Cria Carteira e categorias básicas no livro novo
    await db.run(
      "INSERT INTO accounts (id, book_id, bank_id, name, type, balance_cents, agency_info, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [newId("acc"), id, null, "Carteira (Dinheiro vivo)", "wallet", 0, "Sem banco · Saldo não fica negativo", now]
    );
    await db.run("INSERT INTO categories (id, book_id, name, color, icon) VALUES ($1,$2,$3,$4,$5)", [newId("cat"), id, "Geral", "#0D6E6B", "tags"]);
    return reply.code(201).send({ book: { id, userId: user.id, ...body.data, createdAt: now } });
  });

  app.delete("/api/books/:bookId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const book = await assertBookOwner(db, user.id, bookId);
    if (!book) return reply.code(404).send({ error: "Livro não encontrado." });
    for (const tbl of ["transactions", "reserves", "accounts", "banks", "categories", "tags", "ai_logs"]) {
      await db.run(`DELETE FROM ${tbl} WHERE book_id = $1`, [bookId]);
    }
    await db.run("DELETE FROM books WHERE id = $1", [bookId]);
    return { ok: true };
  });

  // === BANCOS & CONTAS ===
  app.get("/api/books/:bookId/overview", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const book = await assertBookOwner(db, user.id, bookId);
    if (!book) return reply.code(404).send({ error: "Livro não encontrado." });

    const q = req.query as { year?: string; month?: string };
    const year = Number(q.year || 2026);
    const month = Number(q.month || 12);
    const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;

    const [banksR, accountsR, categoriesR, tagsR, reservesR, txMonthR, invoices] = await Promise.all([
      db.query<Record<string, unknown>>("SELECT * FROM banks WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
      db.query<Record<string, unknown>>("SELECT * FROM accounts WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
      db.query<Record<string, unknown>>("SELECT * FROM categories WHERE book_id = $1 ORDER BY name ASC", [bookId]),
      db.query<Record<string, unknown>>("SELECT * FROM tags WHERE book_id = $1 ORDER BY name ASC", [bookId]),
      db.query<Record<string, unknown>>("SELECT * FROM reserves WHERE book_id = $1 ORDER BY created_at ASC", [bookId]),
      db.query<Record<string, unknown>>(
        "SELECT * FROM transactions WHERE book_id = $1 AND date LIKE $2 ORDER BY date DESC, created_at DESC",
        [bookId, `${monthPrefix}%`]
      ),
      buildInvoices(db, bookId, monthPrefix),
    ]);

    const banks = banksR.map(mapBank);
    const accounts = accountsR.map(mapAccount);
    const categories: Category[] = categoriesR.map((c) => ({ id: String(c.id), bookId: String(c.book_id), name: String(c.name), color: String(c.color), icon: String(c.icon) }));
    const tags: Tag[] = tagsR.map((t) => ({ id: String(t.id), bookId: String(t.book_id), name: String(t.name) }));
    const reserves = reservesR.map(mapReserve);
    const transactions = txMonthR.map(mapTransaction);

    const incomeCents = transactions.filter((t) => t.kind === "income").reduce((s, t) => s + t.amountCents, 0);
    const expenseCents = transactions.filter((t) => t.kind === "expense" && !t.refunded).reduce((s, t) => s + t.amountCents, 0);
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

    return { book, banks, accounts, categories, tags, reserves, transactions, invoices, summary };
  });

  app.post("/api/books/:bookId/banks", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const body = z.object({
      name: z.string().min(1),
      slug: z.enum(["nubank", "itau", "picpay", "mp", "custom"]).default("custom"),
      monogram: z.string().min(1).max(3),
      color: z.string().default("#0D6E6B"),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe nome e sigla do banco." });
    const id = newId("bnk");
    const now = new Date().toISOString();
    await db.run(
      "INSERT INTO banks (id, book_id, name, slug, monogram, color, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [id, bookId, body.data.name, body.data.slug, body.data.monogram.toUpperCase(), body.data.color, now]
    );
    return reply.code(201).send({ bank: { id, bookId, ...body.data, createdAt: now } });
  });

  app.delete("/api/books/:bookId/banks/:bankId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, bankId } = req.params as { bookId: string; bankId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    await db.run("DELETE FROM accounts WHERE book_id = $1 AND bank_id = $2", [bookId, bankId]);
    await db.run("DELETE FROM banks WHERE book_id = $1 AND id = $2", [bookId, bankId]);
    return { ok: true };
  });

  app.post("/api/books/:bookId/accounts", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const body = z.object({
      name: z.string().min(1),
      type: z.enum(["checking", "card", "wallet"]),
      bankId: z.string().nullable().optional(),
      balanceCents: z.number().int().default(0),
      last4: z.string().max(4).nullable().optional(),
      limitCents: z.number().int().nullable().optional(),
      closingDay: z.number().int().min(1).max(31).nullable().optional(),
      dueDay: z.number().int().min(1).max(31).nullable().optional(),
      agencyInfo: z.string().nullable().optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados da conta inválidos." });
    if (body.data.type === "wallet" && body.data.balanceCents < 0) {
      return reply.code(400).send({ error: "Carteira não pode iniciar com saldo negativo." });
    }
    if (body.data.type !== "wallet" && body.data.bankId && !(await assertBankInBook(db, bookId, body.data.bankId))) {
      return reply.code(404).send({ error: "Banco não encontrado neste livro." });
    }
    const id = newId("acc");
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO accounts (id, book_id, bank_id, name, type, balance_cents, last4, limit_cents, closing_day, due_day, agency_info, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id, bookId, body.data.type === "wallet" ? null : body.data.bankId ?? null,
        body.data.name, body.data.type, body.data.type === "card" ? 0 : body.data.balanceCents,
        body.data.last4 ?? null, body.data.limitCents ?? null, body.data.closingDay ?? null,
        body.data.dueDay ?? null, body.data.agencyInfo ?? null, now,
      ]
    );
    return reply.code(201).send({ account: { id, bookId, ...body.data, createdAt: now } });
  });

  app.patch("/api/books/:bookId/accounts/:accountId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, accountId } = req.params as { bookId: string; accountId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const existing = await db.get<Record<string, unknown>>("SELECT * FROM accounts WHERE id = $1 AND book_id = $2", [accountId, bookId]);
    if (!existing) return reply.code(404).send({ error: "Conta não encontrada." });
    const body = z.object({
      name: z.string().min(1).optional(),
      balanceCents: z.number().int().optional(),
      limitCents: z.number().int().optional(),
      closingDay: z.number().int().min(1).max(31).optional(),
      dueDay: z.number().int().min(1).max(31).optional(),
      last4: z.string().max(4).optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    if (existing.type === "wallet" && body.data.balanceCents !== undefined && body.data.balanceCents < 0) {
      return reply.code(400).send({ error: "A Carteira não pode ficar negativa." });
    }
    await db.run(
      `UPDATE accounts SET name = $1, balance_cents = $2, limit_cents = $3, closing_day = $4, due_day = $5, last4 = $6 WHERE id = $7`,
      [
        body.data.name ?? existing.name,
        body.data.balanceCents ?? existing.balance_cents,
        body.data.limitCents ?? existing.limit_cents,
        body.data.closingDay ?? existing.closing_day,
        body.data.dueDay ?? existing.due_day,
        body.data.last4 ?? existing.last4,
        accountId,
      ]
    );
    const updated = await db.get<Record<string, unknown>>("SELECT * FROM accounts WHERE id = $1", [accountId]);
    return { account: updated ? mapAccount(updated) : null };
  });

  app.delete("/api/books/:bookId/accounts/:accountId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, accountId } = req.params as { bookId: string; accountId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    await db.run("DELETE FROM transactions WHERE book_id = $1 AND account_id = $2", [bookId, accountId]);
    await db.run("DELETE FROM accounts WHERE book_id = $1 AND id = $2", [bookId, accountId]);
    return { ok: true };
  });

  // === LANÇAMENTOS (CRUD, Parcelamento, Recorrência, Estorno, Transferências) ===
  app.post("/api/books/:bookId/transactions", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });

    const body = z.object({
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
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Verifique valor, descrição, data e conta." });

    const d = body.data;
    if (!(await assertAccountInBook(db, bookId, d.accountId))) {
      return reply.code(404).send({ error: "Conta não encontrada neste livro." });
    }
    if (d.categoryId && !(await assertCategoryInBook(db, bookId, d.categoryId))) {
      return reply.code(404).send({ error: "Categoria não encontrada neste livro." });
    }
    const now = new Date().toISOString();
    const created: Transaction[] = [];

    try {
      if (d.installments > 1) {
        const groupId = newId("inst");
        const perPart = Math.round(d.amountCents / d.installments);
        for (let i = 1; i <= d.installments; i++) {
          const id = newId("tx");
          const dt = addMonthsIso(d.date, i - 1);
          await db.run(
            `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, tags_json, is_pix, installment_group_id, installment_number, installment_total, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [id, bookId, d.accountId, d.kind, d.description, perPart, dt, d.categoryId ?? null, JSON.stringify(d.tags), d.isPix ? 1 : 0, groupId, i, d.installments, now]
          );
          if (i === 1) await applyBalanceDelta(db, d.accountId, d.kind === "income" ? perPart : -perPart);
          const row = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
          if (row) created.push(mapTransaction(row));
        }
      } else if (d.recurring) {
        const recGroup = newId("rec");
        for (let i = 0; i < 12; i++) {
          const id = newId("tx");
          const dt = addMonthsIso(d.date, i);
          await db.run(
            `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, tags_json, is_pix, recurrence_group_id, recurrence_active, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [id, bookId, d.accountId, d.kind, d.description, d.amountCents, dt, d.categoryId ?? null, JSON.stringify(d.tags), d.isPix ? 1 : 0, recGroup, 1, now]
          );
          if (i === 0) await applyBalanceDelta(db, d.accountId, d.kind === "income" ? d.amountCents : -d.amountCents);
          const row = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
          if (row) created.push(mapTransaction(row));
        }
      } else {
        await applyBalanceDelta(db, d.accountId, d.kind === "income" ? d.amountCents : -d.amountCents);
        const id = newId("tx");
        await db.run(
          `INSERT INTO transactions (id, book_id, account_id, kind, description, amount_cents, date, category_id, tags_json, is_pix, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [id, bookId, d.accountId, d.kind, d.description, d.amountCents, d.date, d.categoryId ?? null, JSON.stringify(d.tags), d.isPix ? 1 : 0, now]
        );
        const row = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [id]);
        if (row) created.push(mapTransaction(row));
      }
      return reply.code(201).send({ transaction: created[0], createdCount: created.length });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.patch("/api/books/:bookId/transactions/:txId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const existingRow = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1 AND book_id = $2", [txId, bookId]);
    if (!existingRow) return reply.code(404).send({ error: "Lançamento não encontrado." });
    const existing = mapTransaction(existingRow);

    const body = z.object({
      description: z.string().min(1).optional(),
      amountCents: z.number().int().positive().optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      accountId: z.string().optional(),
      categoryId: z.string().nullable().optional(),
      tags: z.array(z.string()).optional(),
      isPix: z.boolean().optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });

    const nextAmount = body.data.amountCents ?? existing.amountCents;
    const nextAcc = body.data.accountId ?? existing.accountId;
    if (!(await assertAccountInBook(db, bookId, existing.accountId)) || !(await assertAccountInBook(db, bookId, nextAcc))) {
      return reply.code(404).send({ error: "Conta não encontrada neste livro." });
    }
    if (body.data.categoryId && !(await assertCategoryInBook(db, bookId, body.data.categoryId))) {
      return reply.code(404).send({ error: "Categoria não encontrada neste livro." });
    }
    if (existing.kind !== "transfer") {
      // Reverte efeito antigo e aplica novo
      const oldSign = existing.kind === "income" ? -existing.amountCents : existing.amountCents;
      const newSign = existing.kind === "income" ? nextAmount : -nextAmount;
      try {
        await applyBalanceDelta(db, existing.accountId, oldSign);
        await applyBalanceDelta(db, nextAcc, newSign);
      } catch (err) {
        await applyBalanceDelta(db, existing.accountId, -oldSign);
        return reply.code(400).send({ error: (err as Error).message });
      }
    }

    // ADR-0005: edição humana marca user_corrected = 1 (trava IA sem sim no chat)
    await db.run(
      `UPDATE transactions SET description=$1, amount_cents=$2, date=$3, account_id=$4, category_id=$5, tags_json=$6, is_pix=$7, user_corrected=1 WHERE id=$8`,
      [
        body.data.description ?? existing.description,
        nextAmount,
        body.data.date ?? existing.date,
        nextAcc,
        body.data.categoryId !== undefined ? body.data.categoryId : existing.categoryId,
        JSON.stringify(body.data.tags ?? existing.tags),
        (body.data.isPix ?? existing.isPix) ? 1 : 0,
        txId,
      ]
    );
    const updated = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
    return { transaction: updated ? mapTransaction(updated) : null };
  });

  app.delete("/api/books/:bookId/transactions/:txId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const row = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1 AND book_id = $2", [txId, bookId]);
    if (!row) return reply.code(404).send({ error: "Lançamento não encontrado." });
    const tx = mapTransaction(row);
    if (tx.kind === "income") await applyBalanceDelta(db, tx.accountId, -tx.amountCents);
    if (tx.kind === "expense") await applyBalanceDelta(db, tx.accountId, tx.amountCents);
    await db.run("DELETE FROM transactions WHERE id = $1", [txId]);
    return { ok: true };
  });

  // Estorno (cartão): mantém na lista, tira do total da fatura e trava IA (ADR-0002 + ADR-0005)
  app.post("/api/books/:bookId/transactions/:txId/refund", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, txId } = req.params as { bookId: string; txId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const row = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1 AND book_id = $2", [txId, bookId]);
    if (!row) return reply.code(404).send({ error: "Lançamento não encontrado." });
    const nextRefund = Number(row.refunded) ? 0 : 1;
    await db.run("UPDATE transactions SET refunded = $1, user_corrected = 1 WHERE id = $2", [nextRefund, txId]);
    const updated = await db.get<Record<string, unknown>>("SELECT * FROM transactions WHERE id = $1", [txId]);
    return { transaction: updated ? mapTransaction(updated) : null };
  });

  // Parcelamento: Quitar o resto (baixa parcelas futuras)
  app.post("/api/books/:bookId/installments/:groupId/settle", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, groupId } = req.params as { bookId: string; groupId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const today = new Date().toISOString().slice(0, 10);
    await db.run("DELETE FROM transactions WHERE book_id = $1 AND installment_group_id = $2 AND date > $3", [bookId, groupId, today]);
    return { ok: true };
  });

  // Recorrência: Encerrar futuras
  app.post("/api/books/:bookId/recurrences/:groupId/stop", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, groupId } = req.params as { bookId: string; groupId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const today = new Date().toISOString().slice(0, 10);
    await db.run("UPDATE transactions SET recurrence_active = 0 WHERE book_id = $1 AND recurrence_group_id = $2", [bookId, groupId]);
    await db.run("DELETE FROM transactions WHERE book_id = $1 AND recurrence_group_id = $2 AND date > $3", [bookId, groupId, today]);
    return { ok: true };
  });

  // Transferências (entre contas do mesmo livro OU entre livros ligados)
  app.post("/api/books/:bookId/transfers", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });

    const body = z.object({
      sourceAccountId: z.string().min(1),
      destinationAccountId: z.string().min(1),
      destinationBookId: z.string().optional(),
      amountCents: z.number().int().positive(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      description: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados de transferência inválidos." });

    const d = body.data;
    const targetBookId = d.destinationBookId || bookId;
    if (targetBookId !== bookId && !(await assertBookOwner(db, user.id, targetBookId))) {
      return reply.code(404).send({ error: "Livro de destino não encontrado." });
    }
    if (!(await assertAccountInBook(db, bookId, d.sourceAccountId))) {
      return reply.code(404).send({ error: "Conta de origem não encontrada neste livro." });
    }
    if (!(await assertAccountInBook(db, targetBookId, d.destinationAccountId))) {
      return reply.code(404).send({ error: "Conta de destino não encontrada neste livro." });
    }
    const now = new Date().toISOString();

    try {
      await applyBalanceDelta(db, d.sourceAccountId, -d.amountCents);
      await applyBalanceDelta(db, d.destinationAccountId, d.amountCents);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    const outId = newId("tx");
    const inId = targetBookId !== bookId ? newId("tx") : null;
    const desc = d.description?.trim() || (targetBookId !== bookId ? "Transferência entre livros" : "Transferência entre contas");

    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, kind, transfer_subtype, description, amount_cents, date, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'transfer',$7,$8,$9,$10,$11)`,
      [outId, bookId, d.sourceAccountId, d.destinationAccountId, targetBookId !== bookId ? targetBookId : null, inId, targetBookId !== bookId ? "books" : "accounts", desc, d.amountCents, d.date, now]
    );
    if (inId && targetBookId !== bookId) {
      await db.run(
        `INSERT INTO transactions (id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, kind, transfer_subtype, description, amount_cents, date, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,'transfer','books',$7,$8,$9,$10)`,
        [inId, targetBookId, d.destinationAccountId, d.sourceAccountId, bookId, outId, `${desc} (entrada)`, d.amountCents, d.date, now]
      );
    }
    return reply.code(201).send({ ok: true, id: outId, linkedId: inId });
  });

  // === FATURAS (ADR-0002) ===
  app.get("/api/books/:bookId/invoices", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const cycle = ((req.query as { cycle?: string }).cycle) || "2026-12";
    const invoices = await buildInvoices(db, bookId, cycle);
    return { cycle, invoices };
  });

  app.patch("/api/books/:bookId/invoices/:cardId/:cycleKey", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, cardId, cycleKey } = req.params as { bookId: string; cardId: string; cycleKey: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const card = await db.get<{ id: string }>(
      "SELECT id FROM accounts WHERE id = $1 AND book_id = $2 AND type = 'card'",
      [cardId, bookId]
    );
    if (!card) return reply.code(404).send({ error: "Cartão não encontrado neste livro." });
    const body = z.object({ status: z.enum(["open", "paid", "overdue"]) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Estado de fatura inválido." });
    const now = new Date().toISOString();
    const exists = await db.get("SELECT card_id FROM invoice_states WHERE card_id = $1 AND cycle_key = $2", [cardId, cycleKey]);
    if (exists) {
      await db.run("UPDATE invoice_states SET status = $1, updated_at = $2 WHERE card_id = $3 AND cycle_key = $4", [body.data.status, now, cardId, cycleKey]);
    } else {
      await db.run("INSERT INTO invoice_states (card_id, cycle_key, status, updated_at) VALUES ($1,$2,$3,$4)", [cardId, cycleKey, body.data.status, now]);
    }
    return { ok: true, cardId, cycleKey, status: body.data.status };
  });

  // === RESERVAS (Aporte & Resgate manuais, nunca Caixinha) ===
  app.post("/api/books/:bookId/reserves", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const body = z.object({
      name: z.string().min(1),
      checkingAccountId: z.string().min(1),
      goalCents: z.number().int().positive(),
      goalDate: z.string().nullable().optional(),
      cdiAnnualPct: z.number().positive().default(12.15),
      mode: z.enum(["comum", "turbo"]).default("comum"),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe nome, conta corrente e meta da Reserva." });
    const checking = await db.get<{ id: string }>(
      "SELECT id FROM accounts WHERE id = $1 AND book_id = $2 AND type = 'checking'",
      [body.data.checkingAccountId, bookId]
    );
    if (!checking) return reply.code(404).send({ error: "Conta corrente não encontrada neste livro." });
    const id = newId("res");
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO reserves (id, book_id, checking_account_id, name, balance_cents, goal_cents, goal_date, cdi_annual_pct, mode, created_at)
       VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9)`,
      [id, bookId, body.data.checkingAccountId, body.data.name, body.data.goalCents, body.data.goalDate ?? null, body.data.cdiAnnualPct, body.data.mode, now]
    );
    const created = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [id]);
    return reply.code(201).send({ reserve: created ? mapReserve(created) : null });
  });

  app.patch("/api/books/:bookId/reserves/:reserveId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const existing = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1 AND book_id = $2", [reserveId, bookId]);
    if (!existing) return reply.code(404).send({ error: "Reserva não encontrada." });
    const body = z.object({
      name: z.string().min(1).optional(),
      goalCents: z.number().int().positive().optional(),
      goalDate: z.string().nullable().optional(),
      cdiAnnualPct: z.number().positive().optional(),
      mode: z.enum(["comum", "turbo"]).optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Dados inválidos." });
    await db.run(
      "UPDATE reserves SET name=$1, goal_cents=$2, goal_date=$3, cdi_annual_pct=$4, mode=$5 WHERE id=$6",
      [
        body.data.name ?? existing.name,
        body.data.goalCents ?? existing.goal_cents,
        body.data.goalDate !== undefined ? body.data.goalDate : existing.goal_date,
        body.data.cdiAnnualPct ?? existing.cdi_annual_pct,
        body.data.mode ?? existing.mode,
        reserveId,
      ]
    );
    const updated = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [reserveId]);
    return { reserve: updated ? mapReserve(updated) : null };
  });

  app.post("/api/books/:bookId/reserves/:reserveId/move", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const resRow = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1 AND book_id = $2", [reserveId, bookId]);
    if (!resRow) return reply.code(404).send({ error: "Reserva não encontrada." });
    const res = mapReserve(resRow);
    if (!(await assertAccountInBook(db, bookId, res.checkingAccountId))) {
      return reply.code(404).send({ error: "Conta corrente não encontrada neste livro." });
    }

    const body = z.object({
      action: z.enum(["aporte", "resgate"]),
      amountCents: z.number().int().positive(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe um valor maior que zero." });

    const { action, amountCents } = body.data;
    if (action === "resgate" && amountCents > res.balanceCents) {
      return reply.code(400).send({ error: "Valor acima do saldo disponível na Reserva." });
    }

    const nextReserveBal = action === "aporte" ? res.balanceCents + amountCents : res.balanceCents - amountCents;
    await db.run("UPDATE reserves SET balance_cents = $1 WHERE id = $2", [nextReserveBal, reserveId]);
    await applyBalanceDelta(db, res.checkingAccountId, action === "aporte" ? -amountCents : amountCents);

    const txId = newId("tx");
    const dt = body.data.date || new Date().toISOString().slice(0, 10);
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, reserve_id, kind, transfer_subtype, description, amount_cents, date, created_at)
       VALUES ($1,$2,$3,$4,'transfer',$5,$6,$7,$8,$9)`,
      [txId, bookId, res.checkingAccountId, reserveId, action, `${action === "aporte" ? "Aporte" : "Resgate"} · ${res.name}`, amountCents, dt, now]
    );
    const updated = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1", [reserveId]);
    return { reserve: updated ? mapReserve(updated) : null, transactionId: txId };
  });

  app.delete("/api/books/:bookId/reserves/:reserveId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, reserveId } = req.params as { bookId: string; reserveId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const resRow = await db.get<Record<string, unknown>>("SELECT * FROM reserves WHERE id = $1 AND book_id = $2", [reserveId, bookId]);
    if (!resRow) return reply.code(404).send({ error: "Reserva não encontrada." });
    const res = mapReserve(resRow);
    if (res.balanceCents > 0 && !(await assertAccountInBook(db, bookId, res.checkingAccountId))) {
      return reply.code(404).send({ error: "Conta corrente não encontrada neste livro." });
    }
    // Regra Folio: apagar Reserva devolve o saldo à Conta corrente vinculada
    if (res.balanceCents > 0) {
      await applyBalanceDelta(db, res.checkingAccountId, res.balanceCents);
    }
    await db.run("DELETE FROM reserves WHERE id = $1", [reserveId]);
    return { ok: true, returnedCents: res.balanceCents };
  });

  // === CATEGORIAS & ETIQUETAS ===
  app.post("/api/books/:bookId/categories", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const body = z.object({ name: z.string().min(1), color: z.string().default("#0D6E6B"), icon: z.string().default("tags") }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o nome da categoria." });
    const id = newId("cat");
    await db.run("INSERT INTO categories (id, book_id, name, color, icon) VALUES ($1,$2,$3,$4,$5)", [id, bookId, body.data.name, body.data.color, body.data.icon]);
    return reply.code(201).send({ category: { id, bookId, ...body.data } });
  });

  app.delete("/api/books/:bookId/categories/:catId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, catId } = req.params as { bookId: string; catId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    await db.run("UPDATE transactions SET category_id = NULL WHERE book_id = $1 AND category_id = $2", [bookId, catId]);
    await db.run("DELETE FROM categories WHERE book_id = $1 AND id = $2", [bookId, catId]);
    return { ok: true };
  });

  app.post("/api/books/:bookId/tags", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    const body = z.object({ name: z.string().min(1) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Informe o nome da etiqueta." });
    const id = newId("tag");
    const clean = body.data.name.replace(/^#/, "").trim().toLowerCase();
    await db.run("INSERT INTO tags (id, book_id, name) VALUES ($1,$2,$3)", [id, bookId, clean]);
    return reply.code(201).send({ tag: { id, bookId, name: clean } });
  });

  app.delete("/api/books/:bookId/tags/:tagId", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId, tagId } = req.params as { bookId: string; tagId: string };
    if (!(await assertBookOwner(db, user.id, bookId))) return reply.code(404).send({ error: "Livro não encontrado." });
    await db.run("DELETE FROM tags WHERE book_id = $1 AND id = $2", [bookId, tagId]);
    return { ok: true };
  });

  // === LOG DA IA & TOKENS MCP ===
  app.get("/api/ai/logs", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const rows = await db.query<Record<string, unknown>>("SELECT * FROM ai_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 60", [user.id]);
    const logs = await Promise.all(rows.map(async (r) => {
      let canUndoDirect = !Boolean(Number(r.undone));
      let requiresChatReason: string | null = null;
      if (canUndoDirect && r.entity_type === "transaction") {
        const tx = await db.get<Record<string, unknown>>("SELECT user_corrected, refunded FROM transactions WHERE id = $1", [r.entity_id]);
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
        undone: Boolean(Number(r.undone)),
        createdAt: String(r.created_at),
      };
    }));
    return { logs };
  });

  app.post("/api/ai/logs/:logId/undo", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { logId } = req.params as { logId: string };
    const row = await db.get<Record<string, unknown>>("SELECT * FROM ai_logs WHERE id = $1 AND user_id = $2", [logId, user.id]);
    if (!row) return reply.code(404).send({ error: "Entrada de log não encontrada." });
    if (Number(row.undone) === 1) return reply.code(400).send({ error: "Chamada já desfeita." });

    if (row.entity_type === "transaction") {
      const logBookId = String(row.book_id);
      const tx = await db.get<Record<string, unknown>>(
        "SELECT * FROM transactions WHERE id = $1 AND book_id = $2",
        [row.entity_id, logBookId]
      );
      if (tx && (Number(tx.user_corrected) === 1 || Number(tx.refunded) === 1)) {
        return reply.code(409).send({
          error: "Este lançamento teve correção humana. Confirme o desfazer no chat do Grok.",
          requiresConfirmationInChat: true,
        });
      }
      if (tx) {
        const t = mapTransaction(tx);
        if (await assertAccountInBook(db, logBookId, t.accountId)) {
          if (t.kind === "income") await applyBalanceDelta(db, t.accountId, -t.amountCents);
          if (t.kind === "expense") await applyBalanceDelta(db, t.accountId, t.amountCents);
        }
        await db.run("DELETE FROM transactions WHERE id = $1 AND book_id = $2", [t.id, logBookId]);
      }
    }
    await db.run("UPDATE ai_logs SET undone = 1 WHERE id = $1", [logId]);
    return { ok: true };
  });

  app.get("/api/mcp/tokens", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const rows = await db.query<Record<string, unknown>>("SELECT id, label, prefix, last4, created_at, last_used_at FROM mcp_tokens WHERE user_id = $1 ORDER BY created_at DESC", [user.id]);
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
    const user = await requireUser(req, reply, db);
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
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { tokenId } = req.params as { tokenId: string };
    await db.run("DELETE FROM mcp_tokens WHERE id = $1 AND user_id = $2", [tokenId, user.id]);
    return { ok: true };
  });

  // === EXPORTAÇÃO CSV ===
  app.get("/api/books/:bookId/export/csv", async (req, reply) => {
    const user = await requireUser(req, reply, db);
    if (!user) return;
    const { bookId } = req.params as { bookId: string };
    const book = await assertBookOwner(db, user.id, bookId);
    if (!book) return reply.code(404).send({ error: "Livro não encontrado." });
    const q = req.query as { year?: string; month?: string };
    const prefix = q.year && q.month ? `${q.year}-${String(Number(q.month)).padStart(2, "0")}%` : "%";
    const rows = (await db.query<Record<string, unknown>>(
      "SELECT * FROM transactions WHERE book_id = $1 AND date LIKE $2 ORDER BY date DESC",
      [bookId, prefix]
    )).map(mapTransaction);

    const header = "Data,Tipo,Descricao,Valor_BRL,Pix,Estornado\n";
    const lines = rows.map((t) => {
      const val = (t.amountCents / 100).toFixed(2);
      const safeDesc = `"${t.description.replace(/"/g, '""')}"`;
      return `${t.date},${t.kind},${safeDesc},${val},${t.isPix ? "Sim" : "Nao"},${t.refunded ? "Sim" : "Nao"}`;
    });
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="folio-${book.name.toLowerCase()}.csv"`);
    return "\uFEFF" + header + lines.join("\n");
  });
}

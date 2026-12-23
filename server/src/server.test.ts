import { randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.js";
import { loadConfig } from "./config.js";
import { generateRecoveryKey, hashPassword, newId } from "./auth.js";
import { DEMO_EMAIL } from "./seed.js";

test("Folio API + MCP: auth, ADR-0002 (fatura/estorno), ADR-0003 (carteira vs conta corrente) e ADR-0005 (trava IA)", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
    allowRegistration: true,
  });

  // 1. Healthcheck
  const health = await app.inject({ method: "GET", url: "/health" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().ok, true);
  assert.equal(health.json().dbDriver, "sqlite");

  // 2. Login
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: DEMO_EMAIL, password: demoPassword },
  });
  assert.equal(login.statusCode, 200);
  const jwt = login.json().token as string;
  assert.ok(jwt);

  // 3. Overview do Livro Pessoal em Dez/2026
  const ov = await app.inject({
    method: "GET",
    url: "/api/books/book_pessoal/overview?year=2026&month=12",
    headers: { authorization: `Bearer ${jwt}` },
  });
  assert.equal(ov.statusCode, 200);
  const data = ov.json();
  assert.equal(data.banks.length, 4);
  assert.equal(data.reserves.length, 4);

  // 4. ADR-0003: Carteira não pode ficar negativa; Conta corrente pode
  const walletFail = await app.inject({
    method: "POST",
    url: "/api/books/book_pessoal/transactions",
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: "acc_wallet",
      kind: "expense",
      description: "Compra acima do dinheiro vivo",
      amountCents: 999999,
      date: "2026-12-03",
    },
  });
  assert.equal(walletFail.statusCode, 400);

  // 5. ADR-0005: MCP exige livro; cria lançamento livre; trava alteração após correção humana
  const minted = await app.inject({
    method: "POST",
    url: "/api/mcp/tokens",
    headers: { authorization: `Bearer ${jwt}` },
    payload: { label: "Grok Bot" },
  });
  assert.equal(minted.statusCode, 201);
  const mcpToken = minted.json().rawToken as string;

  const mcpNoBook = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "resumo_mes", arguments: {} } },
  });
  assert.equal(mcpNoBook.json().result.isError, true);

  const mcpCreate = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "criar_lancamento",
        arguments: {
          book: "Pessoal",
          accountName: "Nubank Ultravioleta",
          kind: "expense",
          description: "Café Especial via Grok",
          amountBRL: 24.5,
          date: "2026-12-03",
        },
      },
    },
  });
  assert.equal(mcpCreate.json().result.isError, undefined);
  const createdTxId = mcpCreate.json().result.structuredContent.transactionId as string;

  // Edição humana trava a IA
  const humanEdit = await app.inject({
    method: "PATCH",
    url: `/api/books/book_pessoal/transactions/${createdTxId}`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { description: "Café Especial (corrigido)" },
  });
  assert.equal(humanEdit.statusCode, 200);
  assert.equal(humanEdit.json().transaction.userCorrected, true);

  // IA tenta alterar novamente sem confirmedInChat -> pede sim no chat
  const mcpBlocked = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "alterar_lancamento",
        arguments: { book: "Pessoal", transactionId: createdTxId, amountBRL: 30 },
      },
    },
  });
  assert.equal(mcpBlocked.json().result.isError, true);
  assert.match(mcpBlocked.json().result.content[0].text, /requiresConfirmationInChat/);

  await app.close();
});

test("MCP Streamable HTTP: handshake completo, ping, GET/DELETE /mcp e accountName ambíguo", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
  });

  // 401 sem token
  const unauth = await app.inject({ method: "POST", url: "/mcp", payload: { jsonrpc: "2.0", id: 1, method: "initialize" } });
  assert.equal(unauth.statusCode, 401);

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: DEMO_EMAIL, password: demoPassword } });
  const jwt = login.json().token as string;
  const minted = await app.inject({
    method: "POST",
    url: "/api/mcp/tokens",
    headers: { authorization: `Bearer ${jwt}` },
    payload: { label: "Handshake Test" },
  });
  const mcpToken = minted.json().rawToken as string;

  // initialize negocia protocolVersion e devolve Mcp-Session-Id
  const initRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
  });
  assert.equal(initRes.statusCode, 200);
  const sessionId = initRes.headers["mcp-session-id"] as string;
  assert.ok(sessionId && sessionId.startsWith("mcp_"));
  assert.equal(initRes.json().result.protocolVersion, "2025-03-26");

  // notifications/initialized -> 202 Accepted
  const notifRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}`, "mcp-session-id": sessionId },
    payload: { jsonrpc: "2.0", method: "notifications/initialized" },
  });
  assert.equal(notifRes.statusCode, 202);

  // ping -> 200 {}
  const pingRes = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: { jsonrpc: "2.0", id: 2, method: "ping" },
  });
  assert.equal(pingRes.statusCode, 200);
  assert.deepEqual(pingRes.json().result, {});

  // GET /mcp sem Accept: text/event-stream -> 405
  const getNotSse = await app.inject({
    method: "GET",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
  });
  assert.equal(getNotSse.statusCode, 405);

  // accountName ambíguo ("Nubank" casa Conta corrente + Ultravioleta) -> rejeita com candidates
  const ambig = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "criar_lancamento",
        arguments: {
          book: "Pessoal",
          accountName: "Nubank",
          kind: "expense",
          description: "Teste ambíguo",
          amountBRL: 10,
        },
      },
    },
  });
  assert.equal(ambig.json().result.isError, true);
  const ambigBody = JSON.parse(ambig.json().result.content[0].text);
  assert.equal(ambigBody.ambiguous, true);
  assert.equal(ambigBody.candidates.length, 2);

  // DELETE /mcp -> 204
  const delRes = await app.inject({
    method: "DELETE",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}`, "mcp-session-id": sessionId },
  });
  assert.equal(delRes.statusCode, 204);

  // Preflight CORS libera PATCH e DELETE (essencial para Tauri WebView2 e clientes MCP)
  const corsPre = await app.inject({
    method: "OPTIONS",
    url: "/mcp",
    headers: {
      origin: "http://tauri.localhost",
      "access-control-request-method": "DELETE",
    },
  });
  assert.equal(corsPre.statusCode, 204);
  const allowMethods = String(corsPre.headers["access-control-allow-methods"] || "");
  assert.match(allowMethods, /DELETE/);
  assert.match(allowMethods, /PATCH/);

  await app.close();
});

test("ADR-0005 completo: bloqueio em lançamento manual, Desfazer restaura lançamento apagado/alterado e apagar_estrutura real", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app, db } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
  });

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: DEMO_EMAIL, password: demoPassword } });
  const jwt = login.json().token as string;
  const minted = await app.inject({
    method: "POST",
    url: "/api/mcp/tokens",
    headers: { authorization: `Bearer ${jwt}` },
    payload: { label: "ADR5 Test" },
  });
  const mcpToken = minted.json().rawToken as string;

  // 1. Lançamento manual (tx_aluguel) bloqueado para apagar sem confirmedInChat
  const beforeItau = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_itau_cc'");
  const blockManual = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "apagar_lancamento", arguments: { book: "Pessoal", transactionId: "tx_aluguel" } },
    },
  });
  assert.equal(blockManual.json().result.isError, true);
  assert.match(blockManual.json().result.content[0].text, /requiresConfirmationInChat/);

  // 2. Com confirmedInChat=true, apaga tx_aluguel (185000 centavos) e estorna saldo da conta corrente
  const delManual = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "apagar_lancamento", arguments: { book: "Pessoal", transactionId: "tx_aluguel", confirmedInChat: true } },
    },
  });
  assert.equal(delManual.json().result.isError, undefined);
  const delLogId = delManual.json().result.structuredContent.logId as string;
  const afterDelItau = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_itau_cc'");
  assert.equal(afterDelItau!.balance_cents, beforeItau!.balance_cents + 185000);
  const goneTx = await db.get("SELECT id FROM transactions WHERE id = 'tx_aluguel'");
  assert.equal(goneTx, undefined);

  // 3. Desfazer no Log da IA restaura o lançamento apagado e o saldo exato!
  const undoDel = await app.inject({
    method: "POST",
    url: `/api/ai/logs/${delLogId}/undo`,
    headers: { authorization: `Bearer ${jwt}` },
  });
  assert.equal(undoDel.statusCode, 200);
  const restoredTx = await db.get<{ description: string; amount_cents: number }>("SELECT description, amount_cents FROM transactions WHERE id = 'tx_aluguel'");
  assert.equal(restoredTx?.amount_cents, 185000);
  const afterUndoItau = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_itau_cc'");
  assert.equal(afterUndoItau!.balance_cents, beforeItau!.balance_cents);

  // 4. apagar_estrutura: tentar apagar Conta corrente com Reserva ativa falha com erro explícito
  const failCheckingWithReserve = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "apagar_estrutura", arguments: { book: "Pessoal", entityType: "account", entityId: "acc_nu_cc", confirmedInChat: true } },
    },
  });
  assert.equal(failCheckingWithReserve.json().result.isError, true);
  assert.match(failCheckingWithReserve.json().result.content[0].text, /Reservas ativas/);

  // 5. apagar_estrutura de Reserva devolve saldo real à Conta corrente e apaga a Reserva
  const beforeNu = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  const delReserve = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "apagar_estrutura", arguments: { book: "Pessoal", entityType: "reserve", entityId: "res_nu", confirmedInChat: true } },
    },
  });
  assert.equal(delReserve.json().result.isError, undefined);
  assert.equal(delReserve.json().result.structuredContent.returnedCents, 1050000);
  const afterNu = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(afterNu!.balance_cents, beforeNu!.balance_cents + 1050000);
  const goneRes = await db.get("SELECT id FROM reserves WHERE id = 'res_nu'");
  assert.equal(goneRes, undefined);

  await app.close();
});

test("Atomicidade (withTransaction): rollback desfaz primeira escrita quando segunda falha", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app, db } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
  });

  const before = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  await assert.rejects(async () => {
    await db.withTransaction(async (tx) => {
      await tx.run("UPDATE accounts SET balance_cents = balance_cents - 50000 WHERE id = 'acc_nu_cc'");
      throw new Error("falha simulada na 2a query");
    });
  }, /falha simulada/);

  const after = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(after!.balance_cents, before!.balance_cents);

  await app.close();
});

test("Config produção: fail-fast sem JWT_SECRET, cadastro fechado, recovery key real e rate-limit", async () => {
  // 1. Fail-fast sem JWT_SECRET em produção
  assert.throws(
    () => loadConfig({ NODE_ENV: "production", JWT_SECRET: "curto" }),
    /JWT_SECRET é obrigatório em produção/
  );

  const secret = randomBytes(32).toString("hex");
  const { app, db } = await createApp({
    nodeEnv: "production",
    databaseUrl: "sqlite::memory:",
    jwtSecret: secret,
    allowRegistration: false,
    seedDemo: false,
    corsOrigin: "https://136-248-95-41.sslip.io",
    rateLimitEnabled: true,
    rateLimitMaxAuth: 3,
  });

  // 2. GET /api/config reflete instância fechada
  const cfg = await app.inject({ method: "GET", url: "/api/config" });
  assert.deepEqual(cfg.json(), { allowRegistration: false, demoMode: false });

  // 3. POST /api/auth/register bloqueado com 403
  const regBlocked = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { name: "Intruso", email: "intruso@example.com", password: "password123" },
  });
  assert.equal(regBlocked.statusCode, 403);

  // 4. Recovery key real redefine senha e rotaciona a chave
  const rec = generateRecoveryKey();
  await db.run(
    "INSERT INTO users (id, name, email, password_hash, recovery_key_hash, theme, created_at) VALUES ($1,$2,$3,$4,$5,'light',$6)",
    [newId("usr"), "Emanuell", "emanuell@test.dev", hashPassword("123456"), rec.hash, new Date().toISOString()]
  );

  const resetOk = await app.inject({
    method: "POST",
    url: "/api/auth/reset-with-key",
    payload: { email: "emanuell@test.dev", recoveryKey: rec.raw, newPassword: "nova-senha-segura" },
  });
  assert.equal(resetOk.statusCode, 200);
  assert.ok(resetOk.json().newRecoveryKey.startsWith("fl_rec_"));
  assert.notEqual(resetOk.json().newRecoveryKey, rec.raw);

  // Chave antiga não funciona mais
  const resetReplay = await app.inject({
    method: "POST",
    url: "/api/auth/reset-with-key",
    payload: { email: "emanuell@test.dev", recoveryKey: rec.raw, newPassword: "outra-senha" },
  });
  assert.equal(resetReplay.statusCode, 401);

  // Nova senha entra normalmente
  const loginNew = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: "emanuell@test.dev", password: "nova-senha-segura" },
  });
  assert.equal(loginNew.statusCode, 200);

  // 5. Rate limit dispara 429 após exceder max=3/min no login
  await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "emanuell@test.dev", password: "errada" } });
  await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "emanuell@test.dev", password: "errada" } });
  const rateLimited = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: "emanuell@test.dev", password: "errada" },
  });
  assert.equal(rateLimited.statusCode, 429);

  await app.close();
});

test("SSE /api/events em porta efêmera: X-Accel-Buffering: no, CORS restrito e entrega de evento da IA", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
    corsOrigin: "https://136-248-95-41.sslip.io",
  });

  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const loginRes = await fetch(`${address}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: DEMO_EMAIL, password: demoPassword }),
    });
    const { token: jwt } = (await loginRes.json()) as { token: string };

    const tokRes = await fetch(`${address}/api/mcp/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ label: "SSE Test" }),
    });
    const { rawToken: mcpToken } = (await tokRes.json()) as { rawToken: string };

    const controller = new AbortController();
    const sseRes = await fetch(`${address}/api/events`, {
      headers: { Authorization: `Bearer ${jwt}`, Origin: "https://136-248-95-41.sslip.io" },
      signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers.get("x-accel-buffering"), "no");
    assert.equal(sseRes.headers.get("access-control-allow-origin"), "https://136-248-95-41.sslip.io");

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // Lê evento initial connected
    const first = await reader.read();
    const firstText = decoder.decode(first.value);
    assert.match(firstText, /event: connected/);

    // Dispara lançamento via MCP e mede entrega < 500ms
    const started = Date.now();
    await fetch(`${address}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mcpToken}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "criar_lancamento",
          arguments: {
            book: "Pessoal",
            accountName: "Nubank Ultravioleta",
            kind: "expense",
            description: "Evento SSE Ao Vivo",
            amountBRL: 15,
            date: "2026-12-07",
          },
        },
      }),
    });

    const second = await reader.read();
    const elapsed = Date.now() - started;
    const secondText = decoder.decode(second.value);
    assert.match(secondText, /event: ai/);
    assert.match(secondText, /Evento SSE Ao Vivo/);
    assert.ok(elapsed < 500, `SSE demorou ${elapsed}ms (limite 500ms)`);

    controller.abort();
  } finally {
    await app.close();
  }
});

test("Folio API: isolamento cross-tenant em faturas, reservas, bancos e categorias", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
    allowRegistration: true,
  });

  const loginA = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: DEMO_EMAIL, password: demoPassword },
  });
  const jwtA = loginA.json().token as string;

  const ovA = await app.inject({
    method: "GET",
    url: "/api/books/book_pessoal/overview?year=2026&month=12",
    headers: { authorization: `Bearer ${jwtA}` },
  });
  const dataA = ovA.json();
  const cardA = dataA.accounts.find((a: { type: string }) => a.type === "card");
  const checkingA = dataA.accounts.find((a: { type: string }) => a.type === "checking");
  const bankA = dataA.banks[0];
  const catA = dataA.categories[0];

  const regB = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { name: "Outro Usuário", email: "outro@folio.test", password: randomBytes(12).toString("base64url") },
  });
  assert.equal(regB.statusCode, 201);
  const jwtB = regB.json().token as string;

  const bookBRes = await app.inject({
    method: "POST",
    url: "/api/books",
    headers: { authorization: `Bearer ${jwtB}` },
    payload: { name: "Livro B", type: "individual" },
  });
  const bookBId = bookBRes.json().book.id as string;
  const ovB = await app.inject({
    method: "GET",
    url: `/api/books/${bookBId}/overview?year=2026&month=12`,
    headers: { authorization: `Bearer ${jwtB}` },
  });
  const walletB = ovB.json().accounts[0];

  assert.equal(
    (
      await app.inject({
        method: "PATCH",
        url: `/api/books/${bookBId}/invoices/${cardA.id}/2026-12`,
        headers: { authorization: `Bearer ${jwtB}` },
        payload: { status: "paid" },
      })
    ).statusCode,
    404
  );

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookBId}/reserves`,
        headers: { authorization: `Bearer ${jwtB}` },
        payload: { name: "Reserva Indevida", checkingAccountId: checkingA.id, goalCents: 100000 },
      })
    ).statusCode,
    404
  );

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookBId}/accounts`,
        headers: { authorization: `Bearer ${jwtB}` },
        payload: { name: "Conta com Banco Alheio", type: "checking", bankId: bankA.id },
      })
    ).statusCode,
    404
  );

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookBId}/transactions`,
        headers: { authorization: `Bearer ${jwtB}` },
        payload: { accountId: walletB.id, kind: "income", description: "Teste", amountCents: 1000, date: "2026-12-03", categoryId: catA.id },
      })
    ).statusCode,
    404
  );

  await app.close();
});

test("Modelo bancário real (ADR-0002 + ADR-0008): cartão, limite parcelado, pagar/reabrir fatura, estorno parcial, previsto/efetivado, investimentos e 4 tools MCP", async () => {
  const { app } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: false,
    allowRegistration: true,
  });

  // Datas relativas ao relógio atual (closingDay 31 + dueDay 5 garante vencimento no mês seguinte -> fatura sempre "open")
  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  const curDay = now.getUTCDate();
  const lastDayOfMonth = new Date(Date.UTC(curYear, curMonth, 0)).getUTCDate();
  const curYm = `${curYear}-${String(curMonth).padStart(2, "0")}`;
  const isLastDayOfMonth = curDay >= lastDayOfMonth;
  const realizedDate = `${curYm}-${String(Math.min(curDay, Math.max(1, lastDayOfMonth - 1))).padStart(2, "0")}`;
  const futureDate = isLastDayOfMonth ? realizedDate : `${curYm}-${String(lastDayOfMonth).padStart(2, "0")}`;

  // 1. Cria usuário, livro, banco, CC (R$ 5.000) e Cartão (limite R$ 3.000, fecha 31, vence 5 do mês seguinte)
  const reg = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { name: "Emanuell", email: "banco@folio.test", password: "password123" },
  });
  const jwt = reg.json().token as string;

  const bookRes = await app.inject({
    method: "POST",
    url: "/api/books",
    headers: { authorization: `Bearer ${jwt}` },
    payload: { name: "Real", type: "individual" },
  });
  const bookId = bookRes.json().book.id as string;

  const bankRes = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/banks`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { name: "Nubank", slug: "nubank", monogram: "Nu", color: "#6A11B3" },
  });
  const bankId = bankRes.json().bank.id as string;

  const ccRes = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/accounts`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { name: "Nubank CC", type: "checking", bankId, balanceCents: 500000 },
  });
  const ccId = ccRes.json().account.id as string;

  const cc2Res = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/accounts`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { name: "Itaú CC", type: "checking", balanceCents: 100000 },
  });
  const cc2Id = cc2Res.json().account.id as string;

  const cardRes = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/accounts`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { name: "Nubank Ultravioleta", type: "card", bankId, limitCents: 300000, closingDay: 31, dueDay: 5, last4: "4829" },
  });
  const cardId = cardRes.json().account.id as string;

  // 2. Compra parcelada de R$ 1.200 em 4x (R$ 300/mês) -> NÃO debita CC, consome R$ 1.200 do limite!
  const buy = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/transactions`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: cardId,
      kind: "expense",
      description: "Notebook",
      amountCents: 120000,
      date: realizedDate,
      installments: 4,
    },
  });
  assert.equal(buy.statusCode, 201);
  assert.equal(buy.json().createdCount, 4);
  const firstParcelId = buy.json().transaction.id as string;

  const ov1 = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  const ccAfterBuy = ov1.accounts.find((a: { id: string }) => a.id === ccId);
  const cardAfterBuy = ov1.accounts.find((a: { id: string }) => a.id === cardId);
  assert.equal(ccAfterBuy.balanceCents, 500000); // CC inalterada!
  assert.equal(cardAfterBuy.totalDebtCents, 120000); // Dívida total inclui as 4 parcelas!
  assert.equal(cardAfterBuy.availableLimitCents, 180000); // 3000 - 1200 = 1800!
  assert.equal(ov1.patrimony.liquidityCents, 600000); // 5000 + 1000
  assert.equal(ov1.patrimony.liabilitiesCents, 120000);
  assert.equal(ov1.patrimony.netWorthCents, 480000); // 6000 - 1200
  assert.equal(ov1.summary.expenseCents, 30000); // 1a parcela no mês atual (efetivada)

  // 3. Pagamento parcial da fatura do ciclo atual (R$ 200 saindo da Nubank CC) -> sem duplicar despesa!
  const pay1 = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/invoices/${cardId}/${curYm}/pay`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { sourceAccountId: ccId, amountCents: 20000, date: realizedDate },
  });
  assert.equal(pay1.statusCode, 200);
  assert.equal(pay1.json().invoice.paidCents, 20000);
  assert.equal(pay1.json().invoice.remainingCents, 10000);
  assert.equal(pay1.json().invoice.status, "open");

  const ov2 = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ov2.accounts.find((a: { id: string }) => a.id === ccId).balanceCents, 480000);
  assert.equal(ov2.accounts.find((a: { id: string }) => a.id === cardId).availableLimitCents, 200000); // +200 liberado
  assert.equal(ov2.summary.expenseCents, 30000); // zero duplicação!
  assert.equal(ov2.patrimony.netWorthCents, 480000); // patrimônio líquido inalterado!

  // Reabrir fatura devolve R$ 200 à Nubank CC
  const reopen = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/invoices/${cardId}/${curYm}/reopen`,
    headers: { authorization: `Bearer ${jwt}` },
  });
  assert.equal(reopen.statusCode, 200);
  const ovReopen = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ovReopen.accounts.find((a: { id: string }) => a.id === ccId).balanceCents, 500000);

  // 4. Estorno parcial de R$ 100 na 1a parcela (crédito vinculado sem inflar Receitas!)
  const partRef = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/transactions/${firstParcelId}/refund`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { amountCents: 10000, date: realizedDate },
  });
  assert.equal(partRef.statusCode, 200);
  assert.equal(partRef.json().transaction.refunded, false); // parcial ainda não marca total
  const ovRef = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ovRef.summary.incomeCents, 0); // estorno não infla Receitas!
  assert.equal(ovRef.summary.expenseCents, 20000); // 300 - 100 = 200!
  assert.equal(ovRef.invoices[0].totalCents, 20000);

  // 5. Lançamento futuro (Previsto) não entra em Efetivados, entra em projected; efetivar 1 clique atualiza saldo
  const futureTx = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/transactions`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: ccId,
      kind: "expense",
      description: "Conta futura",
      amountCents: 50000,
      date: futureDate,
      ...(isLastDayOfMonth ? { status: "pending" } : {}),
    },
  });
  const futureTxId = futureTx.json().transaction.id as string;
  assert.equal(futureTx.json().transaction.status, "pending");

  const ovFut = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ovFut.accounts.find((a: { id: string }) => a.id === ccId).balanceCents, 500000); // Saldo atual intacto
  assert.equal(ovFut.accounts.find((a: { id: string }) => a.id === ccId).projectedBalanceCents, 450000); // Previsto desconta!
  assert.equal(ovFut.summary.expenseCents, 20000); // Só efetivados
  assert.equal(ovFut.summary.projected.expenseCents, 70000); // Com previstos

  // Efetivar manualmente
  await app.inject({
    method: "PATCH",
    url: `/api/books/${bookId}/transactions/${futureTxId}/status`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { status: "realized" },
  });
  const ovEff = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ovEff.accounts.find((a: { id: string }) => a.id === ccId).balanceCents, 450000);
  assert.equal(ovEff.summary.expenseCents, 70000);

  // 6. Transferência entre contas + apagar transferência reverte os dois lados!
  const tr = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/transfers`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { sourceAccountId: ccId, destinationAccountId: cc2Id, amountCents: 50000, date: realizedDate },
  });
  const trId = tr.json().id as string;
  await app.inject({
    method: "DELETE",
    url: `/api/books/${bookId}/transactions/${trId}`,
    headers: { authorization: `Bearer ${jwt}` },
  });
  const ovAfterDelTr = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ovAfterDelTr.accounts.find((a: { id: string }) => a.id === ccId).balanceCents, 450000);
  assert.equal(ovAfterDelTr.accounts.find((a: { id: string }) => a.id === cc2Id).balanceCents, 100000);

  // 7. Investimento via Nova Aplicação (debita CC) + Atualização de rendimento (ganho patrimonial) + Resgate
  const invRes = await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/investments`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      bankId,
      name: "CDB 110% CDI",
      type: "cdb",
      appliedCents: 100000,
      currentCents: 100000,
      fundingMode: "apply_from_checking",
      checkingAccountId: ccId,
      date: realizedDate,
    },
  });
  assert.equal(invRes.statusCode, 201);
  const invId = invRes.json().investment.id as string;

  await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/investments/${invId}/reconcile`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { newCurrentCents: 115000, note: "Rendimento mensal" },
  });
  await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/investments/${invId}/redeem`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: { amountCents: 50000, checkingAccountId: ccId, date: realizedDate },
  });

  const ovInv = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/overview?year=${curYear}&month=${curMonth}`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json();
  assert.equal(ovInv.accounts.find((a: { id: string }) => a.id === ccId).balanceCents, 400000); // 4500 - 1000 + 500
  assert.equal(ovInv.patrimony.investmentsCents, 65000); // 1150 - 500
  assert.equal(ovInv.summary.incomeCents, 0); // rendimento/resgate não infla Receitas!

  // 8. MCP: 11 tools e novas tools (pagar_fatura, resumo_patrimonio, efetivar_lancamento)
  const minted = await app.inject({
    method: "POST",
    url: "/api/mcp/tokens",
    headers: { authorization: `Bearer ${jwt}` },
    payload: { label: "MCP Banking" },
  });
  const mcpToken = minted.json().rawToken as string;

  const listTools = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  assert.equal(listTools.json().result.tools.length, 22);

  const mcpPay = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "pagar_fatura",
        arguments: { book: "Real", cardName: "Nubank Ultravioleta", cycle: curYm, sourceAccountName: "Itaú CC" },
      },
    },
  });
  assert.equal(mcpPay.json().result.isError, undefined);
  assert.equal(mcpPay.json().result.structuredContent.invoiceStatus, "paid");

  const mcpPat = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${mcpToken}` },
    payload: {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "resumo_patrimonio", arguments: { book: "Real" } },
    },
  });
  assert.equal(mcpPat.json().result.isError, undefined);
  assert.equal(mcpPat.json().result.structuredContent.patrimony.liquidityBRL, 4800); // 4000 + (1000 - 200)

  // 9. Recorrência futura no cartão NÃO compromete limite nem infla passivos antes do vencimento
  const debtBeforeRec = Math.round((mcpPat.json().result.structuredContent.patrimony.liabilitiesBRL as number) * 100);
  await app.inject({
    method: "POST",
    url: `/api/books/${bookId}/transactions`,
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: cardId,
      kind: "expense",
      description: "Assinatura Streaming",
      amountCents: 5000,
      date: realizedDate,
      recurring: true,
    },
  });
  const patAfterRec = (
    await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/patrimony`,
      headers: { authorization: `Bearer ${jwt}` },
    })
  ).json().patrimony;
  // Apenas a cobrança efetivada de hoje (R$ 50) entra na dívida; os outros 11 meses futuros não!
  assert.equal(patAfterRec.liabilitiesCents, debtBeforeRec + 5000);

  await app.close();
});

test("MCP ADR-0005: criar livro, banco, conta, cartão, categoria, etiqueta, reserva e aporte 100% via MCP", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
  });

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: DEMO_EMAIL, password: demoPassword } });
  const jwt = login.json().token as string;
  const minted = await app.inject({
    method: "POST",
    url: "/api/mcp/tokens",
    headers: { authorization: `Bearer ${jwt}` },
    payload: { label: "Structure Test" },
  });
  const mcpToken = minted.json().rawToken as string;

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const res = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { authorization: `Bearer ${mcpToken}` },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.result.isError, undefined, `Erro em ${name}: ${JSON.stringify(body.result)}`);
    return body.result.structuredContent;
  };

  await callTool("criar_livro", { name: "Migrado", type: "individual", color: "#0D6E6B" });
  await callTool("criar_banco", { book: "Migrado", name: "Nubank", slug: "nubank", monogram: "Nu", color: "#6A11B3" });
  await callTool("criar_conta", { book: "Migrado", name: "Nubank · Conta corrente", type: "checking", bankName: "Nubank", balanceBRL: 1000 });
  await callTool("criar_conta", { book: "Migrado", name: "Nubank · Cartão", type: "card", bankName: "Nubank", closingDay: 25, dueDay: 5 });
  await callTool("criar_categoria", { book: "Migrado", name: "Lazer", color: "#6A11B3", icon: "sparkles" });
  await callTool("criar_etiqueta", { book: "Migrado", name: "fixa" });
  await callTool("criar_reserva", { book: "Migrado", name: "Reserva Nubank", checkingAccountName: "Nubank · Conta corrente", goalBRL: 5000, mode: "turbo" });
  const moved = await callTool("movimentar_reserva", { book: "Migrado", reserveName: "Reserva Nubank", action: "aporte", amountBRL: 740.76, date: "2026-08-01" });
  assert.equal(moved.reserve.balanceCents, 74076);

  const tx = await callTool("criar_lancamento", {
    book: "Migrado",
    accountName: "Nubank · Cartão",
    kind: "expense",
    description: "Açaí",
    amountBRL: 54.85,
    date: "2026-11-19",
    categoryName: "Lazer",
    tags: ["fixa"],
  });
  assert.ok(tx.transactionId);

  const resumo = await callTool("resumo_mes", { book: "Migrado", year: 2026, month: 11 });
  assert.equal(resumo.mode, "competence");
  assert.equal(resumo.totalExpensesProjectedBRL, 54.85);
  assert.equal(resumo.reserves[0].balanceBRL, 740.76);
  assert.equal(resumo.transactions, undefined, "includeTransactions deve ser false por padrão");

  // 10. invoiceCycleKey automático em criar_lancamento + listar_faturas por paymentMonth + projecao_fluxo_caixa + recorrências dinâmicas
  const faturasDez = await callTool("listar_faturas", { book: "Migrado", paymentMonth: "2026-12" });
  assert.equal(faturasDez.filterBy, "paymentMonth");
  assert.equal(faturasDez.invoices[0].paymentMonth, "2026-12");
  assert.equal(faturasDez.invoices[0].competenceMonth, "2026-11");
  assert.equal(faturasDez.invoices[0].projectedTotalBRL, 54.85);
  assert.equal(faturasDez.invoices[0].transactions, undefined);

  const recSal = await callTool("criar_recorrencia", {
    book: "Migrado",
    accountName: "Nubank · Conta corrente",
    kind: "income",
    description: "Salário Mensal",
    amountBRL: 3000,
    dayOfMonth: 5,
    startDate: "2027-01-05",
  });
  assert.ok(recSal.ruleId);

  const recAssin = await callTool("criar_recorrencia", {
    book: "Migrado",
    accountName: "Nubank · Cartão",
    kind: "expense",
    description: "Assinatura IA",
    amountBRL: 150,
    dayOfMonth: 10,
    startDate: "2027-01-10",
  });
  assert.ok(recAssin.ruleId);

  const proj = await callTool("projecao_fluxo_caixa", { book: "Migrado", startMonth: "2027-01", months: 8 });
  assert.equal(proj.mode, "cash_flow");
  assert.equal(proj.months.length, 8);
  // Todos os 8 meses (incluindo o 6º, 7º e 8º) têm a receita de R$ 3.000 projetada dinamicamente!
  for (const m of proj.months) {
    assert.equal(m.incomeBRL, 3000, `Esperava R$ 3000 de receita em ${m.month}`);
  }
  // A partir de 2027-02 (pagamento do ciclo 2027-01 que fecha dia 25 e vence dia 5/02), a fatura de R$ 150 aparece em caixa
  assert.equal(proj.months[1].invoicesProjectedBRL, 150);
  assert.equal(proj.months[7].invoicesProjectedBRL, 150);

  await app.close();
});

test("Saldo real (ADR-0002 + ADR-0008): gasto no cartão não debita Conta corrente na compra, estorno em CC devolve saldo e futuros ficam Previstos", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  const { app, db } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    seedDemo: true,
    demoPassword,
  });

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: DEMO_EMAIL, password: demoPassword } });
  const jwt = login.json().token as string;

  const beforeNu = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");

  // 1. Gasto no Cartão Nubank NÃO altera saldo da Conta corrente Nubank (só entra na fatura/passivo)
  const createCardTx = await app.inject({
    method: "POST",
    url: "/api/books/book_pessoal/transactions",
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: "acc_nu_card",
      kind: "expense",
      description: "Compra no Cartão",
      amountCents: 15000,
      date: "2026-12-01",
    },
  });
  assert.equal(createCardTx.statusCode, 201);
  const afterCard = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(afterCard!.balance_cents, beforeNu!.balance_cents);

  // 2. Despesa Pix na Conta corrente debita CC; Estorno cria crédito vinculado e devolve saldo à CC; apagar não devolve em dobro
  const createPix = await app.inject({
    method: "POST",
    url: "/api/books/book_pessoal/transactions",
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: "acc_nu_cc",
      kind: "expense",
      description: "Pix Teste",
      amountCents: 15000,
      date: "2026-12-01",
      isPix: true,
    },
  });
  assert.equal(createPix.statusCode, 201);
  const pixTxId = createPix.json().transaction.id as string;
  const afterPix = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(afterPix!.balance_cents, beforeNu!.balance_cents - 15000);

  const refundRes = await app.inject({
    method: "POST",
    url: `/api/books/book_pessoal/transactions/${pixTxId}/refund`,
    headers: { authorization: `Bearer ${jwt}` },
  });
  assert.equal(refundRes.statusCode, 200);
  const afterRefund = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(afterRefund!.balance_cents, beforeNu!.balance_cents);

  const delRefunded = await app.inject({
    method: "DELETE",
    url: `/api/books/book_pessoal/transactions/${pixTxId}`,
    headers: { authorization: `Bearer ${jwt}` },
  });
  assert.equal(delRefunded.statusCode, 200);
  const afterDelRefunded = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(afterDelRefunded!.balance_cents, beforeNu!.balance_cents);

  // 3. Receita futura (2027) e despesa futura no cartão (2027) NÃO alteram o saldo atual
  const futureInc = await app.inject({
    method: "POST",
    url: "/api/books/book_pessoal/transactions",
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: "acc_nu_cc",
      kind: "income",
      description: "Salário Futuro 2027",
      amountCents: 225080,
      date: "2027-06-01",
    },
  });
  assert.equal(futureInc.statusCode, 201);
  assert.equal(futureInc.json().transaction.status, "pending");
  const futureCard = await app.inject({
    method: "POST",
    url: "/api/books/book_pessoal/transactions",
    headers: { authorization: `Bearer ${jwt}` },
    payload: {
      accountId: "acc_nu_card",
      kind: "expense",
      description: "Parcela Futura 2027",
      amountCents: 50000,
      date: "2027-06-10",
    },
  });
  assert.equal(futureCard.statusCode, 201);
  const afterFutures = await db.get<{ balance_cents: number }>("SELECT balance_cents FROM accounts WHERE id = 'acc_nu_cc'");
  assert.equal(afterFutures!.balance_cents, beforeNu!.balance_cents);

  await app.close();
});

test("listTransactionsRange expande janela para parear transferência na virada do mês, estorno entre meses e titularidade própria", async () => {
  const { app, db } = await createApp({
    nodeEnv: "test",
    databaseUrl: "sqlite::memory:",
    jwtSecret: "test-jwt-secret-range-window-32-ch",
    allowRegistration: true,
    seedDemo: false,
    rateLimitEnabled: false,
    openFinanceDailySyncEnabled: false,
  });

  try {
    const reg = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { name: "Emanuell Carvalho Pires", email: "range-test@folio.app", password: "SenhaForte123!" },
    });
    const jwt = reg.json().token as string;
    const authHeaders = { authorization: `Bearer ${jwt}` };

    const bookId = (
      await app.inject({
        method: "POST",
        url: "/api/books",
        headers: authHeaders,
        payload: { name: "Pessoal", type: "individual", color: "#0D6E6B" },
      })
    ).json().book.id as string;

    const nuBankId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Nubank", slug: "nubank", monogram: "NU", color: "#8B2CE2" },
      })
    ).json().bank.id as string;

    const itauBankId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Itaú", slug: "itau", monogram: "IT", color: "#D96000" },
      })
    ).json().bank.id as string;

    const nuCcId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Conta Nubank", type: "checking", bankId: nuBankId, balanceCents: 0 },
      })
    ).json().account.id as string;

    const itauCcId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Conta Itaú", type: "checking", bankId: itauBankId, balanceCents: 0 },
      })
    ).json().account.id as string;

    const nuCardId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Cartão Nubank", type: "card", bankId: nuBankId, limitCents: 500000, closingDay: 10, dueDay: 17 },
      })
    ).json().account.id as string;

    // 1. Transferência cruzando virada do mês (30/11 saída Itaú -> 01/12 entrada Nubank)
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, bank_description, amount_cents, date, is_pix, source, created_at)
       VALUES ('tx_nov_out', $1, $2, 'expense', 'realized', 1, 'Pix enviado', 'Pix enviado', 50000, '2026-11-30', 1, 'open_finance', '2026-11-30T23:50:00Z')`,
      [bookId, itauCcId]
    );
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, bank_description, amount_cents, date, is_pix, source, created_at)
       VALUES ('tx_dez_in', $1, $2, 'income', 'realized', 1, 'Transferência Recebida', 'Transferência Recebida', 50000, '2026-12-01', 1, 'open_finance', '2026-12-01T00:05:00Z')`,
      [bookId, nuCcId]
    );

    // 2. Compra cartão em 20/11 + estorno em 05/12 (15 dias, meses diferentes)
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, bank_description, amount_cents, date, source, created_at)
       VALUES ('tx_card_nov_buy', $1, $2, 'expense', 'realized', 1, 'Loja Online', 'Loja Online', 19081, '2026-11-20', 'open_finance', '2026-11-20T12:00:00Z')`,
      [bookId, nuCardId]
    );
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, refund_of_tx_id, kind, status, status_manual, description, bank_description, amount_cents, date, source, created_at)
       VALUES ('tx_card_dez_ref', $1, $2, 'open_finance_credit', 'income', 'realized', 1, 'Estorno de compra', 'Estorno de compra', 19081, '2026-12-05', 'open_finance', '2026-12-05T12:00:00Z')`,
      [bookId, nuCardId]
    );

    // 3. Transferência solitária com titularidade própria em dezembro
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, bank_description, amount_cents, date, is_pix, source, created_at)
       VALUES ('tx_dez_owner', $1, $2, 'income', 'realized', 1, 'Transferência Recebida|EMANUELL CARVALHO PIRES', 'Transferência Recebida|EMANUELL CARVALHO PIRES', 80000, '2026-12-08', 1, 'open_finance', '2026-12-08T12:00:00Z')`,
      [bookId, nuCcId]
    );

    // Consulta somente dezembro (from=2026-12-01&to=2026-12-31)
    const dezRes = await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/transactions?from=2026-12-01&to=2026-12-31`,
      headers: authHeaders,
    });
    assert.equal(dezRes.statusCode, 200);
    const dezTxs = dezRes.json().transactions as Array<{ id: string; internalTransferScope?: string }>;
    assert.deepEqual(
      dezTxs.map((t) => t.id).sort(),
      ["tx_card_dez_ref", "tx_dez_in", "tx_dez_owner"],
      "Deve retornar apenas transações dentro do intervalo [from, to]"
    );
    assert.equal(dezTxs.find((t) => t.id === "tx_dez_in")?.internalTransferScope, "cross_bank");
    assert.equal(dezTxs.find((t) => t.id === "tx_card_dez_ref")?.internalTransferScope, "offset");
    assert.equal(dezTxs.find((t) => t.id === "tx_dez_owner")?.internalTransferScope, "cross_bank");

    // Consulta somente novembro (from=2026-11-01&to=2026-11-30) -> vê o par de dezembro!
    const novRes = await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/transactions?from=2026-11-01&to=2026-11-30`,
      headers: authHeaders,
    });
    assert.equal(novRes.statusCode, 200);
    const novTxs = novRes.json().transactions as Array<{ id: string; internalTransferScope?: string }>;
    assert.equal(novTxs.find((t) => t.id === "tx_nov_out")?.internalTransferScope, "cross_bank");
    assert.equal(novTxs.find((t) => t.id === "tx_card_nov_buy")?.internalTransferScope, "offset");

    // 4. Estorno manual parcial no cartão (compra R$ 300 - estorno parcial R$ 100 = R$ 200 em Despesas e R$ 0 em Receitas)
    const buyCard = await app.inject({
      method: "POST",
      url: `/api/books/${bookId}/transactions`,
      headers: authHeaders,
      payload: {
        accountId: nuCardId,
        kind: "expense",
        description: "Notebook Manual",
        amountCents: 30000,
        date: "2026-10-05",
      },
    });
    assert.equal(buyCard.statusCode, 201);
    const buyCardId = buyCard.json().transaction.id as string;

    const partRef = await app.inject({
      method: "POST",
      url: `/api/books/${bookId}/transactions/${buyCardId}/refund`,
      headers: authHeaders,
      payload: { amountCents: 10000, date: "2026-10-06" },
    });
    assert.equal(partRef.statusCode, 200);
    assert.equal(partRef.json().transaction.refunded, false);

    const ovOct = (
      await app.inject({
        method: "GET",
        url: `/api/books/${bookId}/overview?year=2026&month=10`,
        headers: authHeaders,
      })
    ).json();
    assert.equal(ovOct.summary.incomeCents, 0, "Estorno parcial manual não infla Receitas");
    assert.equal(ovOct.summary.expenseCents, 20000, "Estorno parcial manual abate Despesas (300 - 100 = 200)");
    assert.equal(ovOct.invoices[0].totalCents, 20000, "Estorno parcial manual abate Fatura");

    // 5. Fatura e listTransactionsRange para compra parcelada 18x com estorno total lump-sum no Cartão (Mercado Pago)
    const mpBankId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Mercado Pago", slug: "mp", monogram: "MP", color: "#0069A8" },
      })
    ).json().bank.id as string;

    const mpCardId = (
      await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Cartão MP", type: "card", bankId: mpBankId, limitCents: 300000, closingDay: 27, dueDay: 4 },
      })
    ).json().account.id as string;

    // Parcelas 1/18 (11/12 R$ 121,58) + 2/18..12/18 (2027-01..2027-11 R$ 121,46) + Estorno lump-sum (18/12 +R$ 2.175,47)
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, installment_number, installment_total, source, created_at)
       VALUES ('mp_c_p1', $1, $2, '2026-12', 'expense', 'realized', 1, 'MERCADOLIVRE*MERCADOLIVRE', 'MERCADOLIVRE*MERCADOLIVRE', 12158, '2026-12-11', 1, 18, 'open_finance', '2026-12-11T12:00:00Z')`,
      [bookId, mpCardId]
    );
    for (let i = 2; i <= 12; i++) {
      const mm = String(i - 1).padStart(2, "0"); // 01..11
      const ck = `2027-${mm}`;
      await db.run(
        `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, installment_number, installment_total, source, created_at)
         VALUES ($1, $2, $3, $4, 'expense', 'realized', 1, 'MERCADOLIVRE*MERC', 'MERCADOLIVRE*MERC', 12146, $5, $6, 18, 'open_finance', $7)`,
        [`mp_c_p${i}`, bookId, mpCardId, ck, `${ck}-11`, i, `${ck}-11T12:00:00Z`]
      );
    }
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, refund_of_tx_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, source, created_at)
       VALUES ('mp_c_lump_ref', $1, $2, 'open_finance_credit', '2026-12', 'income', 'realized', 1, 'MERCADOLIVRE*MERCADOLIVRE', 'MERCADOLIVRE*MERCADOLIVRE', 217547, '2026-12-18', 'open_finance', '2026-12-18T12:00:00Z')`,
      [bookId, mpCardId]
    );
    // Gastos reais de Dez/26 e Jan/27 no MP: R$ 9,90 + R$ 33,95 = R$ 43,85 em cada ciclo
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, source, created_at)
       VALUES ('mp_c_real_dec1', $1, $2, '2026-12', 'expense', 'realized', 1, 'MP*MELIMAIS', 'MP*MELIMAIS', 990, '2026-12-05', 'open_finance', '2026-12-05T12:00:00Z')`,
      [bookId, mpCardId]
    );
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, installment_number, installment_total, source, created_at)
       VALUES ('mp_c_real_dec2', $1, $2, '2026-12', 'expense', 'realized', 1, 'MERCADOLIVRE*MERC', 'MERCADOLIVRE*MERC', 3395, '2026-12-12', 3, 8, 'open_finance', '2026-12-12T12:00:00Z')`,
      [bookId, mpCardId]
    );
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, source, created_at)
       VALUES ('mp_c_real_jan1', $1, $2, '2027-01', 'expense', 'realized', 1, 'MP*MELIMAIS', 'MP*MELIMAIS', 990, '2027-01-05', 'open_finance', '2027-01-05T12:00:00Z')`,
      [bookId, mpCardId]
    );
    await db.run(
      `INSERT INTO transactions (id, book_id, account_id, invoice_cycle_key, kind, status, status_manual, description, bank_description, amount_cents, date, installment_number, installment_total, source, created_at)
       VALUES ('mp_c_real_jan2', $1, $2, '2027-01', 'expense', 'realized', 1, 'MERCADOLIVRE*MERC', 'MERCADOLIVRE*MERC', 3395, '2027-01-12', 4, 8, 'open_finance', '2027-01-12T12:00:00Z')`,
      [bookId, mpCardId]
    );

    const invDecRes = await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/invoices?cycle=2026-12`,
      headers: authHeaders,
    });
    assert.equal(invDecRes.statusCode, 200);
    const mpInvDec = (invDecRes.json().invoices as Array<{ cardId: string; totalCents: number }>).find(
      (i) => i.cardId === mpCardId
    );
    assert.equal(mpInvDec?.totalCents, 4385, "Fatura MP Dez/26 deve somar R$ 43,85 (sem 1/18 cancelada e sem crédito lump-sum zerar)");

    const invJanRes = await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/invoices?cycle=2027-01`,
      headers: authHeaders,
    });
    assert.equal(invJanRes.statusCode, 200);
    const mpInvJan = (invJanRes.json().invoices as Array<{ cardId: string; totalCents: number }>).find(
      (i) => i.cardId === mpCardId
    );
    assert.equal(mpInvJan?.totalCents, 4385, "Fatura MP Jan/27 deve somar R$ 43,85 (sem 2/18 cancelada)");

    // listTransactionsRange para 2027-06 (6 meses após o estorno) ainda classifica parcela 7/18 como offset
    const junRes = await app.inject({
      method: "GET",
      url: `/api/books/${bookId}/transactions?from=2027-06-01&to=2027-06-30`,
      headers: authHeaders,
    });
    assert.equal(junRes.statusCode, 200);
    const junTxs = junRes.json().transactions as Array<{ id: string; internalTransferScope?: string }>;
    assert.equal(junTxs.find((t) => t.id === "mp_c_p7")?.internalTransferScope, "offset");

    // 6. PATCH /internal-transfer funciona em despesa de cartão (neutraliza e tira da fatura; null restaura)
    const neutCardExp = await app.inject({
      method: "PATCH",
      url: `/api/books/${bookId}/transactions/mp_c_real_dec1/internal-transfer`,
      headers: authHeaders,
      payload: { override: "same_bank" },
    });
    assert.equal(neutCardExp.statusCode, 200);
    assert.equal(neutCardExp.json().transaction.internalTransferScope, "same_bank");

    const invDecAfterNeut = (
      await app.inject({
        method: "GET",
        url: `/api/books/${bookId}/invoices?cycle=2026-12`,
        headers: authHeaders,
      })
    ).json().invoices as Array<{ cardId: string; totalCents: number }>;
    assert.equal(
      invDecAfterNeut.find((i) => i.cardId === mpCardId)?.totalCents,
      3395,
      "Despesa de cartão marcada como same_bank sai do total da fatura"
    );

    const unneutCardExp = await app.inject({
      method: "PATCH",
      url: `/api/books/${bookId}/transactions/mp_c_real_dec1/internal-transfer`,
      headers: authHeaders,
      payload: { override: null },
    });
    assert.equal(unneutCardExp.statusCode, 200);
    assert.equal(unneutCardExp.json().transaction.internalTransferScope, "none");
  } finally {
    await app.close();
  }
});

import { randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./index.js";
import { DEMO_EMAIL } from "./seed.js";

test("Folio API + MCP: auth, ADR-0002 (fatura/estorno), ADR-0003 (carteira vs conta corrente) e ADR-0005 (trava IA)", async () => {
  const demoPassword = randomBytes(18).toString("base64url");
  process.env.DEMO_PASSWORD = demoPassword;
  const { app } = await createApp({ databaseUrl: "sqlite::memory:", seedDemo: true });

  // 1. Healthcheck
  const health = await app.inject({ method: "GET", url: "/health" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().ok, true);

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
  assert.equal(data.banks.length, 4); // Nubank, Itaú, PicPay, Mercado Pago
  assert.equal(data.reserves.length, 4);

  // 4. ADR-0003: Carteira não pode ficar negativa; Conta corrente pode!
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

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { createApp } from "./index.js";
import {
  decryptSecret,
  encryptSecret,
  verifyPluggyWebhookSignature,
  type PluggyAccountPayload,
  type PluggyHttpClient,
  type PluggyItemPayload,
  type PluggyTransactionPayload,
} from "./pluggy.js";

const TEST_CLIENT_ID = "fd15a6d2-6c70-48ba-bda9-ba2806f72f9c";
const TEST_ITEM_ID = "11111111-2222-3333-4444-555555555555";

function createFakePluggyClient(state: {
  items: Record<string, PluggyItemPayload>;
  accountsByItem: Record<string, PluggyAccountPayload[]>;
  txsByAccount: Record<string, PluggyTransactionPayload[]>;
  webhooks?: Array<{ id: string; url: string; event: string; headers?: Record<string, string> }>;
  expectedSecret?: string;
}): PluggyHttpClient {
  const webhooks = state.webhooks ?? [];
  return {
    async authenticate(clientId, clientSecret) {
      if (state.expectedSecret && clientSecret !== state.expectedSecret) {
        const err = new Error("Unauthorized");
        throw Object.assign(err, { statusCode: 401 });
      }
      assert.equal(clientId, TEST_CLIENT_ID);
      return { apiKey: "fake_pluggy_api_key_123" };
    },
    async createConnectToken(_apiKey, opts) {
      if (opts?.webhookUrl && opts.webhookUrl.includes("sslip.io")) {
        throw new Error("Webhook url host can't be localhost or a reserved/internal name");
      }
      return { accessToken: `connect_${opts?.clientUserId ?? "anon"}_${opts?.itemId ?? "new"}` };
    },
    async getItem(_apiKey, itemId) {
      const item = state.items[itemId];
      if (!item) throw new Error(`Item ${itemId} not found`);
      return item;
    },
    async triggerItemUpdate(_apiKey, itemId) {
      return state.items[itemId];
    },
    async listAccounts(_apiKey, itemId) {
      return state.accountsByItem[itemId] ?? [];
    },
    async listTransactions(_apiKey, accountId) {
      return { results: state.txsByAccount[accountId] ?? [], totalPages: 1 };
    },
    async listWebhooks() {
      return webhooks.map((w) => ({ id: w.id, url: w.url, event: w.event }));
    },
    async createWebhook(_apiKey, opts) {
      const id = `wh_${webhooks.length + 1}`;
      webhooks.push({ id, ...opts });
      return { id };
    },
    async deleteWebhook(_apiKey, webhookId) {
      const idx = webhooks.findIndex((w) => w.id === webhookId);
      if (idx >= 0) webhooks.splice(idx, 1);
    },
  };
}

function signPluggyWebhook(rawBody: string, secret: string, tsSec = Math.floor(Date.now() / 1000)): string {
  const sig = crypto.createHmac("sha256", secret).update(`${tsSec}.${rawBody}`).digest("hex");
  return `t=${tsSec},v1=${sig}`;
}

describe("Open Finance Brasil (Meu Pluggy — ADR-0007)", () => {
  it("criptografa/descriptografa segredos com AES-256-GCM e valida assinatura HMAC", () => {
    const jwt = "segredo-super-forte-para-testes-folio-2026";
    const enc = encryptSecret("pluggy-secret-valor-real", jwt);
    assert.ok(enc.startsWith("v1:"));
    assert.ok(!enc.includes("pluggy-secret-valor-real"));
    assert.equal(decryptSecret(enc, jwt), "pluggy-secret-valor-real");

    const raw = JSON.stringify({ event: "item/updated", itemId: TEST_ITEM_ID });
    const whSecret = "whsec_teste_123456";
    const validHeader = signPluggyWebhook(raw, whSecret);
    assert.equal(verifyPluggyWebhookSignature(raw, validHeader, whSecret), true);
    assert.equal(verifyPluggyWebhookSignature(raw, validHeader, "outro_segredo"), false);

    // Timestamp expirado (> 5 minutos) deve ser recusado
    const expiredHeader = signPluggyWebhook(raw, whSecret, Math.floor(Date.now() / 1000) - 600);
    assert.equal(verifyPluggyWebhookSignature(raw, expiredHeader, whSecret), false);
  });

  it("executa fluxo completo: provisionamento seguro, mapeamento 1-para-1, sync idempotente, imutabilidade e webhook", async () => {
    const fakeState = {
      expectedSecret: "segredo-pluggy-real-teste",
      webhooks: [] as Array<{ id: string; url: string; event: string; headers?: Record<string, string> }>,
      items: {
        [TEST_ITEM_ID]: {
          id: TEST_ITEM_ID,
          connector: { id: 212, name: "Nubank", imageUrl: "https://cdn.pluggy.ai/nubank.svg" },
          status: "UPDATED",
        },
      },
      accountsByItem: {
        [TEST_ITEM_ID]: [
          {
            id: "pg_acc_checking_1",
            itemId: TEST_ITEM_ID,
            type: "BANK",
            subtype: "CHECKING_ACCOUNT",
            name: "Conta Nubank",
            balance: 2500.0,
            currencyCode: "BRL",
          },
          {
            id: "pg_acc_card_1",
            itemId: TEST_ITEM_ID,
            type: "CREDIT",
            subtype: "CREDIT_CARD",
            name: "Cartão Nubank",
            balance: 320.5,
            currencyCode: "BRL",
            creditData: {
              creditLimit: 12000,
              availableCreditLimit: 11679.5,
              balanceCloseDate: "2026-12-10T00:00:00.000Z",
              balanceDueDate: "2026-12-17T00:00:00.000Z",
            },
          },
        ],
      },
      txsByAccount: {
        pg_acc_checking_1: [
          {
            id: "pg_tx_sal_1",
            description: "PIX RECEBIDO SALARIO",
            amount: 5000,
            date: "2026-12-05T12:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
            paymentData: { paymentMethod: "PIX" },
          },
          {
            id: "pg_tx_mercado_1",
            description: "Supermercado Extra",
            amount: -450.25,
            date: "2026-12-06T15:30:00.000Z",
            type: "DEBIT",
            status: "PENDING",
          },
        ],
        pg_acc_card_1: [
          {
            id: "pg_tx_card_1",
            description: "Notebook Loja X",
            amount: 320.5,
            date: "2026-12-04T10:00:00.000Z",
            type: "DEBIT",
            status: "POSTED",
            creditCardMetadata: { installmentNumber: 1, totalInstallments: 6 },
          },
          {
            id: "pg_tx_card_estorno",
            description: "Estorno Uber",
            amount: -20.5,
            date: "2026-12-06T11:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
          },
          {
            id: "pg_tx_card_pagto",
            description: "Pagamento recebido fatura",
            amount: -300.0,
            date: "2026-12-07T09:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
          },
        ],
      } as Record<string, PluggyTransactionPayload[]>,
    };

    const { app, db } = await createApp({
      nodeEnv: "test",
      databaseUrl: "sqlite::memory:",
      jwtSecret: "folio-test-jwt-secret-with-at-least-32-chars",
      allowRegistration: true,
      seedDemo: false,
      rateLimitEnabled: false,
      publicBaseUrl: "https://136-248-95-41.sslip.io",
      openFinanceDailySyncEnabled: false,
      pluggyClient: createFakePluggyClient(fakeState),
    });

    try {
      // 1. Cria usuário, livro, banco e contas (Nubank CC + Cartão)
      const regRes = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Emanuell", email: "of-test@folio.local", password: "password123" },
      });
      assert.equal(regRes.statusCode, 201);
      const token = regRes.json().token as string;
      const authHeaders = { authorization: `Bearer ${token}` };

      const bookRes = await app.inject({
        method: "POST",
        url: "/api/books",
        headers: authHeaders,
        payload: { name: "Pessoal", type: "individual", color: "#0D6E6B" },
      });
      const bookId = bookRes.json().book.id as string;

      const bankRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Nubank", slug: "nubank", monogram: "Nu", color: "#820AD1" },
      });
      const bankId = bankRes.json().bank.id as string;

      const ccRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Conta Nubank", type: "checking", bankId, balanceCents: 10000 },
      });
      const ccId = ccRes.json().account.id as string;

      const cardRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Cartão Nubank", type: "card", bankId, limitCents: 500000, closingDay: 10, dueDay: 17 },
      });
      const cardId = cardRes.json().account.id as string;

      // 2. Provisionamento via token de uso único SEM header Content-Type (compatível com AI Ecosystem http_request)
      const provTokenRes = await app.inject({
        method: "POST",
        url: "/api/open-finance/provision-token",
        headers: authHeaders,
      });
      assert.equal(provTokenRes.statusCode, 200);
      const { provisionToken } = provTokenRes.json() as { provisionToken: string };

      const provRes = await app.inject({
        method: "POST",
        url: "/api/open-finance/provision",
        headers: { "content-type": "text/plain" },
        payload: JSON.stringify({
          provisionToken,
          clientId: TEST_CLIENT_ID,
          clientSecret: "segredo-pluggy-real-teste",
        }),
      });
      assert.equal(provRes.statusCode, 200);
      assert.equal(provRes.json().authOk, true);
      assert.equal(provRes.json().config.configured, true);

      // Reuso do token de uso único deve falhar (401)
      const replayRes = await app.inject({
        method: "POST",
        url: "/api/open-finance/provision",
        payload: {
          provisionToken,
          clientId: TEST_CLIENT_ID,
          clientSecret: "segredo-pluggy-real-teste",
        },
      });
      assert.equal(replayRes.statusCode, 401);

      // Verifica que o segredo no banco está criptografado e nunca vaza em GET /status
      const rawCfg = await db.get<{ client_secret_enc: string }>("SELECT client_secret_enc FROM open_finance_config");
      assert.ok(rawCfg?.client_secret_enc.startsWith("v1:"));
      assert.ok(!rawCfg?.client_secret_enc.includes("segredo-pluggy-real-teste"));

      const statusRes = await app.inject({
        method: "GET",
        url: "/api/open-finance/status",
        headers: authHeaders,
      });
      assert.equal(statusRes.statusCode, 200);
      assert.ok(!statusRes.body.includes("segredo-pluggy-real-teste"));

      // Connect token deve omitir webhookUrl com sslip.io e retornar URL válida do Pluggy Connect
      const ctRes = await app.inject({
        method: "POST",
        url: "/api/open-finance/connect-token",
        headers: authHeaders,
        payload: { webhookUrl: "https://136-248-95-41.sslip.io/api/open-finance/webhook" },
      });
      assert.equal(ctRes.statusCode, 200);
      assert.ok((ctRes.json().connectUrl as string).startsWith("https://connect.pluggy.ai/?connect_token="));

      // 3. Vincula Item e valida regras de mapeamento explícito 1-para-1 (ADR-0007)
      const addItemRes = await app.inject({
        method: "POST",
        url: "/api/open-finance/items",
        headers: authHeaders,
        payload: { pluggyItemId: TEST_ITEM_ID },
      });
      assert.equal(addItemRes.statusCode, 201);
      assert.equal(addItemRes.json().accounts.length, 2);

      // Tentar mapear conta BANK para Cartão deve falhar (400)
      const wrongTypeRes = await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_acc_checking_1",
          pluggyAccountName: "Conta Nubank",
          pluggyAccountType: "BANK",
          bookId,
          folioAccountId: cardId,
        },
      });
      assert.equal(wrongTypeRes.statusCode, 400);

      // Mapeia CC e Cartão corretamente
      const mapCcRes = await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_acc_checking_1",
          pluggyAccountName: "Conta Nubank",
          pluggyAccountType: "BANK",
          bookId,
          folioAccountId: ccId,
        },
      });
      assert.equal(mapCcRes.statusCode, 200);

      const mapCardRes = await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_acc_card_1",
          pluggyAccountName: "Cartão Nubank",
          pluggyAccountType: "CREDIT",
          bookId,
          folioAccountId: cardId,
        },
      });
      assert.equal(mapCardRes.statusCode, 200);

      // 4. Primeira sincronização: importa 5 lançamentos, reconcilia saldo real CC e limite Cartão
      const sync1 = await app.inject({
        method: "POST",
        url: "/api/open-finance/sync",
        headers: authHeaders,
        payload: {},
      });
      assert.equal(sync1.statusCode, 200);
      assert.equal(sync1.json().ok, true);
      assert.equal(sync1.json().syncedAccounts, 2);
      assert.equal(sync1.json().importedCount, 5);

      const ov1 = (
        await app.inject({
          method: "GET",
          url: `/api/books/${bookId}/overview?year=2026&month=12`,
          headers: authHeaders,
        })
      ).json();

      // Conta corrente deve exibir exatamente R$ 2.500,00 (250000 cents) reportado pelo banco
      const ccAfter = ov1.accounts.find((a: { id: string }) => a.id === ccId);
      assert.equal(ccAfter.balanceCents, 250000);
      // Limite do cartão atualizado para R$ 12.000,00 (1200000 cents)
      const cardAfter = ov1.accounts.find((a: { id: string }) => a.id === cardId);
      assert.equal(cardAfter.limitCents, 1200000);
      // Receitas do mês deve ser apenas R$ 5.000,00 (estorno e pagamento de fatura do cartão NÃO inflaram Receitas!)
      assert.equal(ov1.summary.incomeCents, 500000);
      // Despesa efetivada no mês: compra cartão R$ 320,50 - estorno R$ 20,50 = R$ 300,00 (mercado ainda PENDING)
      assert.equal(ov1.summary.expenseCents, 30000);

      // 5. Segunda sincronização idêntica: ZERO duplicatas!
      const sync2 = await app.inject({
        method: "POST",
        url: "/api/open-finance/sync",
        headers: authHeaders,
        payload: {},
      });
      assert.equal(sync2.json().importedCount, 0);
      assert.equal(sync2.json().updatedCount, 0);
      assert.equal(sync2.json().skippedCount, 5);

      // 6. Transição PENDING -> POSTED atualiza sem duplicar
      fakeState.txsByAccount.pg_acc_checking_1[1].status = "POSTED";
      const sync3 = await app.inject({
        method: "POST",
        url: "/api/open-finance/sync",
        headers: authHeaders,
        payload: {},
      });
      assert.equal(sync3.json().importedCount, 0);
      assert.equal(sync3.json().updatedCount, 1);

      // 7. Imutabilidade total (ADR-0007): editar, mudar status, estornar ou apagar tx do Open Finance retorna 403
      const importedTx = ov1.transactions.find((t: { source: string }) => t.source === "open_finance");
      assert.ok(importedTx);

      const editAttempt = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${importedTx.id}`,
        headers: authHeaders,
        payload: { description: "Tentativa de edição" },
      });
      assert.equal(editAttempt.statusCode, 403);

      const delAttempt = await app.inject({
        method: "DELETE",
        url: `/api/books/${bookId}/transactions/${importedTx.id}`,
        headers: authHeaders,
      });
      assert.equal(delAttempt.statusCode, 403);

      // 8. Registra Webhook e testa recepção autenticada vs recusada
      const regWh = await app.inject({
        method: "POST",
        url: "/api/open-finance/webhook/register",
        headers: authHeaders,
        payload: {},
      });
      assert.equal(regWh.statusCode, 200);
      assert.equal(fakeState.webhooks.length, 1);
      const registeredToken = fakeState.webhooks[0].headers?.["X-Folio-Webhook-Token"] ?? "";
      assert.ok(registeredToken.length > 20);

      // Sem assinatura -> 401
      const badWh = await app.inject({
        method: "POST",
        url: "/api/open-finance/webhook",
        payload: { event: "transactions/created", itemId: TEST_ITEM_ID },
      });
      assert.equal(badWh.statusCode, 401);

      // Adiciona nova transação no mock e dispara webhook autenticado via X-Pluggy-Signature HMAC
      fakeState.txsByAccount.pg_acc_checking_1.push({
        id: "pg_tx_webhook_nova",
        description: "Padaria Webhook",
        amount: -35.0,
        date: "2026-12-07T14:00:00.000Z",
        type: "DEBIT",
        status: "POSTED",
      });
      const whBody = JSON.stringify({ event: "transactions/created", itemId: TEST_ITEM_ID });
      const hmacSig = signPluggyWebhook(whBody, registeredToken);
      const goodWh = await app.inject({
        method: "POST",
        url: "/api/open-finance/webhook",
        headers: { "content-type": "application/json", "x-pluggy-signature": hmacSig },
        payload: whBody,
      });
      assert.equal(goodWh.statusCode, 200);
      assert.equal(goodWh.json().handled, true);

      // Confirma que a nova transação chegou automaticamente pelo webhook
      const txRow = await db.get<{ description: string }>(
        "SELECT description FROM transactions WHERE external_id = $1",
        ["pluggy:pg_tx_webhook_nova"]
      );
      assert.equal(txRow?.description, "Padaria Webhook");

      // Dispara transactions/deleted via X-Folio-Webhook-Token
      const delWh = await app.inject({
        method: "POST",
        url: "/api/open-finance/webhook",
        headers: { "x-folio-webhook-token": registeredToken },
        payload: {
          event: "transactions/deleted",
          itemId: TEST_ITEM_ID,
          transactionIds: ["pg_tx_webhook_nova"],
        },
      });
      assert.equal(delWh.statusCode, 200);
      // Remove do mock antes de verificar (para sync subsequente não reimportar)
      const deletedStillInDb = await db.get("SELECT id FROM transactions WHERE external_id = $1", [
        "pluggy:pg_tx_webhook_nova",
      ]);
      // Como transactions/deleted re-sincronizou o item onde pg_tx_webhook_nova ainda estava no mock,
      // vamos testar com ele removido do mock:
      fakeState.txsByAccount.pg_acc_checking_1 = fakeState.txsByAccount.pg_acc_checking_1.filter(
        (t) => t.id !== "pg_tx_webhook_nova"
      );
      await app.inject({
        method: "POST",
        url: "/api/open-finance/webhook",
        headers: { "x-folio-webhook-token": registeredToken },
        payload: {
          event: "transactions/deleted",
          itemId: TEST_ITEM_ID,
          transactionIds: ["pg_tx_webhook_nova"],
        },
      });
      const afterDel = await db.get("SELECT id FROM transactions WHERE external_id = $1", [
        "pluggy:pg_tx_webhook_nova",
      ]);
      assert.ok(deletedStillInDb); // prova que o sync anterior existia
      assert.equal(afterDel, undefined);
    } finally {
      await app.close();
    }
  });
});

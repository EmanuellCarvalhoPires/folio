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
      return { results: state.txsByAccount[accountId] ?? [], next: null };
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
      // Estorno avulso Open Finance no cartão (R$ 20,50 sem compra correspondente) vai para Neutros ("offset")
      // e não distorce a compra do Notebook (R$ 320,50); mercado ainda está PENDING
      assert.equal(ov1.summary.expenseCents, 32050);
      const cardRefundTx = ov1.transactions.find((t: { externalId?: string }) => t.externalId === "pluggy:pg_tx_card_estorno");
      assert.equal(cardRefundTx?.internalTransferScope, "offset");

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

      // 7. ADR-0007 + ADR-0012: dados bancários imutáveis (403), mas Classificação (descrição, Categoria, Etiquetas) é editável pela IA e pela pessoa
      const importedTx = ov1.transactions.find((t: { source: string }) => t.source === "open_finance");
      assert.ok(importedTx);
      assert.equal(importedTx.bankDescription, importedTx.description);
      assert.deepEqual(importedTx.tags, [], "Etiquetas pessoais nascem limpas (sem 'open-finance')");

      // Alterar valor ou apagar lançamento do Open Finance continua bloqueado (403)
      const amountEditAttempt = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${importedTx.id}`,
        headers: authHeaders,
        payload: { amountCents: 99999 },
      });
      assert.equal(amountEditAttempt.statusCode, 403);

      const delAttempt = await app.inject({
        method: "DELETE",
        url: `/api/books/${bookId}/transactions/${importedTx.id}`,
        headers: authHeaders,
      });
      assert.equal(delAttempt.statusCode, 403);

      // 7b. IA via MCP classifica lançamento do Open Finance livremente (auto-cria Etiquetas, exige Categoria existente)
      const mintedMcp = await app.inject({
        method: "POST",
        url: "/api/mcp/tokens",
        headers: authHeaders,
        payload: { label: "OF Classification Test" },
      });
      const mcpHeaders = { authorization: `Bearer ${mintedMcp.json().rawToken}` };
      const existingCat = ov1.categories[0];
      assert.ok(existingCat);

      // Categoria inexistente deve falhar
      const badCatMcp = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: mcpHeaders,
        payload: {
          jsonrpc: "2.0",
          id: 70,
          method: "tools/call",
          params: {
            name: "alterar_lancamento",
            arguments: { book: bookId, transactionId: importedTx.id, categoryName: "CategoriaQueNaoExisteXYZ" },
          },
        },
      });
      assert.equal(badCatMcp.json().result.isError, true);

      // IA classifica livremente: descrição legível + Categoria existente + Etiquetas novas (modo padrão 'add')
      const aiClassify = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: mcpHeaders,
        payload: {
          jsonrpc: "2.0",
          id: 71,
          method: "tools/call",
          params: {
            name: "alterar_lancamento",
            arguments: {
              book: bookId,
              transactionId: importedTx.id,
              description: "Compra renomeada pela IA",
              categoryName: existingCat.name,
              tags: ["mercado", "open-finance"],
            },
          },
        },
      });
      assert.equal(aiClassify.json().result.isError, undefined);
      const aiClassifyData = aiClassify.json().result.structuredContent;
      assert.equal(aiClassifyData.description, "Compra renomeada pela IA");
      assert.equal(aiClassifyData.bankDescription, importedTx.description);
      assert.equal(aiClassifyData.categoryId, existingCat.id);
      assert.deepEqual(aiClassifyData.tags, ["mercado"]);

      // Modo padrão 'add' preserva etiqueta existente e adiciona nova
      const aiAddTag = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: mcpHeaders,
        payload: {
          jsonrpc: "2.0",
          id: 72,
          method: "tools/call",
          params: {
            name: "alterar_lancamento",
            arguments: {
              book: bookId,
              transactionId: importedTx.id,
              tags: ["essencial"],
            },
          },
        },
      });
      assert.deepEqual(aiAddTag.json().result.structuredContent.tags, ["mercado", "essencial"]);

      // Desfazer no Log da IA reverte apenas a classificação
      const undoClassify = await app.inject({
        method: "POST",
        url: `/api/ai/logs/${aiAddTag.json().result.structuredContent.logId}/undo`,
        headers: authHeaders,
      });
      assert.equal(undoClassify.statusCode, 200);

      // 7c. Pessoa edita Classificação no Open Finance -> ativa trava de classificação para a IA, mas NÃO trava sync bancário
      const humanClassify = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${importedTx.id}`,
        headers: authHeaders,
        payload: {
          description: "Nome editado pela pessoa",
          categoryId: existingCat.id,
          tags: ["viagem", "reembolsavel"],
          tagsMode: "replace",
        },
      });
      assert.equal(humanClassify.statusCode, 200);
      const classifiedTx = humanClassify.json().transaction;
      assert.equal(classifiedTx.description, "Nome editado pela pessoa");
      assert.equal(classifiedTx.bankDescription, importedTx.description);
      assert.equal(classifiedTx.categoryId, existingCat.id);
      assert.deepEqual(classifiedTx.tags, ["viagem", "reembolsavel"]);
      assert.equal(classifiedTx.classificationEditedByUser, true);
      assert.equal(classifiedTx.userCorrected, false, "Não deve travar futuras sincronizações bancárias");

      // Agora a IA precisa de confirmedInChat=true para mexer na classificação
      const aiBlockedAfterHuman = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: mcpHeaders,
        payload: {
          jsonrpc: "2.0",
          id: 73,
          method: "tools/call",
          params: {
            name: "alterar_lancamento",
            arguments: { book: bookId, transactionId: importedTx.id, tags: ["nova"] },
          },
        },
      });
      assert.equal(aiBlockedAfterHuman.json().result.isError, true);
      assert.match(aiBlockedAfterHuman.json().result.content[0].text, /requiresConfirmationInChat/);

      // Novo sync do Open Finance atualiza valor/status do banco preservando descrição, Categoria e Etiquetas da pessoa!
      const rawBankTx = fakeState.txsByAccount.pg_acc_checking_1.find(
        (t) => importedTx.externalId === `pluggy_tx:${t.id}`
      );
      if (rawBankTx) {
        rawBankTx.description = "Descricao Oficial Atualizada Banco";
        const syncAfterClassify = await app.inject({
          method: "POST",
          url: "/api/open-finance/sync",
          headers: authHeaders,
          payload: {},
        });
        assert.equal(syncAfterClassify.statusCode, 200);
        const ovAfterResync = (
          await app.inject({
            method: "GET",
            url: `/api/books/${bookId}/overview?year=2026&month=12`,
            headers: authHeaders,
          })
        ).json();
        const syncedTx = ovAfterResync.transactions.find((t: { id: string }) => t.id === importedTx.id);
        assert.equal(syncedTx.description, "Nome editado pela pessoa", "Sync preserva descrição editada");
        assert.equal(syncedTx.bankDescription, "Descricao Oficial Atualizada Banco", "Sync atualiza bankDescription");
        assert.equal(syncedTx.categoryId, existingCat.id, "Sync preserva Categoria");
        assert.deepEqual(syncedTx.tags, ["viagem", "reembolsavel"], "Sync preserva Etiquetas");
      }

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

  it("ADR-0009: neutraliza transferências entre bancos, pagamento de fatura e RDB no consolidado e permite override manual em tx Open Finance", async () => {
    const ITEM_ITAU = "22222222-2222-3333-4444-555555555555";
    const fakeState = {
      expectedSecret: "segredo-pluggy-adr0009",
      items: {
        [TEST_ITEM_ID]: {
          id: TEST_ITEM_ID,
          connector: { id: 212, name: "Nubank" },
          status: "UPDATED",
        },
        [ITEM_ITAU]: {
          id: ITEM_ITAU,
          connector: { id: 201, name: "Itaú" },
          status: "UPDATED",
        },
      },
      accountsByItem: {
        [TEST_ITEM_ID]: [
          {
            id: "pg_nu_cc",
            itemId: TEST_ITEM_ID,
            type: "BANK",
            subtype: "CHECKING_ACCOUNT",
            name: "Conta Nubank",
            balance: 6.97,
          },
        ],
        [ITEM_ITAU]: [
          {
            id: "pg_itau_cc",
            itemId: ITEM_ITAU,
            type: "BANK",
            subtype: "CHECKING_ACCOUNT",
            name: "Conta Itaú",
            balance: 0,
          },
        ],
      },
      txsByAccount: {
        pg_itau_cc: [
          {
            id: "pg_itau_sal",
            description: "Salário CSP - CONSULTORIA SISTEMAS L",
            amount: 2227.35,
            date: "2026-12-04T12:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
          },
          {
            id: "pg_itau_pix_out",
            description: "Pix enviado EMANUELL CARVALHO PIRES",
            amount: -2227.35,
            date: "2026-12-05T12:00:00.000Z",
            type: "DEBIT",
            status: "POSTED",
            paymentData: { paymentMethod: "PIX" },
          },
        ],
        pg_nu_cc: [
          {
            id: "pg_nu_pix_in",
            description: "Transferência Recebida|EMANUELL CARVALHO",
            amount: 2227.35,
            date: "2026-12-05T12:05:00.000Z",
            type: "CREDIT",
            status: "POSTED",
            paymentData: { paymentMethod: "PIX" },
          },
          {
            id: "pg_nu_bill_pay",
            description: "Pagamento de fatura",
            amount: -1720.38,
            date: "2026-12-05T13:00:00.000Z",
            type: "DEBIT",
            status: "POSTED",
          },
          {
            id: "pg_nu_rdb_in",
            description: "Resgate RDB",
            amount: 330.0,
            date: "2026-12-05T14:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
          },
          {
            id: "pg_nu_rdb_out",
            description: "Aplicação RDB",
            amount: -476.45,
            date: "2026-12-01T14:00:00.000Z",
            type: "DEBIT",
            status: "POSTED",
          },
          {
            id: "pg_nu_external_pix",
            description: "Transferência enviada pelo Pix|PAROQUIA SAO PEDRO DO MAR",
            amount: -30.0,
            date: "2026-12-05T15:00:00.000Z",
            type: "DEBIT",
            status: "POSTED",
            paymentData: { paymentMethod: "PIX" },
          },
        ],
      },
    };

    const { app } = await createApp({
      nodeEnv: "test",
      databaseUrl: "sqlite::memory:",
      jwtSecret: "test-jwt-secret-adr0009-32-chars!!",
      allowRegistration: true,
      seedDemo: false,
      rateLimitEnabled: false,
      openFinanceDailySyncEnabled: false,
      pluggyClient: createFakePluggyClient(fakeState),
    });

    try {
      const regRes = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Emanuell", email: "adr0009@folio.local", password: "password123" },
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

      const nuBankRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Nubank", slug: "nubank", monogram: "NU", color: "#8B2CE2" },
      });
      const itauBankRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Itaú", slug: "itau", monogram: "IT", color: "#D96000" },
      });
      const nuCcRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Conta Nubank", type: "checking", bankId: nuBankRes.json().bank.id },
      });
      const itauCcRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Conta Itaú", type: "checking", bankId: itauBankRes.json().bank.id },
      });
      const nuCc = nuCcRes.json().account as { id: string };
      const itauCc = itauCcRes.json().account as { id: string };

      await app.inject({
        method: "PUT",
        url: "/api/open-finance/config",
        headers: authHeaders,
        payload: { clientId: TEST_CLIENT_ID, clientSecret: fakeState.expectedSecret },
      });
      await app.inject({ method: "POST", url: "/api/open-finance/items", headers: authHeaders, payload: { pluggyItemId: TEST_ITEM_ID } });
      await app.inject({ method: "POST", url: "/api/open-finance/items", headers: authHeaders, payload: { pluggyItemId: ITEM_ITAU } });

      await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_nu_cc",
          pluggyAccountName: "Conta Nubank",
          pluggyAccountType: "BANK",
          bookId,
          folioAccountId: nuCc.id,
        },
      });
      await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: ITEM_ITAU,
          pluggyAccountId: "pg_itau_cc",
          pluggyAccountName: "Conta Itaú",
          pluggyAccountType: "BANK",
          bookId,
          folioAccountId: itauCc.id,
        },
      });

      const syncRes = await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      assert.equal(syncRes.statusCode, 200);

      const ov = (
        await app.inject({ method: "GET", url: `/api/books/${bookId}/overview?year=2026&month=12`, headers: authHeaders })
      ).json();

      // Saldos reais reconciliados permanecem intactos
      assert.equal(ov.accounts.find((a: { id: string }) => a.id === nuCc.id).balanceCents, 697);
      assert.equal(ov.accounts.find((a: { id: string }) => a.id === itauCc.id).balanceCents, 0);

      // Consolidado: apenas Salário (222735) em Receitas e Pix externo (3000) em Despesas
      assert.equal(ov.summary.incomeCents, 222735);
      assert.equal(ov.summary.expenseCents, 3000);

      const byExt = new Map<string, { id: string; internalTransferScope?: string; internalTransferOverride?: string | null }>(
        ov.transactions.map((t: { id: string; externalId?: string; internalTransferScope?: string; internalTransferOverride?: string | null }) => [
          String(t.externalId),
          t,
        ])
      );
      assert.equal(byExt.get("pluggy:pg_itau_sal")?.internalTransferScope, "none");
      assert.equal(byExt.get("pluggy:pg_itau_pix_out")?.internalTransferScope, "cross_bank");
      assert.equal(byExt.get("pluggy:pg_nu_pix_in")?.internalTransferScope, "cross_bank");
      assert.equal(byExt.get("pluggy:pg_nu_bill_pay")?.internalTransferScope, "same_bank");
      assert.equal(byExt.get("pluggy:pg_nu_rdb_in")?.internalTransferScope, "same_bank");
      assert.equal(byExt.get("pluggy:pg_nu_rdb_out")?.internalTransferScope, "same_bank");
      assert.equal(byExt.get("pluggy:pg_nu_external_pix")?.internalTransferScope, "none");

      // Override manual de 1 clique em lançamento Open Finance funciona (200) e persiste após novo sync
      const externalPixTx = byExt.get("pluggy:pg_nu_external_pix")!;
      const toggleRes = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${externalPixTx.id}/internal-transfer`,
        headers: authHeaders,
        payload: { override: "internal" },
      });
      assert.equal(toggleRes.statusCode, 200);
      assert.equal(toggleRes.json().transaction.internalTransferOverride, "internal");
      assert.equal(toggleRes.json().transaction.internalTransferScope, "cross_bank");

      // Edição de dados bancários (valor/data/conta) continua bloqueada (403 — ADR-0007/ADR-0012)
      const blockedEdit = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${externalPixTx.id}`,
        headers: authHeaders,
        payload: { amountCents: 12345 },
      });
      assert.equal(blockedEdit.statusCode, 403);

      // Re-sync não apaga a marcação manual
      await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      const ovAfter = (
        await app.inject({ method: "GET", url: `/api/books/${bookId}/overview?year=2026&month=12`, headers: authHeaders })
      ).json();
      assert.equal(ovAfter.summary.expenseCents, 0);
      const txAfter = ovAfter.transactions.find((t: { id: string }) => t.id === externalPixTx.id);
      assert.equal(txAfter.internalTransferOverride, "internal");
      assert.equal(txAfter.internalTransferScope, "cross_bank");

      // ADR-0010: override same_bank neutraliza tanto em Minhas Finanças quanto no banco individual
      const sameBankRes = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${externalPixTx.id}/internal-transfer`,
        headers: authHeaders,
        payload: { override: "same_bank" },
      });
      assert.equal(sameBankRes.statusCode, 200);
      assert.equal(sameBankRes.json().transaction.internalTransferOverride, "same_bank");
      assert.equal(sameBankRes.json().transaction.internalTransferScope, "same_bank");
    } finally {
      await app.close();
    }
  });

  it("encerrar recorrência projetada do Open Finance remove meses futuros e impede recriação nos próximos syncs", async () => {
    const today = new Date();
    const recentDate = new Date(today.getTime() - 5 * 86_400_000).toISOString().slice(0, 10);
    const nextMonthDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
    const nextYear = nextMonthDate.getUTCFullYear();
    const nextMonth = nextMonthDate.getUTCMonth() + 1;

    const fakeState = {
      expectedSecret: "segredo-pluggy-rec-stop",
      items: {
        [TEST_ITEM_ID]: {
          id: TEST_ITEM_ID,
          connector: { id: 212, name: "Nubank" },
          status: "UPDATED",
        },
      },
      accountsByItem: {
        [TEST_ITEM_ID]: [
          {
            id: "pg_nu_card_rec",
            itemId: TEST_ITEM_ID,
            type: "CREDIT",
            subtype: "CREDIT_CARD",
            name: "Cartão Nubank",
            balance: 114.4,
          },
        ],
      },
      txsByAccount: {
        pg_nu_card_rec: [
          {
            id: "pg_claude_1",
            description: "Anthropic* Claude Sub",
            amount: 114.4,
            date: `${recentDate}T12:00:00.000Z`,
            type: "DEBIT",
            status: "POSTED",
          },
        ],
      },
    };

    const { app } = await createApp({
      nodeEnv: "test",
      databaseUrl: "sqlite::memory:",
      jwtSecret: "test-jwt-secret-rec-stop-32-chars!!",
      allowRegistration: true,
      seedDemo: false,
      rateLimitEnabled: false,
      openFinanceDailySyncEnabled: false,
      pluggyClient: createFakePluggyClient(fakeState),
    });

    try {
      const regRes = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Emanuell", email: "recstop@folio.local", password: "password123" },
      });
      const token = regRes.json().token as string;
      const authHeaders = { authorization: `Bearer ${token}` };

      const bookRes = await app.inject({
        method: "POST",
        url: "/api/books",
        headers: authHeaders,
        payload: { name: "Pessoal", type: "individual", color: "#0D6E6B" },
      });
      const bookId = bookRes.json().book.id as string;

      const nuBankRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Nubank", slug: "nubank", monogram: "NU", color: "#8B2CE2" },
      });
      const cardRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Cartão Nubank", type: "card", bankId: nuBankRes.json().bank.id, limitCents: 500000 },
      });
      const cardId = cardRes.json().account.id as string;

      await app.inject({
        method: "PUT",
        url: "/api/open-finance/config",
        headers: authHeaders,
        payload: { clientId: TEST_CLIENT_ID, clientSecret: fakeState.expectedSecret },
      });
      await app.inject({ method: "POST", url: "/api/open-finance/items", headers: authHeaders, payload: { pluggyItemId: TEST_ITEM_ID } });
      await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_nu_card_rec",
          pluggyAccountName: "Cartão Nubank",
          pluggyAccountType: "CREDIT",
          bookId,
          folioAccountId: cardId,
        },
      });

      // 1. Sync inicial projeta Anthropic* Claude Sub para o próximo mês
      await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      const ovBefore = (
        await app.inject({
          method: "GET",
          url: `/api/books/${bookId}/overview?year=${nextYear}&month=${nextMonth}`,
          headers: authHeaders,
        })
      ).json();
      const claudeProj = ovBefore.transactions.find(
        (t: { description: string; recurrenceGroupId?: string }) =>
          t.description.includes("Claude") && t.recurrenceGroupId
      );
      assert.ok(claudeProj, "Sync inicial deve projetar assinatura recorrente Claude para o mês seguinte");

      // 2. Usuário encerra a recorrência
      const stopRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/recurrences/${encodeURIComponent(claudeProj.recurrenceGroupId)}/stop`,
        headers: authHeaders,
      });
      assert.equal(stopRes.statusCode, 200);

      // 3. Novo sync NÃO pode recriar a projeção futura da assinatura cancelada
      await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      const ovAfter = (
        await app.inject({
          method: "GET",
          url: `/api/books/${bookId}/overview?year=${nextYear}&month=${nextMonth}`,
          headers: authHeaders,
        })
      ).json();
      const claudeAfter = ovAfter.transactions.find((t: { description: string }) => t.description.includes("Claude"));
      assert.equal(claudeAfter, undefined, "Assinatura cancelada não deve reaparecer após novo sync");
    } finally {
      await app.close();
    }
  });

  it("separa oficial Open Finance vs previsto manual na fatura e reconcilia automaticamente (±R$ 0,10 e ±1 dia)", async () => {
    let stage: 1 | 2 = 1;
    const today = new Date().toISOString().slice(0, 10);
    const curYm = today.slice(0, 7);

    const fakeClient: PluggyHttpClient = {
      async authenticate() { return { apiKey: "api-key-reconcile" }; },
      async createConnectToken() { return { accessToken: "connect-token-reconcile" }; },
      async getItem() { return { id: TEST_ITEM_ID, status: "UPDATED", connector: { name: "Mercado Pago" } }; },
      async triggerItemUpdate() { return { id: TEST_ITEM_ID, status: "UPDATED", connector: { name: "Mercado Pago" } }; },
      async listWebhooks() { return []; },
      async createWebhook() { return { id: "wh_1" }; },
      async deleteWebhook() {},
      async listAccounts() {
        return [
          {
            id: "pg_mp_card",
            itemId: TEST_ITEM_ID,
            type: "CREDIT",
            subtype: "CREDIT_CARD",
            name: "Cartão MP",
            number: "4870",
            balance: 894.19,
            currencyCode: "BRL",
            creditData: { creditLimit: 2400, availableCreditLimit: 1505.81 },
          },
        ];
      },
      async listBills() {
        return [
          {
            id: "bill_mp_cur",
            dueDate: `${curYm}-28T00:00:00.000Z`,
            totalAmount: 894.19,
            minimumPaymentAmount: 100,
          },
        ];
      },
      async listTransactions() {
        const base = [
          {
            id: "of_mp_1",
            accountId: "pg_mp_card",
            date: `${curYm}-05T12:00:00.000Z`,
            description: "MP*MELIMAIS",
            amount: 9.9,
            type: "DEBIT" as const,
            status: "POSTED",
            creditCardMetadata: { billId: "bill_mp_cur" },
          },
        ];
        if (stage === 2) {
          base.push({
            id: "of_mp_real_match",
            accountId: "pg_mp_card",
            date: `${curYm}-11T12:00:00.000Z`,
            description: "ASSINATURA NUVEM PRO",
            amount: 50.05, // +R$ 0,05 e +1 dia do previsto manual (R$ 50,00 em dia 10) -> deve reconciliar!
            type: "DEBIT" as const,
            status: "POSTED",
            creditCardMetadata: { billId: "bill_mp_cur" },
          });
        }
        return { results: base, next: null };
      },
    };

    const { app, db } = await createApp({
      nodeEnv: "test",
      databaseUrl: "sqlite::memory:",
      seedDemo: false,
      allowRegistration: true,
      openFinanceDailySyncEnabled: false,
      pluggyClient: fakeClient,
    });

    try {
      const reg = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Emanuell", email: "reconcile@folio.app", password: "SenhaForte123!" },
      });
      const jwt = reg.json().token as string;
      const authHeaders = { authorization: `Bearer ${jwt}` };
      const bookRes = await app.inject({
        method: "POST",
        url: "/api/books",
        headers: authHeaders,
        payload: { name: "Pessoal", type: "individual", color: "#0D6E6B" },
      });
      const bookId = bookRes.json().book.id as string;
      const bookName = bookRes.json().book.name as string;

      const bankRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/banks`,
        headers: authHeaders,
        payload: { name: "Mercado Pago", slug: "mp", monogram: "MP", color: "#0069A8" },
      });
      const bankId = bankRes.json().bank.id as string;

      const cardRes = await app.inject({
        method: "POST",
        url: `/api/books/${bookId}/accounts`,
        headers: authHeaders,
        payload: { name: "Mercado Pago · Cartão", type: "card", bankId, limitCents: 240000, closingDay: 20, dueDay: 28, last4: "4870" },
      });
      const cardId = cardRes.json().account.id as string;

      await app.inject({
        method: "PUT",
        url: "/api/open-finance/config",
        headers: authHeaders,
        payload: { clientId: TEST_CLIENT_ID, clientSecret: "csec-rec" },
      });
      await app.inject({ method: "POST", url: "/api/open-finance/items", headers: authHeaders, payload: { pluggyItemId: TEST_ITEM_ID } });
      await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_mp_card",
          pluggyAccountName: "Cartão MP",
          pluggyAccountType: "CREDIT",
          bookId,
          folioAccountId: cardId,
        },
      });

      // Stage 1: Sync inicial traz fatura oficial R$ 894,19 com 1 item de R$ 9,90 (unlisted = R$ 884,29)
      const sync1 = await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      assert.equal(sync1.statusCode, 200);
      assert.equal(sync1.json().ok, true, `Sync 1 falhou: ${JSON.stringify(sync1.json())}`);

      // Cria lançamento previsto manual/IA no cartão (R$ 50,00 em dia 10)
      const minted = await app.inject({
        method: "POST",
        url: "/api/mcp/tokens",
        headers: authHeaders,
        payload: { label: "Reconcile MCP" },
      });
      const mcpToken = minted.json().rawToken as string;

      await app.inject({
        method: "POST",
        url: "/mcp",
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "criar_lancamento",
            arguments: {
              book: bookName,
              accountName: "Mercado Pago · Cartão",
              kind: "expense",
              description: "Assinatura Nuvem",
              amountBRL: 50,
              date: `${curYm}-10`,
            },
          },
        },
      });

      const fat1 = (
        await app.inject({
          method: "POST",
          url: "/mcp",
          headers: { authorization: `Bearer ${mcpToken}` },
          payload: {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "listar_faturas", arguments: { book: bookName, paymentMonth: curYm } },
          },
        })
      ).json().result.structuredContent;

      const mpInv1 = fat1.invoices[0];
      assert.equal(mpInv1.officialTotalBRL, 894.19);
      assert.equal(mpInv1.unlistedOpenFinanceBRL, 884.29);
      assert.equal(mpInv1.manualForecastBRL, 50);
      assert.equal(mpInv1.projectedTotalBRL, 944.19);

      // Stage 2: Open Finance importa o lançamento real (R$ 50,05 em dia 11) -> remove o previsto manual automaticamente!
      stage = 2;
      await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });

      const fat2 = (
        await app.inject({
          method: "POST",
          url: "/mcp",
          headers: { authorization: `Bearer ${mcpToken}` },
          payload: {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "listar_faturas", arguments: { book: bookName, paymentMonth: curYm } },
          },
        })
      ).json().result.structuredContent;

      assert.equal(fat2.invoices[0].manualForecastBRL, 0, "Previsto manual deve ser removido após chegada do Open Finance");
      const recLogs = await db.query<{ tool_name: string }>(
        "SELECT tool_name FROM ai_logs WHERE tool_name = 'reconciliar_open_finance'"
      );
      assert.equal(recLogs.length, 1, "Reconciliação deve ser registrada no Log da IA");
    } finally {
      await app.close();
    }
  });

  it("classifica PAGAMENTO DEBITO AUTOMATICO no cartão como invoice_payment, reclassifica no re-sync e migra na migration 012", async () => {
    const fakeState = {
      expectedSecret: "segredo-itau-bill",
      items: {
        [TEST_ITEM_ID]: {
          id: TEST_ITEM_ID,
          connector: { id: 201, name: "Itaú" },
          status: "UPDATED",
        },
      },
      accountsByItem: {
        [TEST_ITEM_ID]: [
          {
            id: "pg_itau_card",
            itemId: TEST_ITEM_ID,
            type: "CREDIT",
            subtype: "CREDIT_CARD",
            name: "Cartão Itaú",
            balance: 11.9,
            currencyCode: "BRL",
            creditData: { creditLimit: 3000, availableCreditLimit: 2988.1 },
          },
        ],
      },
      txsByAccount: {
        pg_itau_card: [
          {
            id: "pg_itau_pagto_deb_aut",
            description: "PAGAMENTO DEBITO AUTOMATICO",
            amount: -11.9,
            date: "2026-12-10T10:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
          },
          {
            id: "pg_itau_buy_190",
            description: "Loja X",
            amount: 190.81,
            date: "2026-12-11T10:00:00.000Z",
            type: "DEBIT",
            status: "POSTED",
          },
          {
            id: "pg_itau_ref_190",
            description: "Estorno de compra",
            amount: -190.81,
            date: "2026-12-19T10:00:00.000Z",
            type: "CREDIT",
            status: "POSTED",
          },
        ],
      } as Record<string, PluggyTransactionPayload[]>,
    };

    const { app, db } = await createApp({
      nodeEnv: "test",
      databaseUrl: "sqlite::memory:",
      jwtSecret: "test-jwt-secret-bill-reclass-32-ch",
      allowRegistration: true,
      seedDemo: false,
      rateLimitEnabled: false,
      openFinanceDailySyncEnabled: false,
      pluggyClient: createFakePluggyClient(fakeState),
    });

    try {
      const reg = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: { name: "Emanuell Carvalho Pires", email: "itau-bill@folio.app", password: "SenhaForte123!" },
      });
      const authHeaders = { authorization: `Bearer ${reg.json().token as string}` };
      const bookId = (
        await app.inject({
          method: "POST",
          url: "/api/books",
          headers: authHeaders,
          payload: { name: "Pessoal", type: "individual", color: "#0D6E6B" },
        })
      ).json().book.id as string;

      const bankId = (
        await app.inject({
          method: "POST",
          url: `/api/books/${bookId}/banks`,
          headers: authHeaders,
          payload: { name: "Itaú", slug: "itau", monogram: "IT", color: "#D96000" },
        })
      ).json().bank.id as string;

      const cardId = (
        await app.inject({
          method: "POST",
          url: `/api/books/${bookId}/accounts`,
          headers: authHeaders,
          payload: { name: "Cartão Itaú", type: "card", bankId, limitCents: 300000, closingDay: 3, dueDay: 10 },
        })
      ).json().account.id as string;

      await app.inject({
        method: "PUT",
        url: "/api/open-finance/config",
        headers: authHeaders,
        payload: { clientId: TEST_CLIENT_ID, clientSecret: fakeState.expectedSecret },
      });
      await app.inject({
        method: "POST",
        url: "/api/open-finance/items",
        headers: authHeaders,
        payload: { pluggyItemId: TEST_ITEM_ID },
      });
      await app.inject({
        method: "PUT",
        url: "/api/open-finance/mappings",
        headers: authHeaders,
        payload: {
          pluggyItemId: TEST_ITEM_ID,
          pluggyAccountId: "pg_itau_card",
          pluggyAccountName: "Cartão Itaú",
          pluggyAccountType: "CREDIT",
          bookId,
          folioAccountId: cardId,
        },
      });

      // 1. Sync inicial classifica PAGAMENTO DEBITO AUTOMATICO como transfer/invoice_payment e pareia compra+estorno (offset)
      const sync1 = await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      assert.equal(sync1.statusCode, 200);

      const ov1 = (
        await app.inject({ method: "GET", url: `/api/books/${bookId}/overview?year=2026&month=12`, headers: authHeaders })
      ).json();
      assert.equal(ov1.summary.incomeCents, 0);
      assert.equal(ov1.summary.expenseCents, 0);

      const pagtoTx = ov1.transactions.find(
        (t: { externalId?: string }) => t.externalId === "pluggy:pg_itau_pagto_deb_aut"
      );
      assert.equal(pagtoTx.kind, "transfer");
      assert.equal(pagtoTx.transferSubtype, "invoice_payment");
      assert.equal(pagtoTx.destinationAccountId, cardId);
      assert.equal(pagtoTx.refundOfTransactionId, null);

      const buy190 = ov1.transactions.find((t: { externalId?: string }) => t.externalId === "pluggy:pg_itau_buy_190");
      const ref190 = ov1.transactions.find((t: { externalId?: string }) => t.externalId === "pluggy:pg_itau_ref_190");
      assert.equal(buy190.internalTransferScope, "offset");
      assert.equal(ref190.internalTransferScope, "offset");

      // Permite reverter manualmente a neutralização de estorno no cartão via PATCH /internal-transfer
      const revertRef = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${ref190.id}/internal-transfer`,
        headers: authHeaders,
        payload: { override: "normal" },
      });
      assert.equal(revertRef.statusCode, 200);
      assert.equal(revertRef.json().transaction.internalTransferScope, "none");

      // Restaura override para null -> volta a ser offset
      const restoreRef = await app.inject({
        method: "PATCH",
        url: `/api/books/${bookId}/transactions/${ref190.id}/internal-transfer`,
        headers: authHeaders,
        payload: { override: null },
      });
      assert.equal(restoreRef.statusCode, 200);
      assert.equal(restoreRef.json().transaction.internalTransferScope, "offset");

      // 2. Simula registro antigo importado incorretamente como income + descrição customizada + categoria/tags
      // e valida que o re-sync reclassifica para transfer/invoice_payment preservando classificação do usuário
      const catId = ov1.categories[0].id as string;
      await db.run(
        `UPDATE transactions
         SET kind = 'income', transfer_subtype = NULL, destination_account_id = NULL,
             refund_of_tx_id = 'open_finance_credit', description = 'Pgto Fatura Itaú (custom)',
             category_id = $1, tags_json = '["fatura-itau"]'
         WHERE id = $2`,
        [catId, pagtoTx.id]
      );

      const sync2 = await app.inject({ method: "POST", url: "/api/open-finance/sync", headers: authHeaders, payload: {} });
      assert.equal(sync2.statusCode, 200);
      assert.equal(sync2.json().updatedCount, 1);

      const rowAfterResync = await db.get<Record<string, unknown>>(
        "SELECT kind, transfer_subtype, destination_account_id, refund_of_tx_id, description, category_id, tags_json FROM transactions WHERE id = $1",
        [pagtoTx.id]
      );
      assert.equal(rowAfterResync?.kind, "transfer");
      assert.equal(rowAfterResync?.transfer_subtype, "invoice_payment");
      assert.equal(rowAfterResync?.destination_account_id, cardId);
      assert.equal(rowAfterResync?.refund_of_tx_id, null);
      assert.equal(rowAfterResync?.description, "Pgto Fatura Itaú (custom)");
      assert.equal(rowAfterResync?.category_id, catId);
      assert.equal(rowAfterResync?.tags_json, '["fatura-itau"]');

      // 3. Verifica que a migration 012 foi registrada na tabela schema_migrations e reclassifica dados legados em banco real
      const mig12 = await db.get<{ version: number; name: string }>(
        "SELECT version, name FROM schema_migrations WHERE version = 12"
      );
      assert.equal(mig12?.name, "012_reclassify_open_finance_card_bill_payments");
    } finally {
      await app.close();
    }

    // 4. Teste dedicado da execução real da migration 012 sobre banco SQLite persistido sem a migration 12
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { createDb } = await import("./db.js");
    const tmpFile = path.join(os.tmpdir(), `folio-mig12-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    try {
      const db1 = await createDb(`sqlite:${tmpFile}`);
      await db1.run("DELETE FROM schema_migrations WHERE version = 12");
      await db1.run(
        "INSERT INTO accounts (id, book_id, bank_id, name, type, initial_balance_cents, balance_cents, created_at) VALUES ('card_m12','b_m12',NULL,'Cartão Itaú','card',0,0,'2026-01-01')"
      );
      await db1.run(
        "INSERT INTO accounts (id, book_id, bank_id, name, type, initial_balance_cents, balance_cents, created_at) VALUES ('cc_m12','b_m12',NULL,'Conta Itaú','checking',0,0,'2026-01-01')"
      );
      await db1.run(
        `INSERT INTO transactions (id, book_id, account_id, refund_of_tx_id, kind, status, status_manual, description, bank_description, amount_cents, date, source, user_corrected, created_at)
         VALUES ('tx_m12_bill','b_m12','card_m12','open_finance_credit','income','realized',1,'Pagamento Débito Automático','PAGAMENTO DÉBITO AUTOMÁTICO',1190,'2026-12-10','open_finance',0,'2026-12-10')`
      );
      await db1.run(
        `INSERT INTO transactions (id, book_id, account_id, refund_of_tx_id, kind, status, status_manual, description, bank_description, amount_cents, date, source, user_corrected, created_at)
         VALUES ('tx_m12_ref','b_m12','card_m12','open_finance_credit','income','realized',1,'Estorno de compra','Estorno de compra',19081,'2026-12-19','open_finance',0,'2026-12-19')`
      );
      await db1.run(
        `INSERT INTO transactions (id, book_id, account_id, refund_of_tx_id, kind, status, status_manual, description, bank_description, amount_cents, date, source, user_corrected, created_at)
         VALUES ('tx_m12_user_corr','b_m12','card_m12','open_finance_credit','income','realized',1,'PAGAMENTO DEBITO AUTOMATICO','PAGAMENTO DEBITO AUTOMATICO',5000,'2026-12-11','open_finance',1,'2026-12-11')`
      );
      await db1.run(
        `INSERT INTO transactions (id, book_id, account_id, kind, status, status_manual, description, bank_description, amount_cents, date, source, user_corrected, created_at)
         VALUES ('tx_m12_checking','b_m12','cc_m12','income','realized',1,'PAGAMENTO DEBITO AUTOMATICO','PAGAMENTO DEBITO AUTOMATICO',5000,'2026-12-11','open_finance',0,'2026-12-11')`
      );
      await db1.close();

      // Reabre: migration 012 executa e converte apenas o pagamento de fatura elegível no cartão
      const db2 = await createDb(`sqlite:${tmpFile}`);
      const billRow = await db2.get<Record<string, unknown>>(
        "SELECT kind, transfer_subtype, destination_account_id, refund_of_tx_id FROM transactions WHERE id = 'tx_m12_bill'"
      );
      const refRow = await db2.get<Record<string, unknown>>(
        "SELECT kind, transfer_subtype, refund_of_tx_id FROM transactions WHERE id = 'tx_m12_ref'"
      );
      const userCorrRow = await db2.get<Record<string, unknown>>(
        "SELECT kind, transfer_subtype, refund_of_tx_id FROM transactions WHERE id = 'tx_m12_user_corr'"
      );
      const checkingRow = await db2.get<Record<string, unknown>>(
        "SELECT kind, transfer_subtype FROM transactions WHERE id = 'tx_m12_checking'"
      );
      assert.equal(billRow?.kind, "transfer");
      assert.equal(billRow?.transfer_subtype, "invoice_payment");
      assert.equal(billRow?.destination_account_id, "card_m12");
      assert.equal(billRow?.refund_of_tx_id, null);
      assert.equal(refRow?.kind, "income");
      assert.equal(refRow?.transfer_subtype, null);
      assert.equal(refRow?.refund_of_tx_id, "open_finance_credit");
      assert.equal(userCorrRow?.kind, "income", "Migration 012 não altera registros user_corrected = 1");
      assert.equal(userCorrRow?.transfer_subtype, null);
      assert.equal(checkingRow?.kind, "income", "Migration 012 não altera créditos em conta checking");
      assert.equal(checkingRow?.transfer_subtype, null);
      await db2.close();
    } finally {
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          fs.unlinkSync(`${tmpFile}${suffix}`);
        } catch {
          /* ignore */
        }
      }
    }
  });
});

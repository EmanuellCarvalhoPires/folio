import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDb } from "./db.js";
import { createAiEventBus, hashPassword, newId, type AiEvent } from "./auth.js";
import { createLedger } from "./ledger.js";
import { createPluggyService, type ClockPort, type PluggyHttpClient } from "./pluggy.js";
import { loadConfig } from "./config.js";

function createFakeClock(initialIso: string): ClockPort & { advanceMs(ms: number): void; sleepCalls: number[] } {
  let currentMs = Date.parse(initialIso);
  const sleepCalls: number[] = [];
  return {
    sleepCalls,
    now() {
      return new Date(currentMs);
    },
    async sleep(ms: number) {
      sleepCalls.push(ms);
      currentMs += ms;
    },
    advanceMs(ms: number) {
      currentMs += ms;
    },
  };
}

async function seedUser(db: Awaited<ReturnType<typeof createDb>>, email: string): Promise<string> {
  const userId = newId("usr");
  await db.run(
    "INSERT INTO users (id, name, email, password_hash, theme, created_at) VALUES ($1,$2,$3,$4,'light',$5)",
    [userId, "Teste Seam", email, hashPassword("Senha123!"), "2026-12-01T00:00:00.000Z"]
  );
  return userId;
}

describe("Seam Open Finance ↔ Ledger (applyOpenFinanceSync + inspectOpenFinanceTargets + ClockPort)", () => {
  it("aplica Fatura, Estorno, Reserva (sem Caixinha), reconciliação com Desfazer real e semântica undefined vs []", async () => {
    const clock = createFakeClock("2026-12-15T12:00:00.000Z");
    const db = await createDb("sqlite::memory:");
    const eventBus = createAiEventBus();
    const events: AiEvent[] = [];
    eventBus.on((ev) => events.push(ev));
    const ledger = createLedger(db, eventBus, { clock });

    try {
      const userId = await seedUser(db, "seam@folio.app");
      const book = await ledger.createBook(userId, { name: "Pessoal", type: "individual", color: "#0D6E6B" });
      const bank = await ledger.createBank(userId, book.id, {
        name: "Nubank",
        slug: "nubank",
        monogram: "Nu",
        color: "#6A11B3",
      });
      const checking = await ledger.createAccount(userId, book.id, {
        name: "Nubank · Conta corrente",
        type: "checking",
        bankId: bank.id,
        balanceCents: 100_000,
      });
      const card = await ledger.createAccount(userId, book.id, {
        name: "Nubank · Cartão",
        type: "card",
        bankId: bank.id,
        balanceCents: 0,
        limitCents: 500_000,
        closingDay: 10,
        dueDay: 17,
      });

      // Cria uma Reserva manual (nunca pode ser podada pelo Open Finance)
      const manualReserve = await ledger.createReserve(userId, book.id, {
        name: "Reserva Viagem",
        checkingAccountId: checking.id,
        goalCents: 200_000,
        cdiAnnualPct: 12.15,
        mode: "comum",
      });

      // Cria um Lançamento previsto manual que será reconciliado pelo Open Finance
      const manualForecast = await ledger.createTransaction(
        userId,
        book.id,
        {
          accountId: card.id,
          kind: "expense",
          description: "Spotify Familia",
          amountCents: 3490,
          date: "2026-12-05",
        },
        { kind: "human" }
      );

      // inspectOpenFinanceTargets retorna apenas contas do usuário
      const targets = await ledger.inspectOpenFinanceTargets(userId, [
        { bookId: book.id, accountId: checking.id },
        { bookId: book.id, accountId: card.id },
      ]);
      assert.equal(targets.length, 2);
      assert.equal(targets.find((t) => t.accountId === card.id)?.accountType, "card");

      // Sync 1: Fatura oficial + gasto real que reconcilia o previsto + Estorno + Reserva CDB líquido + Tesouro
      const res1 = await ledger.applyOpenFinanceSync({
        userId,
        syncedAt: "2026-12-15T12:00:00.000Z",
        accounts: [
          {
            bookId: book.id,
            accountId: checking.id,
            externalAccountId: "ext_cc",
            externalAccountName: "Conta Nu",
            reportedBalanceCents: 250_000,
            transactions: [],
            projectRecurrences: false,
          },
          {
            bookId: book.id,
            accountId: card.id,
            externalAccountId: "ext_card",
            externalAccountName: "Cartão Nu",
            reportedBalanceCents: 15_000,
            cardMeta: { limitCents: 900_000, closingDay: 10, dueDay: 17, last4: "9876" },
            bills: [
              { externalBillId: "bill_dec", dueDate: "2026-12-17", totalCents: 15_000, minimumPaymentCents: 2_000 },
            ],
            transactions: [
              {
                externalId: "pluggy:tx_spotify_real",
                date: "2026-12-06",
                description: "SPOTIFY FAMILIA BR",
                amountCents: 3495, // +R$ 0,05 e +1 dia -> reconcilia o previsto manual
                direction: "debit",
                status: "posted",
                isPix: false,
                cardMeta: { billId: "bill_dec" },
              },
              {
                externalId: "pluggy:tx_estorno_card",
                date: "2026-12-07",
                description: "Estorno Loja Z",
                amountCents: 1000,
                direction: "credit",
                status: "posted",
                isPix: false,
                isCardBillPayment: false,
                cardMeta: { billId: "bill_dec" },
              },
            ],
            projectRecurrences: false,
          },
        ],
        itemPositions: [
          {
            externalItemId: "item_nu_1",
            mappedAccounts: [{ bookId: book.id, accountId: checking.id }],
            positions: [
              {
                externalPositionId: "pos_cdb_1",
                name: "CDB - NU FINANCEIRA",
                type: "FIXED_INCOME",
                subtype: "CDB",
                issuer: "NU FINANCEIRA",
                status: "ACTIVE",
                grossCents: 105_000,
                appliedCents: 100_000,
                rate: 100,
                rateType: "CDI",
                issueDate: "2026-01-10",
                gracePeriodDate: "2026-01-10",
              },
              {
                externalPositionId: "pos_tesouro_1",
                name: "Tesouro Selic 2029",
                type: "FIXED_INCOME",
                subtype: "TREASURY",
                status: "ACTIVE",
                grossCents: 500_000,
                appliedCents: 480_000,
                rate: 100,
                rateType: "SELIC",
              },
            ],
          },
        ],
      });

      assert.equal(res1.errors.length, 0);
      assert.equal(res1.syncedAccounts, 2);
      assert.equal(res1.reconciledForecastCount, 1);
      assert.equal(events.filter((e) => e.type === "open_finance_synced").length, 1);

      const ov1 = await ledger.getOverview(userId, book.id, 2026, 12);
      assert.equal(ov1.accounts.find((a) => a.id === checking.id)?.balanceCents, 250_000);
      assert.equal(ov1.accounts.find((a) => a.id === card.id)?.limitCents, 900_000);
      assert.equal(ov1.accounts.find((a) => a.id === card.id)?.last4, "9876");

      // Verifica vocabulário GLOSSARY.md: "Reserva 100% CDI" (nunca "Caixinha")
      const ofReserve = ov1.reserves.find((r) => r.id !== manualReserve.id);
      assert.ok(ofReserve, "Deve consolidar CDB líquido em Reserva Open Finance");
      assert.equal(ofReserve.name, "Reserva 100% CDI");
      assert.equal(ofReserve.balanceCents, 105_000);
      assert.equal(ov1.investments.length, 1);
      assert.equal(ov1.investments[0].name, "Tesouro Selic 2029");

      // Previsto manual foi removido, mas Desfazer no Log da IA consegue restaurá-lo de verdade!
      assert.equal(
        ov1.transactions.some((t) => t.id === manualForecast.transaction.id),
        false
      );
      const logs = await ledger.listAiLogs(userId);
      const recLog = logs.find((l) => l.toolName === "reconciliar_open_finance");
      assert.ok(recLog && recLog.canUndoDirect, "Log de reconciliação deve permitir Desfazer direto");
      await ledger.undoAiLog(userId, recLog.id);

      const ovRestored = await ledger.getOverview(userId, book.id, 2026, 12);
      assert.equal(
        ovRestored.transactions.some((t) => t.id === manualForecast.transaction.id),
        true,
        "undoAiLog deve restaurar o Lançamento previsto manual reconciliado"
      );

      // Sync 2: omitindo itemPositions (undefined) NÃO poda Reserva nem Investimento Open Finance
      await ledger.applyOpenFinanceSync({
        userId,
        syncedAt: "2026-12-15T13:00:00.000Z",
        accounts: [],
      });
      const ov2 = await ledger.getOverview(userId, book.id, 2026, 12);
      assert.equal(ov2.reserves.length, 2, "Omitir itemPositions preserva Reservas existentes");
      assert.equal(ov2.investments.length, 1, "Omitir itemPositions preserva Investimentos existentes");

      // Sync 3: passando itemPositions com positions: [] poda somente os registros source = 'open_finance'
      await ledger.applyOpenFinanceSync({
        userId,
        syncedAt: "2026-12-15T14:00:00.000Z",
        accounts: [],
        itemPositions: [
          {
            externalItemId: "item_nu_1",
            mappedAccounts: [{ bookId: book.id, accountId: checking.id }],
            positions: [],
          },
        ],
      });
      const ov3 = await ledger.getOverview(userId, book.id, 2026, 12);
      assert.equal(ov3.reserves.length, 1);
      assert.equal(ov3.reserves[0].id, manualReserve.id, "Reserva manual deve permanecer intacta");
      assert.equal(ov3.investments.length, 0, "Investimento Open Finance resgatado deve ser podado");

      // Excluir Cartão limpa também open_finance_bills órfãs
      await ledger.deleteAccount(userId, book.id, card.id);
      const orphanBills = await db.query("SELECT id FROM open_finance_bills WHERE card_id = $1", [card.id]);
      assert.equal(orphanBills.length, 0, "deleteAccount deve limpar open_finance_bills do Cartão");
    } finally {
      await db.close();
    }
  });

  it("revokedExternalIds protege user_corrected = 1 e isola outros usuários", async () => {
    const db = await createDb("sqlite::memory:");
    const eventBus = createAiEventBus();
    const ledger = createLedger(db, eventBus);

    try {
      const userA = await seedUser(db, "a@folio.app");
      const userB = await seedUser(db, "b@folio.app");
      const bookA = await ledger.createBook(userA, { name: "Livro A", type: "individual", color: "#0D6E6B" });
      const bookB = await ledger.createBook(userB, { name: "Livro B", type: "individual", color: "#0D6E6B" });
      const accA = await ledger.createAccount(userA, bookA.id, { name: "CC A", type: "checking", balanceCents: 0 });
      const accB = await ledger.createAccount(userB, bookB.id, { name: "CC B", type: "checking", balanceCents: 0 });

      await ledger.applyOpenFinanceSync({
        userId: userA,
        syncedAt: "2026-12-10T10:00:00.000Z",
        accounts: [
          {
            bookId: bookA.id,
            accountId: accA.id,
            externalAccountId: "ext_a",
            externalAccountName: "CC A",
            reportedBalanceCents: 50_000,
            transactions: [
              {
                externalId: "pluggy:tx_delete_me",
                date: "2026-12-09",
                description: "Compra temporaria",
                amountCents: 5_000,
                direction: "debit",
                status: "posted",
                isPix: false,
              },
              {
                externalId: "pluggy:tx_protected",
                date: "2026-12-09",
                description: "Compra corrigida",
                amountCents: 3_000,
                direction: "debit",
                status: "posted",
                isPix: false,
              },
            ],
            projectRecurrences: false,
          },
        ],
      });

      await ledger.applyOpenFinanceSync({
        userId: userB,
        syncedAt: "2026-12-10T10:00:00.000Z",
        accounts: [
          {
            bookId: bookB.id,
            accountId: accB.id,
            externalAccountId: "ext_b",
            externalAccountName: "CC B",
            reportedBalanceCents: 10_000,
            transactions: [
              {
                externalId: "pluggy:tx_other_user",
                date: "2026-12-09",
                description: "Do usuario B",
                amountCents: 2_000,
                direction: "debit",
                status: "posted",
                isPix: false,
              },
            ],
            projectRecurrences: false,
          },
        ],
      });

      // Marca pluggy:tx_protected como corrigido pelo usuário
      await db.run("UPDATE transactions SET user_corrected = 1 WHERE book_id = $1 AND external_id = $2", [
        bookA.id,
        "pluggy:tx_protected",
      ]);

      const revoke = await ledger.applyOpenFinanceSync({
        userId: userA,
        syncedAt: "2026-12-10T11:00:00.000Z",
        accounts: [],
        revokedExternalIds: ["pluggy:tx_delete_me", "pluggy:tx_protected", "pluggy:tx_other_user"],
      });

      assert.equal(revoke.deletedCount, 1, "Só deve remover o Lançamento não corrigido pertencente ao userA");
      const ovA = await ledger.getOverview(userA, bookA.id, 2026, 12);
      const ovB = await ledger.getOverview(userB, bookB.id, 2026, 12);
      assert.equal(ovA.transactions.some((t) => t.externalId === "pluggy:tx_delete_me"), false);
      assert.equal(ovA.transactions.some((t) => t.externalId === "pluggy:tx_protected"), true);
      assert.equal(ovB.transactions.some((t) => t.externalId === "pluggy:tx_other_user"), true);
    } finally {
      await db.close();
    }
  });

  it("ClockPort determinístico testa polling de triggerRefresh e janela de 23h do runDailySafetySync sem setTimeout real", async () => {
    const clock = createFakeClock("2026-12-15T10:00:00.000Z");
    const db = await createDb("sqlite::memory:");
    const eventBus = createAiEventBus();
    const ledger = createLedger(db, eventBus, { clock });
    const config = loadConfig({ NODE_ENV: "test", JWT_SECRET: "segredo-super-forte-clock-test-2026" });

    let getItemCalls = 0;
    const fakeClient: PluggyHttpClient = {
      async authenticate() {
        return { apiKey: "k_clock" };
      },
      async createConnectToken() {
        return { accessToken: "ct" };
      },
      async getItem(_k, itemId) {
        getItemCalls += 1;
        // 1ª chamada (addItem) = UPDATED; 2ª (1º poll após triggerRefresh) = UPDATING; 3ª = UPDATED
        const status = getItemCalls === 2 ? "UPDATING" : "UPDATED";
        return { id: itemId, status, connector: { name: "Nubank" } };
      },
      async triggerItemUpdate(_k, itemId) {
        return { id: itemId, status: "UPDATING" };
      },
      async listAccounts(_k, itemId) {
        return [
          {
            id: "pg_cc_clock",
            itemId,
            type: "BANK",
            subtype: "CHECKING_ACCOUNT",
            name: "Conta Nu",
            balance: 1000,
          },
        ];
      },
      async listTransactions() {
        return { results: [], next: null };
      },
      async listWebhooks() {
        return [];
      },
      async createWebhook() {
        return { id: "wh_1" };
      },
      async deleteWebhook() {},
    };

    const pluggy = createPluggyService({ db, ledger, config, client: fakeClient, clock });

    try {
      const userId = await seedUser(db, "clock@folio.app");
      const book = await ledger.createBook(userId, { name: "Pessoal", type: "individual", color: "#0D6E6B" });
      const acc = await ledger.createAccount(userId, book.id, { name: "Conta Nu", type: "checking", balanceCents: 0 });

      await pluggy.saveConfig(userId, { clientId: "cid-1", clientSecret: "csec-1", autoSyncEnabled: true });
      await pluggy.addItem(userId, "11111111-2222-3333-4444-555555555555");
      await pluggy.saveMapping(userId, {
        pluggyItemId: "11111111-2222-3333-4444-555555555555",
        pluggyAccountId: "pg_cc_clock",
        pluggyAccountName: "Conta Nu",
        pluggyAccountType: "BANK",
        bookId: book.id,
        folioAccountId: acc.id,
      });

      // triggerRefresh faz polling usando clock.sleep(2500) sem esperar tempo real
      const syncRes = await pluggy.sync(userId, { triggerRefresh: true });
      assert.equal(syncRes.ok, true);
      assert.deepEqual(clock.sleepCalls, [2500, 2500], "Deve aguardar saída de UPDATING usando ClockPort");

      // 10h depois -> dentro da janela de 23h, cron NÃO deve sincronizar
      clock.advanceMs(10 * 60 * 60 * 1000);
      const cronEarly = await pluggy.runDailySafetySync();
      assert.equal(cronEarly.usersSynced, 0);

      // +14h (24h total) -> passou de 23h, cron DEVE sincronizar
      clock.advanceMs(14 * 60 * 60 * 1000);
      const cronDue = await pluggy.runDailySafetySync();
      assert.equal(cronDue.usersSynced, 1);
    } finally {
      await db.close();
    }
  });

  it("propaga Etiquetas para meses anteriores e seguintes em Parcelamentos e Recorrências (manual, Open Finance e sync futuro) com Desfazer da IA", async () => {
    const clock = createFakeClock("2026-12-15T10:00:00.000Z");
    const db = await createDb("sqlite::memory:");
    const eventBus = createAiEventBus();
    const ledger = createLedger(db, eventBus, { clock });

    try {
      const userId = newId("usr");
      await db.run(
        "INSERT INTO users (id, name, email, password_hash, theme, created_at) VALUES ($1,$2,$3,$4,'dark',$5)",
        [userId, "Series Test", "series@folio.test", hashPassword("Test1234!"), "2026-12-01T00:00:00Z"]
      );
      const book = await ledger.createBook(userId, { name: "Pessoal", type: "individual", color: "#0D6E6B" });
      const bank = await ledger.createBank(userId, book.id, {
        name: "Nubank",
        slug: "nubank",
        monogram: "Nu",
        color: "#6A11B3",
      });
      const card = await ledger.createAccount(userId, book.id, {
        name: "Nubank Cartão",
        type: "card",
        bankId: bank.id,
        balanceCents: 0,
        limitCents: 500_000,
        closingDay: 10,
        dueDay: 17,
      });

      // 1. Parcelamento manual (3x)
      const manualInst = await ledger.createTransaction(userId, book.id, {
        accountId: card.id,
        kind: "expense",
        description: "Monitor 4K",
        amountCents: 90_000,
        date: "2026-11-05",
        installments: 3,
      });
      assert.equal(manualInst.createdCount, 3);
      const novManual = (await ledger.getOverview(userId, book.id, 2026, 11)).transactions.find((t) =>
        t.description.includes("Monitor 4K")
      )!;
      const dezManual = (await ledger.getOverview(userId, book.id, 2026, 12)).transactions.find((t) =>
        t.description.includes("Monitor 4K")
      )!;
      assert.ok(novManual && dezManual);

      // Adiciona etiqueta na parcela 2/3 (dezembro) -> propaga para 1/3 (nov) e 3/3 (jan)
      const manualUpd = await ledger.updateTransaction(
        userId,
        book.id,
        dezManual.id,
        { tags: ["escritorio"], tagsMode: "add" },
        { kind: "human" }
      );
      assert.equal(manualUpd.propagatedCount, 2);
      const novAfter = (await ledger.getOverview(userId, book.id, 2026, 11)).transactions.find((t) => t.id === novManual.id)!;
      const janManual = (await ledger.getOverview(userId, book.id, 2027, 1)).transactions.find((t) =>
        t.description.includes("Monitor 4K")
      )!;
      assert.deepEqual(novAfter.tags, ["escritorio"]);
      assert.deepEqual(janManual.tags, ["escritorio"]);

      // 2. Open Finance: Parcelamento (5/10, 6/10, 7/10) + outra compra diferente + Recorrência (Google One)
      await ledger.applyOpenFinanceSync({
        userId,
        syncedAt: "2026-12-15T10:00:00.000Z",
        accounts: [
          {
            bookId: book.id,
            accountId: card.id,
            externalAccountId: "pg_card_series",
            externalAccountName: "Nubank Cartão",
            reportedBalanceCents: 0,
            transactions: [
              {
                externalId: "pluggy_tx:ml_5",
                date: "2026-11-01",
                description: "Mercadolivre*Novalide 5/10",
                amountCents: 62_999,
                direction: "debit",
                status: "posted",
                isPix: false,
                cardMeta: { installmentNumber: 5, installmentTotal: 10 },
              },
              {
                externalId: "pluggy_tx:ml_6",
                date: "2026-12-01",
                description: "Mercadolivre*Novalide 6/10",
                amountCents: 62_999,
                direction: "debit",
                status: "pending",
                isPix: false,
                cardMeta: { installmentNumber: 6, installmentTotal: 10 },
              },
              {
                externalId: "pluggy_tx:ml_7",
                date: "2027-01-01",
                description: "Mercadolivre*Novalide 7/10",
                amountCents: 62_999,
                direction: "debit",
                status: "pending",
                isPix: false,
                cardMeta: { installmentNumber: 7, installmentTotal: 10 },
              },
              {
                externalId: "pluggy_tx:ml_other",
                date: "2026-12-01",
                description: "Mercadolivre*Roland 5/10",
                amountCents: 24_554,
                direction: "debit",
                status: "pending",
                isPix: false,
                cardMeta: { installmentNumber: 5, installmentTotal: 10 },
              },
              {
                externalId: "pluggy_tx:g1_nov",
                date: "2026-11-03",
                description: "Google Google*One 01m",
                amountCents: 9_699,
                direction: "debit",
                status: "posted",
                isPix: false,
              },
              {
                externalId: "pluggy_tx:g1_dez",
                date: "2026-12-03",
                description: "Google Google*One 01m",
                amountCents: 9_699,
                direction: "debit",
                status: "posted",
                isPix: false,
              },
            ],
            projectRecurrences: true,
          },
        ],
      });

      const ofNov = await ledger.getOverview(userId, book.id, 2026, 11);
      const ofDez = await ledger.getOverview(userId, book.id, 2026, 12);
      const ofJan = await ledger.getOverview(userId, book.id, 2027, 1);
      const ml5 = ofNov.transactions.find((t) => t.externalId === "pluggy_tx:ml_5")!;
      const ml6 = ofDez.transactions.find((t) => t.externalId === "pluggy_tx:ml_6")!;
      const ml7 = ofJan.transactions.find((t) => t.externalId === "pluggy_tx:ml_7")!;
      const mlOther = ofDez.transactions.find((t) => t.externalId === "pluggy_tx:ml_other")!;
      const g1Dez = ofDez.transactions.find((t) => t.externalId === "pluggy_tx:g1_dez")!;
      const g1Nov = ofNov.transactions.find((t) => t.externalId === "pluggy_tx:g1_nov")!;
      const g1JanProj = ofJan.transactions.find((t) => t.externalId?.startsWith("pluggy_rec:"))!;
      assert.ok(ml5 && ml6 && ml7 && mlOther && g1Dez && g1Nov && g1JanProj);

      // IA adiciona etiqueta em ml6 -> propaga para ml5 (mês anterior) e ml7 (mês seguinte), mas NÃO para mlOther
      const aiProp = await ledger.updateTransaction(
        userId,
        book.id,
        ml6.id,
        { tags: ["equipamento"], tagsMode: "add" },
        { kind: "ai", toolName: "alterar_lancamento" }
      );
      assert.equal(aiProp.propagatedCount, 2);
      assert.deepEqual(
        (await ledger.getOverview(userId, book.id, 2026, 11)).transactions.find((t) => t.id === ml5.id)!.tags,
        ["equipamento"]
      );
      assert.deepEqual(
        (await ledger.getOverview(userId, book.id, 2027, 1)).transactions.find((t) => t.id === ml7.id)!.tags,
        ["equipamento"]
      );
      assert.deepEqual(
        (await ledger.getOverview(userId, book.id, 2026, 12)).transactions.find((t) => t.id === mlOther.id)!.tags,
        []
      );

      // Desfazer no Log da IA reverte ml6 E também os irmãos ml5 e ml7
      await ledger.undoAiLog(userId, aiProp.logId!);
      assert.deepEqual(
        (await ledger.getOverview(userId, book.id, 2026, 11)).transactions.find((t) => t.id === ml5.id)!.tags,
        []
      );
      assert.deepEqual(
        (await ledger.getOverview(userId, book.id, 2027, 1)).transactions.find((t) => t.id === ml7.id)!.tags,
        []
      );

      // Pessoa adiciona etiqueta em ml6 e em g1Dez (Recorrência Open Finance) -> propaga para passados e projetados futuros
      const humanMl = await ledger.updateTransaction(
        userId,
        book.id,
        ml6.id,
        { tags: ["setup"], tagsMode: "replace" },
        { kind: "human" }
      );
      assert.equal(humanMl.propagatedCount, 2);

      const humanRec = await ledger.updateTransaction(
        userId,
        book.id,
        g1Dez.id,
        { tags: ["nuvem"], tagsMode: "replace" },
        { kind: "human" }
      );
      assert.ok((humanRec.propagatedCount ?? 0) >= 2, "Deve propagar para cobrança anterior (nov) e projeções futuras");
      assert.deepEqual(
        (await ledger.getOverview(userId, book.id, 2026, 11)).transactions.find((t) => t.id === g1Nov.id)!.tags,
        ["nuvem"]
      );
      assert.ok(
        (await ledger.getOverview(userId, book.id, 2027, 1)).transactions
          .find((t) => t.id === g1JanProj.id)!
          .tags.includes("nuvem")
      );

      // Novo sync futuro traz parcela 8/10 -> herda automaticamente a etiqueta "setup"
      await ledger.applyOpenFinanceSync({
        userId,
        syncedAt: "2027-02-02T10:00:00.000Z",
        accounts: [
          {
            bookId: book.id,
            accountId: card.id,
            externalAccountId: "pg_card_series",
            externalAccountName: "Nubank Cartão",
            reportedBalanceCents: 0,
            transactions: [
              {
                externalId: "pluggy_tx:ml_8",
                date: "2027-02-01",
                description: "Mercadolivre*Novalide 8/10",
                amountCents: 62_999,
                direction: "debit",
                status: "pending",
                isPix: false,
                cardMeta: { installmentNumber: 8, installmentTotal: 10 },
              },
            ],
            projectRecurrences: false,
          },
        ],
      });
      const ml8 = (await ledger.getOverview(userId, book.id, 2027, 2)).transactions.find(
        (t) => t.externalId === "pluggy_tx:ml_8"
      )!;
      assert.ok(ml8);
      assert.deepEqual(ml8.tags, ["setup"], "Parcela futura importada no sync herda automaticamente a etiqueta da série");
    } finally {
      await db.close();
    }
  });
});

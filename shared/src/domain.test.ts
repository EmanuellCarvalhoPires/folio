import test from "node:test";
import assert from "node:assert/strict";
import {
  computeInvoiceCycleKey,
  computeInvoiceCycleDates,
  computeInvoicePaymentMonth,
  computeInvoiceCompetenceMonth,
  resolveIncomeCompetenceOffset,
  resolveInvoiceStatus,
  computeReserveMonthlyGrossYieldCents,
  computeReserveSixMonthProjection,
  classifyInternalTransfers,
  isTransactionNeutralizedInView,
  mergeTransactionTags,
  sanitizeUserTags,
} from "./domain.js";
import type { AccountType } from "./types.js";

test("ADR-0002: gasto no dia do fechamento entra no ciclo que fecha naquele dia", () => {
  assert.equal(computeInvoiceCycleKey("2026-01-10", 10), "2026-01");
  assert.equal(computeInvoiceCycleKey("2026-01-11", 10), "2026-02");
  assert.equal(computeInvoiceCycleKey("2026-12-20", 10), "2027-01");
});

test("ADR-0002: ciclo calcula período e vencimento corretamente", () => {
  const dates = computeInvoiceCycleDates("2026-12", 10, 17);
  assert.equal(dates.periodStart, "2026-11-11");
  assert.equal(dates.periodEnd, "2026-12-10");
  assert.equal(dates.dueDate, "2026-12-17");

  const nextMonthDue = computeInvoiceCycleDates("2026-12", 22, 1);
  assert.equal(nextMonthDue.dueDate, "2027-01-01");
});

test("ADR-0002: fatura não paga após vencimento vira atrasada", () => {
  assert.equal(resolveInvoiceStatus("open", "2026-11-12", "2026-12-03"), "overdue");
  assert.equal(resolveInvoiceStatus("paid", "2026-11-12", "2026-12-03"), "paid");
  assert.equal(resolveInvoiceStatus("open", "2026-12-17", "2026-12-03"), "open");
});

test("Reserva: rendimento bruto Turbo (115% CDI) é maior que Comum (100% CDI)", () => {
  const comum = computeReserveMonthlyGrossYieldCents(1_050_000, 12.15, "comum");
  const turbo = computeReserveMonthlyGrossYieldCents(1_050_000, 12.15, "turbo");
  assert.ok(comum > 9_000 && comum < 11_000);
  assert.ok(turbo > comum);
  const proj = computeReserveSixMonthProjection(1_050_000, 12.15, "turbo");
  assert.equal(proj.length, 6);
  assert.ok(proj[5].balanceCents > 1_050_000);
});

test("ADR-0009: pareia transferências entre contas próprias (cross_bank) e neutraliza só em Minhas Finanças", () => {
  const accTypes = new Map<string, AccountType>([
    ["acc_itau", "checking"],
    ["acc_nu", "checking"],
    ["acc_card", "card"],
  ]);
  const txs = [
    {
      id: "tx_sal",
      accountId: "acc_itau",
      kind: "income" as const,
      amountCents: 222735,
      date: "2026-12-04",
      description: "Salário CSP - CONSULTORIA SISTEMAS L",
      isPix: false,
      source: "open_finance" as const,
    },
    {
      id: "tx_out_itau",
      accountId: "acc_itau",
      kind: "expense" as const,
      amountCents: 222735,
      date: "2026-12-05",
      description: "Pix enviado EMANUELL CARVALHO PIRES",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "tx_in_nu",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 222735,
      date: "2026-12-05",
      description: "Transferência Recebida|EMANUELL CARVALHO",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "tx_out_far",
      accountId: "acc_itau",
      kind: "expense" as const,
      amountCents: 10000,
      date: "2026-12-01",
      description: "Pix enviado",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "tx_in_far",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 10000,
      date: "2026-12-05",
      description: "Transferência Recebida",
      isPix: true,
      source: "open_finance" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes);
  assert.equal(scopes.get("tx_sal"), "none");
  assert.equal(scopes.get("tx_out_itau"), "cross_bank");
  assert.equal(scopes.get("tx_in_nu"), "cross_bank");
  // Diferença de 4 dias (> 2 dias) não pareia automaticamente
  assert.equal(scopes.get("tx_out_far"), "none");
  assert.equal(scopes.get("tx_in_far"), "none");

  assert.equal(isTransactionNeutralizedInView({ kind: "income", internalTransferScope: "cross_bank" }, "all"), true);
  assert.equal(isTransactionNeutralizedInView({ kind: "income", internalTransferScope: "cross_bank" }, "bank"), false);
  assert.equal(isTransactionNeutralizedInView({ kind: "transfer", internalTransferScope: "none" }, "all"), true);
  assert.equal(isTransactionNeutralizedInView({ kind: "transfer", internalTransferScope: "none" }, "bank"), true);
});

test("ADR-0009: classifica Pagamento de fatura e Aplicação/Resgate RDB como same_bank (neutros em ambos os escopos)", () => {
  const accTypes = new Map<string, AccountType>([
    ["acc_nu", "checking"],
    ["acc_card", "card"],
  ]);
  const txs = [
    {
      id: "tx_bill",
      accountId: "acc_nu",
      kind: "expense" as const,
      amountCents: 172038,
      date: "2026-12-05",
      description: "Pagamento de fatura",
      isPix: false,
      source: "open_finance" as const,
    },
    {
      id: "tx_bill_da",
      accountId: "acc_nu",
      kind: "expense" as const,
      amountCents: 50000,
      date: "2026-12-06",
      description: "Pagamento da fatura",
      isPix: false,
      source: "open_finance" as const,
    },
    {
      id: "tx_rdb_out",
      accountId: "acc_nu",
      kind: "expense" as const,
      amountCents: 47645,
      date: "2026-12-01",
      description: "Aplicação RDB",
      isPix: false,
      source: "open_finance" as const,
    },
    {
      id: "tx_rdb_in",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 33000,
      date: "2026-12-05",
      description: "Resgate RDB",
      isPix: false,
      source: "open_finance" as const,
    },
    {
      id: "tx_card_buy",
      accountId: "acc_card",
      kind: "expense" as const,
      amountCents: 1690,
      date: "2026-12-06",
      description: "Google Youtubepremium",
      isPix: false,
      source: "open_finance" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes);
  assert.equal(scopes.get("tx_bill"), "same_bank");
  assert.equal(scopes.get("tx_bill_da"), "same_bank");
  assert.equal(scopes.get("tx_rdb_out"), "same_bank");
  assert.equal(scopes.get("tx_rdb_in"), "same_bank");
  assert.equal(scopes.get("tx_card_buy"), "none");

  assert.equal(isTransactionNeutralizedInView({ kind: "expense", internalTransferScope: "same_bank" }, "all"), true);
  assert.equal(isTransactionNeutralizedInView({ kind: "expense", internalTransferScope: "same_bank" }, "bank"), true);
});

test("ADR-0009: override manual tem precedência sobre detecção automática", () => {
  const accTypes = new Map<string, AccountType>([
    ["acc_itau", "checking"],
    ["acc_nu", "checking"],
  ]);
  const txs = [
    {
      id: "tx_out",
      accountId: "acc_itau",
      kind: "expense" as const,
      amountCents: 47491,
      date: "2026-12-01",
      description: "Pix enviado EMANUELL",
      isPix: true,
      source: "open_finance" as const,
      internalTransferOverride: "normal" as const,
    },
    {
      id: "tx_in",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 47491,
      date: "2026-12-01",
      description: "Transferência Recebida|EMANUELL",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "tx_manual_internal",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 50000,
      date: "2026-12-02",
      description: "Transferência de conta externa",
      isPix: true,
      source: "open_finance" as const,
      internalTransferOverride: "internal" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes);
  assert.equal(scopes.get("tx_out"), "none");
  // Como tx_out foi forçado para normal, tx_in não tem par automático
  assert.equal(scopes.get("tx_in"), "none");
  assert.equal(scopes.get("tx_manual_internal"), "cross_bank");
});

test("ADR-0010: pareia anulações 1-para-1 e 1-para-2 na mesma conta (Mercado Pago 17/11 e 21/09) sem tocar em Dinheiro retido nem gastos comuns", () => {
  const accTypes = new Map<string, AccountType>([["acc_mp", "checking"]]);
  const txs = [
    // Caso real 17/11: 1-para-1 (+530.16 <-> -530.16)
    {
      id: "mp_c1",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 53016,
      date: "2026-11-17",
      description: "Reembolso Envio cancelado para LEONARDO J SILVA INVESTIMOVEIS",
      source: "open_finance" as const,
    },
    {
      id: "mp_d1",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 53016,
      date: "2026-11-17",
      description: "Débito por dívida Reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    // Caso real 17/11: 1-para-2 (+1399.48 <-> -1398.14 - 1.34) e (+497.00 <-> -495.66 - 1.34)
    {
      id: "mp_c2",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 139948,
      date: "2026-11-17",
      description: "Reembolso Reclamações e devoluções",
      source: "open_finance" as const,
    },
    {
      id: "mp_d2a",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 139814,
      date: "2026-11-17",
      description: "Débito por dívida Reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    {
      id: "mp_d2b",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 134,
      date: "2026-11-17",
      description: "Débito por dívida Reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    {
      id: "mp_c3",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 49700,
      date: "2026-11-17",
      description: "Reembolso Reclamações e devoluções",
      source: "open_finance" as const,
    },
    {
      id: "mp_d3a",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 49566,
      date: "2026-11-17",
      description: "Débito por dívida Reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    {
      id: "mp_d3b",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 134,
      date: "2026-11-17",
      description: "Débito por dívida Reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    // Caso real 21/09: crédito sem palavra-chave ("Liberação de dinheiro") + 2 débitos com sinal de dívida/devolução
    {
      id: "mp_sep_c",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 245389,
      date: "2026-09-21",
      description: "Liberação de dinheiro Venda no Mercado Livre",
      source: "open_finance" as const,
    },
    {
      id: "mp_sep_da",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 244615,
      date: "2026-09-21",
      description: "Débito por dívida Devoluções e reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    {
      id: "mp_sep_db",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 774,
      date: "2026-09-21",
      description: "Débito por dívida Devoluções e reclamações no Mercado Livre",
      source: "open_finance" as const,
    },
    // Caso 30/10: Dinheiro retido sem par fica como despesa normal (decisão Q5)
    {
      id: "mp_retido",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 139948,
      date: "2026-10-30",
      description: "Dinheiro retido Reclamações e devoluções",
      source: "open_finance" as const,
    },
    // Anti-falso-positivo: entrada e saída comum de mesmo valor sem sinal de reembolso/estorno/dívida
    {
      id: "mp_normal_in",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 10000,
      date: "2026-11-10",
      description: "Pix recebido João",
      source: "open_finance" as const,
    },
    {
      id: "mp_normal_out",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 10000,
      date: "2026-11-10",
      description: "Supermercado Bairro",
      source: "open_finance" as const,
    },
    // Override manual same_bank neutraliza em ambos os escopos
    {
      id: "mp_retido_manual",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 49700,
      date: "2026-10-30",
      description: "Dinheiro retido Reclamações e devoluções",
      source: "open_finance" as const,
      internalTransferOverride: "same_bank" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes);
  for (const id of ["mp_c1", "mp_d1", "mp_c2", "mp_d2a", "mp_d2b", "mp_c3", "mp_d3a", "mp_d3b", "mp_sep_c", "mp_sep_da", "mp_sep_db"]) {
    assert.equal(scopes.get(id), "offset", `esperava offset para ${id}`);
  }
  assert.equal(scopes.get("mp_retido"), "none");
  assert.equal(scopes.get("mp_normal_in"), "none");
  assert.equal(scopes.get("mp_normal_out"), "none");
  assert.equal(scopes.get("mp_retido_manual"), "same_bank");

  assert.equal(isTransactionNeutralizedInView({ kind: "income", internalTransferScope: "offset" }, "all"), true);
  assert.equal(isTransactionNeutralizedInView({ kind: "income", internalTransferScope: "offset" }, "bank"), true);
});

test("Universal: paymentMonth (Caixa) e competenceMonth (Competência) alinham cartões com fechamentos diferentes", () => {
  // Nubank: fecha dia 1, vence dia 8
  const nuJan = computeInvoiceCycleDates("2027-01", 1, 8);
  assert.equal(computeInvoicePaymentMonth(nuJan.dueDate, "2027-01", 1, 8), "2027-01");
  assert.equal(computeInvoiceCompetenceMonth(nuJan.periodStart, nuJan.periodEnd), "2026-12");

  // Itaú: fecha dia 3, vence dia 10
  const itauJan = computeInvoiceCycleDates("2027-01", 3, 10);
  assert.equal(computeInvoicePaymentMonth(itauJan.dueDate, "2027-01", 3, 10), "2027-01");
  assert.equal(computeInvoiceCompetenceMonth(itauJan.periodStart, itauJan.periodEnd), "2026-12");

  // Mercado Pago: fecha dia 27, vence dia 4 (mês seguinte)
  const mpDez = computeInvoiceCycleDates("2026-12", 27, 4);
  assert.equal(computeInvoicePaymentMonth(mpDez.dueDate, "2026-12", 27, 4), "2027-01");
  assert.equal(computeInvoiceCompetenceMonth(mpDez.periodStart, mpDez.periodEnd), "2026-12");

  // PicPay: fecha dia 28, vence dia 5 (mês seguinte)
  const ppDez = computeInvoiceCycleDates("2026-12", 28, 5);
  assert.equal(computeInvoicePaymentMonth(ppDez.dueDate, "2026-12", 28, 5), "2027-01");
  assert.equal(computeInvoiceCompetenceMonth(ppDez.periodStart, ppDez.periodEnd), "2026-12");
});

test("Universal: resolveIncomeCompetenceOffset auto-detecta salário nos dias 1-10 sem afetar avulsos nem PJ", () => {
  assert.equal(
    resolveIncomeCompetenceOffset({ kind: "income", date: "2026-12-04", description: "Salário CSP - CONSULTORIA" }),
    -1
  );
  assert.equal(
    resolveIncomeCompetenceOffset({ kind: "income", date: "2026-12-28", description: "Salário CSP" }),
    0
  );
  assert.equal(
    resolveIncomeCompetenceOffset({ kind: "income", date: "2026-12-04", description: "Pix recebido Freelance" }),
    0
  );
  assert.equal(
    resolveIncomeCompetenceOffset({
      kind: "income",
      date: "2026-12-04",
      description: "Salário CSP",
      competenceOffsetMonths: 0,
    }),
    0
  );
});

test("ADR-0012: sanitizeUserTags/mergeTransactionTags limpam open-finance e classifyInternalTransfers usa bankDescription", () => {
  assert.deepEqual(
    sanitizeUserTags(["#Viagem", " open-finance ", "viagem", "open_finance", " trabalho ", ""]),
    ["Viagem", "trabalho"]
  );
  assert.deepEqual(mergeTransactionTags(["fixo"], ["Viagem", "FIXO"], "add"), ["fixo", "Viagem"]);
  assert.deepEqual(mergeTransactionTags(["fixo", "viagem"], ["fixo"], "remove"), ["viagem"]);
  assert.deepEqual(mergeTransactionTags(["fixo"], ["novo"], "replace"), ["novo"]);

  const accTypes = new Map<string, AccountType>([["acc_nu", "checking"]]);
  const scopes = classifyInternalTransfers(
    [
      {
        id: "tx_bill_renamed",
        accountId: "acc_nu",
        kind: "expense",
        amountCents: 150000,
        date: "2026-12-10",
        description: "Cartão do mês (renomeado)",
        bankDescription: "Pagamento de fatura",
        source: "open_finance",
      },
    ],
    accTypes
  );
  assert.equal(
    scopes.get("tx_bill_renamed"),
    "same_bank",
    "Renomear descrição no Open Finance não quebra detecção de Lançamento neutro via bankDescription"
  );
});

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
  matchesAccountOwner,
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

test("ADR-0009: pareia transferências entre contas próprias (cross_bank) e neutraliza em Minhas Finanças e no banco individual", () => {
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
  assert.equal(isTransactionNeutralizedInView({ kind: "income", internalTransferScope: "cross_bank" }, "bank"), true);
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

test("Estorno de cartão Open Finance: pareia compra original (11/12 + 19/12) e neutraliza estorno avulso sem zerar despesas do mês", () => {
  const accTypes = new Map<string, AccountType>([
    ["card_nu", "card"],
    ["card_mp", "card"],
  ]);
  const txs = [
    // Caso 1: Nubank 11/12 compra R$ 190,81 + 19/12 Estorno de compra R$ 190,81 -> ambos offset
    {
      id: "nu_buy_190",
      accountId: "card_nu",
      kind: "expense" as const,
      amountCents: 19081,
      date: "2026-12-11",
      description: "Loja Online XYZ",
      source: "open_finance" as const,
    },
    {
      id: "nu_ref_190",
      accountId: "card_nu",
      kind: "income" as const,
      amountCents: 19081,
      date: "2026-12-19",
      description: "Estorno de compra",
      refundOfTransactionId: "open_finance_credit",
      source: "open_finance" as const,
    },
    {
      id: "nu_buy_other",
      accountId: "card_nu",
      kind: "expense" as const,
      amountCents: 5000,
      date: "2026-12-12",
      description: "Padaria Cartão",
      source: "open_finance" as const,
    },
    // Caso 2: Mercado Pago 18/12 devolução R$ 2.175,47 sem compra correspondente no período -> só estorno vira offset
    {
      id: "mp_buy_dec",
      accountId: "card_mp",
      kind: "expense" as const,
      amountCents: 45000,
      date: "2026-12-05",
      description: "Mercado Dezembro",
      source: "open_finance" as const,
    },
    {
      id: "mp_ref_2175",
      accountId: "card_mp",
      kind: "income" as const,
      amountCents: 217547,
      date: "2026-12-18",
      description: "MERCADOLIVRE*MERCADOLIVRE",
      refundOfTransactionId: "open_finance_credit",
      source: "open_finance" as const,
    },
    // Override normal em estorno de cartão mantém none e não neutraliza a compra
    {
      id: "nu_buy_override",
      accountId: "card_nu",
      kind: "expense" as const,
      amountCents: 9900,
      date: "2026-12-02",
      description: "Assinatura",
      source: "open_finance" as const,
    },
    {
      id: "nu_ref_override",
      accountId: "card_nu",
      kind: "income" as const,
      amountCents: 9900,
      date: "2026-12-04",
      description: "Estorno forçado normal",
      refundOfTransactionId: "open_finance_credit",
      internalTransferOverride: "normal" as const,
      source: "open_finance" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes);
  assert.equal(scopes.get("nu_buy_190"), "offset");
  assert.equal(scopes.get("nu_ref_190"), "offset");
  assert.equal(scopes.get("nu_buy_other"), "none");
  assert.equal(scopes.get("mp_buy_dec"), "none");
  assert.equal(scopes.get("mp_ref_2175"), "offset");
  assert.equal(scopes.get("nu_buy_override"), "none");
  assert.equal(scopes.get("nu_ref_override"), "none");
});

test("Investimentos, Reservas (Dinheiro reservado/retirado), Rendimentos e Reembolso avulso em Conta corrente", () => {
  const accTypes = new Map<string, AccountType>([
    ["acc_nu", "checking"],
    ["acc_mp", "checking"],
  ]);
  const txs = [
    // Caso 4: Compra de Renda Variável -> same_bank
    {
      id: "nu_rv",
      accountId: "acc_nu",
      kind: "expense" as const,
      amountCents: 100000,
      date: "2026-10-10",
      description: "Compra de Renda Variável",
      source: "open_finance" as const,
    },
    // Caso 5: Dinheiro reservado/retirado no MP -> same_bank, NÃO rouba par cross_bank de Pix R$ 200,00 em 19/10
    {
      id: "mp_res_out",
      accountId: "acc_mp",
      kind: "expense" as const,
      amountCents: 20000,
      date: "2026-10-19",
      description: "Dinheiro reservado",
      source: "open_finance" as const,
    },
    {
      id: "mp_res_in",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 20000,
      date: "2026-10-19",
      description: "Dinheiro retirado",
      source: "open_finance" as const,
    },
    {
      id: "nu_pix_out_200",
      accountId: "acc_nu",
      kind: "expense" as const,
      amountCents: 20000,
      date: "2026-10-19",
      description: "Transferência enviada pelo Pix|Emanuell Carvalho Pires",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "mp_pix_in_200",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 20000,
      date: "2026-10-19",
      description: "Pix recebido Emanuell Carvalho Pires",
      isPix: true,
      source: "open_finance" as const,
    },
    // Caso 6: Rendimentos -> same_bank (apenas em income)
    {
      id: "nu_yield_1",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 1520,
      date: "2026-10-20",
      description: "Valor recebido de Investimentos",
      source: "open_finance" as const,
    },
    {
      id: "mp_yield_2",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 840,
      date: "2026-10-21",
      description: "Rendimentos",
      source: "open_finance" as const,
    },
    {
      id: "mp_yield_3",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 310,
      date: "2026-10-22",
      description: "Rendimento de Conta de Pagamento",
      source: "open_finance" as const,
    },
    // Caso 7: Reembolso Compra garantida e Devolução Pix avulsos em CC -> offset
    {
      id: "mp_reemb_avulso",
      accountId: "acc_mp",
      kind: "income" as const,
      amountCents: 8990,
      date: "2026-10-25",
      description: "Reembolso Compra garantida",
      source: "open_finance" as const,
    },
    {
      id: "nu_devolucao_pix",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 4500,
      date: "2026-10-26",
      description: "Devolução Pix",
      isPix: true,
      source: "open_finance" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes, { ownerName: "Emanuell Carvalho Pires" });
  assert.equal(scopes.get("nu_rv"), "same_bank");
  assert.equal(scopes.get("mp_res_out"), "same_bank");
  assert.equal(scopes.get("mp_res_in"), "same_bank");
  assert.equal(scopes.get("nu_pix_out_200"), "cross_bank");
  assert.equal(scopes.get("mp_pix_in_200"), "cross_bank");
  assert.equal(scopes.get("nu_yield_1"), "same_bank");
  assert.equal(scopes.get("mp_yield_2"), "same_bank");
  assert.equal(scopes.get("mp_yield_3"), "same_bank");
  assert.equal(scopes.get("mp_reemb_avulso"), "offset");
  assert.equal(scopes.get("nu_devolucao_pix"), "offset");
});

test("Titularidade própria (matchesAccountOwner) neutraliza transferência solitária sem falsos positivos e prioriza sinal em ambos os lados", () => {
  const owner = "Emanuell Carvalho Pires";
  assert.equal(matchesAccountOwner({ description: "Transferência Recebida|EMANUELL CARVALHO PIRES" }, owner), true);
  assert.equal(matchesAccountOwner({ description: "Transferência Recebida|EMANUELL CARVALHO" }, owner), true);
  assert.equal(matchesAccountOwner({ description: "Pix recebido MARA LUCIA DA SILVA CARVALHO PIRES" }, owner), false);
  assert.equal(matchesAccountOwner({ description: "Pix recebido Emanuelly Rodrigues Oliveira" }, owner), false);
  assert.equal(matchesAccountOwner({ description: "Transferência Recebida|EMANUELL" }, owner), false);

  const accTypes = new Map<string, AccountType>([
    ["acc_nu", "checking"],
    ["acc_it", "checking"],
  ]);
  const txs = [
    // Solitária do próprio titular (income e expense) -> cross_bank
    {
      id: "tx_solo_owner",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 150000,
      date: "2026-12-03",
      description: "Transferência Recebida|EMANUELL CARVALHO PIRES",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "tx_solo_owner_out",
      accountId: "acc_it",
      kind: "expense" as const,
      amountCents: 75000,
      date: "2026-12-03",
      description: "Pix enviado EMANUELL CARVALHO PIRES",
      isPix: true,
      source: "open_finance" as const,
    },
    // Anti-falso-positivo: parente com mesmos sobrenomes
    {
      id: "tx_parente",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 30000,
      date: "2026-12-04",
      description: "Pix recebido MARA LUCIA DA SILVA CARVALHO PIRES",
      isPix: true,
      source: "open_finance" as const,
    },
    // Anti-falso-positivo: nome parecido (Emanuelly != Emanuell)
    {
      id: "tx_emanuelly",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 40000,
      date: "2026-12-04",
      description: "Pix recebido Emanuelly Rodrigues Oliveira",
      isPix: true,
      source: "open_finance" as const,
    },
    // Prioridade de pareamento: débito com sinal deve parear com crédito COM sinal antes de crédito SEM sinal
    {
      id: "tx_prio_out",
      accountId: "acc_it",
      kind: "expense" as const,
      amountCents: 50000,
      date: "2026-12-10",
      description: "Pix enviado",
      isPix: true,
      source: "open_finance" as const,
    },
    {
      id: "tx_prio_in_nosig",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 50000,
      date: "2026-12-10",
      description: "Credito loja parceira",
      isPix: false,
      source: "open_finance" as const,
    },
    {
      id: "tx_prio_in_sig",
      accountId: "acc_nu",
      kind: "income" as const,
      amountCents: 50000,
      date: "2026-12-11",
      description: "Transferência Recebida",
      isPix: true,
      source: "open_finance" as const,
    },
  ];

  const scopes = classifyInternalTransfers(txs, accTypes, { ownerName: owner });
  assert.equal(scopes.get("tx_solo_owner"), "cross_bank");
  assert.equal(scopes.get("tx_solo_owner_out"), "cross_bank");
  assert.equal(scopes.get("tx_parente"), "none");
  assert.equal(scopes.get("tx_emanuelly"), "none");
  assert.equal(scopes.get("tx_prio_out"), "cross_bank");
  assert.equal(scopes.get("tx_prio_in_sig"), "cross_bank");
  assert.equal(scopes.get("tx_prio_in_nosig"), "none");
});

test("Estorno de compra parcelada no Cartão: lump-sum (Mercado Pago 18x) e 1ª parcela (Nubank 10x) neutralizam toda a série sem falsos positivos", () => {
  const accTypes = new Map<string, AccountType>([
    ["card_mp", "card"],
    ["card_nu", "card"],
  ]);

  const mpSeries = [
    {
      id: "mp_p1",
      accountId: "card_mp",
      kind: "expense" as const,
      amountCents: 12158,
      date: "2026-12-11",
      description: "MERCADOLIVRE*MERCADOLIVRE",
      installmentNumber: 1,
      installmentTotal: 18,
      source: "open_finance" as const,
    },
    ...Array.from({ length: 11 }, (_, idx) => {
      const n = idx + 2; // 2..12
      const mm = String(idx + 1).padStart(2, "0"); // 2027-01..2027-11
      return {
        id: `mp_p${n}`,
        accountId: "card_mp",
        kind: "expense" as const,
        amountCents: 12146,
        date: `2027-${mm}-11`,
        description: "MERCADOLIVRE*MERC",
        installmentNumber: n,
        installmentTotal: 18,
        source: "open_finance" as const,
      };
    }),
    {
      id: "mp_lump_refund",
      accountId: "card_mp",
      kind: "income" as const,
      amountCents: 217547,
      date: "2026-12-18",
      description: "MERCADOLIVRE*MERCADOLIVRE",
      refundOfTransactionId: "open_finance_credit",
      source: "open_finance" as const,
    },
    // Anti-falso-positivo no MP: outra compra parcelada no Mercado Livre (3/8 R$ 33,95)
    {
      id: "mp_other_3_8",
      accountId: "card_mp",
      kind: "expense" as const,
      amountCents: 3395,
      date: "2026-12-12",
      description: "MERCADOLIVRE*MERC",
      installmentNumber: 3,
      installmentTotal: 8,
      source: "open_finance" as const,
    },
  ];

  const nuSeries = [
    {
      id: "nu_p1",
      accountId: "card_nu",
      kind: "expense" as const,
      amountCents: 19081,
      date: "2026-12-11",
      description: "Mercadolivre*Mercadol",
      installmentNumber: 1,
      installmentTotal: 10,
      source: "open_finance" as const,
    },
    ...Array.from({ length: 9 }, (_, idx) => {
      const n = idx + 2; // 2..10
      const mm = String(idx + 1).padStart(2, "0"); // 2027-01..2027-09
      return {
        id: `nu_p${n}`,
        accountId: "card_nu",
        kind: "expense" as const,
        amountCents: 19081,
        date: `2027-${mm}-11`,
        description: "Mercadolivre*Mercadol",
        installmentNumber: n,
        installmentTotal: 10,
        source: "open_finance" as const,
      };
    }),
    {
      id: "nu_ref_190",
      accountId: "card_nu",
      kind: "income" as const,
      amountCents: 19081,
      date: "2026-12-19",
      description: "Estorno de compra",
      refundOfTransactionId: "open_finance_credit",
      source: "open_finance" as const,
    },
    // Anti-falso-positivo no Nubank: outras compras parceladas 10x no Mercado Livre
    {
      id: "nu_other_novalide",
      accountId: "card_nu",
      kind: "expense" as const,
      amountCents: 62999,
      date: "2026-12-11",
      description: "Mercadolivre*Novalide",
      installmentNumber: 6,
      installmentTotal: 10,
      source: "open_finance" as const,
    },
    {
      id: "nu_other_roland",
      accountId: "card_nu",
      kind: "expense" as const,
      amountCents: 24554,
      date: "2026-12-11",
      description: "Mercadolivre*Roland",
      installmentNumber: 5,
      installmentTotal: 10,
      source: "open_finance" as const,
    },
  ];

  const scopes = classifyInternalTransfers([...mpSeries, ...nuSeries], accTypes);

  assert.equal(scopes.get("mp_lump_refund"), "offset");
  for (let n = 1; n <= 12; n++) {
    assert.equal(scopes.get(`mp_p${n}`), "offset", `Parcela MP ${n}/18 deve ser offset`);
  }
  assert.equal(scopes.get("mp_other_3_8"), "none", "Compra MP 3/8 R$ 33,95 não deve ser afetada");

  assert.equal(scopes.get("nu_ref_190"), "offset");
  for (let n = 1; n <= 10; n++) {
    assert.equal(scopes.get(`nu_p${n}`), "offset", `Parcela Nubank ${n}/10 deve ser offset`);
  }
  assert.equal(scopes.get("nu_other_novalide"), "none", "Mercadolivre*Novalide 6/10 não deve ser afetada");
  assert.equal(scopes.get("nu_other_roland"), "none", "Mercadolivre*Roland 5/10 não deve ser afetada");

  // Anti-falso-positivo no Caso A: estorno com estabelecimento explícito ("LOJA ALPHA") não pareia com compra de mesmo valor em "Loja Beta"
  const diffMerchantScopes = classifyInternalTransfers(
    [
      {
        id: "buy_beta",
        accountId: "card_nu",
        kind: "expense",
        amountCents: 15000,
        date: "2026-12-10",
        description: "Loja Beta",
        source: "open_finance",
      },
      {
        id: "ref_alpha",
        accountId: "card_nu",
        kind: "income",
        amountCents: 15000,
        date: "2026-12-12",
        description: "LOJA ALPHA",
        refundOfTransactionId: "open_finance_credit",
        source: "open_finance",
      },
    ],
    accTypes
  );
  assert.equal(diffMerchantScopes.get("ref_alpha"), "offset");
  assert.equal(diffMerchantScopes.get("buy_beta"), "none", "Estorno de LOJA ALPHA não deve neutralizar compra na Loja Beta");
});

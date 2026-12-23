import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Account, Bank, Category, Investment, Reserve, Transaction } from "@folio/shared";
import {
  BANK_ALLOCATION_PALETTES,
  buildAllocationDonut,
  buildMonthTableView,
  computeNextInternalTransferOverride,
  getModeGroupKey,
  getModeLabel,
  nextSortLevels,
} from "./monthView.ts";

const banks: Bank[] = [
  { id: "bk_nu", bookId: "b1", name: "Nubank", slug: "nubank", monogram: "Nu", color: "#6A11B3", createdAt: "2026-01-01" },
  { id: "bk_it", bookId: "b1", name: "Itaú", slug: "itau", monogram: "It", color: "#A84400", createdAt: "2026-01-01" },
];

const accounts: Account[] = [
  {
    id: "acc_nu",
    bookId: "b1",
    bankId: "bk_nu",
    name: "Nubank · CC",
    type: "checking",
    initialBalanceCents: 0,
    balanceCents: -5000,
    projectedBalanceCents: -5000,
    createdAt: "2026-01-01",
  },
  {
    id: "acc_it",
    bookId: "b1",
    bankId: "bk_it",
    name: "Itaú · CC",
    type: "checking",
    initialBalanceCents: 0,
    balanceCents: 200_000,
    projectedBalanceCents: 200_000,
    createdAt: "2026-01-01",
  },
];

const categories: Category[] = [
  { id: "cat_food", bookId: "b1", name: "Alimentação", color: "#0D6E6B", icon: "utensils" },
];

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: "tx_1",
    bookId: "b1",
    accountId: "acc_nu",
    kind: "expense",
    status: "realized",
    description: "Padaria",
    amountCents: 2500,
    date: "2026-12-10",
    categoryId: "cat_food",
    tags: [],
    isPix: false,
    refunded: false,
    aiCreated: false,
    userCorrected: false,
    source: "manual",
    internalTransferScope: "none",
    internalTransferOverride: null,
    createdAt: "2026-12-10T10:00:00Z",
    ...overrides,
  };
}

describe("monthView (módulo puro in-process extraído de MesScreen)", () => {
  it("neutraliza cross_bank, same_bank e offset tanto em Minhas Finanças (all) quanto no Banco individual (bank)", () => {
    const txs: Transaction[] = [
      makeTx({ id: "tx_exp", accountId: "acc_nu", kind: "expense", description: "Mercado", amountCents: 12_000 }),
      makeTx({
        id: "tx_cross",
        accountId: "acc_nu",
        kind: "expense",
        description: "Pix para Itaú",
        amountCents: 50_000,
        isPix: true,
        source: "open_finance",
        internalTransferScope: "cross_bank",
      }),
      makeTx({
        id: "tx_same",
        accountId: "acc_nu",
        kind: "expense",
        description: "Pagamento fatura",
        amountCents: 30_000,
        source: "open_finance",
        internalTransferScope: "same_bank",
      }),
    ];

    const allView = buildMonthTableView({
      banks,
      accounts,
      categories,
      transactions: txs,
      activeBankFilter: "todos",
      includePending: true,
      selectedFilters: [],
      query: "",
      section: "expense",
      sortLevels: [{ col: "date", dir: "desc" }],
      groupDepth: 0,
    });
    assert.equal(allView.viewScope, "all");
    assert.deepEqual(
      allView.filtered.map((t) => t.id),
      ["tx_exp"],
      "Em Minhas Finanças, cross_bank e same_bank saem de Despesas"
    );
    assert.equal(allView.negativeAccounts.length, 1);
    assert.equal(allView.expenseCents, 12_000);
    assert.deepEqual(
      allView.tableNeutralTxs.map((t) => t.id),
      ["tx_cross", "tx_same"]
    );

    const bankView = buildMonthTableView({
      banks,
      accounts,
      categories,
      transactions: txs,
      activeBankFilter: "nubank",
      includePending: true,
      selectedFilters: [],
      query: "",
      section: "expense",
      sortLevels: [{ col: "amount", dir: "desc" }],
      groupDepth: 1,
    });
    assert.equal(bankView.viewScope, "bank");
    assert.deepEqual(
      bankView.filtered.map((t) => t.id),
      ["tx_exp"],
      "No Banco individual, cross_bank e same_bank permanecem neutralizados"
    );
    assert.equal(bankView.expenseCents, 12_000);
    assert.equal(bankView.tableNeutralTxs.length, 2);
    assert.equal(bankView.groupedRows.length, 1);
  });

  it("calcula totais consistentes com estornos de cartão, investimentos, cross_bank e estorno manual parcial sem vazamento", () => {
    const txs: Transaction[] = [
      makeTx({ id: "tx_sal", accountId: "acc_nu", kind: "income", description: "Salário", amountCents: 500_000 }),
      // Estorno Open Finance de cartão neutralizado (offset) -> Neutros, não entra em Receitas nem abate outras despesas
      makeTx({
        id: "tx_of_card_ref",
        accountId: "acc_nu",
        kind: "income",
        description: "MERCADOLIVRE*MERCADOLIVRE",
        amountCents: 217_547,
        refundOfTransactionId: "open_finance_credit",
        source: "open_finance",
        internalTransferScope: "offset",
      }),
      // Investimento neutralizado (same_bank) -> Neutros
      makeTx({
        id: "tx_inv",
        accountId: "acc_nu",
        kind: "expense",
        description: "Compra de Renda Variável",
        amountCents: 100_000,
        source: "open_finance",
        internalTransferScope: "same_bank",
      }),
      // Transferência cross_bank -> Neutros em Minhas Finanças e no banco individual
      makeTx({
        id: "tx_cross_in",
        accountId: "acc_nu",
        kind: "income",
        description: "Transferência Recebida|EMANUELL CARVALHO PIRES",
        amountCents: 80_000,
        isPix: true,
        source: "open_finance",
        internalTransferScope: "cross_bank",
      }),
      // Estorno manual parcial: compra R$ 300 - estorno parcial R$ 100 = R$ 200 em Despesas e R$ 0 em Receitas
      makeTx({
        id: "tx_buy_300",
        accountId: "acc_nu",
        kind: "expense",
        description: "Compra Parcelada",
        amountCents: 30_000,
        refunded: false,
      }),
      makeTx({
        id: "tx_part_ref_100",
        accountId: "acc_nu",
        kind: "income",
        description: "Estorno parcial",
        amountCents: 10_000,
        refundOfTransactionId: "tx_buy_300",
      }),
      // Despesa legada estornada sem crédito vinculado: visível riscada, mas NÃO soma em expenseCents
      makeTx({
        id: "tx_legacy_ref",
        accountId: "acc_nu",
        kind: "expense",
        description: "Compra estornada legada",
        amountCents: 15_000,
        refunded: true,
      }),
      // Estorno de cartão Open Finance revertido manualmente com override = "normal" -> aparece em Despesas e abate expenseCents
      makeTx({
        id: "tx_card_ref_reverted",
        accountId: "acc_nu",
        kind: "income",
        description: "Estorno Uber revertido",
        amountCents: 2_500,
        refundOfTransactionId: "open_finance_credit",
        source: "open_finance",
        internalTransferScope: "none",
        internalTransferOverride: "normal",
      }),
    ];

    assert.equal(getModeLabel(txs[1]), "Anulado / Estorno");
    assert.equal(getModeGroupKey(txs[1]), "Anulado / Estorno");
    assert.equal(getModeLabel(txs[5]), "Estorno");
    assert.equal(getModeGroupKey(txs[5]), "Estorno");
    assert.equal(getModeLabel(txs[7]), "Estorno");

    for (const activeBankFilter of ["todos", "nubank"] as const) {
      const incView = buildMonthTableView({
        banks,
        accounts,
        categories,
        transactions: txs,
        activeBankFilter,
        includePending: true,
        selectedFilters: [],
        query: "",
        section: "income",
        sortLevels: [{ col: "date", dir: "desc" }],
        groupDepth: 0,
      });
      assert.equal(incView.incomeCents, 500_000, `Receitas em ${activeBankFilter} sem vazamento`);
      assert.equal(incView.expenseCents, 17_500, `Despesas em ${activeBankFilter}: 300 - 100 - 25 = 175`);
      assert.deepEqual(
        incView.filtered.map((t) => t.id),
        ["tx_sal"],
        `Aba Receitas em ${activeBankFilter} exclui estornos e neutros`
      );

      const expView = buildMonthTableView({
        banks,
        accounts,
        categories,
        transactions: txs,
        activeBankFilter,
        includePending: true,
        selectedFilters: [],
        query: "",
        section: "expense",
        sortLevels: [{ col: "date", dir: "desc" }],
        groupDepth: 0,
      });
      assert.deepEqual(
        expView.filtered.map((t) => t.id).sort(),
        ["tx_buy_300", "tx_card_ref_reverted", "tx_legacy_ref", "tx_part_ref_100"],
        `Aba Despesas em ${activeBankFilter} exibe estorno parcial e estorno revertido (não somem de todas as abas)`
      );
      assert.deepEqual(
        expView.tableExpenseTxs.map((t) => t.id).sort(),
        ["tx_buy_300", "tx_card_ref_reverted", "tx_legacy_ref", "tx_part_ref_100"]
      );

      const neutralView = buildMonthTableView({
        banks,
        accounts,
        categories,
        transactions: txs,
        activeBankFilter,
        includePending: true,
        selectedFilters: [],
        query: "",
        section: "transfer",
        sortLevels: [{ col: "date", dir: "desc" }],
        groupDepth: 0,
      });
      assert.deepEqual(
        neutralView.filtered.map((t) => t.id).sort(),
        ["tx_cross_in", "tx_inv", "tx_of_card_ref"],
        `Aba Neutros em ${activeBankFilter} contém offset, same_bank e cross_bank`
      );
    }
  });

  it("calcula override de Lançamento neutro e ordenação multi-nível de forma pura", () => {
    assert.equal(
      computeNextInternalTransferOverride(
        { kind: "expense", internalTransferScope: "none", internalTransferOverride: null },
        "all"
      ),
      "same_bank"
    );
    assert.equal(
      computeNextInternalTransferOverride(
        { kind: "expense", internalTransferScope: "none", internalTransferOverride: null },
        "bank"
      ),
      "same_bank"
    );
    assert.equal(
      computeNextInternalTransferOverride(
        { kind: "expense", internalTransferScope: "cross_bank", internalTransferOverride: null },
        "all"
      ),
      "normal"
    );
    assert.equal(
      computeNextInternalTransferOverride(
        { kind: "expense", internalTransferScope: "cross_bank", internalTransferOverride: null },
        "bank"
      ),
      "normal"
    );
    assert.equal(
      computeNextInternalTransferOverride(
        { kind: "expense", internalTransferScope: "cross_bank", internalTransferOverride: "internal" },
        "all"
      ),
      null
    );

    const step1 = nextSortLevels([{ col: "date", dir: "desc" }], "date", false);
    assert.deepEqual(step1, [{ col: "date", dir: "asc" }]);
    const step2 = nextSortLevels(step1, "bank", true);
    assert.deepEqual(step2, [
      { col: "date", dir: "asc" },
      { col: "bank", dir: "asc" },
    ]);
  });

  it("unifica investimentos em Investimentos e soma Reservas na mesma paleta harmônica do Banco", () => {
    const investments: Investment[] = [
      {
        id: "inv_1",
        bookId: "b1",
        bankId: "bk_nu",
        name: "Ações Nubank",
        type: "acoes",
        appliedCents: 29_000,
        currentCents: 29_870,
        yieldGainCents: 870,
        createdAt: "2026-01-01",
      },
      {
        id: "inv_2",
        bookId: "b1",
        bankId: "bk_nu",
        name: "Tesouro Selic",
        type: "tesouro",
        appliedCents: 1_000,
        currentCents: 1_025,
        yieldGainCents: 25,
        createdAt: "2026-01-01",
      },
    ];
    const reserves: Reserve[] = [
      {
        id: "res_1",
        bookId: "b1",
        checkingAccountId: "acc_nu",
        name: "Emergência",
        balanceCents: 6_965,
        yieldGainCents: 100,
        goalCents: 100_000,
        cdiAnnualPct: 12.15,
        mode: "comum",
        createdAt: "2026-01-01",
      },
      {
        id: "res_2",
        bookId: "b1",
        checkingAccountId: "acc_nu",
        name: "Viagem",
        balanceCents: 4_000,
        yieldGainCents: 50,
        goalCents: 50_000,
        cdiAnnualPct: 12.15,
        mode: "turbo",
        createdAt: "2026-01-01",
      },
    ];

    const result = buildAllocationDonut({
      banks,
      accounts,
      investments,
      reserves,
      activeBankFilter: "todos",
    });

    assert.equal(result.totalCents, 41_860);
    assert.deepEqual(
      result.slices.map((s) => ({ name: s.name, totalCents: s.totalCents, pct: s.pct, color: s.color })),
      [
        {
          name: "Investimentos",
          totalCents: 30_895,
          pct: 74,
          color: BANK_ALLOCATION_PALETTES.nubank.investment,
        },
        {
          name: "Reservas",
          totalCents: 10_965,
          pct: 26,
          color: BANK_ALLOCATION_PALETTES.nubank.reserve,
        },
      ]
    );
    assert.equal(new Set(result.slices.map((s) => s.color)).size, 2, "Investimentos e Reservas no mesmo banco devem ter tons distintos");
  });

  it("diferencia paletas por banco, desambigua categorias repetidas entre bancos e respeita filtro ativo", () => {
    const customBank: Bank = {
      id: "bk_custom",
      bookId: "b1",
      name: "Inter",
      slug: "custom",
      monogram: "IN",
      color: "#FF7A00",
      createdAt: "2026-01-01",
    };
    const customAcc: Account = {
      id: "acc_custom",
      bookId: "b1",
      bankId: "bk_custom",
      name: "Inter · CC",
      type: "checking",
      initialBalanceCents: 0,
      balanceCents: 10_000,
      projectedBalanceCents: 10_000,
      createdAt: "2026-01-01",
    };
    const investments: Investment[] = [
      {
        id: "inv_nu",
        bookId: "b1",
        bankId: "bk_nu",
        name: "CDB Nu",
        type: "cdb",
        appliedCents: 30_000,
        currentCents: 30_000,
        yieldGainCents: 0,
        createdAt: "2026-01-01",
      },
      {
        id: "inv_it",
        bookId: "b1",
        bankId: "bk_it",
        name: "CDB Itaú",
        type: "cdb",
        appliedCents: 15_000,
        currentCents: 15_000,
        yieldGainCents: 0,
        createdAt: "2026-01-01",
      },
      {
        id: "inv_zero",
        bookId: "b1",
        bankId: "bk_it",
        name: "Zerado",
        type: "acoes",
        appliedCents: 0,
        currentCents: 0,
        yieldGainCents: 0,
        createdAt: "2026-01-01",
      },
    ];
    const reserves: Reserve[] = [
      {
        id: "res_nu",
        bookId: "b1",
        checkingAccountId: "acc_nu",
        name: "Reserva Nu",
        balanceCents: 20_000,
        yieldGainCents: 0,
        goalCents: 0,
        cdiAnnualPct: 12.15,
        mode: "comum",
        createdAt: "2026-01-01",
      },
      {
        id: "res_custom",
        bookId: "b1",
        checkingAccountId: "acc_custom",
        name: "Reserva Inter",
        balanceCents: 10_000,
        yieldGainCents: 0,
        goalCents: 0,
        cdiAnnualPct: 12.15,
        mode: "comum",
        createdAt: "2026-01-01",
      },
    ];

    const all = buildAllocationDonut({
      banks: [...banks, customBank],
      accounts: [...accounts, customAcc],
      investments,
      reserves,
      activeBankFilter: "todos",
    });

    assert.equal(all.totalCents, 75_000);
    assert.deepEqual(
      all.slices.map((s) => s.name),
      ["Investimentos · Nu", "Reservas · Nu", "Investimentos · It", "Reservas · IN"]
    );
    assert.equal(all.slices[0].color, BANK_ALLOCATION_PALETTES.nubank.investment);
    assert.equal(all.slices[1].color, BANK_ALLOCATION_PALETTES.nubank.reserve);
    assert.equal(all.slices[2].color, BANK_ALLOCATION_PALETTES.itau.investment);
    assert.match(all.slices[3].color, /^#[0-9A-F]{6}$/);
    assert.notEqual(all.slices[3].color, "#FF7A00", "Reserva de banco custom deriva tom mais claro");

    const onlyNu = buildAllocationDonut({
      banks: [...banks, customBank],
      accounts: [...accounts, customAcc],
      investments,
      reserves,
      activeBankFilter: "nubank",
    });
    assert.equal(onlyNu.totalCents, 50_000);
    assert.deepEqual(
      onlyNu.slices.map((s) => s.name),
      ["Investimentos", "Reservas"],
      "Ao filtrar um único banco, não há colisão nem sufixo de monograma"
    );

    const carteira = buildAllocationDonut({
      banks: [...banks, customBank],
      accounts: [...accounts, customAcc],
      investments,
      reserves,
      activeBankFilter: "carteira",
    });
    assert.equal(carteira.totalCents, 0);
    assert.equal(carteira.slices.length, 0);
  });
});

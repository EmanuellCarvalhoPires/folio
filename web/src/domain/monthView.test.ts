import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Account, Bank, Category, Transaction } from "@folio/shared";
import {
  buildMonthTableView,
  computeNextInternalTransferOverride,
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
  it("neutraliza cross_bank em Minhas Finanças (all) mas mantém visível no Banco individual (bank)", () => {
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
      ["tx_cross", "tx_exp"],
      "No Banco individual, cross_bank volta a aparecer e same_bank segue neutro"
    );
    assert.equal(bankView.groupedRows.length, 2);
  });

  it("calcula override de Lançamento neutro e ordenação multi-nível de forma pura", () => {
    assert.equal(
      computeNextInternalTransferOverride(
        { kind: "expense", internalTransferScope: "none", internalTransferOverride: null },
        "all"
      ),
      "internal"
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
});

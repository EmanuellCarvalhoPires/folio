import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBankDetailView,
  computeOpenCycleForCard,
  formatCycleLabel,
  shiftCycleKey,
} from "./bankDetailView.ts";

describe("bankDetailView (módulo puro in-process extraído de BancoDetailScreen)", () => {
  it("reutiliza shiftYearMonth na virada de ano e calcula ciclo aberto do Cartão", () => {
    assert.equal(shiftCycleKey("2026-01", -1), "2025-12");
    assert.equal(shiftCycleKey("2026-12", 1), "2027-01");
    assert.equal(formatCycleLabel("2026-12"), "Dez 2026");
    assert.equal(computeOpenCycleForCard({ closingDay: 10 }, "2026-12-10"), "2026-12");
    assert.equal(computeOpenCycleForCard({ closingDay: 10 }, "2026-12-11"), "2027-01");
  });

  it("agrega Conta corrente, Reservas, Investimentos e dívida de Cartão por Banco", () => {
    const view = buildBankDetailView({
      bankId: "bk_nu",
      cycleInvoices: [],
      overview: {
        banks: [
          { id: "bk_nu", bookId: "b1", name: "Nubank", slug: "nubank", monogram: "Nu", color: "#6A11B3", createdAt: "2026-01-01" },
        ],
        accounts: [
          {
            id: "cc_nu",
            bookId: "b1",
            bankId: "bk_nu",
            name: "Nubank · CC",
            type: "checking",
            initialBalanceCents: 0,
            balanceCents: -20_000,
            projectedBalanceCents: -20_000,
            createdAt: "2026-01-01",
          },
          {
            id: "card_nu",
            bookId: "b1",
            bankId: "bk_nu",
            name: "Nubank · Cartão",
            type: "card",
            initialBalanceCents: 0,
            balanceCents: 0,
            projectedBalanceCents: 0,
            totalDebtCents: 50_000,
            limitCents: 500_000,
            createdAt: "2026-01-01",
          },
        ],
        reserves: [
          {
            id: "res_1",
            bookId: "b1",
            checkingAccountId: "cc_nu",
            name: "Reserva 100% CDI",
            balanceCents: 100_000,
            yieldGainCents: 1_000,
            goalCents: 200_000,
            cdiAnnualPct: 12.15,
            mode: "comum",
            createdAt: "2026-01-01",
          },
        ],
        investments: [
          {
            id: "inv_1",
            bookId: "b1",
            bankId: "bk_nu",
            name: "Tesouro Selic",
            type: "tesouro",
            appliedCents: 80_000,
            currentCents: 85_000,
            yieldGainCents: 5_000,
            createdAt: "2026-01-01",
          },
        ],
        transactions: [],
      },
    });

    assert.ok(view);
    assert.equal(view.checkingTotalCents, -20_000);
    assert.equal(view.reservesTotalCents, 100_000);
    assert.equal(view.investmentsTotalCents, 85_000);
    assert.equal(view.cardDebtTotalCents, 50_000);
    // totalAssetsCents usa Math.max(0, checking) + reserves + investments
    assert.equal(view.totalAssetsCents, 185_000);
    // netBankCents = checking (-20k) + reserves (100k) + investments (85k) - cardDebt (50k) = 115k
    assert.equal(view.netBankCents, 115_000);
  });
});

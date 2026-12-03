import test from "node:test";
import assert from "node:assert/strict";
import {
  computeInvoiceCycleKey,
  computeInvoiceCycleDates,
  resolveInvoiceStatus,
  computeReserveMonthlyGrossYieldCents,
  computeReserveSixMonthProjection,
} from "./domain.js";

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

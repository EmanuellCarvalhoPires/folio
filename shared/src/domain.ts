import type { InvoiceStatus, ReserveMode } from "./types.js";

/**
 * Formata centavos em Real brasileiro (BRL).
 */
export function formatBRL(cents: number, options?: { showPlus?: boolean }): string {
  const sign = cents < 0 ? "- " : options?.showPlus && cents > 0 ? "+ " : "";
  const abs = Math.abs(cents) / 100;
  const formatted = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(abs);
  return `${sign}${formatted}`;
}

/**
 * ADR-0002: Determina em qual ciclo de fatura (YYYY-MM de fechamento) cai um gasto no cartão.
 * Regra: gasto NO dia do fechamento entra na fatura que fecha nesse mesmo dia.
 * Gasto APÓS o dia do fechamento entra na fatura do mês seguinte.
 */
export function computeInvoiceCycleKey(txDateIso: string, closingDay: number): string {
  const [yStr, mStr, dStr] = txDateIso.slice(0, 10).split("-");
  let year = Number(yStr);
  let month = Number(mStr);
  const day = Number(dStr);

  if (day > closingDay) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Calcula início do período, fim (fechamento) e vencimento para um ciclo YYYY-MM.
 */
export function computeInvoiceCycleDates(
  cycleKey: string,
  closingDay: number,
  dueDay: number
): { periodStart: string; periodEnd: string; dueDate: string } {
  const [yStr, mStr] = cycleKey.split("-");
  const year = Number(yStr);
  const month = Number(mStr);

  const clampDay = (y: number, m: number, d: number) => {
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return Math.min(d, lastDay);
  };

  const endDay = clampDay(year, month, closingDay);
  const periodEnd = `${year}-${String(month).padStart(2, "0")}-${String(endDay).padStart(2, "0")}`;

  let prevYear = year;
  let prevMonth = month - 1;
  if (prevMonth < 1) {
    prevMonth = 12;
    prevYear -= 1;
  }
  const prevEnd = new Date(Date.UTC(prevYear, prevMonth - 1, clampDay(prevYear, prevMonth, closingDay)));
  prevEnd.setUTCDate(prevEnd.getUTCDate() + 1);
  const periodStart = prevEnd.toISOString().slice(0, 10);

  let dueYear = year;
  let dueMonth = month;
  if (dueDay <= closingDay) {
    dueMonth += 1;
    if (dueMonth > 12) {
      dueMonth = 1;
      dueYear += 1;
    }
  }
  const dDay = clampDay(dueYear, dueMonth, dueDay);
  const dueDate = `${dueYear}-${String(dueMonth).padStart(2, "0")}-${String(dDay).padStart(2, "0")}`;

  return { periodStart, periodEnd, dueDate };
}

/**
 * Determina o estado efetivo da fatura (se não estiver marcada como paga e já passou do vencimento -> atrasada).
 */
export function resolveInvoiceStatus(
  storedStatus: InvoiceStatus | null | undefined,
  dueDateIso: string,
  todayIso: string
): InvoiceStatus {
  if (storedStatus === "paid") return "paid";
  if (storedStatus === "overdue") return "overdue";
  if (todayIso > dueDateIso) return "overdue";
  return "open";
}

/**
 * Calcula rendimento bruto mensal estimado de uma Reserva (sem IR e sem IOF).
 * Comum = 100% do CDI; Turbo = 115% do CDI.
 */
export function computeReserveMonthlyGrossYieldCents(
  balanceCents: number,
  cdiAnnualPct: number,
  mode: ReserveMode
): number {
  if (balanceCents <= 0 || cdiAnnualPct <= 0) return 0;
  const multiplier = mode === "turbo" ? 1.15 : 1.0;
  const effectiveAnnual = (cdiAnnualPct / 100) * multiplier;
  const monthlyRate = Math.pow(1 + effectiveAnnual, 1 / 12) - 1;
  return Math.round(balanceCents * monthlyRate);
}

/**
 * Projeção composta bruta de 6 meses (sem IR e sem IOF) para exibição no Detalhe da Reserva.
 */
export function computeReserveSixMonthProjection(
  balanceCents: number,
  cdiAnnualPct: number,
  mode: ReserveMode
): { monthOffset: number; balanceCents: number; yieldCents: number }[] {
  const multiplier = mode === "turbo" ? 1.15 : 1.0;
  const effectiveAnnual = (cdiAnnualPct / 100) * multiplier;
  const monthlyRate = Math.pow(1 + effectiveAnnual, 1 / 12) - 1;
  const result: { monthOffset: number; balanceCents: number; yieldCents: number }[] = [];
  let current = balanceCents;
  for (let i = 1; i <= 6; i++) {
    const y = Math.round(current * monthlyRate);
    current += y;
    result.push({ monthOffset: i, balanceCents: current, yieldCents: y });
  }
  return result;
}

export const BANK_PRESETS = {
  nubank: { name: "Nubank", monogram: "Nu", color: "#6A11B3" },
  itau: { name: "Itaú", monogram: "It", color: "#A84400" },
  picpay: { name: "PicPay", monogram: "PP", color: "#0D7D47" },
  mp: { name: "Mercado Pago", monogram: "MP", color: "#0069A8" },
} as const;

import type {
  AccountType,
  InternalTransferOverride,
  InternalTransferScope,
  InvoiceStatus,
  ReserveMode,
  TagUpdateMode,
  TransactionKind,
  TransactionSource,
  TransactionViewScope,
} from "./types.js";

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
 * Converte centavos em número decimal em Reais (2 casas).
 */
export function centsToBRL(cents: number): number {
  return Math.round(cents) / 100;
}

/**
 * Soma ou subtrai meses de uma string YYYY-MM.
 */
export function shiftYearMonth(ym: string, offsetMonths: number): string {
  const [yStr, mStr] = ym.slice(0, 7).split("-");
  const d = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + offsetMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Mês de pagamento (Caixa) de uma fatura: sempre o mês do dueDate oficial (YYYY-MM).
 * Para cartões manuais sem dueDate: se dueDay <= closingDay, mês de fechamento + 1; senão mês de fechamento.
 */
export function computeInvoicePaymentMonth(
  dueDateIso: string | null | undefined,
  cycleKey?: string,
  closingDay?: number,
  dueDay?: number
): string {
  if (dueDateIso && /^\d{4}-\d{2}/.test(dueDateIso)) {
    return dueDateIso.slice(0, 7);
  }
  if (cycleKey && /^\d{4}-\d{2}$/.test(cycleKey)) {
    if (closingDay != null && dueDay != null && dueDay <= closingDay) {
      return shiftYearMonth(cycleKey, 1);
    }
    return cycleKey;
  }
  return "";
}

/**
 * Mês de competência (consumo) de uma fatura: ponto médio da janela [periodStart, periodEnd].
 * Agrupa no mesmo mês todas as faturas cuja maioria dos dias de compra pertence àquele mês,
 * independentemente de o fechamento cair no fim do mês (27/28) ou início do mês seguinte (1/3).
 */
export function computeInvoiceCompetenceMonth(periodStartIso: string, periodEndIso: string): string {
  const startMs = Date.parse(`${periodStartIso.slice(0, 10)}T12:00:00Z`);
  const endMs = Date.parse(`${periodEndIso.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return periodEndIso.slice(0, 7);
  }
  const mid = new Date(Math.floor((startMs + endMs) / 2));
  return `${mid.getUTCFullYear()}-${String(mid.getUTCMonth() + 1).padStart(2, "0")}`;
}

const SALARY_COMPETENCE_REGEX =
  /\b(salario|folha|holerite|remuneracao|pro[- ]?labore|pagamento\s+mensal|vencimentos)\b/;

/**
 * Auto-detecção segura de competência para receitas:
 * - Padrão: 0 (Caixa — mês em que caiu).
 * - Se receita com sinal de salário/folha cair entre os dias 1 e 10, sugere -1 (mês trabalhado anterior).
 * - Valor explícito salvo no registro tem sempre precedência.
 */
export function resolveIncomeCompetenceOffset(tx: {
  kind: TransactionKind;
  date: string;
  description: string;
  bankDescription?: string | null;
  competenceOffsetMonths?: number | null;
}): number {
  if (tx.competenceOffsetMonths != null && Number.isFinite(tx.competenceOffsetMonths)) {
    return tx.competenceOffsetMonths;
  }
  if (tx.kind !== "income") return 0;
  const day = Number(tx.date.slice(8, 10));
  if (!Number.isFinite(day) || day < 1 || day > 10) return 0;
  const norm = normalizeForMatch(tx.bankDescription || tx.description || "");
  return SALARY_COMPETENCE_REGEX.test(norm) ? -1 : 0;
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

export interface InternalTransferCandidate {
  id: string;
  accountId: string;
  kind: TransactionKind;
  amountCents: number;
  date: string;
  description: string;
  bankDescription?: string | null;
  isPix?: boolean;
  source?: TransactionSource;
  internalTransferOverride?: InternalTransferOverride | null;
}

const SYSTEM_TAG_KEYS = new Set(["open-finance", "open_finance"]);

/**
 * Normaliza Etiquetas pessoais de um Lançamento: remove espaços extras, duplicatas (case-insensitive)
 * e marcadores internos de origem ("open-finance" / "open_finance", garantidos via `source`).
 */
export function sanitizeUserTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.replace(/^#+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (SYSTEM_TAG_KEYS.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * Aplica alteração de Etiquetas conforme o modo (`replace`, `add` ou `remove`), preservando limpeza e unicidade.
 */
export function mergeTransactionTags(
  existing: readonly string[],
  incoming: readonly string[],
  mode: TagUpdateMode = "replace"
): string[] {
  const base = sanitizeUserTags(existing);
  const next = sanitizeUserTags(incoming);
  if (mode === "replace") return next;
  if (mode === "add") return sanitizeUserTags([...base, ...next]);
  const removeKeys = new Set(next.map((t) => t.toLowerCase()));
  return base.filter((t) => !removeKeys.has(t.toLowerCase()));
}

function getOfficialBankText(tx: Pick<InternalTransferCandidate, "description" | "bankDescription">): string {
  return tx.bankDescription || tx.description || "";
}

function normalizeForMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

const SAME_BANK_BILL_PAYMENT_REGEX =
  /\b(pagamento\s+((de|da)\s+)?fatura|pagto\s+((de|da)\s+)?fatura|pgto\s+((de|da)\s+)?fatura|fatura\s+((de|do)\s+)?cartao|deb(ito)?\s+aut(omatico)?\s+fatura)\b/;

const SAME_BANK_RESERVE_INVEST_REGEX =
  /\b(aplicacao|resgate)\b.*\b(rdb|cdb|lci|lca|fundo|tesouro|invest|reserva|caixinha|cofrinho|poupanca)\b|\b(guardar\s+dinheiro|dinheiro\s+guardado|resgate\s+dinheiro\s+guardado|transferencia\s+para\s+reserva|resgate\s+de\s+reserva|caixinha)\b/;

const TRANSFER_SIGNAL_REGEX = /\b(pix|ted|doc|transf(erencia)?)\b/;

const OFFSET_SIGNAL_REGEX =
  /\b(reembolso|estorno|devoluc(ao|oes)|reclamac(ao|oes)|cancelad[oa]|debito\s+por\s+divida)\b/;

function hasTransferSignal(tx: InternalTransferCandidate): boolean {
  return Boolean(tx.isPix) || TRANSFER_SIGNAL_REGEX.test(normalizeForMatch(getOfficialBankText(tx)));
}

function hasOffsetSignal(tx: InternalTransferCandidate): boolean {
  return OFFSET_SIGNAL_REGEX.test(normalizeForMatch(getOfficialBankText(tx)));
}

function diffDaysIso(dateA: string, dateB: string): number {
  const msA = Date.parse(`${dateA.slice(0, 10)}T12:00:00Z`);
  const msB = Date.parse(`${dateB.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) return Infinity;
  return Math.abs(msA - msB) / 86_400_000;
}

/**
 * ADR-0009: Classifica lançamentos de conta corrente como transferência interna:
 * - "same_bank": pagamento de fatura ou aplicação/resgate RDB/reserva na própria conta (neutro em todo lugar).
 * - "cross_bank": par 1-para-1 entre contas diferentes do mesmo livro (neutro em Minhas Finanças, visível no banco individual).
 * - Override manual ("internal" | "normal") tem precedência absoluta sobre a detecção automática.
 */
export function classifyInternalTransfers(
  transactions: readonly InternalTransferCandidate[],
  accountTypeById: ReadonlyMap<string, AccountType>,
  maxDayDiff = 2
): Map<string, InternalTransferScope> {
  const result = new Map<string, InternalTransferScope>();
  const debits: InternalTransferCandidate[] = [];
  const credits: InternalTransferCandidate[] = [];

  for (const tx of transactions) {
    result.set(tx.id, "none");

    if (tx.kind === "transfer") continue;

    if (tx.internalTransferOverride === "normal") {
      result.set(tx.id, "none");
      continue;
    }

    if (tx.internalTransferOverride === "internal") {
      result.set(tx.id, "cross_bank");
      continue;
    }

    if (tx.internalTransferOverride === "same_bank") {
      result.set(tx.id, "same_bank");
      continue;
    }

    if (tx.source !== "open_finance") continue;
    if (accountTypeById.get(tx.accountId) !== "checking") continue;

    const norm = normalizeForMatch(getOfficialBankText(tx));
    if (SAME_BANK_BILL_PAYMENT_REGEX.test(norm) || SAME_BANK_RESERVE_INVEST_REGEX.test(norm)) {
      result.set(tx.id, "same_bank");
      continue;
    }

    if (tx.kind === "expense") {
      debits.push(tx);
    } else if (tx.kind === "income") {
      credits.push(tx);
    }
  }

  interface PairCandidate {
    debitId: string;
    creditId: string;
    dayDiff: number;
    dateKey: string;
  }

  // ADR-0010: Anulações na mesma conta (1-para-1, 1-para-2 e 2-para-1 com soma = 0 e sinal de reembolso/estorno/dívida)
  const usedOffsetIds = new Set<string>();
  const debitsByAcc = new Map<string, Array<{ tx: InternalTransferCandidate; hasOffset: boolean }>>();
  const creditsByAcc = new Map<string, Array<{ tx: InternalTransferCandidate; hasOffset: boolean }>>();

  for (const d of debits) {
    const arr = debitsByAcc.get(d.accountId) ?? [];
    arr.push({ tx: d, hasOffset: hasOffsetSignal(d) });
    debitsByAcc.set(d.accountId, arr);
  }
  for (const c of credits) {
    const arr = creditsByAcc.get(c.accountId) ?? [];
    arr.push({ tx: c, hasOffset: hasOffsetSignal(c) });
    creditsByAcc.set(c.accountId, arr);
  }

  for (const [accId, accDebits] of debitsByAcc.entries()) {
    const accCredits = creditsByAcc.get(accId);
    if (!accCredits || accCredits.length === 0) continue;

    // 1-para-1 na mesma conta
    const oneToOne: Array<{ debitId: string; creditId: string; dayDiff: number; dateKey: string }> = [];
    for (const d of accDebits) {
      for (const c of accCredits) {
        if (d.tx.amountCents !== c.tx.amountCents) continue;
        if (!d.hasOffset && !c.hasOffset) continue;
        const dayDiff = diffDaysIso(d.tx.date, c.tx.date);
        if (dayDiff > maxDayDiff) continue;
        oneToOne.push({ debitId: d.tx.id, creditId: c.tx.id, dayDiff, dateKey: d.tx.date });
      }
    }
    oneToOne.sort((a, b) => a.dayDiff - b.dayDiff || a.dateKey.localeCompare(b.dateKey));
    for (const p of oneToOne) {
      if (usedOffsetIds.has(p.debitId) || usedOffsetIds.has(p.creditId)) continue;
      usedOffsetIds.add(p.debitId);
      usedOffsetIds.add(p.creditId);
      result.set(p.debitId, "offset");
      result.set(p.creditId, "offset");
    }

    // 1 crédito <-> 2 débitos na mesma conta (ex.: principal + tarifa)
    const remDebits = accDebits.filter((d) => !usedOffsetIds.has(d.tx.id));
    const remCredits = accCredits.filter((c) => !usedOffsetIds.has(c.tx.id));
    const oneToTwo: Array<{ creditId: string; d1Id: string; d2Id: string; maxDiff: number; dateKey: string }> = [];
    for (const c of remCredits) {
      for (let i = 0; i < remDebits.length; i++) {
        const d1 = remDebits[i];
        if (d1.tx.amountCents >= c.tx.amountCents) continue;
        const diffC1 = diffDaysIso(c.tx.date, d1.tx.date);
        if (diffC1 > maxDayDiff) continue;
        const needed = c.tx.amountCents - d1.tx.amountCents;
        for (let j = i + 1; j < remDebits.length; j++) {
          const d2 = remDebits[j];
          if (d2.tx.amountCents !== needed) continue;
          const diffC2 = diffDaysIso(c.tx.date, d2.tx.date);
          const diff12 = diffDaysIso(d1.tx.date, d2.tx.date);
          if (diffC2 > maxDayDiff || diff12 > maxDayDiff) continue;
          const validSignal =
            (d1.hasOffset && d2.hasOffset) || (c.hasOffset && (d1.hasOffset || d2.hasOffset));
          if (!validSignal) continue;
          oneToTwo.push({
            creditId: c.tx.id,
            d1Id: d1.tx.id,
            d2Id: d2.tx.id,
            maxDiff: Math.max(diffC1, diffC2, diff12),
            dateKey: c.tx.date,
          });
        }
      }
    }
    oneToTwo.sort((a, b) => a.maxDiff - b.maxDiff || a.dateKey.localeCompare(b.dateKey));
    for (const m of oneToTwo) {
      if (usedOffsetIds.has(m.creditId) || usedOffsetIds.has(m.d1Id) || usedOffsetIds.has(m.d2Id)) continue;
      usedOffsetIds.add(m.creditId);
      usedOffsetIds.add(m.d1Id);
      usedOffsetIds.add(m.d2Id);
      result.set(m.creditId, "offset");
      result.set(m.d1Id, "offset");
      result.set(m.d2Id, "offset");
    }

    // 2 créditos <-> 1 débito na mesma conta (simétrico)
    const remDebits2 = accDebits.filter((d) => !usedOffsetIds.has(d.tx.id));
    const remCredits2 = accCredits.filter((c) => !usedOffsetIds.has(c.tx.id));
    const twoToOne: Array<{ debitId: string; c1Id: string; c2Id: string; maxDiff: number; dateKey: string }> = [];
    for (const d of remDebits2) {
      for (let i = 0; i < remCredits2.length; i++) {
        const c1 = remCredits2[i];
        if (c1.tx.amountCents >= d.tx.amountCents) continue;
        const diffD1 = diffDaysIso(d.tx.date, c1.tx.date);
        if (diffD1 > maxDayDiff) continue;
        const needed = d.tx.amountCents - c1.tx.amountCents;
        for (let j = i + 1; j < remCredits2.length; j++) {
          const c2 = remCredits2[j];
          if (c2.tx.amountCents !== needed) continue;
          const diffD2 = diffDaysIso(d.tx.date, c2.tx.date);
          const diff12 = diffDaysIso(c1.tx.date, c2.tx.date);
          if (diffD2 > maxDayDiff || diff12 > maxDayDiff) continue;
          const validSignal =
            (c1.hasOffset && c2.hasOffset) || (d.hasOffset && (c1.hasOffset || c2.hasOffset));
          if (!validSignal) continue;
          twoToOne.push({
            debitId: d.tx.id,
            c1Id: c1.tx.id,
            c2Id: c2.tx.id,
            maxDiff: Math.max(diffD1, diffD2, diff12),
            dateKey: d.tx.date,
          });
        }
      }
    }
    twoToOne.sort((a, b) => a.maxDiff - b.maxDiff || a.dateKey.localeCompare(b.dateKey));
    for (const m of twoToOne) {
      if (usedOffsetIds.has(m.debitId) || usedOffsetIds.has(m.c1Id) || usedOffsetIds.has(m.c2Id)) continue;
      usedOffsetIds.add(m.debitId);
      usedOffsetIds.add(m.c1Id);
      usedOffsetIds.add(m.c2Id);
      result.set(m.debitId, "offset");
      result.set(m.c1Id, "offset");
      result.set(m.c2Id, "offset");
    }
  }

  // ADR-0009: Pareamento 1-para-1 entre contas diferentes do mesmo livro (cross_bank)
  const crossDebits = debits.filter((d) => !usedOffsetIds.has(d.id));
  const creditsWithSignal = credits
    .filter((c) => !usedOffsetIds.has(c.id))
    .map((c) => ({ tx: c, hasSignal: hasTransferSignal(c) }));
  const pairs: PairCandidate[] = [];
  for (const d of crossDebits) {
    const dHasSignal = hasTransferSignal(d);
    for (const { tx: c, hasSignal: cHasSignal } of creditsWithSignal) {
      if (d.accountId === c.accountId) continue;
      if (d.amountCents !== c.amountCents) continue;
      const dayDiff = diffDaysIso(d.date, c.date);
      if (dayDiff > maxDayDiff) continue;
      if (!dHasSignal && !cHasSignal) continue;
      pairs.push({ debitId: d.id, creditId: c.id, dayDiff, dateKey: d.date });
    }
  }

  pairs.sort((a, b) => a.dayDiff - b.dayDiff || a.dateKey.localeCompare(b.dateKey));

  const usedDebits = new Set<string>();
  const usedCredits = new Set<string>();
  for (const p of pairs) {
    if (usedDebits.has(p.debitId) || usedCredits.has(p.creditId)) continue;
    usedDebits.add(p.debitId);
    usedCredits.add(p.creditId);
    result.set(p.debitId, "cross_bank");
    result.set(p.creditId, "cross_bank");
  }

  return result;
}

/**
 * ADR-0009: Indica se um lançamento deve ficar fora de Receitas/Despesas (indo para Transferências)
 * na visão informada ("all" = Minhas Finanças, "bank" = banco individual).
 */
export function isTransactionNeutralizedInView(
  tx: { kind: TransactionKind; internalTransferScope?: InternalTransferScope },
  viewScope: TransactionViewScope
): boolean {
  if (tx.kind === "transfer") return true;
  if (tx.internalTransferScope === "same_bank" || tx.internalTransferScope === "offset") return true;
  if (tx.internalTransferScope === "cross_bank") return viewScope === "all";
  return false;
}

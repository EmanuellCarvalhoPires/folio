import {
  computeInvoiceCycleKey,
  type AccountType,
  type InvestmentType,
  type ReserveMode,
  type Transaction,
  type TransactionKind,
} from "@folio/shared";
import { sha256 } from "./auth.js";

// === PORT DE RELÓGIO (Categoria 4: não-determinismo de ambiente — ≥2 Adapters reais) ===

export interface ClockPort {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export const systemClock: ClockPort = {
  now: () => new Date(),
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};

// === INTERFACE DA SEAM ENTRE OPEN FINANCE E LEDGER (2 ENTRY POINTS) ===

export interface OpenFinanceAccountRef {
  readonly bookId: string;
  readonly accountId: string;
}

export interface OpenFinanceTargetAccount {
  readonly bookId: string;
  readonly bookName: string;
  readonly bankId: string | null;
  readonly accountId: string;
  readonly accountName: string;
  readonly accountType: AccountType;
}

export interface OpenFinanceBillInput {
  readonly externalBillId: string;
  readonly dueDate: string; // YYYY-MM-DD
  readonly totalCents: number;
  readonly minimumPaymentCents?: number | null;
}

export interface OpenFinanceTransactionInput {
  readonly externalId: string; // ex.: "pluggy:<id>"
  readonly date: string; // YYYY-MM-DD
  readonly description: string;
  /** Sempre >= 0; valores <= 0 são ignorados. */
  readonly amountCents: number;
  readonly direction: "debit" | "credit";
  readonly status: "posted" | "pending";
  readonly isPix: boolean;
  /** Sinalização do provedor de que o crédito no Cartão representa pagamento de Fatura. */
  readonly isCardBillPayment?: boolean;
  readonly cardMeta?: {
    readonly billId?: string | null;
    readonly billForecastMonth?: string | null; // YYYY-MM
    readonly installmentNumber?: number | null;
    readonly installmentTotal?: number | null;
  } | null;
}

export interface OpenFinanceCardMetadataInput {
  readonly limitCents?: number | null;
  readonly closingDay?: number | null;
  readonly dueDay?: number | null;
  readonly last4?: string | null;
}

export interface OpenFinanceAccountSnapshot {
  readonly bookId: string;
  readonly accountId: string;
  readonly externalAccountId: string;
  readonly externalAccountName: string;
  /** Saldo real da Conta corrente ou saldo reportado do Cartão, em centavos. */
  readonly reportedBalanceCents: number;
  readonly cardMeta?: OpenFinanceCardMetadataInput | null;
  /**
   * undefined = conector não retornou Faturas (preserva open_finance_bills existentes).
   * array     = Faturas oficiais coletadas para upsert.
   */
  readonly bills?: readonly OpenFinanceBillInput[];
  readonly transactions: readonly OpenFinanceTransactionInput[];
  /** Default = true (projeta Recorrências 6 meses à frente). */
  readonly projectRecurrences?: boolean;
}

export interface OpenFinancePositionInput {
  readonly externalPositionId: string;
  readonly name: string;
  readonly code?: string | null;
  readonly type: string;
  readonly subtype?: string | null;
  readonly issuer?: string | null;
  readonly status: string;
  readonly grossCents: number;
  readonly appliedCents: number;
  readonly rate?: number | null;
  readonly rateType?: string | null;
  readonly fixedAnnualRate?: number | null;
  readonly issueDate?: string | null;
  readonly gracePeriodDate?: string | null;
}

export interface OpenFinanceItemPositionsSnapshot {
  readonly externalItemId: string;
  readonly mappedAccounts: readonly OpenFinanceAccountRef[];
  /**
   * Presença deste snapshot no array significa que /investments foi coletado com sucesso
   * (positions = [] poda Reservas/Investimentos source = 'open_finance' resgatados).
   * Quando /investments não está disponível ou falhou, omita o item de `itemPositions`.
   */
  readonly positions: readonly OpenFinancePositionInput[];
}

export interface OpenFinanceSyncPayload {
  readonly userId: string;
  readonly syncedAt?: string;
  readonly accounts: readonly OpenFinanceAccountSnapshot[];
  readonly itemPositions?: readonly OpenFinanceItemPositionsSnapshot[];
  readonly revokedExternalIds?: readonly string[];
}

export type OpenFinanceAccountOutcomeStatus = "synced" | "not_found" | "type_mismatch";

export interface OpenFinanceAccountOutcome {
  readonly bookId: string;
  readonly accountId: string;
  readonly externalAccountId: string;
  readonly status: OpenFinanceAccountOutcomeStatus;
  readonly importedCount: number;
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly reconciledForecastCount: number;
  readonly error?: string;
}

export interface OpenFinanceApplyResult {
  readonly syncedAt: string;
  readonly syncedAccounts: number;
  readonly importedCount: number;
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly deletedCount: number;
  readonly reconciledForecastCount: number;
  readonly touchedBookIds: readonly string[];
  readonly accountOutcomes: readonly OpenFinanceAccountOutcome[];
  readonly errors: readonly string[];
}

/**
 * Seam de domínio exposta pelo Module Ledger para ingestão de Open Finance (2 entry points).
 * Substitui reconcileOpenFinanceAccount e elimina acesso SQL direto de pluggy.ts às tabelas do Livro.
 */
export interface LedgerOpenFinanceSeam {
  applyOpenFinanceSync(payload: OpenFinanceSyncPayload): Promise<OpenFinanceApplyResult>;
  inspectOpenFinanceTargets(
    userId: string,
    refs?: readonly OpenFinanceAccountRef[]
  ): Promise<readonly OpenFinanceTargetAccount[]>;
}

// === NÚCLEO IN-PROCESS PURO (ZERO I/O, TESTÁVEL DIRETAMENTE) ===

export function shiftYearMonthNum(year: number, month: number, deltaMonths: number): string {
  const total = year * 12 + (month - 1) + deltaMonths;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function diffYearMonths(ymA: string, ymB: string): number {
  const [yA, mA] = ymA.slice(0, 7).split("-").map(Number);
  const [yB, mB] = ymB.slice(0, 7).split("-").map(Number);
  return yA * 12 + (mA - 1) - (yB * 12 + (mB - 1));
}

export function clampDateInYearMonth(ym: string, day: number): string {
  const [y, m] = ym.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamped = Math.min(Math.max(1, day), lastDay);
  return `${y}-${String(m).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`;
}

export function addDaysIso(baseDate: Date, deltaDays: number): string {
  const d = new Date(baseDate.getTime() + deltaDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/**
 * Resolve fechamento e vencimento efetivos do Cartão combinando estado atual e metadados remotos.
 * Pluggy/Open Finance BR frequentemente envia balanceCloseDate = null; estima 7 dias antes do vencimento.
 */
export function resolveEffectiveCardDates(
  currentClosing: number | null | undefined,
  currentDue: number | null | undefined,
  remoteClosing: number | null | undefined,
  remoteDue: number | null | undefined
): { closingDay: number; dueDay: number } {
  const dueDay = remoteDue ?? currentDue ?? 17;
  let closingDay: number;
  if (remoteClosing != null) {
    closingDay = remoteClosing;
  } else if (currentClosing == null || (remoteDue != null && remoteDue !== currentDue)) {
    closingDay = ((dueDay - 7 - 1 + 30) % 30) + 1;
  } else {
    closingDay = currentClosing;
  }
  return { closingDay, dueDay };
}

export function resolveCardMetadataUpdate(
  current: {
    limitCents: number | null;
    closingDay: number | null;
    dueDay: number | null;
    last4: string | null;
  },
  remote?: OpenFinanceCardMetadataInput | null
): {
  limitCents: number | null;
  closingDay: number | null;
  dueDay: number | null;
  last4: string | null;
} {
  const nextLimit =
    remote?.limitCents != null && remote.limitCents > 0 ? remote.limitCents : current.limitCents ?? null;
  const nextDue = remote?.dueDay != null ? remote.dueDay : current.dueDay ?? null;

  let nextClosing: number | null;
  if (remote?.closingDay != null) {
    nextClosing = remote.closingDay;
  } else if (
    nextDue != null &&
    (current.closingDay == null || (remote?.dueDay != null && remote.dueDay !== current.dueDay))
  ) {
    nextClosing = ((nextDue - 7 - 1 + 30) % 30) + 1;
  } else {
    nextClosing = current.closingDay ?? null;
  }

  const cleanLast4 = remote?.last4 ? remote.last4.replace(/\D/g, "").slice(-4) : "";
  const nextLast4 =
    cleanLast4.length === 4 && (!current.last4 || current.last4 === "0000")
      ? cleanLast4
      : current.last4 ?? null;

  return {
    limitCents: nextLimit,
    closingDay: nextClosing,
    dueDay: nextDue,
    last4: nextLast4,
  };
}

export function computeCycleKeyFromBillDueDate(dueDateIso: string, closingDay: number, dueDay: number): string {
  const [yStr, mStr] = dueDateIso.slice(0, 10).split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  return dueDay <= closingDay ? shiftYearMonthNum(y, m, -1) : `${y}-${String(m).padStart(2, "0")}`;
}

export function computePaymentCycleKey(paymentDateIso: string, closingDay: number, dueDay: number): string {
  const [yStr, mStr, dStr] = paymentDateIso.slice(0, 10).split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (dueDay <= closingDay) {
    return d <= closingDay ? shiftYearMonthNum(y, m, -1) : `${y}-${String(m).padStart(2, "0")}`;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}

export interface ResolvedOfficialBill {
  readonly externalBillId: string;
  readonly cycleKey: string;
  readonly dueDate: string;
  readonly totalCents: number;
  readonly minimumPaymentCents: number | null;
}

export function resolveOfficialBills(
  bills: readonly OpenFinanceBillInput[],
  closingDay: number,
  dueDay: number
): ResolvedOfficialBill[] {
  const out: ResolvedOfficialBill[] = [];
  for (const bill of bills) {
    if (!bill.externalBillId || !bill.dueDate) continue;
    const dueDate = bill.dueDate.slice(0, 10);
    out.push({
      externalBillId: bill.externalBillId,
      cycleKey: computeCycleKeyFromBillDueDate(dueDate, closingDay, dueDay),
      dueDate,
      totalCents: Math.round(bill.totalCents),
      minimumPaymentCents: bill.minimumPaymentCents != null ? Math.round(bill.minimumPaymentCents) : null,
    });
  }
  return out;
}

/**
 * Auto-detecta o deslocamento de billForecastMonth por Banco (ex.: Nubank/PicPay = 0, Mercado Pago = -1).
 */
export function detectBillForecastDeltaMonths(
  transactions: readonly OpenFinanceTransactionInput[],
  billCycleByBillId: ReadonlyMap<string, string>
): number | null {
  for (const tx of transactions) {
    const bId = tx.cardMeta?.billId;
    const bForecast = tx.cardMeta?.billForecastMonth;
    if (bId && bForecast && /^\d{4}-\d{2}$/.test(bForecast) && billCycleByBillId.has(bId)) {
      return diffYearMonths(billCycleByBillId.get(bId)!, bForecast);
    }
  }
  return null;
}

export function resolveCardTransactionCycleKey(params: {
  tx: OpenFinanceTransactionInput;
  dateIso: string;
  amountCents: number;
  isPayment: boolean;
  closingDay: number;
  dueDay: number;
  billCycleByBillId: ReadonlyMap<string, string>;
  cardBillsList: readonly ResolvedOfficialBill[];
  forecastDeltaMonths: number | null;
}): string {
  const { tx, dateIso, amountCents, isPayment, closingDay, dueDay, billCycleByBillId, cardBillsList, forecastDeltaMonths } =
    params;

  const bId = tx.cardMeta?.billId;
  if (bId && billCycleByBillId.has(bId)) {
    return billCycleByBillId.get(bId)!;
  }

  if (isPayment) {
    // Pagamentos sem billId: associa à Fatura oficial com vencimento próximo (-5d .. +20d) e valor compatível
    const payMs = Date.parse(`${dateIso}T12:00:00Z`);
    const exactMatch = cardBillsList.find((b) => {
      const dueMs = Date.parse(`${b.dueDate}T12:00:00Z`);
      const diffDays = (dueMs - payMs) / 86_400_000;
      return diffDays >= -5 && diffDays <= 20 && Math.abs(b.totalCents - amountCents) <= 100;
    });
    if (exactMatch) return exactMatch.cycleKey;

    const nearBill = cardBillsList.find((b) => {
      const dueMs = Date.parse(`${b.dueDate}T12:00:00Z`);
      const diffDays = (dueMs - payMs) / 86_400_000;
      return diffDays >= -5 && diffDays <= 15;
    });
    if (nearBill) return nearBill.cycleKey;

    return computePaymentCycleKey(dateIso, closingDay, dueDay);
  }

  const bForecast = tx.cardMeta?.billForecastMonth;
  if (bForecast && /^\d{4}-\d{2}$/.test(bForecast)) {
    if (forecastDeltaMonths !== null) {
      const [fy, fm] = bForecast.split("-").map(Number);
      return shiftYearMonthNum(fy, fm, forecastDeltaMonths);
    }
    return computeCycleKeyFromBillDueDate(`${bForecast}-01`, closingDay, dueDay);
  }

  return computeInvoiceCycleKey(dateIso, closingDay);
}

export interface ClassifiedExternalTransaction {
  readonly externalId: string;
  readonly kind: TransactionKind;
  readonly transferSubtype: "invoice_payment" | null;
  readonly destinationAccountId: string | null;
  readonly refundOfTxId: "open_finance_credit" | null;
  readonly invoiceCycleKey: string | null;
  readonly status: "realized" | "pending";
  readonly description: string;
  readonly amountCents: number;
  readonly date: string;
  readonly isPix: boolean;
  readonly installmentNumber: number | null;
  readonly installmentTotal: number | null;
}

export function classifyOpenFinanceTransaction(params: {
  tx: OpenFinanceTransactionInput;
  accountId: string;
  accountType: AccountType;
  closingDay: number;
  dueDay: number;
  billCycleByBillId: ReadonlyMap<string, string>;
  cardBillsList: readonly ResolvedOfficialBill[];
  forecastDeltaMonths: number | null;
  fallbackDateIso: string;
}): ClassifiedExternalTransaction | null {
  const { tx, accountId, accountType, closingDay, dueDay, billCycleByBillId, cardBillsList, forecastDeltaMonths, fallbackDateIso } =
    params;

  const amountCents = Math.round(Math.abs(tx.amountCents));
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return null;
  }

  const date = (tx.date || fallbackDateIso).slice(0, 10);
  const description = (tx.description || "Lançamento Open Finance").trim();
  const status: "realized" | "pending" = tx.status === "pending" ? "pending" : "realized";
  const isCredit = tx.direction === "credit";

  let kind: TransactionKind = isCredit ? "income" : "expense";
  let transferSubtype: "invoice_payment" | null = null;
  let destinationAccountId: string | null = null;
  let invoiceCycleKey: string | null = null;
  let refundOfTxId: "open_finance_credit" | null = null;

  if (accountType === "card") {
    if (!isCredit) {
      kind = "expense";
      invoiceCycleKey = resolveCardTransactionCycleKey({
        tx,
        dateIso: date,
        amountCents,
        isPayment: false,
        closingDay,
        dueDay,
        billCycleByBillId,
        cardBillsList,
        forecastDeltaMonths,
      });
    } else if (tx.isCardBillPayment) {
      // Pagamento de Fatura no Cartão: abate dívida sem inflar Receitas nem debitar Conta corrente em dobro
      kind = "transfer";
      transferSubtype = "invoice_payment";
      destinationAccountId = accountId;
      invoiceCycleKey = resolveCardTransactionCycleKey({
        tx,
        dateIso: date,
        amountCents,
        isPayment: true,
        closingDay,
        dueDay,
        billCycleByBillId,
        cardBillsList,
        forecastDeltaMonths,
      });
    } else {
      // Estorno/crédito no Cartão: reduz despesa e Fatura sem inflar Receitas
      kind = "income";
      refundOfTxId = "open_finance_credit";
      invoiceCycleKey = resolveCardTransactionCycleKey({
        tx,
        dateIso: date,
        amountCents,
        isPayment: false,
        closingDay,
        dueDay,
        billCycleByBillId,
        cardBillsList,
        forecastDeltaMonths,
      });
    }
  }

  return {
    externalId: tx.externalId,
    kind,
    transferSubtype,
    destinationAccountId,
    refundOfTxId,
    invoiceCycleKey,
    status,
    description,
    amountCents,
    date,
    isPix: Boolean(tx.isPix),
    installmentNumber: tx.cardMeta?.installmentNumber ?? null,
    installmentTotal: tx.cardMeta?.installmentTotal ?? null,
  };
}

// === AUTO-RECONCILIAÇÃO PREVISTO × OFICIAL ===

function tokenizeNormalized(text: string): Set<string> {
  return new Set(
    text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2)
  );
}

/**
 * Seleciona o Lançamento previsto manual/IA mais compatível com o Lançamento real do Open Finance.
 * Critério: ±R$ 0,10 e ±1 dia, desempatando por overlap de tokens → menor diferença de valor → menor diferença de dias.
 */
export function selectForecastReconciliationCandidate<T extends Pick<Transaction, "id" | "date" | "amountCents" | "description">>(
  incoming: { date: string; amountCents: number; description: string },
  candidates: readonly T[],
  opts?: { maxAmountDiffCents?: number; maxDayDiff?: number }
): T | null {
  const maxAmountDiff = opts?.maxAmountDiffCents ?? 10;
  const maxDayDiff = opts?.maxDayDiff ?? 1;
  const targetMs = Date.parse(`${incoming.date.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(targetMs)) return null;

  const realTokens = tokenizeNormalized(incoming.description);
  const scored = candidates
    .map((candidate) => {
      const amountDiff = Math.abs(candidate.amountCents - incoming.amountCents);
      const cMs = Date.parse(`${candidate.date.slice(0, 10)}T12:00:00Z`);
      const dayDiff = Number.isFinite(cMs) ? Math.abs(targetMs - cMs) / 86_400_000 : Infinity;
      const cTokens = tokenizeNormalized(candidate.description || "");
      let overlap = 0;
      for (const tok of cTokens) {
        if (realTokens.has(tok)) overlap += 1;
      }
      return { candidate, amountDiff, dayDiff, overlap };
    })
    .filter((item) => item.amountDiff <= maxAmountDiff && item.dayDiff <= maxDayDiff)
    .sort((a, b) => b.overlap - a.overlap || a.amountDiff - b.amountDiff || a.dayDiff - b.dayDiff);

  return scored[0]?.candidate ?? null;
}

// === PROJEÇÃO DE RECORRÊNCIAS (6 MESES) ===

const NON_RECURRING_NOISE_REGEX =
  /\b(pix|transfer[eê]ncia|pagamento\s+de\s+fatura|pagamento\s+recebido|juros|multa|iof|aplica[çc][aã]o|compra\s+de\s+renda|resgate|saque|uber|99\s*ride|99food|ifood|ifd\*|restaurante|supermercado|mercado\b|farm[aá]cia|drogaria|posto\b|par[oó]quia|lojas\s+americanas|biscoito|barbear\w*|mc\s*donalds|padaria|lanchonete|rappi|raia\d+)\b/i;

const KNOWN_RECURRING_REGEX =
  /\b(seguro|seguroproteca|melimais|youtube\s*premium|youtubepremium|google\*?one|spotify|netflix|disney|hbo|globoplay|amazon\s*prime|icloud|apple\.com\/bill|chatgpt|openai|claude|anthropic|grok\s*xai|game\s*pass|playstation|assinatura|mensalidade)\b/i;

export function normalizeRecurringKey(desc: string): string {
  const lower = desc
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/seguro\s+cartao/.test(lower)) return "seguro cartao";
  if (/seguroproteca/.test(lower)) return "seguroproteca";
  if (/google\*?one|google\s+one|g1ai101m/.test(lower)) return "google one";
  if (/youtubepremium|youtube\s+premium/.test(lower)) return "youtube premium";
  if (/melimais/.test(lower)) return "melimais";
  if (/spotify/.test(lower)) return "spotify";
  return lower.replace(/\d{2}\/\d{2}/g, "").replace(/\s+/g, " ").trim();
}

export interface RealExpenseObservation {
  readonly description: string;
  readonly amountCents: number;
  readonly date: string; // YYYY-MM-DD
  readonly invoiceCycleKey: string | null;
}

export interface PlannedRecurringProjection {
  readonly externalId: string;
  readonly recurrenceGroupId: string;
  readonly description: string;
  readonly amountCents: number;
  readonly date: string;
  readonly invoiceCycleKey: string | null;
}

/**
 * Calcula as projeções futuras de Recorrência (6 meses à frente) a partir dos Lançamentos reais
 * da conta, respeitando as séries encerradas pelo usuário (`suppressedByGroupId`).
 */
export function planRecurringExpenseProjections(params: {
  accountId: string;
  accountType: AccountType;
  closingDay: number;
  nowDate: Date;
  realExpenses: readonly RealExpenseObservation[];
  suppressedByGroupId: ReadonlyMap<string, string>;
}): PlannedRecurringProjection[] {
  const { accountId, accountType, closingDay, nowDate, realExpenses, suppressedByGroupId } = params;
  if (realExpenses.length === 0) return [];

  const todayIso = nowDate.toISOString().slice(0, 10);
  const cutoff130 = addDaysIso(nowDate, -130);
  const cutoff45 = addDaysIso(nowDate, -45);
  const todayYm = todayIso.slice(0, 7);
  const [todayY, todayM] = todayYm.split("-").map(Number);

  interface SeriesEntry {
    description: string;
    amountCents: number;
    date: string;
    ym: string;
    cycleKey: string | null;
  }

  const bySeries = new Map<string, SeriesEntry[]>();
  for (const row of realExpenses) {
    const desc = (row.description || "").trim();
    if (!desc || NON_RECURRING_NOISE_REGEX.test(desc)) continue;
    const normKey = normalizeRecurringKey(desc);
    if (!normKey || normKey.length < 3) continue;
    const date = row.date.slice(0, 10);
    const list = bySeries.get(normKey) ?? [];
    list.push({
      description: desc,
      amountCents: row.amountCents,
      date,
      ym: date.slice(0, 7),
      cycleKey: row.invoiceCycleKey,
    });
    bySeries.set(normKey, list);
  }

  const horizonEndYm = shiftYearMonthNum(todayY, todayM, 6);
  const projections: PlannedRecurringProjection[] = [];

  for (const [normKey, entries] of bySeries.entries()) {
    entries.sort((a, b) => b.date.localeCompare(a.date));
    const latest = entries[0];
    const recentEntries = entries.filter((e) => e.date >= cutoff130);
    const distinctMonths = new Set(recentEntries.map((e) => e.ym));
    const isKnownKeyword = KNOWN_RECURRING_REGEX.test(latest.description) || KNOWN_RECURRING_REGEX.test(normKey);

    // Regra A: apareceu em >= 2 meses distintos nos últimos 130 dias, ~1x/mês, valor consistente (±15%)
    let qualifiesByPattern = false;
    if (distinctMonths.size >= 2 && recentEntries.length <= distinctMonths.size + 1) {
      const prevOtherMonth = recentEntries.find((e) => e.ym !== latest.ym);
      if (prevOtherMonth) {
        const diffRatio =
          Math.abs(latest.amountCents - prevOtherMonth.amountCents) /
          Math.max(1, Math.max(latest.amountCents, prevOtherMonth.amountCents));
        if (diffRatio <= 0.15) {
          qualifiesByPattern = true;
        }
      }
    }

    // Regra B: assinatura/seguro explícito com cobrança recente (últimos 45 dias)
    const qualifiesByKeyword = isKnownKeyword && latest.date >= cutoff45;
    if (!qualifiesByPattern && !qualifiesByKeyword) continue;

    const recGroupId = computeOpenFinanceRecurrenceGroupId(accountId, latest.description);
    const seriesHash = recGroupId.slice(`rec_of:${accountId}:`.length);
    const suppressedDate = suppressedByGroupId.get(recGroupId);
    // Se o usuário encerrou esta Recorrência e não houve cobrança real posterior, não reprojeta
    if (suppressedDate && latest.date <= suppressedDate) continue;

    const anchorDay = Number(latest.date.slice(8, 10)) || 1;
    const realMonths = new Set(entries.map((e) => e.ym));
    const realCycles = new Set(entries.map((e) => e.cycleKey).filter(Boolean) as string[]);

    const startYm = todayYm;
    const totalSteps = Math.max(6, diffYearMonths(horizonEndYm, startYm));
    const [sY, sM] = startYm.split("-").map(Number);

    for (let step = 0; step <= totalSteps; step++) {
      const targetYm = shiftYearMonthNum(sY, sM, step);
      const projDate = clampDateInYearMonth(targetYm, anchorDay);
      const projCycleKey = accountType === "card" ? computeInvoiceCycleKey(projDate, closingDay) : null;
      const alreadyHasReal =
        realMonths.has(targetYm) || (projCycleKey != null && realCycles.has(projCycleKey));

      if (alreadyHasReal || projDate <= latest.date || projDate < todayIso) {
        continue;
      }

      projections.push({
        externalId: `pluggy_rec:${accountId}:${seriesHash}:${targetYm}`,
        recurrenceGroupId: recGroupId,
        description: latest.description,
        amountCents: latest.amountCents,
        date: projDate,
        invoiceCycleKey: projCycleKey,
      });
    }
  }

  return projections;
}

// === CLASSIFICAÇÃO DE RESERVAS VS INVESTIMENTOS (GLOSSARY.md: sempre "Reserva", nunca "Caixinha") ===

export function mapExternalInvestmentType(type: string, subtype?: string | null): InvestmentType {
  const t = String(type || "").toUpperCase();
  const st = String(subtype || "").toUpperCase();
  if (st === "TREASURY" || st.includes("TESOURO")) return "tesouro";
  if (st === "LCI" || st === "LCA") return "lci_lca";
  if (st === "REAL_ESTATE_FUND" || st === "FII") return "fiis";
  if (t === "MUTUAL_FUND" || t === "ETF" || st.includes("FUND")) return "fundos";
  if (t === "EQUITY" || st === "STOCK" || st === "BDR") return "acoes";
  if (t === "CRYPTO" || st.includes("CRYPTO")) return "cripto";
  if (t === "FIXED_INCOME" || st === "CDB" || st === "RDB" || st === "CRI" || st === "CRA" || st === "DEBENTURES") {
    return "cdb";
  }
  return "outros";
}

export function isLiquidBankReservePosition(pos: OpenFinancePositionInput): boolean {
  const t = String(pos.type || "").toUpperCase();
  const st = String(pos.subtype || "").toUpperCase();
  if (t !== "FIXED_INCOME" && st !== "CDB" && st !== "RDB") return false;
  if (st !== "CDB" && st !== "RDB") return false;
  const hay = `${pos.name || ""} ${pos.issuer || ""}`.toUpperCase();
  // Detecta produtos bancários de liquidez diária (incluindo nomenclaturas de emissores externos)
  const isBankReserveIssuer = /NU FINANCEIRA|NU PAGAMENTOS|CAIXINHA|COFRINHO|PORQUINHO|RESERVA|PICPAY|MERCADO PAGO/.test(
    hay
  );
  const hasDailyLiquidityCdi =
    String(pos.rateType || "").toUpperCase() === "CDI" &&
    Boolean(pos.gracePeriodDate && pos.issueDate && pos.gracePeriodDate.slice(0, 10) === pos.issueDate.slice(0, 10));
  return isBankReserveIssuer || hasDailyLiquidityCdi;
}

export interface DesiredOpenFinanceReserve {
  readonly externalId: string;
  readonly name: string;
  readonly balanceCents: number;
  readonly yieldGainCents: number;
  readonly mode: ReserveMode;
}

export interface DesiredOpenFinanceInvestment {
  readonly externalId: string;
  readonly name: string;
  readonly type: InvestmentType;
  readonly appliedCents: number;
  readonly currentCents: number;
  readonly yieldGainCents: number;
  readonly yieldInfo: string | null;
}

export function classifyExternalPositions(params: {
  externalItemId: string;
  hasCheckingAccount: boolean;
  positions: readonly OpenFinancePositionInput[];
}): {
  reserves: DesiredOpenFinanceReserve[];
  investments: DesiredOpenFinanceInvestment[];
} {
  const { externalItemId, hasCheckingAccount, positions } = params;
  const reserveGroups = new Map<
    string,
    { rate: number | null; rateType: string; grossCents: number; appliedCents: number; customName: string | null }
  >();
  const investments: DesiredOpenFinanceInvestment[] = [];

  for (const pos of positions) {
    if (!pos.externalPositionId) continue;
    const grossCents = Math.round(pos.grossCents);
    const isActive = String(pos.status || "").toUpperCase() === "ACTIVE" && grossCents > 0;
    if (!isActive) continue;

    const appliedCents = Math.round(pos.appliedCents);

    if (isLiquidBankReservePosition(pos) && hasCheckingAccount) {
      const rate = pos.rate != null && Number.isFinite(pos.rate) ? pos.rate : null;
      const rateType = String(pos.rateType || "CDI").toUpperCase();
      const groupKey = `${rate ?? 100}_${rateType}`;
      const existing = reserveGroups.get(groupKey);
      const rawName = (pos.name || "").trim();
      const hasCustomName = !/^CDB\s*-\s*NU FINANCEIRA/i.test(rawName) && rawName.length > 0 && rawName.length <= 42;
      if (existing) {
        existing.grossCents += grossCents;
        existing.appliedCents += appliedCents;
      } else {
        reserveGroups.set(groupKey, {
          rate,
          rateType,
          grossCents,
          appliedCents,
          customName: hasCustomName ? rawName : null,
        });
      }
    } else {
      const yieldInfo = pos.fixedAnnualRate
        ? `${pos.fixedAnnualRate}% a.a.`
        : pos.rate && pos.rateType
          ? `${pos.rate}% ${pos.rateType}`
          : pos.subtype || null;
      investments.push({
        externalId: `pluggy_inv:${pos.externalPositionId}`,
        name: (pos.name || pos.code || "Investimento").trim(),
        type: mapExternalInvestmentType(pos.type, pos.subtype),
        appliedCents,
        currentCents: grossCents,
        yieldGainCents: grossCents - appliedCents,
        yieldInfo,
      });
    }
  }

  const reserves: DesiredOpenFinanceReserve[] = [];
  for (const [groupKey, grp] of reserveGroups.entries()) {
    const defaultName = `Reserva ${grp.rate ? `${grp.rate}% ${grp.rateType}` : grp.rateType}`;
    reserves.push({
      externalId: `pluggy_res_group:${externalItemId}:${groupKey}`,
      name: grp.customName || defaultName,
      balanceCents: grp.grossCents,
      yieldGainCents: Math.max(0, grp.grossCents - grp.appliedCents),
      mode: (grp.rate ?? 100) >= 110 ? "turbo" : "comum",
    });
  }

  return { reserves, investments };
}

// === PROPAGAÇÃO DE ETIQUETAS EM PARCELAMENTOS E RECORRÊNCIAS ===

export interface SeriesTxCandidate {
  readonly id: string;
  readonly accountId: string;
  readonly kind: TransactionKind;
  readonly description: string;
  readonly bankDescription?: string | null;
  readonly amountCents: number;
  readonly date: string;
  readonly source?: string;
  readonly installmentGroupId?: string | null;
  readonly installmentNumber?: number | null;
  readonly installmentTotal?: number | null;
  readonly recurrenceGroupId?: string | null;
  readonly recurrenceActive?: boolean;
  readonly tags: readonly string[];
}

export function computeOpenFinanceRecurrenceGroupId(accountId: string, description: string): string {
  const normKey = normalizeRecurringKey(description);
  const seriesHash = sha256(`${accountId}:${normKey}`).slice(0, 12);
  return `rec_of:${accountId}:${seriesHash}`;
}

export function normalizeInstallmentBaseKey(desc: string): string {
  return (desc || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(?:parcela|parc\.?)\s*\d{1,2}\s*(?:\/|de)\s*\d{1,2}\b/gi, " ")
    .replace(/(?:^|[\s\-–—(])\d{1,2}\s*\/\s*\d{1,2}(?=$|[\s\-–—)])/g, " ")
    .replace(/[\s\-–—/:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function yearMonthIndex(isoDate: string): number {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  if (!Number.isFinite(y) || !Number.isFinite(m)) return 0;
  return y * 12 + (m - 1);
}

/**
 * Localiza todas as demais ocorrências (meses anteriores e seguintes) da mesma compra parcelada
 * ou assinatura/recorrência para propagação automática de Etiquetas.
 */
export function findSeriesSiblingIds(
  target: SeriesTxCandidate,
  candidates: readonly SeriesTxCandidate[]
): string[] {
  const siblingIds = new Set<string>();
  const targetOfficialDesc = target.bankDescription || target.description;

  // 1. Parcelamento explícito (manual/IA)
  if (target.installmentGroupId) {
    for (const c of candidates) {
      if (c.id !== target.id && c.installmentGroupId === target.installmentGroupId) {
        siblingIds.add(c.id);
      }
    }
  }

  // 2. Parcelamento por metadados (Open Finance: installment_total > 1 sem installment_group_id)
  if (target.installmentTotal != null && target.installmentTotal > 1) {
    const baseKey = normalizeInstallmentBaseKey(targetOfficialDesc);
    if (baseKey.length >= 3) {
      const targetStartYm =
        target.installmentNumber != null
          ? yearMonthIndex(target.date) - (target.installmentNumber - 1)
          : null;
      const targetYm = yearMonthIndex(target.date);
      const amountTol = Math.max(500, Math.round(target.amountCents * 0.15));

      for (const c of candidates) {
        if (c.id === target.id) continue;
        if (c.accountId !== target.accountId || c.kind !== target.kind) continue;
        if (c.installmentTotal !== target.installmentTotal) continue;
        if (Math.abs(c.amountCents - target.amountCents) > amountTol) continue;

        const cBase = normalizeInstallmentBaseKey(c.bankDescription || c.description);
        if (cBase !== baseKey) continue;

        if (targetStartYm != null && c.installmentNumber != null) {
          const cStartYm = yearMonthIndex(c.date) - (c.installmentNumber - 1);
          if (Math.abs(cStartYm - targetStartYm) > 2) continue;
        } else {
          if (Math.abs(yearMonthIndex(c.date) - targetYm) > target.installmentTotal + 2) continue;
        }
        siblingIds.add(c.id);
      }
    }
  }

  // 3. Recorrência com recurrenceGroupId explícito (manual/IA, recurring_rules ou Open Finance rec_of:...)
  if (target.recurrenceGroupId) {
    const isOfRec = target.recurrenceGroupId.startsWith("rec_of:");
    for (const c of candidates) {
      if (c.id === target.id) continue;
      if (c.recurrenceGroupId === target.recurrenceGroupId) {
        siblingIds.add(c.id);
        continue;
      }
      if (
        isOfRec &&
        c.accountId === target.accountId &&
        c.kind === target.kind &&
        c.installmentTotal == null
      ) {
        const cGroupId = computeOpenFinanceRecurrenceGroupId(c.accountId, c.bankDescription || c.description);
        if (cGroupId === target.recurrenceGroupId) {
          siblingIds.add(c.id);
        }
      }
    }
  }

  // 4. Recorrência Open Finance a partir de uma cobrança real (sem recurrence_group_id gravado)
  if (
    target.source === "open_finance" &&
    target.installmentTotal == null &&
    !target.recurrenceGroupId &&
    !NON_RECURRING_NOISE_REGEX.test(targetOfficialDesc)
  ) {
    const normKey = normalizeRecurringKey(targetOfficialDesc);
    if (normKey.length >= 3) {
      const expectedRecGroupId = computeOpenFinanceRecurrenceGroupId(target.accountId, targetOfficialDesc);
      const amountTol = Math.max(500, Math.round(target.amountCents * 0.2));
      const matched: SeriesTxCandidate[] = [];
      let hasProjectedSibling = false;

      for (const c of candidates) {
        if (c.id === target.id) continue;
        if (c.accountId !== target.accountId || c.kind !== target.kind) continue;
        if (c.installmentTotal != null) continue;

        if (c.recurrenceGroupId === expectedRecGroupId) {
          hasProjectedSibling = true;
          matched.push(c);
          continue;
        }

        const cOfficial = c.bankDescription || c.description;
        if (normalizeRecurringKey(cOfficial) !== normKey) continue;
        if (Math.abs(c.amountCents - target.amountCents) > amountTol) continue;
        matched.push(c);
      }

      if (matched.length > 0) {
        const distinctMonths = new Set([target.date.slice(0, 7), ...matched.map((m) => m.date.slice(0, 7))]);
        const isKnown = KNOWN_RECURRING_REGEX.test(targetOfficialDesc) || KNOWN_RECURRING_REGEX.test(normKey);
        if (hasProjectedSibling || isKnown || distinctMonths.size >= 2) {
          for (const m of matched) siblingIds.add(m.id);
        }
      }
    }
  }

  return Array.from(siblingIds);
}

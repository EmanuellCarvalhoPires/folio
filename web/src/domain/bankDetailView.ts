import {
  computeInvoiceCycleKey,
  shiftYearMonth,
  type Account,
  type Bank,
  type BookOverview,
  type Investment,
  type InvoiceCycle,
  type Reserve,
  type Transaction,
} from "@folio/shared";

export const MONTHS_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"] as const;

export function shiftCycleKey(cycleKey: string, deltaMonths: number): string {
  return shiftYearMonth(cycleKey, deltaMonths);
}

export function formatCycleLabel(cycleKey: string): string {
  const [yStr, mStr] = cycleKey.split("-");
  const idx = Math.max(0, Math.min(11, Number(mStr) - 1));
  return `${MONTHS_SHORT[idx]} ${yStr}`;
}

export function getTodayIsoLocal(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function computeOpenCycleForCard(card?: Pick<Account, "closingDay"> | null, todayIso = getTodayIsoLocal()): string {
  if (!card) return todayIso.slice(0, 7);
  return computeInvoiceCycleKey(todayIso, card.closingDay ?? 10);
}

export interface BankDetailView {
  bank: Bank;
  accounts: Account[];
  checkingAccounts: Account[];
  cards: Account[];
  bankInvoices: InvoiceCycle[];
  invoiceByCard: Map<string, InvoiceCycle>;
  reserves: Reserve[];
  investments: Investment[];
  checkingTransactions: Transaction[];
  checkingTotalCents: number;
  reservesTotalCents: number;
  investmentsTotalCents: number;
  cardDebtTotalCents: number;
  totalAssetsCents: number;
  netBankCents: number;
}

/**
 * Module puro in-process que deriva a visão completa de um Banco (contas, cartões, faturas,
 * Reservas, Investimentos, extratos e patrimônio líquido do Banco) sem depender de React/DOM.
 */
export function buildBankDetailView(params: {
  overview: Pick<BookOverview, "banks" | "accounts" | "reserves" | "investments" | "transactions"> | null;
  bankId: string;
  cycleInvoices: readonly InvoiceCycle[];
  monthTransactions?: readonly Transaction[] | null;
}): BankDetailView | null {
  const { overview, bankId, cycleInvoices, monthTransactions } = params;
  if (!overview) return null;

  const bank = overview.banks.find((b) => b.id === bankId);
  if (!bank) return null;

  const accounts = overview.accounts.filter((a) => a.bankId === bank.id);
  const accIds = new Set(accounts.map((a) => a.id));
  const checkingAccounts = accounts.filter((a) => a.type === "checking");
  const checkingIds = new Set(checkingAccounts.map((a) => a.id));
  const cards = accounts.filter((a) => a.type === "card");
  const cardIds = new Set(cards.map((c) => c.id));
  const bankInvoices = cycleInvoices.filter((inv) => cardIds.has(inv.cardId));
  const invoiceByCard = new Map(bankInvoices.map((i) => [i.cardId, i]));
  const reserves = overview.reserves.filter((r) => accIds.has(r.checkingAccountId));
  const investments = (overview.investments || []).filter((inv) => inv.bankId === bank.id);
  const sourceTxs = monthTransactions ?? overview.transactions;
  const checkingTransactions = sourceTxs.filter((t) => checkingIds.has(t.accountId));

  const checkingTotalCents = checkingAccounts.reduce((s, a) => s + a.balanceCents, 0);
  const reservesTotalCents = reserves.reduce((s, r) => s + r.balanceCents, 0);
  const investmentsTotalCents = investments.reduce((s, i) => s + i.currentCents, 0);
  const cardDebtTotalCents = cards.reduce((s, c) => s + Math.max(0, c.totalDebtCents ?? 0), 0);
  const totalAssetsCents = Math.max(0, checkingTotalCents) + reservesTotalCents + investmentsTotalCents;
  const netBankCents = checkingTotalCents + reservesTotalCents + investmentsTotalCents - cardDebtTotalCents;

  return {
    bank,
    accounts,
    checkingAccounts,
    cards,
    bankInvoices,
    invoiceByCard,
    reserves,
    investments,
    checkingTransactions,
    checkingTotalCents,
    reservesTotalCents,
    investmentsTotalCents,
    cardDebtTotalCents,
    totalAssetsCents,
    netBankCents,
  };
}

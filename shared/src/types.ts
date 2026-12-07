export type BookType = "individual" | "comercial";
export type BankSlug = "nubank" | "itau" | "picpay" | "mp" | "custom";
export type AccountType = "checking" | "card" | "wallet";
export type TransactionKind = "income" | "expense" | "transfer";
export type InvoiceStatus = "open" | "paid" | "overdue";
export type ReserveMode = "comum" | "turbo";
export type InvestmentType = "cdb" | "tesouro" | "lci_lca" | "acoes" | "fiis" | "fundos" | "cripto" | "outros";
export type TransactionSource = "manual" | "ai" | "open_finance";

export interface Investment {
  id: string;
  bookId: string;
  bankId: string;
  name: string;
  type: InvestmentType;
  appliedCents: number;
  currentCents: number;
  yieldInfo?: string | null;
  createdAt: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  theme: "light" | "dark" | "system";
}

export interface Book {
  id: string;
  userId: string;
  name: string;
  type: BookType;
  color: string;
  createdAt: string;
}

export interface Bank {
  id: string;
  bookId: string;
  name: string;
  slug: BankSlug;
  monogram: string;
  color: string;
  createdAt: string;
}

export interface Account {
  id: string;
  bookId: string;
  bankId: string | null; // null apenas para Carteira (dinheiro vivo)
  name: string;
  type: AccountType;
  balanceCents: number; // Conta corrente (pode ser < 0) e Carteira (nunca < 0). Cartão usa faturas.
  last4?: string | null;
  limitCents?: number | null;
  closingDay?: number | null;
  dueDay?: number | null;
  agencyInfo?: string | null;
  createdAt: string;
}

export interface Category {
  id: string;
  bookId: string;
  name: string;
  color: string;
  icon: string;
}

export interface Tag {
  id: string;
  bookId: string;
  name: string;
}

export interface Transaction {
  id: string;
  bookId: string;
  accountId: string;
  destinationAccountId?: string | null;
  linkedBookId?: string | null;
  linkedTransactionId?: string | null;
  reserveId?: string | null;
  kind: TransactionKind;
  transferSubtype?: "accounts" | "books" | "aporte" | "resgate" | null;
  description: string;
  amountCents: number; // sempre positivo; direção vem de `kind`
  date: string; // YYYY-MM-DD
  categoryId?: string | null;
  tags: string[];
  isPix: boolean;
  refunded: boolean; // Estorno (cartão): mantém na lista, tira do total da fatura e trava IA
  installmentGroupId?: string | null;
  installmentNumber?: number | null;
  installmentTotal?: number | null;
  recurrenceGroupId?: string | null;
  recurrenceActive?: boolean;
  aiCreated: boolean;
  aiModifiedAt?: string | null;
  userCorrected: boolean; // ADR-0005: após correção humana (ou estorno), IA precisa de sim no chat
  source?: TransactionSource; // manual | ai | open_finance (ADR-0005 + ADR-0007)
  externalId?: string | null; // deduplicação idempotente para Open Finance (Fase 2)
  createdAt: string;
}

export interface InvoiceCycle {
  cardId: string;
  cardName: string;
  bankId: string;
  bankName: string;
  bankSlug: BankSlug;
  last4: string;
  cycleKey: string; // YYYY-MM (mês de fechamento)
  periodStart: string; // YYYY-MM-DD
  periodEnd: string; // YYYY-MM-DD (dia de fechamento)
  dueDate: string; // YYYY-MM-DD
  closingDay: number;
  dueDay: number;
  limitCents: number;
  totalCents: number; // exclui estornados
  refundedCents: number;
  status: InvoiceStatus;
  transactions: Transaction[];
}

export interface Reserve {
  id: string;
  bookId: string;
  checkingAccountId: string;
  name: string;
  balanceCents: number;
  goalCents: number;
  goalDate?: string | null; // YYYY-MM-DD
  cdiAnnualPct: number; // ex.: 12.15
  mode: ReserveMode; // comum = 100%, turbo = 115%
  createdAt: string;
}

export interface AiLogEntry {
  id: string;
  userId: string;
  bookId: string;
  bookName: string;
  toolName: string;
  summary: string;
  entityType: string;
  entityId: string;
  canUndoDirect: boolean;
  requiresChatReason?: string | null;
  undone: boolean;
  createdAt: string;
}

export interface McpTokenInfo {
  id: string;
  label: string;
  prefix: string;
  last4: string;
  createdAt: string;
  lastUsedAt?: string | null;
}

export interface MonthSummary {
  year: number;
  month: number; // 1..12
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  savingsPct: number;
  byCategory: {
    categoryId: string;
    name: string;
    color: string;
    icon: string;
    totalCents: number;
    pct: number;
  }[];
}

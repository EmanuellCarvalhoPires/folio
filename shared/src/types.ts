export type BookType = "individual" | "comercial";
export type BankSlug = "nubank" | "itau" | "picpay" | "mp" | "custom";
export type AccountType = "checking" | "card" | "wallet";
export type TransactionKind = "income" | "expense" | "transfer";
export type TransactionStatus = "realized" | "pending";
export type TransferSubtype =
  | "accounts"
  | "books"
  | "books_out"
  | "books_in"
  | "aporte"
  | "resgate"
  | "invoice_payment"
  | "investment_apply"
  | "investment_redeem";
export type InvoiceStatus = "open" | "paid" | "overdue";
export type ReserveMode = "comum" | "turbo";
export type InvestmentType = "cdb" | "tesouro" | "lci_lca" | "acoes" | "fiis" | "fundos" | "cripto" | "outros";
export type TransactionSource = "manual" | "ai" | "open_finance";
export type InternalTransferScope = "none" | "cross_bank" | "same_bank" | "offset";
export type InternalTransferOverride = "internal" | "same_bank" | "normal";
export type TransactionViewScope = "all" | "bank";
export type TagUpdateMode = "add" | "replace" | "remove";

export interface Investment {
  id: string;
  bookId: string;
  bankId: string;
  checkingAccountId?: string | null;
  name: string;
  type: InvestmentType;
  appliedCents: number;
  currentCents: number;
  yieldGainCents: number;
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
  initialBalanceCents: number; // saldo base inicial (fonte da verdade para derivação)
  balanceCents: number; // Saldo Atual derivado (Efetivados) para CC/Carteira; 0 para Cartão
  projectedBalanceCents: number; // Saldo Previsto derivado (Efetivados + Previstos até o fim do mês)
  usedLimitCents?: number; // Cartão: dívida total real (faturas + parcelas futuras - pagamentos/créditos)
  availableLimitCents?: number; // Cartão: limiteTotal - usedLimitCents (pode > limite se saldo positivo)
  totalDebtCents?: number; // Cartão: dívida total real (negativo indica crédito/saldo positivo)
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
  investmentId?: string | null;
  refundOfTransactionId?: string | null;
  invoiceCycleKey?: string | null;
  kind: TransactionKind;
  transferSubtype?: TransferSubtype | null;
  status: TransactionStatus;
  statusManual: boolean;
  description: string;
  bankDescription?: string | null; // ADR-0012: descrição oficial do banco (Open Finance), preservada para referência e regras ADR-0009/0010
  amountCents: number; // sempre positivo; direção vem de `kind` e `transferSubtype`
  date: string; // YYYY-MM-DD
  categoryId?: string | null;
  tags: string[];
  isPix: boolean;
  refunded: boolean; // true quando estornado integralmente (ou via estorno legado)
  installmentGroupId?: string | null;
  installmentNumber?: number | null;
  installmentTotal?: number | null;
  recurrenceGroupId?: string | null;
  recurrenceActive?: boolean;
  aiCreated: boolean;
  aiModifiedAt?: string | null;
  userCorrected: boolean; // ADR-0005: após correção humana (ou estorno), IA precisa de sim no chat
  classificationEditedByUser?: boolean; // ADR-0012: pessoa editou Classificação (descrição, Categoria ou Etiquetas) — trava IA sem travar sync Open Finance
  source?: TransactionSource; // manual | ai | open_finance (ADR-0005 + ADR-0007)
  externalId?: string | null; // deduplicação idempotente para Open Finance (Fase 2)
  internalTransferScope?: InternalTransferScope; // ADR-0009: classificação efetiva (auto + override)
  internalTransferOverride?: InternalTransferOverride | null; // ADR-0009: marcação manual do usuário
  competenceOffsetMonths?: number | null; // 0 (padrão) ou -1 (ex.: salário pago dias 1-10 referente ao mês anterior)
  createdAt: string;
}

export interface RecurringRule {
  id: string;
  bookId: string;
  accountId: string;
  kind: "income" | "expense";
  description: string;
  amountCents: number;
  dayOfMonth: number; // 1..31
  startDate: string; // YYYY-MM-DD
  endDate?: string | null; // null = sem data fim
  categoryId?: string | null;
  tags: string[];
  isPix: boolean;
  competenceOffsetMonths: number;
  active: boolean;
  source: TransactionSource;
  createdAt: string;
}

export interface InvoicePayment {
  id: string;
  cardId: string;
  cycleKey: string;
  sourceAccountId: string;
  sourceAccountName: string;
  amountCents: number;
  date: string;
  description: string;
}

export interface InvoiceCycle {
  cardId: string;
  cardName: string;
  bankId: string;
  bankName: string;
  bankSlug: BankSlug;
  last4: string;
  cycleKey: string; // YYYY-MM (mês de fechamento)
  paymentMonth: string; // YYYY-MM (Caixa: mês do vencimento oficial)
  competenceMonth: string; // YYYY-MM (Competência: ponto médio [periodStart, periodEnd])
  periodStart: string; // YYYY-MM-DD
  periodEnd: string; // YYYY-MM-DD (dia de fechamento)
  dueDate: string; // YYYY-MM-DD
  closingDay: number;
  dueDay: number;
  limitCents: number;
  totalCents: number; // valor oficial real da fatura (em cartões OF não inclui previsto manual)
  officialTotalCents: number; // total real do Open Finance (ou total do ciclo em cartões manuais)
  unlistedOpenFinanceCents: number; // diferença oficial do banco não detalhada item a item (>= 0)
  manualForecastCents: number; // soma dos lançamentos manuais/IA previstos nesta fatura
  projectedTotalCents: number; // officialTotalCents + manualForecastCents
  refundedCents: number; // total estornado/creditado no ciclo
  paidCents: number; // total efetivamente pago neste ciclo via transferências invoice_payment
  remainingCents: number; // falta pagar neste ciclo (>= 0)
  creditBalanceCents: number; // saldo positivo/crédito adicional se pagou/estornou acima do total
  totalCardDebtCents: number; // dívida total real do cartão (todos os ciclos + parcelas futuras - pagamentos)
  availableLimitCents: number; // limite real disponível (limitCents - totalCardDebtCents)
  status: InvoiceStatus;
  payments: InvoicePayment[];
  transactions: Transaction[];
}

export interface Reserve {
  id: string;
  bookId: string;
  checkingAccountId: string;
  name: string;
  balanceCents: number;
  yieldGainCents: number;
  goalCents: number;
  goalDate?: string | null; // YYYY-MM-DD
  cdiAnnualPct: number; // ex.: 12.15
  mode: ReserveMode; // comum = 100%, turbo = 115%
  createdAt: string;
}

export interface PatrimonySummary {
  liquidityCents: number; // 1. Contas Correntes + Carteira (Efetivado)
  projectedLiquidityCents: number; // Liquidez prevista no fim do mês
  reservesCents: number; // 2. Reservas (Caixinhas)
  investmentsCents: number; // 3. Investimentos (Valor Atual)
  totalAssetsCents: number; // Liquidez + Reservas + Investimentos
  openInvoicesCents: number; // Faturas abertas/atrasadas não pagas (todos os ciclos <= atual)
  liabilitiesCents: number; // 4. Passivos = Dívida total real nos Cartões (incl. parcelas futuras)
  netWorthCents: number; // 5. Patrimônio Líquido = totalAssetsCents - liabilitiesCents
  freeBalanceAfterInvoicesCents: number; // Indicador auxiliar: Liquidez - Faturas em aberto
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

export interface MonthCategorySlice {
  categoryId: string;
  name: string;
  color: string;
  icon: string;
  totalCents: number;
  pct: number;
}

export interface MonthKpiTotals {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  savingsPct: number;
  byCategory: MonthCategorySlice[];
}

export interface MonthSummary extends MonthKpiTotals {
  year: number;
  month: number; // 1..12
  projected: MonthKpiTotals; // Efetivados + Previstos do mês
}

// === OPEN FINANCE BRASIL (MEU PLUGGY — ADR-0007) ===
export type PluggyAccountType = "BANK" | "CREDIT";

export interface OpenFinanceConfigStatus {
  configured: boolean;
  clientId: string | null;
  hasClientSecret: boolean;
  hasWebhookSecret: boolean;
  webhookUrl: string | null;
  pluggyWebhookId: string | null;
  autoSyncEnabled: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface OpenFinanceItem {
  id: string;
  pluggyItemId: string;
  connectorName: string;
  connectorImageUrl: string | null;
  status: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface OpenFinanceRemoteAccount {
  pluggyAccountId: string;
  pluggyItemId: string;
  name: string;
  marketingName: string | null;
  type: PluggyAccountType;
  subtype: string;
  number: string | null;
  balanceCents: number;
  currencyCode: string;
  creditLimitCents: number | null;
  availableCreditLimitCents: number | null;
  closingDay: number | null;
  dueDay: number | null;
}

export interface OpenFinanceMapping {
  id: string;
  pluggyItemId: string;
  pluggyAccountId: string;
  pluggyAccountName: string;
  pluggyAccountType: PluggyAccountType;
  bookId: string;
  bookName?: string;
  folioAccountId: string;
  folioAccountName?: string;
  folioAccountType?: AccountType;
  lastSyncedAt: string | null;
  lastBalanceCents: number | null;
  createdAt: string;
}

export interface OpenFinanceStatusResponse {
  config: OpenFinanceConfigStatus;
  items: OpenFinanceItem[];
  mappings: OpenFinanceMapping[];
}

export interface OpenFinanceSyncResult {
  ok: boolean;
  syncedAccounts: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errors: string[];
  syncedAt: string;
}

export interface CashFlowProjectionInvoice {
  cardId: string;
  cardName: string;
  cycleKey: string;
  paymentMonth: string;
  competenceMonth: string;
  closingDate: string;
  dueDate: string;
  status: InvoiceStatus;
  officialTotalCents: number;
  unlistedOpenFinanceCents: number;
  manualForecastCents: number;
  projectedTotalCents: number;
}

export interface CashFlowProjectionMonth {
  month: string; // YYYY-MM (Caixa)
  startingBalanceCents: number;
  incomeCents: number;
  invoicesOfficialCents: number;
  invoicesManualForecastCents: number;
  invoicesProjectedCents: number;
  checkingExpensesCents: number;
  totalExpensesCents: number;
  netCents: number;
  endingBalanceCents: number;
  invoices: CashFlowProjectionInvoice[];
}

export interface CashFlowProjection {
  book: { id: string; name: string };
  startMonth: string;
  months: CashFlowProjectionMonth[];
  lowestMonth: { month: string; endingBalanceCents: number } | null;
  highestMonth: { month: string; endingBalanceCents: number } | null;
  finalEndingBalanceCents: number;
}

export interface BookWithStats extends Book {
  totalBalanceCents: number;
  bankCount: number;
  patrimony: PatrimonySummary;
}

export interface BookOverview {
  book: Book;
  banks: Bank[];
  accounts: Account[];
  categories: Category[];
  tags: Tag[];
  reserves: Reserve[];
  investments: Investment[];
  transactions: Transaction[];
  invoices: InvoiceCycle[];
  summary: MonthSummary;
  patrimony: PatrimonySummary;
}

import type {
  Account,
  AiLogEntry,
  Bank,
  Book,
  BookOverview,
  BookWithStats,
  Category,
  InternalTransferOverride,
  Investment,
  InvoiceCycle,
  InvoiceStatus,
  McpTokenInfo,
  OpenFinanceConfigStatus,
  OpenFinanceItem,
  OpenFinanceMapping,
  OpenFinanceRemoteAccount,
  OpenFinanceStatusResponse,
  OpenFinanceSyncResult,
  PluggyAccountType,
  Reserve,
  Tag,
  Transaction,
  TransactionStatus,
  User,
} from "@folio/shared";
import { cloudTransport } from "./cloudTransport";

export { cloudTransport };

export function getStoredToken(): string | null {
  return cloudTransport.getStoredToken();
}

export function setStoredToken(token: string | null): void {
  cloudTransport.setStoredToken(token);
}

const request = cloudTransport.request;

export type { BookWithStats };
export type OverviewResponse = BookOverview;

export interface ServerPublicConfig {
  allowRegistration: boolean;
  demoMode: boolean;
}

export const api = {
  getServerConfig: () => request<ServerPublicConfig>("/api/config"),

  login: (email: string, password: string) =>
    request<{ token: string; user: User }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  register: (name: string, email: string, password: string) =>
    request<{ token: string; user: User; recoveryKey?: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    }),
  resetPasswordWithKey: (email: string, recoveryKey: string, newPassword: string) =>
    request<{ ok: boolean; message: string; newRecoveryKey: string }>("/api/auth/reset-with-key", {
      method: "POST",
      body: JSON.stringify({ email, recoveryKey, newPassword }),
    }),
  rotateRecoveryKey: () =>
    request<{ ok: boolean; recoveryKey: string }>("/api/auth/recovery-key/rotate", { method: "POST" }),
  me: () => request<{ user: User }>("/api/auth/me"),
  updatePreferences: (data: { theme?: "light" | "dark" | "system"; name?: string; newPassword?: string }) =>
    request<{ user: User }>("/api/auth/preferences", { method: "PATCH", body: JSON.stringify(data) }),

  getBooks: () => request<{ books: BookWithStats[] }>("/api/books"),
  createBook: (data: { name: string; type: "individual" | "comercial"; color: string }) =>
    request<{ book: Book }>("/api/books", { method: "POST", body: JSON.stringify(data) }),
  deleteBook: (bookId: string) => request<{ ok: boolean }>(`/api/books/${bookId}`, { method: "DELETE" }),

  getOverview: (bookId: string, year: number, month: number) =>
    request<OverviewResponse>(`/api/books/${bookId}/overview?year=${year}&month=${month}`),
  getTransactionsRange: (bookId: string, from: string, to: string) =>
    request<{ transactions: Transaction[] }>(
      `/api/books/${bookId}/transactions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    ),

  createBank: (bookId: string, data: { name: string; slug: Bank["slug"]; monogram: string; color: string }) =>
    request<{ bank: Bank }>(`/api/books/${bookId}/banks`, { method: "POST", body: JSON.stringify(data) }),
  deleteBank: (bookId: string, bankId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/banks/${bankId}`, { method: "DELETE" }),

  createAccount: (bookId: string, data: Record<string, unknown>) =>
    request<{ account: Account }>(`/api/books/${bookId}/accounts`, { method: "POST", body: JSON.stringify(data) }),
  updateAccount: (bookId: string, accountId: string, data: Record<string, unknown>) =>
    request<{ account: Account }>(`/api/books/${bookId}/accounts/${accountId}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteAccount: (bookId: string, accountId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/accounts/${accountId}`, { method: "DELETE" }),

  createTransaction: (bookId: string, data: Record<string, unknown>) =>
    request<{ transaction: Transaction; createdCount: number }>(`/api/books/${bookId}/transactions`, { method: "POST", body: JSON.stringify(data) }),
  updateTransaction: (bookId: string, txId: string, data: Record<string, unknown>) =>
    request<{ transaction: Transaction; propagatedCount?: number }>(`/api/books/${bookId}/transactions/${txId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  setTransactionStatus: (bookId: string, txId: string, status: TransactionStatus) =>
    request<{ transaction: Transaction }>(`/api/books/${bookId}/transactions/${txId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  setTransactionInternalTransfer: (bookId: string, txId: string, override: InternalTransferOverride | null) =>
    request<{ transaction: Transaction }>(`/api/books/${bookId}/transactions/${txId}/internal-transfer`, {
      method: "PATCH",
      body: JSON.stringify({ override }),
    }),
  deleteTransaction: (bookId: string, txId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/transactions/${txId}`, { method: "DELETE" }),
  toggleRefund: (bookId: string, txId: string, opts?: { amountCents?: number; date?: string }) =>
    request<{ transaction: Transaction; refundTransaction?: Transaction }>(
      `/api/books/${bookId}/transactions/${txId}/refund`,
      { method: "POST", body: opts ? JSON.stringify(opts) : undefined }
    ),
  settleInstallments: (bookId: string, groupId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/installments/${groupId}/settle`, { method: "POST" }),
  stopRecurrence: (bookId: string, groupId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/recurrences/${groupId}/stop`, { method: "POST" }),

  createTransfer: (bookId: string, data: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/transfers`, { method: "POST", body: JSON.stringify(data) }),

  getInvoices: (bookId: string, cycle: string) =>
    request<{ cycle: string; invoices: InvoiceCycle[] }>(`/api/books/${bookId}/invoices?cycle=${cycle}`),
  payInvoice: (
    bookId: string,
    cardId: string,
    cycleKey: string,
    data: { sourceAccountId?: string; amountCents?: number; date?: string }
  ) =>
    request<{ paymentId: string; invoice: InvoiceCycle; summary: string }>(
      `/api/books/${bookId}/invoices/${cardId}/${cycleKey}/pay`,
      { method: "POST", body: JSON.stringify(data) }
    ),
  reopenInvoice: (bookId: string, cardId: string, cycleKey: string) =>
    request<{ ok: boolean; invoice: InvoiceCycle }>(`/api/books/${bookId}/invoices/${cardId}/${cycleKey}/reopen`, {
      method: "POST",
    }),
  undoInvoicePayment: (bookId: string, paymentId: string) =>
    request<{ ok: boolean; invoice?: InvoiceCycle }>(`/api/books/${bookId}/invoices/payments/${paymentId}`, {
      method: "DELETE",
    }),
  setInvoiceStatus: (
    bookId: string,
    cardId: string,
    cycleKey: string,
    status: InvoiceStatus,
    opts?: { sourceAccountId?: string; amountCents?: number; date?: string }
  ) =>
    request<{ ok: boolean; invoice: InvoiceCycle }>(`/api/books/${bookId}/invoices/${cardId}/${cycleKey}`, {
      method: "PATCH",
      body: JSON.stringify({ status, ...opts }),
    }),

  createReserve: (bookId: string, data: Record<string, unknown>) =>
    request<{ reserve: Reserve }>(`/api/books/${bookId}/reserves`, { method: "POST", body: JSON.stringify(data) }),
  updateReserve: (bookId: string, reserveId: string, data: Record<string, unknown>) =>
    request<{ reserve: Reserve }>(`/api/books/${bookId}/reserves/${reserveId}`, { method: "PATCH", body: JSON.stringify(data) }),
  reconcileReserve: (bookId: string, reserveId: string, data: { newBalanceCents: number; note?: string; date?: string }) =>
    request<{ reserve: Reserve; deltaCents: number }>(`/api/books/${bookId}/reserves/${reserveId}/reconcile`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  moveReserve: (bookId: string, reserveId: string, action: "aporte" | "resgate", amountCents: number) =>
    request<{ reserve: Reserve }>(`/api/books/${bookId}/reserves/${reserveId}/move`, { method: "POST", body: JSON.stringify({ action, amountCents }) }),
  deleteReserve: (bookId: string, reserveId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/reserves/${reserveId}`, { method: "DELETE" }),

  createInvestment: (bookId: string, data: Record<string, unknown>) =>
    request<{ investment: Investment }>(`/api/books/${bookId}/investments`, { method: "POST", body: JSON.stringify(data) }),
  redeemInvestment: (
    bookId: string,
    investmentId: string,
    data: { amountCents: number; checkingAccountId?: string; date?: string }
  ) =>
    request<{ investment: Investment; transactionId: string }>(`/api/books/${bookId}/investments/${investmentId}/redeem`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  reconcileInvestment: (
    bookId: string,
    investmentId: string,
    data: { newCurrentCents: number; note?: string; date?: string }
  ) =>
    request<{ investment: Investment; deltaCents: number }>(
      `/api/books/${bookId}/investments/${investmentId}/reconcile`,
      { method: "POST", body: JSON.stringify(data) }
    ),
  deleteInvestment: (bookId: string, investmentId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/investments/${investmentId}`, { method: "DELETE" }),

  createCategory: (bookId: string, data: { name: string; color: string; icon: string }) =>
    request<{ category: Category }>(`/api/books/${bookId}/categories`, { method: "POST", body: JSON.stringify(data) }),
  deleteCategory: (bookId: string, catId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/categories/${catId}`, { method: "DELETE" }),
  createTag: (bookId: string, name: string) =>
    request<{ tag: Tag }>(`/api/books/${bookId}/tags`, { method: "POST", body: JSON.stringify({ name }) }),
  deleteTag: (bookId: string, tagId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/tags/${tagId}`, { method: "DELETE" }),

  getAiLogs: () => request<{ logs: AiLogEntry[] }>("/api/ai/logs"),
  undoAiLog: (logId: string) => request<{ ok: boolean }>(`/api/ai/logs/${logId}/undo`, { method: "POST" }),
  getMcpTokens: () => request<{ tokens: McpTokenInfo[] }>("/api/mcp/tokens"),
  createMcpToken: (label: string) => request<{ token: McpTokenInfo; rawToken: string }>("/api/mcp/tokens", { method: "POST", body: JSON.stringify({ label }) }),
  deleteMcpToken: (tokenId: string) => request<{ ok: boolean }>(`/api/mcp/tokens/${tokenId}`, { method: "DELETE" }),

  // Open Finance Brasil (Meu Pluggy — ADR-0007)
  getOpenFinanceStatus: () => request<OpenFinanceStatusResponse>("/api/open-finance/status"),
  saveOpenFinanceConfig: (data: {
    clientId: string;
    clientSecret?: string;
    webhookSecret?: string;
    webhookUrl?: string | null;
    autoSyncEnabled?: boolean;
  }) =>
    request<{ ok: boolean; config: OpenFinanceConfigStatus }>("/api/open-finance/config", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  testOpenFinanceConnection: () =>
    request<{ ok: true; clientId: string; authenticatedAt: string }>("/api/open-finance/test", { method: "POST" }),
  createOpenFinanceConnectToken: (opts?: { itemId?: string; webhookUrl?: string }) =>
    request<{ accessToken: string; connectUrl: string }>("/api/open-finance/connect-token", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  registerOpenFinanceWebhook: (webhookUrl?: string) =>
    request<{ webhookId: string; webhookUrl: string; config: OpenFinanceConfigStatus }>(
      "/api/open-finance/webhook/register",
      { method: "POST", body: JSON.stringify(webhookUrl ? { webhookUrl } : {}) }
    ),
  addOpenFinanceItem: (pluggyItemId: string) =>
    request<{ item: OpenFinanceItem; accounts: OpenFinanceRemoteAccount[] }>("/api/open-finance/items", {
      method: "POST",
      body: JSON.stringify({ pluggyItemId }),
    }),
  removeOpenFinanceItem: (itemId: string) =>
    request<{ ok: boolean }>(`/api/open-finance/items/${encodeURIComponent(itemId)}`, { method: "DELETE" }),
  getOpenFinanceItemAccounts: (itemId: string) =>
    request<{ accounts: OpenFinanceRemoteAccount[] }>(
      `/api/open-finance/items/${encodeURIComponent(itemId)}/accounts`
    ),
  saveOpenFinanceMapping: (data: {
    pluggyItemId: string;
    pluggyAccountId: string;
    pluggyAccountName: string;
    pluggyAccountType: PluggyAccountType;
    bookId: string;
    folioAccountId: string;
  }) =>
    request<{ mapping: OpenFinanceMapping }>("/api/open-finance/mappings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteOpenFinanceMapping: (mappingId: string) =>
    request<{ ok: boolean }>(`/api/open-finance/mappings/${encodeURIComponent(mappingId)}`, { method: "DELETE" }),
  syncOpenFinance: (opts?: { itemId?: string; mappingId?: string; fromDays?: number; triggerRefresh?: boolean }) =>
    request<OpenFinanceSyncResult>("/api/open-finance/sync", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),

  exportCsvPath: (bookId: string, year?: number, month?: number) => {
    const qs = new URLSearchParams({ ...(year ? { year: String(year) } : {}), ...(month ? { month: String(month) } : {}) });
    const query = qs.toString();
    return `/api/books/${bookId}/export/csv${query ? `?${query}` : ""}`;
  },
  eventsUrl: () => cloudTransport.buildUrl("/api/events"),
};

export async function downloadCsv(bookId: string, year?: number, month?: number): Promise<void> {
  const path = api.exportCsvPath(bookId, year, month);
  const token = getStoredToken();
  const res = await fetch(cloudTransport.buildUrl(path), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error("Não foi possível exportar o CSV.");
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "folio.csv";
  link.click();
  URL.revokeObjectURL(url);
}

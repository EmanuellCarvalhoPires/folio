import type {
  Account,
  AiLogEntry,
  Bank,
  Book,
  Category,
  InvoiceCycle,
  InvoiceStatus,
  McpTokenInfo,
  MonthSummary,
  Reserve,
  Tag,
  Transaction,
  User,
} from "@folio/shared";

const API_BASE = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

export function getStoredToken(): string | null {
  return localStorage.getItem("folio_token");
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem("folio_token", token);
  else localStorage.removeItem("folio_token");
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    ...(init.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((init.headers as Record<string, string>) || {}),
  };
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (!res.ok) {
    let msg = `Erro ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export interface BookWithStats extends Book {
  totalBalanceCents: number;
  bankCount: number;
}

export interface OverviewResponse {
  book: Book;
  banks: Bank[];
  accounts: Account[];
  categories: Category[];
  tags: Tag[];
  reserves: Reserve[];
  transactions: Transaction[];
  invoices: InvoiceCycle[];
  summary: MonthSummary;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  register: (name: string, email: string, password: string) =>
    request<{ token: string; user: User }>("/api/auth/register", { method: "POST", body: JSON.stringify({ name, email, password }) }),
  recover: (email: string) =>
    request<{ ok: boolean; message: string }>("/api/auth/recover", { method: "POST", body: JSON.stringify({ email }) }),
  me: () => request<{ user: User }>("/api/auth/me"),
  updatePreferences: (data: { theme?: "light" | "dark" | "system"; name?: string; newPassword?: string }) =>
    request<{ user: User }>("/api/auth/preferences", { method: "PATCH", body: JSON.stringify(data) }),

  getBooks: () => request<{ books: BookWithStats[] }>("/api/books"),
  createBook: (data: { name: string; type: "individual" | "comercial"; color: string }) =>
    request<{ book: Book }>("/api/books", { method: "POST", body: JSON.stringify(data) }),
  deleteBook: (bookId: string) => request<{ ok: boolean }>(`/api/books/${bookId}`, { method: "DELETE" }),

  getOverview: (bookId: string, year: number, month: number) =>
    request<OverviewResponse>(`/api/books/${bookId}/overview?year=${year}&month=${month}`),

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
    request<{ transaction: Transaction }>(`/api/books/${bookId}/transactions/${txId}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteTransaction: (bookId: string, txId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/transactions/${txId}`, { method: "DELETE" }),
  toggleRefund: (bookId: string, txId: string) =>
    request<{ transaction: Transaction }>(`/api/books/${bookId}/transactions/${txId}/refund`, { method: "POST" }),
  settleInstallments: (bookId: string, groupId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/installments/${groupId}/settle`, { method: "POST" }),
  stopRecurrence: (bookId: string, groupId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/recurrences/${groupId}/stop`, { method: "POST" }),

  createTransfer: (bookId: string, data: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/transfers`, { method: "POST", body: JSON.stringify(data) }),

  getInvoices: (bookId: string, cycle: string) =>
    request<{ cycle: string; invoices: InvoiceCycle[] }>(`/api/books/${bookId}/invoices?cycle=${cycle}`),
  setInvoiceStatus: (bookId: string, cardId: string, cycleKey: string, status: InvoiceStatus) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/invoices/${cardId}/${cycleKey}`, { method: "PATCH", body: JSON.stringify({ status }) }),

  createReserve: (bookId: string, data: Record<string, unknown>) =>
    request<{ reserve: Reserve }>(`/api/books/${bookId}/reserves`, { method: "POST", body: JSON.stringify(data) }),
  updateReserve: (bookId: string, reserveId: string, data: Record<string, unknown>) =>
    request<{ reserve: Reserve }>(`/api/books/${bookId}/reserves/${reserveId}`, { method: "PATCH", body: JSON.stringify(data) }),
  moveReserve: (bookId: string, reserveId: string, action: "aporte" | "resgate", amountCents: number) =>
    request<{ reserve: Reserve }>(`/api/books/${bookId}/reserves/${reserveId}/move`, { method: "POST", body: JSON.stringify({ action, amountCents }) }),
  deleteReserve: (bookId: string, reserveId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/reserves/${reserveId}`, { method: "DELETE" }),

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

  exportCsvPath: (bookId: string, year?: number, month?: number) => {
    const qs = new URLSearchParams({ ...(year ? { year: String(year) } : {}), ...(month ? { month: String(month) } : {}) });
    const query = qs.toString();
    return `/api/books/${bookId}/export/csv${query ? `?${query}` : ""}`;
  },
  eventsUrl: () => `${API_BASE}/api/events`,
};

export async function downloadCsv(bookId: string, year?: number, month?: number): Promise<void> {
  const path = api.exportCsvPath(bookId, year, month);
  const token = getStoredToken();
  const res = await fetch(`${API_BASE}${path}`, {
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

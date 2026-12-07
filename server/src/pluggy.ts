import crypto from "node:crypto";
import {
  computeInvoiceCycleKey,
  type AccountType,
  type OpenFinanceConfigStatus,
  type OpenFinanceItem,
  type OpenFinanceMapping,
  type OpenFinanceRemoteAccount,
  type OpenFinanceStatusResponse,
  type OpenFinanceSyncResult,
  type PluggyAccountType,
} from "@folio/shared";
import type { DbClient } from "./db.js";
import type { ServerConfig } from "./config.js";
import { newId, sha256, type AiEventBus } from "./auth.js";
import type { Ledger } from "./ledger.js";

export class PluggyError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "PluggyError";
    this.statusCode = statusCode;
  }
}

export interface PluggyItemPayload {
  id: string;
  connector?: {
    id?: number;
    name?: string;
    imageUrl?: string | null;
  };
  status?: string;
  executionStatus?: string;
  error?: { message?: string } | null;
  lastUpdatedAt?: string | null;
  clientUserId?: string | null;
}

export interface PluggyAccountPayload {
  id: string;
  itemId?: string;
  type: "BANK" | "CREDIT" | string;
  subtype?: string;
  name: string;
  marketingName?: string | null;
  number?: string | null;
  balance: number;
  currencyCode?: string;
  creditData?: {
    creditLimit?: number | null;
    availableCreditLimit?: number | null;
    balanceCloseDate?: string | null;
    balanceDueDate?: string | null;
  } | null;
}

export interface PluggyTransactionPayload {
  id: string;
  accountId?: string;
  description: string;
  descriptionRaw?: string | null;
  amount: number;
  date: string;
  type: "DEBIT" | "CREDIT" | string;
  status?: "POSTED" | "PENDING" | string;
  category?: string | null;
  paymentData?: {
    paymentMethod?: string | null;
    reason?: string | null;
  } | null;
  creditCardMetadata?: {
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    billId?: string | null;
    cardNumber?: string | null;
  } | null;
}

export interface PluggyWebhookPayload {
  event: string;
  id?: string;
  itemId?: string;
  accountId?: string;
  clientUserId?: string;
  transactionIds?: string[];
  error?: { code?: string; message?: string };
}

export interface PluggyHttpClient {
  authenticate(clientId: string, clientSecret: string): Promise<{ apiKey: string }>;
  createConnectToken(
    apiKey: string,
    opts?: { itemId?: string; clientUserId?: string; webhookUrl?: string }
  ): Promise<{ accessToken: string }>;
  getItem(apiKey: string, itemId: string): Promise<PluggyItemPayload>;
  triggerItemUpdate(apiKey: string, itemId: string): Promise<PluggyItemPayload>;
  listAccounts(apiKey: string, itemId: string): Promise<PluggyAccountPayload[]>;
  listTransactions(
    apiKey: string,
    accountId: string,
    opts: { dateFrom: string; dateTo: string; next?: string | null }
  ): Promise<{ results: PluggyTransactionPayload[]; next: string | null }>;
  listWebhooks(apiKey: string): Promise<Array<{ id: string; url: string; event: string }>>;
  createWebhook(
    apiKey: string,
    opts: { url: string; event: string; headers?: Record<string, string> }
  ): Promise<{ id: string }>;
  deleteWebhook(apiKey: string, webhookId: string): Promise<void>;
}

const PLUGGY_API_BASE = "https://api.pluggy.ai";

async function parsePluggyResponse<T>(res: Response, actionLabel: string): Promise<T> {
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const apiMsg =
      (parsed && typeof parsed.message === "string" && parsed.message) ||
      (parsed && typeof parsed.error === "string" && parsed.error) ||
      res.statusText;
    if (res.status === 401 || res.status === 403) {
      throw new PluggyError(
        `Credenciais Pluggy recusadas ao ${actionLabel} (${res.status}): ${apiMsg}`,
        res.status
      );
    }
    if (res.status === 404) {
      throw new PluggyError(`Recurso não encontrado no Pluggy ao ${actionLabel}: ${apiMsg}`, 404);
    }
    throw new PluggyError(`Erro Pluggy (${res.status}) ao ${actionLabel}: ${apiMsg}`, 502);
  }
  return (parsed ?? {}) as T;
}

export function createPluggyFetchClient(baseUrl = PLUGGY_API_BASE): PluggyHttpClient {
  const root = baseUrl.replace(/\/+$/, "");

  return {
    async authenticate(clientId: string, clientSecret: string): Promise<{ apiKey: string }> {
      const res = await fetch(`${root}/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ clientId, clientSecret }),
      });
      const data = await parsePluggyResponse<{ apiKey?: string }>(res, "autenticar");
      if (!data.apiKey) {
        throw new PluggyError("Resposta da API Pluggy não retornou apiKey.", 502);
      }
      return { apiKey: data.apiKey };
    },

    async createConnectToken(
      apiKey: string,
      opts?: { itemId?: string; clientUserId?: string; webhookUrl?: string }
    ): Promise<{ accessToken: string }> {
      const options: Record<string, string> = {};
      if (opts?.clientUserId) options.clientUserId = opts.clientUserId;
      if (opts?.webhookUrl) options.webhookUrl = opts.webhookUrl;
      const payload: Record<string, unknown> = {};
      if (opts?.itemId) payload.itemId = opts.itemId;
      if (Object.keys(options).length > 0) payload.options = options;

      const res = await fetch(`${root}/connect_token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-API-KEY": apiKey,
        },
        body: JSON.stringify(payload),
      });
      const data = await parsePluggyResponse<{ accessToken?: string }>(res, "gerar connect_token");
      if (!data.accessToken) {
        throw new PluggyError("Pluggy não retornou accessToken para o Connect Widget.", 502);
      }
      return { accessToken: data.accessToken };
    },

    async getItem(apiKey: string, itemId: string): Promise<PluggyItemPayload> {
      const res = await fetch(`${root}/items/${encodeURIComponent(itemId)}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-API-KEY": apiKey },
      });
      return parsePluggyResponse<PluggyItemPayload>(res, "consultar conexão (item)");
    },

    async triggerItemUpdate(apiKey: string, itemId: string): Promise<PluggyItemPayload> {
      const res = await fetch(`${root}/items/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-API-KEY": apiKey,
        },
        body: JSON.stringify({}),
      });
      return parsePluggyResponse<PluggyItemPayload>(res, "solicitar atualização da conexão");
    },

    async listAccounts(apiKey: string, itemId: string): Promise<PluggyAccountPayload[]> {
      const res = await fetch(`${root}/accounts?itemId=${encodeURIComponent(itemId)}`, {
        method: "GET",
        headers: { Accept: "application/json", "X-API-KEY": apiKey },
      });
      const data = await parsePluggyResponse<{ results?: PluggyAccountPayload[] }>(res, "listar contas");
      return Array.isArray(data.results) ? data.results : [];
    },

    async listTransactions(
      apiKey: string,
      accountId: string,
      opts: { dateFrom: string; dateTo: string; next?: string | null }
    ): Promise<{ results: PluggyTransactionPayload[]; next: string | null }> {
      let url: string;
      if (opts.next) {
        if (opts.next.startsWith("http://") || opts.next.startsWith("https://")) {
          url = opts.next;
        } else if (opts.next.startsWith("/")) {
          url = `${root}${opts.next}`;
        } else if (opts.next.startsWith("?")) {
          url = `${root}/v2/transactions${opts.next}`;
        } else {
          const qs = new URLSearchParams({
            accountId,
            dateFrom: opts.dateFrom,
            dateTo: opts.dateTo,
            after: opts.next,
          });
          url = `${root}/v2/transactions?${qs.toString()}`;
        }
      } else {
        const qs = new URLSearchParams({
          accountId,
          dateFrom: opts.dateFrom,
          dateTo: opts.dateTo,
        });
        url = `${root}/v2/transactions?${qs.toString()}`;
      }
      const res = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json", "X-API-KEY": apiKey },
      });
      const data = await parsePluggyResponse<{
        results?: PluggyTransactionPayload[];
        next?: string | null;
      }>(res, "listar transações");
      return {
        results: Array.isArray(data.results) ? data.results : [],
        next: typeof data.next === "string" && data.next.trim() ? data.next.trim() : null,
      };
    },

    async listWebhooks(apiKey: string): Promise<Array<{ id: string; url: string; event: string }>> {
      const res = await fetch(`${root}/webhooks`, {
        method: "GET",
        headers: { Accept: "application/json", "X-API-KEY": apiKey },
      });
      const data = await parsePluggyResponse<{ results?: Array<{ id: string; url: string; event: string }> }>(
        res,
        "listar webhooks"
      );
      return Array.isArray(data.results) ? data.results : [];
    },

    async createWebhook(
      apiKey: string,
      opts: { url: string; event: string; headers?: Record<string, string> }
    ): Promise<{ id: string }> {
      const res = await fetch(`${root}/webhooks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-API-KEY": apiKey,
        },
        body: JSON.stringify(opts),
      });
      const data = await parsePluggyResponse<{ id?: string }>(res, "registrar webhook");
      if (!data.id) {
        throw new PluggyError("Pluggy não retornou ID do webhook criado.", 502);
      }
      return { id: data.id };
    },

    async deleteWebhook(apiKey: string, webhookId: string): Promise<void> {
      const res = await fetch(`${root}/webhooks/${encodeURIComponent(webhookId)}`, {
        method: "DELETE",
        headers: { Accept: "application/json", "X-API-KEY": apiKey },
      });
      if (res.status === 404) return;
      await parsePluggyResponse<Record<string, unknown>>(res, "remover webhook");
    },
  };
}

// === CRIPTOGRAFIA AES-256-GCM PARA SEGREDOS EM REPOUSO ===
function deriveEncryptionKey(jwtSecret: string): Buffer {
  return crypto.createHash("sha256").update(`folio-open-finance-v1:${jwtSecret}`).digest();
}

export function encryptSecret(plaintext: string, jwtSecret: string): string {
  const key = deriveEncryptionKey(jwtSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(encoded: string, jwtSecret: string): string {
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new PluggyError("Formato de segredo criptografado inválido.", 500);
  }
  const key = deriveEncryptionKey(jwtSecret);
  const iv = Buffer.from(parts[1], "hex");
  const tag = Buffer.from(parts[2], "hex");
  const ciphertext = Buffer.from(parts[3], "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function timingSafeEqualsStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Valida assinatura HMAC-SHA256 `X-Pluggy-Signature: t=<timestamp>,v1=<hex>` sobre `<t>.<rawBody>`.
 */
export function verifyPluggyWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  nowMs = Date.now()
): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = new Map<string, string>();
  for (const segment of signatureHeader.split(",")) {
    const idx = segment.indexOf("=");
    if (idx > 0) {
      parts.set(segment.slice(0, idx).trim(), segment.slice(idx + 1).trim());
    }
  }
  const timestampRaw = parts.get("t");
  const v1 = parts.get("v1");
  if (!timestampRaw || !v1) return false;
  const tsNum = Number(timestampRaw);
  if (!Number.isFinite(tsNum)) return false;
  const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
  if (Math.abs(nowMs - tsMs) > 5 * 60 * 1000) return false;

  const expected = crypto.createHmac("sha256", secret).update(`${timestampRaw}.${rawBody}`).digest("hex");
  return timingSafeEqualsStr(v1.toLowerCase(), expected.toLowerCase());
}

function isPluggyAllowedWebhookUrl(url: string | null | undefined): boolean {
  if (!url || !url.startsWith("https://")) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.endsWith(".local") ||
      host.endsWith(".sslip.io") ||
      host.endsWith(".nip.io") ||
      host.endsWith(".xip.io")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractDayFromIso(iso: string | null | undefined): number | null {
  if (!iso || iso.length < 10) return null;
  const day = Number(iso.slice(8, 10));
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

function toCents(amount: number | null | undefined): number {
  if (amount == null || !Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

function normalizePluggyAccount(acc: PluggyAccountPayload, itemId: string): OpenFinanceRemoteAccount {
  const normalizedType: PluggyAccountType = acc.type === "CREDIT" ? "CREDIT" : "BANK";
  const cd = acc.creditData ?? null;
  return {
    pluggyAccountId: acc.id,
    pluggyItemId: acc.itemId || itemId,
    name: acc.name || acc.marketingName || (normalizedType === "CREDIT" ? "Cartão" : "Conta"),
    marketingName: acc.marketingName ?? null,
    type: normalizedType,
    subtype: acc.subtype || normalizedType,
    number: acc.number ?? null,
    balanceCents: toCents(acc.balance),
    currencyCode: acc.currencyCode || "BRL",
    creditLimitCents: cd?.creditLimit != null ? toCents(cd.creditLimit) : null,
    availableCreditLimitCents: cd?.availableCreditLimit != null ? toCents(cd.availableCreditLimit) : null,
    closingDay: extractDayFromIso(cd?.balanceCloseDate),
    dueDay: extractDayFromIso(cd?.balanceDueDate),
  };
}

const BILL_PAYMENT_REGEX =
  /\b(pagamento\s+(recebido|de\s+fatura|fatura|efetuado|cartao)|pagto\s+fatura|credit\s+card\s+payment|bill\s+payment)\b/i;

function isCreditCardBillPayment(tx: PluggyTransactionPayload): boolean {
  const desc = `${tx.description || ""} ${tx.descriptionRaw || ""} ${tx.category || ""}`;
  return BILL_PAYMENT_REGEX.test(desc);
}

function detectIsPix(tx: PluggyTransactionPayload): boolean {
  const method = tx.paymentData?.paymentMethod?.toUpperCase() || "";
  if (method.includes("PIX")) return true;
  return /\bpix\b/i.test(`${tx.description || ""} ${tx.descriptionRaw || ""}`);
}

function addDaysIso(baseDate: Date, deltaDays: number): string {
  const d = new Date(baseDate.getTime() + deltaDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function mapItemRow(r: Record<string, unknown>): OpenFinanceItem {
  return {
    id: String(r.id),
    pluggyItemId: String(r.pluggy_item_id),
    connectorName: String(r.connector_name),
    connectorImageUrl: r.connector_image_url ? String(r.connector_image_url) : null,
    status: String(r.status),
    lastSyncedAt: r.last_synced_at ? String(r.last_synced_at) : null,
    lastError: r.last_error ? String(r.last_error) : null,
    createdAt: String(r.created_at),
  };
}

function mapMappingRow(r: Record<string, unknown>): OpenFinanceMapping {
  return {
    id: String(r.id),
    pluggyItemId: String(r.pluggy_item_id),
    pluggyAccountId: String(r.pluggy_account_id),
    pluggyAccountName: String(r.pluggy_account_name),
    pluggyAccountType: String(r.pluggy_account_type) === "CREDIT" ? "CREDIT" : "BANK",
    bookId: String(r.book_id),
    bookName: r.book_name ? String(r.book_name) : undefined,
    folioAccountId: String(r.folio_account_id),
    folioAccountName: r.folio_account_name ? String(r.folio_account_name) : undefined,
    folioAccountType: r.folio_account_type ? (String(r.folio_account_type) as AccountType) : undefined,
    lastSyncedAt: r.last_synced_at ? String(r.last_synced_at) : null,
    lastBalanceCents: r.last_balance_cents != null ? Number(r.last_balance_cents) : null,
    createdAt: String(r.created_at),
  };
}

export function createPluggyService(deps: {
  db: DbClient;
  ledger: Ledger;
  config: ServerConfig;
  eventBus: AiEventBus;
  client?: PluggyHttpClient;
}) {
  const { db, ledger, config, eventBus } = deps;
  const client = deps.client ?? createPluggyFetchClient();

  // Cache em memória da API key do Pluggy (válida 2h; renovamos após 1h50)
  const apiKeyCache = new Map<string, { apiKey: string; expiresAt: number }>();

  interface ResolvedCreds {
    clientId: string;
    clientSecret: string;
    webhookSecret: string | null;
    pluggyWebhookId: string | null;
    webhookUrl: string | null;
    autoSyncEnabled: boolean;
    lastSyncAt: string | null;
    lastError: string | null;
  }

  async function resolveCredentials(userId: string): Promise<ResolvedCreds | null> {
    const row = await db.get<Record<string, unknown>>(
      "SELECT * FROM open_finance_config WHERE user_id = $1",
      [userId]
    );
    if (row) {
      const clientId = String(row.client_id || "").trim();
      const secretEnc = String(row.client_secret_enc || "").trim();
      if (clientId && secretEnc) {
        const clientSecret = decryptSecret(secretEnc, config.jwtSecret);
        const webhookSecret = row.webhook_secret_enc
          ? decryptSecret(String(row.webhook_secret_enc), config.jwtSecret)
          : config.pluggyWebhookSecret || null;
        return {
          clientId,
          clientSecret,
          webhookSecret,
          pluggyWebhookId: row.pluggy_webhook_id ? String(row.pluggy_webhook_id) : null,
          webhookUrl: row.webhook_url ? String(row.webhook_url) : null,
          autoSyncEnabled: Boolean(Number(row.auto_sync_enabled ?? 1)),
          lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
          lastError: row.last_error ? String(row.last_error) : null,
        };
      }
    }
    if (config.pluggyClientId && config.pluggyClientSecret) {
      return {
        clientId: config.pluggyClientId,
        clientSecret: config.pluggyClientSecret,
        webhookSecret: config.pluggyWebhookSecret || null,
        pluggyWebhookId: null,
        webhookUrl: config.publicBaseUrl ? `${config.publicBaseUrl}/api/open-finance/webhook` : null,
        autoSyncEnabled: true,
        lastSyncAt: null,
        lastError: null,
      };
    }
    return null;
  }

  async function getApiKey(userId: string, forceRefresh = false): Promise<string> {
    const cached = apiKeyCache.get(userId);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return cached.apiKey;
    }
    const creds = await resolveCredentials(userId);
    if (!creds) {
      throw new PluggyError(
        "Open Finance ainda não configurado. Informe o Client ID e o Client Secret do Pluggy em Configurações.",
        400
      );
    }
    const { apiKey } = await client.authenticate(creds.clientId, creds.clientSecret);
    apiKeyCache.set(userId, { apiKey, expiresAt: Date.now() + 110 * 60 * 1000 });
    return apiKey;
  }

  async function withApiKey<T>(userId: string, fn: (apiKey: string) => Promise<T>): Promise<T> {
    const key = await getApiKey(userId, false);
    try {
      return await fn(key);
    } catch (err) {
      if (err instanceof PluggyError && err.statusCode === 401) {
        const refreshed = await getApiKey(userId, true);
        return fn(refreshed);
      }
      throw err;
    }
  }

  function defaultWebhookUrl(): string | null {
    return config.publicBaseUrl ? `${config.publicBaseUrl}/api/open-finance/webhook` : null;
  }

  async function getConfigStatus(userId: string): Promise<OpenFinanceConfigStatus> {
    const row = await db.get<Record<string, unknown>>(
      "SELECT * FROM open_finance_config WHERE user_id = $1",
      [userId]
    );
    if (row) {
      const clientId = String(row.client_id || "").trim() || null;
      const hasClientSecret = Boolean(row.client_secret_enc);
      const hasWebhookSecret = Boolean(row.webhook_secret_enc) || Boolean(config.pluggyWebhookSecret);
      return {
        configured: Boolean(clientId && hasClientSecret),
        clientId,
        hasClientSecret,
        hasWebhookSecret,
        webhookUrl: row.webhook_url ? String(row.webhook_url) : defaultWebhookUrl(),
        pluggyWebhookId: row.pluggy_webhook_id ? String(row.pluggy_webhook_id) : null,
        autoSyncEnabled: Boolean(Number(row.auto_sync_enabled ?? 1)),
        lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
        lastError: row.last_error ? String(row.last_error) : null,
      };
    }
    const envConfigured = Boolean(config.pluggyClientId && config.pluggyClientSecret);
    return {
      configured: envConfigured,
      clientId: config.pluggyClientId || null,
      hasClientSecret: Boolean(config.pluggyClientSecret),
      hasWebhookSecret: Boolean(config.pluggyWebhookSecret),
      webhookUrl: defaultWebhookUrl(),
      pluggyWebhookId: null,
      autoSyncEnabled: true,
      lastSyncAt: null,
      lastError: null,
    };
  }

  async function listItems(userId: string): Promise<OpenFinanceItem[]> {
    const rows = await db.query<Record<string, unknown>>(
      "SELECT * FROM open_finance_items WHERE user_id = $1 ORDER BY created_at DESC",
      [userId]
    );
    return rows.map(mapItemRow);
  }

  async function listMappings(userId: string): Promise<OpenFinanceMapping[]> {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT m.*, b.name AS book_name, a.name AS folio_account_name, a.type AS folio_account_type
       FROM open_finance_mappings m
       LEFT JOIN books b ON b.id = m.book_id
       LEFT JOIN accounts a ON a.id = m.folio_account_id
       WHERE m.user_id = $1
       ORDER BY m.created_at ASC`,
      [userId]
    );
    return rows.map(mapMappingRow);
  }

  async function saveConfig(
    userId: string,
    input: {
      clientId: string;
      clientSecret?: string;
      webhookSecret?: string;
      webhookUrl?: string | null;
      autoSyncEnabled?: boolean;
    }
  ): Promise<OpenFinanceConfigStatus> {
    const clientId = input.clientId.trim();
    const existing = await db.get<Record<string, unknown>>(
      "SELECT * FROM open_finance_config WHERE user_id = $1",
      [userId]
    );

    const nextSecretEnc = input.clientSecret?.trim()
      ? encryptSecret(input.clientSecret.trim(), config.jwtSecret)
      : existing?.client_secret_enc
        ? String(existing.client_secret_enc)
        : config.pluggyClientSecret
          ? encryptSecret(config.pluggyClientSecret, config.jwtSecret)
          : "";

    if (!nextSecretEnc) {
      throw new PluggyError("Informe o Client Secret do Pluggy na primeira configuração.", 400);
    }

    const nextWebhookSecretEnc = input.webhookSecret?.trim()
      ? encryptSecret(input.webhookSecret.trim(), config.jwtSecret)
      : existing?.webhook_secret_enc
        ? String(existing.webhook_secret_enc)
        : null;

    const nextWebhookUrl =
      input.webhookUrl !== undefined
        ? input.webhookUrl?.trim() || null
        : existing?.webhook_url
          ? String(existing.webhook_url)
          : defaultWebhookUrl();

    const nextAutoSync =
      input.autoSyncEnabled !== undefined
        ? input.autoSyncEnabled
          ? 1
          : 0
        : existing
          ? Number(existing.auto_sync_enabled ?? 1)
          : 1;

    const now = new Date().toISOString();
    if (existing) {
      await db.run(
        `UPDATE open_finance_config
         SET client_id = $1, client_secret_enc = $2, webhook_secret_enc = $3, webhook_url = $4, auto_sync_enabled = $5, last_error = NULL, updated_at = $6
         WHERE user_id = $7`,
        [clientId, nextSecretEnc, nextWebhookSecretEnc, nextWebhookUrl, nextAutoSync, now, userId]
      );
    } else {
      await db.run(
        `INSERT INTO open_finance_config (user_id, client_id, client_secret_enc, webhook_secret_enc, webhook_url, auto_sync_enabled, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [userId, clientId, nextSecretEnc, nextWebhookSecretEnc, nextWebhookUrl, nextAutoSync, now]
      );
    }

    apiKeyCache.delete(userId);
    return getConfigStatus(userId);
  }

  async function upsertItemRecord(userId: string, remote: PluggyItemPayload): Promise<OpenFinanceItem> {
    const existing = await db.get<Record<string, unknown>>(
      "SELECT * FROM open_finance_items WHERE pluggy_item_id = $1",
      [remote.id]
    );
    const connectorName = remote.connector?.name || "Instituição Open Finance";
    const connectorImageUrl = remote.connector?.imageUrl ?? null;
    const status = remote.status || "UPDATED";
    const lastError = remote.error?.message ?? null;
    const now = new Date().toISOString();

    if (existing) {
      if (String(existing.user_id) !== userId) {
        throw new PluggyError("Este Item ID do Pluggy já está vinculado a outra conta.", 409);
      }
      await db.run(
        `UPDATE open_finance_items
         SET connector_name = $1, connector_image_url = $2, status = $3, last_error = $4
         WHERE pluggy_item_id = $5`,
        [connectorName, connectorImageUrl, status, lastError, remote.id]
      );
      const updated = await db.get<Record<string, unknown>>(
        "SELECT * FROM open_finance_items WHERE pluggy_item_id = $1",
        [remote.id]
      );
      return mapItemRow(updated!);
    }

    const id = newId("ofi");
    await db.run(
      `INSERT INTO open_finance_items (id, user_id, pluggy_item_id, connector_name, connector_image_url, status, last_error, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, userId, remote.id, connectorName, connectorImageUrl, status, lastError, now]
    );
    const inserted = await db.get<Record<string, unknown>>(
      "SELECT * FROM open_finance_items WHERE id = $1",
      [id]
    );
    return mapItemRow(inserted!);
  }

  async function syncMappingsBatch(
    userId: string,
    mappings: OpenFinanceMapping[],
    opts?: { fromDays?: number }
  ): Promise<OpenFinanceSyncResult> {
    const syncedAt = new Date().toISOString();
    if (mappings.length === 0) {
      return {
        ok: true,
        syncedAccounts: 0,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        errors: [],
        syncedAt,
      };
    }

    const fromDays = Math.min(Math.max(opts?.fromDays ?? 90, 1), 365);
    const nowDate = new Date();
    const fromIso = addDaysIso(nowDate, -fromDays);
    const toIso = addDaysIso(nowDate, 60);

    let syncedAccounts = 0;
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];
    const touchedBooks = new Set<string>();

    // Agrupa mapeamentos por pluggyItemId para reutilizar listAccounts
    const byItem = new Map<string, OpenFinanceMapping[]>();
    for (const m of mappings) {
      const list = byItem.get(m.pluggyItemId) ?? [];
      list.push(m);
      byItem.set(m.pluggyItemId, list);
    }

    for (const [pluggyItemId, itemMappings] of byItem.entries()) {
      let remoteAccounts: OpenFinanceRemoteAccount[] = [];
      try {
        const remoteItem = await withApiKey(userId, (key) => client.getItem(key, pluggyItemId));
        await upsertItemRecord(userId, remoteItem);
        const rawAccounts = await withApiKey(userId, (key) => client.listAccounts(key, pluggyItemId));
        remoteAccounts = rawAccounts.map((a) => normalizePluggyAccount(a, pluggyItemId));
      } catch (err) {
        const msg = `Item ${pluggyItemId}: ${(err as Error).message}`;
        errors.push(msg);
        await db.run("UPDATE open_finance_items SET last_error = $1 WHERE pluggy_item_id = $2 AND user_id = $3", [
          msg,
          pluggyItemId,
          userId,
        ]);
        continue;
      }

      const remoteById = new Map(remoteAccounts.map((a) => [a.pluggyAccountId, a]));

      for (const mapping of itemMappings) {
        const remoteAcc = remoteById.get(mapping.pluggyAccountId);
        if (!remoteAcc) {
          errors.push(`Conta Pluggy "${mapping.pluggyAccountName}" (${mapping.pluggyAccountId}) não retornada pelo banco.`);
          continue;
        }

        // Verifica que conta Folio ainda existe e pertence ao usuário
        const folioAccRow = await db.get<Record<string, unknown>>(
          `SELECT a.* FROM accounts a
           INNER JOIN books b ON b.id = a.book_id
           WHERE a.id = $1 AND a.book_id = $2 AND b.user_id = $3`,
          [mapping.folioAccountId, mapping.bookId, userId]
        );
        if (!folioAccRow) {
          errors.push(`Conta Folio vinculada a "${mapping.pluggyAccountName}" não foi encontrada.`);
          continue;
        }

        const folioAccType = String(folioAccRow.type) as AccountType;
        const closingDay = folioAccRow.closing_day != null ? Number(folioAccRow.closing_day) : remoteAcc.closingDay ?? 10;

        // Paginação via cursor na API Pluggy v2 (GET /v2/transactions)
        const allPluggyTxs: PluggyTransactionPayload[] = [];
        try {
          let nextCursor: string | null = null;
          const MAX_PAGES = 20;
          for (let p = 0; p < MAX_PAGES; p++) {
            const resp = await withApiKey(userId, (key) =>
              client.listTransactions(key, mapping.pluggyAccountId, {
                dateFrom: fromIso,
                dateTo: toIso,
                next: nextCursor,
              })
            );
            allPluggyTxs.push(...resp.results);
            if (!resp.next) break;
            nextCursor = resp.next;
          }
        } catch (err) {
          errors.push(`Conta "${mapping.pluggyAccountName}": ${(err as Error).message}`);
          continue;
        }

        // Gravação idempotente no banco (source = 'open_finance', external_id = 'pluggy:<id>')
        await db.withTransaction(async (tx) => {
          for (const ptx of allPluggyTxs) {
            const amountCents = toCents(Math.abs(ptx.amount));
            if (amountCents <= 0) {
              skippedCount += 1;
              continue;
            }
            const externalId = `pluggy:${ptx.id}`;
            const dateIso = String(ptx.date || syncedAt).slice(0, 10);
            const description = (ptx.description || ptx.descriptionRaw || "Lançamento Open Finance").trim();
            const status = String(ptx.status || "POSTED").toUpperCase() === "PENDING" ? "pending" : "realized";
            const isPix = detectIsPix(ptx) ? 1 : 0;
            const instNum = ptx.creditCardMetadata?.installmentNumber ?? null;
            const instTot = ptx.creditCardMetadata?.totalInstallments ?? null;

            const isCredit = String(ptx.type || "").toUpperCase() === "CREDIT";
            let kind: "income" | "expense" | "transfer" = isCredit ? "income" : "expense";
            let transferSubtype: string | null = null;
            let destinationAccountId: string | null = null;
            let invoiceCycleKey: string | null = null;
            let refundOfTxId: string | null = null;

            if (folioAccType === "card") {
              if (!isCredit) {
                kind = "expense";
              } else if (isCreditCardBillPayment(ptx)) {
                // Pagamento de fatura no cartão: abate a dívida do cartão sem inflar Receitas nem debitar CC em dobro
                kind = "transfer";
                transferSubtype = "invoice_payment";
                destinationAccountId = mapping.folioAccountId;
                invoiceCycleKey = computeInvoiceCycleKey(dateIso, closingDay);
              } else {
                // Crédito/estorno no cartão: reduz despesa e fatura sem inflar Receitas
                kind = "income";
                refundOfTxId = "open_finance_credit";
              }
            }

            const existing = await tx.get<Record<string, unknown>>(
              "SELECT id, source, user_corrected, status, amount_cents, description, date FROM transactions WHERE book_id = $1 AND external_id = $2",
              [mapping.bookId, externalId]
            );

            if (existing) {
              // Nunca sobrescreve lançamento manual/IA ou corrigido pela pessoa (ADR-0005 + ADR-0007)
              if (String(existing.source) !== "open_finance" || Number(existing.user_corrected) === 1) {
                skippedCount += 1;
                continue;
              }
              const changed =
                String(existing.status) !== status ||
                Number(existing.amount_cents) !== amountCents ||
                String(existing.description) !== description ||
                String(existing.date) !== dateIso;
              if (changed) {
                await tx.run(
                  `UPDATE transactions
                   SET status = $1, status_manual = 1, amount_cents = $2, description = $3, date = $4, is_pix = $5,
                       installment_number = $6, installment_total = $7
                   WHERE id = $8`,
                  [status, amountCents, description, dateIso, isPix, instNum, instTot, String(existing.id)]
                );
                updatedCount += 1;
              } else {
                skippedCount += 1;
              }
              continue;
            }

            const txId = newId("tx");
            await tx.run(
              `INSERT INTO transactions (
                 id, book_id, account_id, destination_account_id, refund_of_tx_id, invoice_cycle_key,
                 kind, transfer_subtype, status, status_manual, description, amount_cents, date,
                 tags_json, is_pix, installment_number, installment_total,
                 ai_created, user_corrected, source, external_id, created_at
               ) VALUES (
                 $1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12,$13,$14,$15,$16,0,0,'open_finance',$17,$18
               )`,
              [
                txId,
                mapping.bookId,
                mapping.folioAccountId,
                destinationAccountId,
                refundOfTxId,
                invoiceCycleKey,
                kind,
                transferSubtype,
                status,
                description,
                amountCents,
                dateIso,
                JSON.stringify(["open-finance"]),
                isPix,
                instNum,
                instTot,
                externalId,
                syncedAt,
              ]
            );
            importedCount += 1;
          }
        });

        // Reconcilia saldo real reportado pelo banco (ADR-0007) via seam único do ledger
        await ledger.reconcileOpenFinanceAccount(mapping.bookId, mapping.folioAccountId, {
          realBalanceCents: folioAccType === "checking" ? remoteAcc.balanceCents : undefined,
          limitCents: folioAccType === "card" ? remoteAcc.creditLimitCents : undefined,
          closingDay: folioAccType === "card" ? remoteAcc.closingDay : undefined,
          dueDay: folioAccType === "card" ? remoteAcc.dueDay : undefined,
        });

        await db.run(
          "UPDATE open_finance_mappings SET last_synced_at = $1, last_balance_cents = $2 WHERE id = $3",
          [syncedAt, remoteAcc.balanceCents, mapping.id]
        );
        syncedAccounts += 1;
        touchedBooks.add(mapping.bookId);
      }

      await db.run(
        "UPDATE open_finance_items SET last_synced_at = $1, last_error = NULL WHERE pluggy_item_id = $2 AND user_id = $3",
        [syncedAt, pluggyItemId, userId]
      );
    }

    await db.run(
      "UPDATE open_finance_config SET last_sync_at = $1, last_error = $2 WHERE user_id = $3",
      [syncedAt, errors.length > 0 ? errors[0] : null, userId]
    );

    if (importedCount > 0 || updatedCount > 0 || syncedAccounts > 0) {
      for (const bookId of touchedBooks) {
        eventBus.emit({
          type: "open_finance_synced",
          userId,
          bookId,
          summary: `Open Finance sincronizado: ${importedCount} novo(s), ${updatedCount} atualizado(s).`,
          at: syncedAt,
        });
      }
    }

    return {
      ok: errors.length === 0,
      syncedAccounts,
      importedCount,
      updatedCount,
      skippedCount,
      errors,
      syncedAt,
    };
  }

  return {
    async getStatus(userId: string): Promise<OpenFinanceStatusResponse> {
      const [cfg, items, mappings] = await Promise.all([
        getConfigStatus(userId),
        listItems(userId),
        listMappings(userId),
      ]);
      return { config: cfg, items, mappings };
    },

    saveConfig,

    async createProvisionToken(userId: string): Promise<{ provisionToken: string; expiresAt: string }> {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
      const raw = `fl_ofp_${crypto.randomBytes(24).toString("hex")}`;
      await db.run("DELETE FROM open_finance_provision_tokens WHERE expires_at < $1", [now.toISOString()]);
      await db.run(
        "INSERT INTO open_finance_provision_tokens (id, user_id, token_hash, expires_at, created_at) VALUES ($1,$2,$3,$4,$5)",
        [newId("ofp"), userId, sha256(raw), expiresAt, now.toISOString()]
      );
      return { provisionToken: raw, expiresAt };
    },

    async provisionConfigWithToken(input: {
      provisionToken: string;
      clientId: string;
      clientSecret: string;
      webhookSecret?: string;
      webhookUrl?: string | null;
    }): Promise<{ config: OpenFinanceConfigStatus; authOk: boolean; authError?: string }> {
      const tokenHash = sha256(input.provisionToken.trim());
      const row = await db.get<{ id: string; user_id: string; expires_at: string }>(
        "SELECT id, user_id, expires_at FROM open_finance_provision_tokens WHERE token_hash = $1",
        [tokenHash]
      );
      if (!row) {
        throw new PluggyError("Token de provisionamento inválido ou já utilizado.", 401);
      }
      // Queima o token imediatamente (uso único)
      await db.run("DELETE FROM open_finance_provision_tokens WHERE id = $1", [row.id]);

      if (row.expires_at < new Date().toISOString()) {
        throw new PluggyError("Token de provisionamento expirado. Gere um novo.", 401);
      }

      const saved = await saveConfig(row.user_id, {
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        webhookSecret: input.webhookSecret,
        webhookUrl: input.webhookUrl,
      });

      try {
        await getApiKey(row.user_id, true);
        return { config: saved, authOk: true };
      } catch (err) {
        const msg = (err as Error).message;
        await db.run("UPDATE open_finance_config SET last_error = $1 WHERE user_id = $2", [msg, row.user_id]);
        return { config: await getConfigStatus(row.user_id), authOk: false, authError: msg };
      }
    },

    async testConnection(userId: string): Promise<{ ok: true; clientId: string; authenticatedAt: string }> {
      const creds = await resolveCredentials(userId);
      if (!creds) {
        throw new PluggyError("Open Finance ainda não configurado.", 400);
      }
      await getApiKey(userId, true);
      const authenticatedAt = new Date().toISOString();
      await db.run("UPDATE open_finance_config SET last_error = NULL WHERE user_id = $1", [userId]);
      return { ok: true, clientId: creds.clientId, authenticatedAt };
    },

    async createConnectToken(
      userId: string,
      opts?: { itemId?: string; webhookUrl?: string }
    ): Promise<{ accessToken: string; connectUrl: string }> {
      const creds = await resolveCredentials(userId);
      const candidateWebhook = opts?.webhookUrl?.trim() || creds?.webhookUrl || defaultWebhookUrl() || undefined;
      const webhookUrl = isPluggyAllowedWebhookUrl(candidateWebhook) ? candidateWebhook : undefined;
      const { accessToken } = await withApiKey(userId, async (key) => {
        try {
          return await client.createConnectToken(key, {
            itemId: opts?.itemId,
            clientUserId: userId,
            webhookUrl,
          });
        } catch (err) {
          if (webhookUrl && err instanceof PluggyError && /webhook/i.test(err.message)) {
            return client.createConnectToken(key, {
              itemId: opts?.itemId,
              clientUserId: userId,
            });
          }
          throw err;
        }
      });
      return {
        accessToken,
        connectUrl: `https://connect.pluggy.ai/?connect_token=${encodeURIComponent(accessToken)}`,
      };
    },

    async registerWebhook(
      userId: string,
      webhookUrlOverride?: string
    ): Promise<{ webhookId: string; webhookUrl: string; config: OpenFinanceConfigStatus }> {
      const creds = await resolveCredentials(userId);
      if (!creds) {
        throw new PluggyError("Configure o Client ID e Client Secret do Pluggy antes de registrar o webhook.", 400);
      }
      const targetUrl = (webhookUrlOverride?.trim() || creds.webhookUrl || defaultWebhookUrl() || "").trim();
      if (!targetUrl || !targetUrl.startsWith("https://")) {
        throw new PluggyError("Informe uma URL pública HTTPS válida para o webhook (ex.: https://seu-dominio/api/open-finance/webhook).", 400);
      }

      const generatedSecret = `fl_wh_${crypto.randomBytes(24).toString("hex")}`;

      const webhookId = await withApiKey(userId, async (key) => {
        // Remove webhook anterior para a mesma URL se existir
        try {
          const existingList = await client.listWebhooks(key);
          for (const wh of existingList) {
            if (wh.url === targetUrl || (creds.pluggyWebhookId && wh.id === creds.pluggyWebhookId)) {
              await client.deleteWebhook(key, wh.id);
            }
          }
        } catch {
          /* prossegue com criação */
        }

        const created = await client.createWebhook(key, {
          url: targetUrl,
          event: "all",
          headers: { "X-Folio-Webhook-Token": generatedSecret },
        });
        return created.id;
      });

      const now = new Date().toISOString();
      const existingRow = await db.get<{ user_id: string }>(
        "SELECT user_id FROM open_finance_config WHERE user_id = $1",
        [userId]
      );
      const secretEnc = encryptSecret(generatedSecret, config.jwtSecret);
      if (existingRow) {
        await db.run(
          "UPDATE open_finance_config SET webhook_secret_enc = $1, pluggy_webhook_id = $2, webhook_url = $3, updated_at = $4 WHERE user_id = $5",
          [secretEnc, webhookId, targetUrl, now, userId]
        );
      } else {
        await db.run(
          `INSERT INTO open_finance_config (user_id, client_id, client_secret_enc, webhook_secret_enc, pluggy_webhook_id, webhook_url, auto_sync_enabled, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,1,$7)`,
          [
            userId,
            creds.clientId,
            encryptSecret(creds.clientSecret, config.jwtSecret),
            secretEnc,
            webhookId,
            targetUrl,
            now,
          ]
        );
      }

      return { webhookId, webhookUrl: targetUrl, config: await getConfigStatus(userId) };
    },

    async addItem(
      userId: string,
      pluggyItemId: string
    ): Promise<{ item: OpenFinanceItem; accounts: OpenFinanceRemoteAccount[] }> {
      const cleanId = pluggyItemId.trim();
      const remoteItem = await withApiKey(userId, (key) => client.getItem(key, cleanId));
      const item = await upsertItemRecord(userId, remoteItem);
      const rawAccounts = await withApiKey(userId, (key) => client.listAccounts(key, cleanId));
      const accounts = rawAccounts.map((a) => normalizePluggyAccount(a, cleanId));
      return { item, accounts };
    },

    async removeItem(userId: string, pluggyItemId: string): Promise<void> {
      await db.withTransaction(async (tx) => {
        await tx.run("DELETE FROM open_finance_mappings WHERE user_id = $1 AND pluggy_item_id = $2", [
          userId,
          pluggyItemId,
        ]);
        await tx.run("DELETE FROM open_finance_items WHERE user_id = $1 AND pluggy_item_id = $2", [
          userId,
          pluggyItemId,
        ]);
      });
    },

    async listRemoteAccounts(userId: string, pluggyItemId: string): Promise<OpenFinanceRemoteAccount[]> {
      const itemRow = await db.get<{ id: string }>(
        "SELECT id FROM open_finance_items WHERE user_id = $1 AND pluggy_item_id = $2",
        [userId, pluggyItemId]
      );
      if (!itemRow) {
        throw new PluggyError("Conexão (Item) não encontrada para esta conta.", 404);
      }
      const rawAccounts = await withApiKey(userId, (key) => client.listAccounts(key, pluggyItemId));
      return rawAccounts.map((a) => normalizePluggyAccount(a, pluggyItemId));
    },

    async saveMapping(
      userId: string,
      input: {
        pluggyItemId: string;
        pluggyAccountId: string;
        pluggyAccountName: string;
        pluggyAccountType: PluggyAccountType;
        bookId: string;
        folioAccountId: string;
      }
    ): Promise<OpenFinanceMapping> {
      // Regra ADR-0007: mapeamento explícito 1-para-1 com conta já existente (nunca cria conta automática)
      const itemRow = await db.get<{ id: string }>(
        "SELECT id FROM open_finance_items WHERE user_id = $1 AND pluggy_item_id = $2",
        [userId, input.pluggyItemId]
      );
      if (!itemRow) {
        throw new PluggyError("Vincule o Item do Pluggy antes de mapear suas contas.", 404);
      }

      const folioAcc = await db.get<{ id: string; type: string; name: string }>(
        `SELECT a.id, a.type, a.name FROM accounts a
         INNER JOIN books b ON b.id = a.book_id
         WHERE a.id = $1 AND a.book_id = $2 AND b.user_id = $3`,
        [input.folioAccountId, input.bookId, userId]
      );
      if (!folioAcc) {
        throw new PluggyError("Conta de destino não encontrada no Livro selecionado.", 404);
      }

      if (input.pluggyAccountType === "BANK" && folioAcc.type !== "checking") {
        throw new PluggyError(
          "Contas bancárias do Open Finance só podem ser vinculadas a uma Conta corrente no Folio.",
          400
        );
      }
      if (input.pluggyAccountType === "CREDIT" && folioAcc.type !== "card") {
        throw new PluggyError(
          "Cartões de crédito do Open Finance só podem ser vinculados a um Cartão no Folio.",
          400
        );
      }

      const otherUsingFolioAcc = await db.get<{ id: string; pluggy_account_id: string }>(
        "SELECT id, pluggy_account_id FROM open_finance_mappings WHERE user_id = $1 AND folio_account_id = $2 AND pluggy_account_id != $3",
        [userId, input.folioAccountId, input.pluggyAccountId]
      );
      if (otherUsingFolioAcc) {
        throw new PluggyError(
          `A conta "${folioAcc.name}" já está mapeada para outra conta do Open Finance (regra 1-para-1 da ADR-0007).`,
          409
        );
      }

      const now = new Date().toISOString();
      const existing = await db.get<{ id: string }>(
        "SELECT id FROM open_finance_mappings WHERE pluggy_account_id = $1 AND user_id = $2",
        [input.pluggyAccountId, userId]
      );

      let mappingId: string;
      if (existing) {
        mappingId = existing.id;
        await db.run(
          `UPDATE open_finance_mappings
           SET pluggy_item_id = $1, pluggy_account_name = $2, pluggy_account_type = $3, book_id = $4, folio_account_id = $5
           WHERE id = $6`,
          [
            input.pluggyItemId,
            input.pluggyAccountName,
            input.pluggyAccountType,
            input.bookId,
            input.folioAccountId,
            mappingId,
          ]
        );
      } else {
        mappingId = newId("ofm");
        await db.run(
          `INSERT INTO open_finance_mappings (id, user_id, pluggy_item_id, pluggy_account_id, pluggy_account_name, pluggy_account_type, book_id, folio_account_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            mappingId,
            userId,
            input.pluggyItemId,
            input.pluggyAccountId,
            input.pluggyAccountName,
            input.pluggyAccountType,
            input.bookId,
            input.folioAccountId,
            now,
          ]
        );
      }

      const all = await listMappings(userId);
      return all.find((m) => m.id === mappingId)!;
    },

    async deleteMapping(userId: string, mappingId: string): Promise<void> {
      await db.run("DELETE FROM open_finance_mappings WHERE id = $1 AND user_id = $2", [mappingId, userId]);
    },

    async sync(
      userId: string,
      opts?: { itemId?: string; mappingId?: string; fromDays?: number; triggerRefresh?: boolean }
    ): Promise<OpenFinanceSyncResult> {
      const allMappings = await listMappings(userId);
      let targetMappings = allMappings;
      if (opts?.mappingId) {
        targetMappings = allMappings.filter((m) => m.id === opts.mappingId);
      } else if (opts?.itemId) {
        targetMappings = allMappings.filter((m) => m.pluggyItemId === opts.itemId);
      }

      if (opts?.triggerRefresh) {
        const uniqueItems = Array.from(new Set(targetMappings.map((m) => m.pluggyItemId)));
        for (const itemId of uniqueItems) {
          try {
            await withApiKey(userId, (key) => client.triggerItemUpdate(key, itemId));
          } catch {
            /* continua com os dados já disponíveis no Pluggy */
          }
        }
      }

      return syncMappingsBatch(userId, targetMappings, { fromDays: opts?.fromDays });
    },

    async handleWebhook(
      rawBody: string,
      headers: Record<string, string | string[] | undefined>
    ): Promise<{ ok: true; event: string; handled: boolean; syncedAccounts?: number }> {
      let payload: PluggyWebhookPayload;
      try {
        payload = JSON.parse(rawBody) as PluggyWebhookPayload;
      } catch {
        throw new PluggyError("Payload JSON inválido no webhook.", 400);
      }

      const event = String(payload.event || "").trim();
      const itemId = payload.itemId ? String(payload.itemId).trim() : "";

      // Descobre qual usuário é dono do item/evento
      let targetUserId: string | null = null;
      if (itemId) {
        const itemRow = await db.get<{ user_id: string }>(
          "SELECT user_id FROM open_finance_items WHERE pluggy_item_id = $1",
          [itemId]
        );
        if (itemRow) targetUserId = itemRow.user_id;
      }
      if (!targetUserId && payload.clientUserId) {
        const userRow = await db.get<{ id: string }>("SELECT id FROM users WHERE id = $1", [payload.clientUserId]);
        if (userRow) targetUserId = userRow.id;
      }
      if (!targetUserId) {
        const cfgRows = await db.query<{ user_id: string }>("SELECT user_id FROM open_finance_config LIMIT 2");
        if (cfgRows.length === 1) targetUserId = cfgRows[0].user_id;
      }

      if (!targetUserId) {
        throw new PluggyError("Nenhuma configuração Open Finance ativa para receber o webhook.", 401);
      }

      const creds = await resolveCredentials(targetUserId);
      const expectedSecret = creds?.webhookSecret || config.pluggyWebhookSecret || "";
      if (!expectedSecret) {
        throw new PluggyError("Webhook secret não configurado para validar a origem do evento.", 401);
      }

      const sigHeader = Array.isArray(headers["x-pluggy-signature"])
        ? headers["x-pluggy-signature"][0]
        : headers["x-pluggy-signature"];
      const tokenHeader = Array.isArray(headers["x-folio-webhook-token"])
        ? headers["x-folio-webhook-token"][0]
        : headers["x-folio-webhook-token"];

      const validToken = Boolean(tokenHeader && timingSafeEqualsStr(tokenHeader, expectedSecret));
      const validHmac = Boolean(sigHeader && verifyPluggyWebhookSignature(rawBody, sigHeader, expectedSecret));

      if (!validToken && !validHmac) {
        throw new PluggyError("Assinatura do webhook Pluggy inválida.", 401);
      }

      if (event === "item/created" && itemId) {
        const remote = await withApiKey(targetUserId, (key) => client.getItem(key, itemId));
        await upsertItemRecord(targetUserId, remote);
        return { ok: true, event, handled: true };
      }

      if (
        (event === "item/updated" ||
          event === "transactions/created" ||
          event === "transactions/updated") &&
        itemId
      ) {
        const allMappings = await listMappings(targetUserId);
        const target = payload.accountId
          ? allMappings.filter((m) => m.pluggyAccountId === payload.accountId)
          : allMappings.filter((m) => m.pluggyItemId === itemId);
        const res = await syncMappingsBatch(targetUserId, target);
        return { ok: true, event, handled: true, syncedAccounts: res.syncedAccounts };
      }

      if (event === "transactions/deleted" && Array.isArray(payload.transactionIds) && payload.transactionIds.length > 0) {
        const externalIds = payload.transactionIds.map((tid) => `pluggy:${tid}`);
        const affectedBooks = new Set<string>();
        for (const extId of externalIds) {
          const txRow = await db.get<{ id: string; book_id: string }>(
            "SELECT id, book_id FROM transactions WHERE external_id = $1 AND source = 'open_finance'",
            [extId]
          );
          if (txRow) {
            await db.run("DELETE FROM transactions WHERE id = $1 AND source = 'open_finance'", [txRow.id]);
            affectedBooks.add(txRow.book_id);
          }
        }
        if (itemId) {
          const itemMappings = (await listMappings(targetUserId)).filter((m) => m.pluggyItemId === itemId);
          if (itemMappings.length > 0) {
            await syncMappingsBatch(targetUserId, itemMappings);
          }
        }
        return { ok: true, event, handled: affectedBooks.size > 0 };
      }

      if (event === "item/error" && itemId) {
        const errMsg = payload.error?.message || "Erro reportado pelo banco na conexão Open Finance.";
        await db.run(
          "UPDATE open_finance_items SET status = 'LOGIN_ERROR', last_error = $1 WHERE pluggy_item_id = $2 AND user_id = $3",
          [errMsg, itemId, targetUserId]
        );
        return { ok: true, event, handled: true };
      }

      return { ok: true, event, handled: false };
    },

    /**
     * Cron diário de segurança (ADR-0007): sincroniza usuários com auto_sync_enabled = 1
     * cuja última sincronização tenha mais de 23 horas (ou nunca rodou).
     */
    async runDailySafetySync(): Promise<{ usersSynced: number; totalImported: number }> {
      const rows = await db.query<{ user_id: string; last_sync_at: string | null }>(
        "SELECT user_id, last_sync_at FROM open_finance_config WHERE auto_sync_enabled = 1"
      );
      const cutoffMs = Date.now() - 23 * 60 * 60 * 1000;
      let usersSynced = 0;
      let totalImported = 0;

      for (const r of rows) {
        const lastMs = r.last_sync_at ? Date.parse(r.last_sync_at) : 0;
        if (Number.isFinite(lastMs) && lastMs > cutoffMs) continue;
        const mappings = await listMappings(r.user_id);
        if (mappings.length === 0) continue;
        try {
          const res = await syncMappingsBatch(r.user_id, mappings);
          usersSynced += 1;
          totalImported += res.importedCount;
        } catch {
          /* erro já persistido em last_error */
        }
      }
      return { usersSynced, totalImported };
    },
  };
}

export type PluggyService = ReturnType<typeof createPluggyService>;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface HealthCheckResult {
  ok: boolean;
  url: string;
  latencyMs?: number;
  dbDriver?: string;
  version?: string;
  error?: string;
}

export interface AiStreamPayload {
  type: "ai_transaction_changed" | "ai_undo" | "open_finance_synced";
  userId: string;
  bookId: string;
  transactionId?: string;
  monthKey?: string;
  summary: string;
  at: string;
}

export interface CloudTransportDeps {
  storage: StorageLike;
  defaultBaseUrl: string;
  locationOrigin: string;
  fetchFn: typeof fetch;
}

const SERVER_URL_KEY = "folio_server_url";
const TOKEN_KEY = "folio_token";

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL inválida. Use o formato https://seu-servidor");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("A URL do servidor deve começar com http:// ou https://");
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}

function isInternalDesktopOrigin(origin: string): boolean {
  const lower = origin.toLowerCase();
  return (
    !lower ||
    lower === "null" ||
    lower.includes("tauri.localhost") ||
    lower.startsWith("tauri://") ||
    lower.startsWith("file://")
  );
}

export function createCloudTransport(deps: CloudTransportDeps) {
  const normalizedDefault = (() => {
    try {
      return normalizeServerUrl(deps.defaultBaseUrl);
    } catch {
      return "";
    }
  })();

  function getServerUrl(): string {
    const saved = deps.storage.getItem(SERVER_URL_KEY);
    if (saved) {
      try {
        return normalizeServerUrl(saved);
      } catch {
        deps.storage.removeItem(SERVER_URL_KEY);
      }
    }
    return normalizedDefault;
  }

  function setServerUrl(raw: string): string {
    const clean = normalizeServerUrl(raw);
    if (!clean) {
      deps.storage.removeItem(SERVER_URL_KEY);
    } else {
      deps.storage.setItem(SERVER_URL_KEY, clean);
    }
    return getServerUrl();
  }

  function resetServerUrl(): string {
    deps.storage.removeItem(SERVER_URL_KEY);
    return getServerUrl();
  }

  function getEffectiveOrigin(): string {
    const configured = getServerUrl();
    if (configured) return configured;
    if (!isInternalDesktopOrigin(deps.locationOrigin)) {
      return deps.locationOrigin.replace(/\/+$/, "");
    }
    return "";
  }

  function getMcpUrl(): string {
    const base = getEffectiveOrigin();
    return base ? `${base}/mcp` : "/mcp";
  }

  function getStoredToken(): string | null {
    return deps.storage.getItem(TOKEN_KEY);
  }

  function setStoredToken(token: string | null): void {
    if (token) deps.storage.setItem(TOKEN_KEY, token);
    else deps.storage.removeItem(TOKEN_KEY);
  }

  function buildUrl(path: string): string {
    const base = getServerUrl();
    return `${base}${path}`;
  }

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = getStoredToken();
    const headers: Record<string, string> = {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...((init.headers as Record<string, string>) || {}),
    };
    const res = await deps.fetchFn(buildUrl(path), { ...init, headers });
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

  async function testConnection(candidateRaw?: string): Promise<HealthCheckResult> {
    let base = "";
    try {
      base = candidateRaw !== undefined ? normalizeServerUrl(candidateRaw) : getServerUrl();
    } catch (err) {
      return { ok: false, url: candidateRaw ?? "", error: (err as Error).message };
    }
    const target = `${base}/health`;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await deps.fetchFn(target, { signal: controller.signal });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        return { ok: false, url: base || deps.locationOrigin, latencyMs, error: `Servidor respondeu HTTP ${res.status}` };
      }
      const data = (await res.json()) as { ok?: boolean; service?: string; dbDriver?: string; version?: string };
      if (!data?.ok || data?.service !== "folio") {
        return { ok: false, url: base || deps.locationOrigin, latencyMs, error: "Endpoint não corresponde a um servidor Folio." };
      }
      return {
        ok: true,
        url: base || deps.locationOrigin,
        latencyMs,
        dbDriver: data.dbDriver,
        version: data.version,
      };
    } catch (err) {
      const msg = (err as Error).name === "AbortError" ? "Tempo esgotado (6s) ao conectar no servidor." : (err as Error).message;
      return { ok: false, url: base || deps.locationOrigin, error: msg || "Não foi possível alcançar o servidor." };
    } finally {
      clearTimeout(timer);
    }
  }

  function openEventStream(opts: {
    onEvent: (payload: AiStreamPayload) => void;
    signal: AbortSignal;
  }): void {
    let attempt = 0;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        opts.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true }
        );
      });

    void (async () => {
      while (!opts.signal.aborted) {
        const token = getStoredToken();
        if (!token) return;
        try {
          const res = await deps.fetchFn(buildUrl("/api/events"), {
            headers: { Authorization: `Bearer ${token}` },
            signal: opts.signal,
          });
          if (res.status === 401 || res.status === 403) {
            return;
          }
          if (!res.ok || !res.body) {
            throw new Error(`SSE HTTP ${res.status}`);
          }
          attempt = 0;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (!opts.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            for (const chunk of chunks) {
              if (!chunk.includes("event: ai")) continue;
              const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
              if (!dataLine) continue;
              try {
                const payload = JSON.parse(dataLine.slice(6)) as AiStreamPayload;
                opts.onEvent(payload);
              } catch {
                /* ignore malformed chunk */
              }
            }
          }
        } catch {
          if (opts.signal.aborted) return;
        }
        attempt = Math.min(attempt + 1, 5);
        const delayMs = Math.min(1000 * Math.pow(2, attempt - 1), 15000);
        await sleep(delayMs);
      }
    })();
  }

  return {
    getDefaultServerUrl: () => normalizedDefault,
    getServerUrl,
    setServerUrl,
    resetServerUrl,
    getEffectiveOrigin,
    getMcpUrl,
    getStoredToken,
    setStoredToken,
    buildUrl,
    request,
    testConnection,
    openEventStream,
  };
}

const memoryFallback = new Map<string, string>();
const safeStorage: StorageLike =
  typeof localStorage !== "undefined"
    ? localStorage
    : {
        getItem: (k) => memoryFallback.get(k) ?? null,
        setItem: (k, v) => void memoryFallback.set(k, v),
        removeItem: (k) => void memoryFallback.delete(k),
      };

const envApiUrl =
  typeof import.meta !== "undefined" && (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL
    ? String((import.meta as unknown as { env?: Record<string, string> }).env!.VITE_API_URL)
    : "";

export const cloudTransport = createCloudTransport({
  storage: safeStorage,
  defaultBaseUrl: envApiUrl,
  locationOrigin: typeof window !== "undefined" ? window.location.origin : "",
  fetchFn: (...args) => fetch(...args),
});

import test from "node:test";
import assert from "node:assert/strict";
import { createCloudTransport, normalizeServerUrl, type StorageLike } from "./cloudTransport.ts";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

test("cloudTransport: Tauri Desktop nunca retorna http://tauri.localhost/mcp e respeita override em runtime", async () => {
  const storage = makeMemoryStorage();
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/health")) {
      return new Response(JSON.stringify({ ok: true, service: "folio", dbDriver: "sqlite", version: "2.0.0" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  };

  const t = createCloudTransport({
    storage,
    defaultBaseUrl: "https://136-248-95-41.sslip.io/",
    locationOrigin: "http://tauri.localhost",
    fetchFn: fakeFetch,
  });

  // Padrão normalizado
  assert.equal(t.getServerUrl(), "https://136-248-95-41.sslip.io");
  assert.equal(t.getMcpUrl(), "https://136-248-95-41.sslip.io/mcp");

  // Override em runtime
  t.setServerUrl("https://folio.meudominio.com///");
  assert.equal(t.getServerUrl(), "https://folio.meudominio.com");
  assert.equal(t.getMcpUrl(), "https://folio.meudominio.com/mcp");

  // Restaurar padrão
  t.resetServerUrl();
  assert.equal(t.getMcpUrl(), "https://136-248-95-41.sslip.io/mcp");

  // Sem default no Tauri nunca vaza tauri.localhost
  const tEmpty = createCloudTransport({
    storage: makeMemoryStorage(),
    defaultBaseUrl: "",
    locationOrigin: "http://tauri.localhost",
    fetchFn: fakeFetch,
  });
  assert.equal(tEmpty.getMcpUrl(), "/mcp");

  // Testar conexão valida /health
  const hc = await t.testConnection("https://136-248-95-41.sslip.io");
  assert.equal(hc.ok, true);
  assert.equal(hc.dbDriver, "sqlite");

  // Normalização rejeita protocolos inválidos
  assert.throws(() => normalizeServerUrl("ftp://invalido"), /http:\/\/ ou https:\/\//);
});

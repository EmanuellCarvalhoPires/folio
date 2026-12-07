import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  KeyRound,
  Landmark,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Webhook,
} from "lucide-react";
import {
  formatBRL,
  type Account,
  type OpenFinanceRemoteAccount,
  type OpenFinanceStatusResponse,
} from "@folio/shared";
import { api, cloudTransport } from "../api/client";
import { useApp } from "../context/AppContext";

export function OpenFinancePanel() {
  const { books, activeBookId, year, month, refresh, refreshBooks, showToast } = useApp();
  const [status, setStatus] = useState<OpenFinanceStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [generatedWebhookToken, setGeneratedWebhookToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingAuth, setTestingAuth] = useState(false);
  const [authStatusMsg, setAuthStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [itemIdInput, setItemIdInput] = useState("");
  const [addingItem, setAddingItem] = useState(false);
  const [openingConnect, setOpeningConnect] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);

  // Mapeamento 1-para-1 de um Item selecionado
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [remoteAccounts, setRemoteAccounts] = useState<OpenFinanceRemoteAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [bookAccountsCache, setBookAccountsCache] = useState<Record<string, Account[]>>({});
  const [draftSelection, setDraftSelection] = useState<Record<string, { bookId: string; folioAccountId: string }>>({});
  const [savingMappingId, setSavingMappingId] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getOpenFinanceStatus();
      setStatus(res);
      setClientId(res.config.clientId || "");
      setAutoSyncEnabled(res.config.autoSyncEnabled);
    } catch {
      /* mantém nulo se não autenticado */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const ensureBookAccounts = useCallback(
    async (bookId: string): Promise<Account[]> => {
      if (!bookId) return [];
      if (bookAccountsCache[bookId]) return bookAccountsCache[bookId];
      const ov = await api.getOverview(bookId, year, month);
      setBookAccountsCache((prev) => ({ ...prev, [bookId]: ov.accounts }));
      return ov.accounts;
    },
    [bookAccountsCache, year, month]
  );

  const handleOpenItemAccounts = async (pluggyItemId: string, preloaded?: OpenFinanceRemoteAccount[]) => {
    setExpandedItemId(pluggyItemId);
    setLoadingAccounts(!preloaded);
    try {
      const accs = preloaded ?? (await api.getOpenFinanceItemAccounts(pluggyItemId)).accounts;
      setRemoteAccounts(accs);
      const defaultBook = activeBookId || books[0]?.id || "";
      if (defaultBook) {
        await ensureBookAccounts(defaultBook);
      }
      const nextDraft: Record<string, { bookId: string; folioAccountId: string }> = {};
      for (const ra of accs) {
        const existing = status?.mappings.find((m) => m.pluggyAccountId === ra.pluggyAccountId);
        if (existing) {
          await ensureBookAccounts(existing.bookId);
          nextDraft[ra.pluggyAccountId] = { bookId: existing.bookId, folioAccountId: existing.folioAccountId };
        } else {
          nextDraft[ra.pluggyAccountId] = { bookId: defaultBook, folioAccountId: "" };
        }
      }
      setDraftSelection(nextDraft);
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setLoadingAccounts(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientId.trim()) return;
    setSavingConfig(true);
    setAuthStatusMsg(null);
    try {
      await api.saveOpenFinanceConfig({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim() || undefined,
        autoSyncEnabled,
        webhookUrl: cloudTransport.buildUrl("/api/open-finance/webhook"),
      });
      setClientSecret("");
      await loadStatus();
      showToast({ text: "Credenciais Open Finance salvas com criptografia", tone: "success" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestAuth = async () => {
    setTestingAuth(true);
    setAuthStatusMsg(null);
    try {
      const res = await api.testOpenFinanceConnection();
      setAuthStatusMsg({
        ok: true,
        text: `Autenticado com sucesso na API Pluggy (${new Date(res.authenticatedAt).toLocaleTimeString("pt-BR")}).`,
      });
      await loadStatus();
    } catch (err) {
      setAuthStatusMsg({ ok: false, text: (err as Error).message });
    } finally {
      setTestingAuth(false);
    }
  };

  const handleCopyText = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 2000);
  };

  const handleGenerateWebhookToken = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const tok = `fl_wh_${hex}`;
    setWebhookSecret(tok);
    setGeneratedWebhookToken(tok);
  };

  const handleSaveWebhookSecret = async () => {
    if (!clientId.trim() || !webhookSecret.trim()) return;
    setSavingWebhook(true);
    try {
      const targetWebhookUrl =
        status?.config.webhookUrl || cloudTransport.buildUrl("/api/open-finance/webhook");
      await api.saveOpenFinanceConfig({
        clientId: clientId.trim(),
        webhookSecret: webhookSecret.trim(),
        webhookUrl: targetWebhookUrl,
      });
      setWebhookSecret("");
      await loadStatus();
      showToast({ text: "Webhook Secret salvo com criptografia no Folio", tone: "success" });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setSavingWebhook(false);
    }
  };

  const handleOpenPluggyConnect = async (reconnectItemId?: string) => {
    setOpeningConnect(true);
    try {
      const webhookUrl = cloudTransport.buildUrl("/api/open-finance/webhook");
      const res = await api.createOpenFinanceConnectToken({
        itemId: reconnectItemId,
        webhookUrl: webhookUrl.startsWith("https://") ? webhookUrl : undefined,
      });
      window.open(res.connectUrl, "_blank", "noopener,noreferrer");
      showToast({
        text: "Pluggy Connect aberto no navegador. Após autorizar o banco, atualize ou cole o Item ID abaixo.",
        tone: "info",
      });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setOpeningConnect(false);
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemIdInput.trim()) return;
    setAddingItem(true);
    try {
      const res = await api.addOpenFinanceItem(itemIdInput.trim());
      setItemIdInput("");
      await loadStatus();
      await handleOpenItemAccounts(res.item.pluggyItemId, res.accounts);
      showToast({
        text: `${res.item.connectorName} vinculado (${res.accounts.length} conta(s) encontrada(s))`,
        tone: "success",
      });
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setAddingItem(false);
    }
  };

  const handleSyncNow = async (opts?: { itemId?: string; mappingId?: string }) => {
    setSyncingAll(true);
    try {
      const res = await api.syncOpenFinance({ ...opts, triggerRefresh: false });
      await loadStatus();
      await refreshBooks();
      await refresh();
      if (res.errors.length > 0) {
        showToast({ text: `Sincronizado com aviso: ${res.errors[0]}`, tone: "error" });
      } else {
        showToast({
          text: `Sincronização concluída: ${res.importedCount} novo(s), ${res.updatedCount} atualizado(s) em ${res.syncedAccounts} conta(s).`,
          tone: "success",
        });
      }
    } catch (err) {
      showToast({ text: (err as Error).message, tone: "error" });
    } finally {
      setSyncingAll(false);
    }
  };

  if (loading) {
    return <div className="skeleton-block h-44 w-full rounded-2xl" />;
  }

  const cfg = status?.config;
  const items = status?.items ?? [];
  const mappings = status?.mappings ?? [];

  return (
    <section className="bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-folio-text flex items-center gap-2">
            <Landmark className="w-4 h-4 text-folio-accent-text" />
            Open Finance Brasil (Meu Pluggy)
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                cfg?.configured
                  ? "bg-folio-receita-soft text-folio-receita"
                  : "bg-folio-subtle text-folio-muted"
              }`}
            >
              {cfg?.configured ? "Configurado" : "Não configurado"}
            </span>
          </h2>
          <p className="text-xs text-folio-muted mt-1">
            Mapeamento explícito 1-para-1 com suas contas já criadas no Folio. Lançamentos importados ficam bloqueados
            como <span className="font-semibold text-folio-text-sec">Imutável</span> e acompanham o saldo real do banco.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {cfg?.lastSyncAt && (
            <span className="text-[11px] text-folio-muted tabular-nums">
              Último sync: {new Date(cfg.lastSyncAt).toLocaleString("pt-BR")}
            </span>
          )}
          <button
            type="button"
            disabled={!cfg?.configured || mappings.length === 0 || syncingAll}
            onClick={() => handleSyncNow()}
            className="folio-btn min-h-9 px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? "animate-spin" : ""}`} />
            {syncingAll ? "Sincronizando..." : "Sincronizar agora"}
          </button>
        </div>
      </div>

      {/* Formulário de Credenciais Pluggy */}
      <form onSubmit={handleSaveConfig} className="p-4 rounded-xl bg-folio-elevated border border-folio-line space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Client ID (Pluggy)</label>
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              className="w-full h-10 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-xs font-mono text-folio-text"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">
              Client Secret {cfg?.hasClientSecret && <span className="text-folio-receita font-normal">(salvo e criptografado)</span>}
            </label>
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={cfg?.hasClientSecret ? "•••••••• (deixe em branco para manter)" : "Cole o Client Secret"}
              className="w-full h-10 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-xs font-mono text-folio-text"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-folio-text-sec cursor-pointer">
            <input
              type="checkbox"
              checked={autoSyncEnabled}
              onChange={(e) => setAutoSyncEnabled(e.target.checked)}
              className="rounded border-folio-line-strong accent-[var(--folio-accent)]"
            />
            Cron diário automático de segurança ativo
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!cfg?.configured || testingAuth}
              onClick={handleTestAuth}
              className="folio-btn min-h-9 px-3.5 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {testingAuth ? "Testando..." : "Testar Pluggy"}
            </button>
            <button
              type="submit"
              disabled={savingConfig || !clientId.trim()}
              className="folio-btn min-h-9 px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
            >
              {savingConfig ? "Salvando..." : "Salvar credenciais"}
            </button>
          </div>
        </div>

        {authStatusMsg && (
          <div className={`text-xs font-semibold ${authStatusMsg.ok ? "text-folio-receita" : "text-folio-despesa"}`}>
            {authStatusMsg.text}
          </div>
        )}
        {cfg?.lastError && !authStatusMsg && (
          <div className="text-xs font-semibold text-folio-despesa">Último aviso: {cfg.lastError}</div>
        )}
      </form>

      {/* Webhook em tempo real (configurado via Dashboard Pluggy) */}
      {cfg?.configured && (
        <div className="p-4 rounded-xl bg-folio-elevated border border-folio-line space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-folio-text">
              <Webhook className="w-3.5 h-3.5 text-folio-accent-text" />
              <span>Webhook em tempo real (Dashboard Pluggy)</span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  cfg.hasWebhookSecret
                    ? "bg-folio-receita-soft text-folio-receita"
                    : "bg-folio-subtle text-folio-muted"
                }`}
              >
                {cfg.hasWebhookSecret ? "Segredo salvo" : "Opcional"}
              </span>
            </div>
            <a
              href="https://dashboard.pluggy.ai"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-folio-accent-text hover:underline"
            >
              Abrir Dashboard Pluggy
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <p className="text-[11px] text-folio-muted">
            No Dashboard do Pluggy (<span className="font-semibold text-folio-text-sec">Applications → Configure → Webhooks</span>),
            cadastre a URL abaixo com evento <code className="text-folio-text">all</code> e adicione o header{" "}
            <code className="text-folio-text">X-Folio-Webhook-Token</code> (ou cole o Webhook Secret HMAC do Pluggy).
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-folio-surface border border-folio-line text-xs font-mono text-folio-text overflow-x-auto">
              {cfg.webhookUrl || cloudTransport.buildUrl("/api/open-finance/webhook")}
            </code>
            <button
              type="button"
              onClick={() =>
                handleCopyText(cfg.webhookUrl || cloudTransport.buildUrl("/api/open-finance/webhook"), "wh_url")
              }
              className="folio-btn min-h-9 px-3 py-1.5 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
            >
              {copiedKey === "wh_url" ? <Check className="w-3.5 h-3.5 text-folio-receita" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === "wh_url" ? "URL copiada!" : "Copiar URL"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
              placeholder={
                cfg.hasWebhookSecret
                  ? "•••••••• (Webhook Secret salvo — cole novo para trocar)"
                  : "Cole o Webhook Secret do Pluggy ou clique em Gerar token..."
              }
              className="flex-1 min-w-[220px] h-9 px-3 rounded-lg bg-folio-surface border border-folio-line-strong text-xs font-mono text-folio-text"
            />
            <button
              type="button"
              onClick={handleGenerateWebhookToken}
              className="folio-btn min-h-9 px-3 py-1.5 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Gerar token
            </button>
            <button
              type="button"
              disabled={!webhookSecret.trim() || savingWebhook}
              onClick={handleSaveWebhookSecret}
              className="folio-btn min-h-9 px-3.5 py-1.5 bg-folio-accent text-folio-on-accent text-xs"
            >
              {savingWebhook ? "Salvando..." : "Salvar segredo"}
            </button>
          </div>

          {generatedWebhookToken && (
            <div className="p-3 rounded-lg bg-folio-accent-soft border border-folio-accent/30 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-folio-accent-text font-semibold">
                Header: <code className="font-mono">X-Folio-Webhook-Token: {generatedWebhookToken}</code>
              </div>
              <button
                type="button"
                onClick={() => handleCopyText(generatedWebhookToken, "wh_tok")}
                className="folio-btn min-h-8 px-3 py-1 bg-folio-accent text-folio-on-accent text-xs"
              >
                {copiedKey === "wh_tok" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedKey === "wh_tok" ? "Copiado!" : "Copiar token"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Conexões bancárias (Items) */}
      {cfg?.configured && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-folio-text-sec">
              Conexões Bancárias ({items.length})
            </h3>
            <button
              type="button"
              disabled={openingConnect}
              onClick={() => handleOpenPluggyConnect()}
              className="folio-btn min-h-8 px-3.5 py-1.5 bg-folio-accent-soft text-folio-accent-text border border-folio-accent/30 text-xs"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {openingConnect ? "Gerando link..." : "Conectar banco via Pluggy Connect"}
            </button>
          </div>

          <form onSubmit={handleAddItem} className="flex flex-wrap gap-2">
            <input
              value={itemIdInput}
              onChange={(e) => setItemIdInput(e.target.value)}
              placeholder="Cole um Item ID (UUID) do Meu Pluggy para vincular contas já conectadas..."
              className="flex-1 min-w-[240px] h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs font-mono text-folio-text"
            />
            <button
              type="submit"
              disabled={addingItem || !itemIdInput.trim()}
              className="folio-btn min-h-10 px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              {addingItem ? "Buscando..." : "Vincular Item ID"}
            </button>
          </form>

          {items.length > 0 && (
            <div className="divide-y divide-folio-line border border-folio-line rounded-xl overflow-hidden">
              {items.map((item) => {
                const isExpanded = expandedItemId === item.pluggyItemId;
                return (
                  <div key={item.id} className="p-3.5 bg-folio-surface space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-folio-text">{item.connectorName}</span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-folio-elevated text-folio-text-sec">
                            {item.status}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-folio-muted truncate">{item.pluggyItemId}</div>
                        {item.lastError && <div className="text-[11px] text-folio-despesa mt-0.5">{item.lastError}</div>}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            isExpanded ? setExpandedItemId(null) : handleOpenItemAccounts(item.pluggyItemId)
                          }
                          className="folio-btn min-h-8 px-3 py-1.5 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs"
                        >
                          <Link2 className="w-3.5 h-3.5" />
                          {isExpanded ? "Ocultar contas" : "Mapear contas"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenPluggyConnect(item.pluggyItemId)}
                          className="folio-btn min-h-8 px-3 py-1.5 bg-folio-surface border border-folio-line-strong text-folio-text-sec text-xs"
                        >
                          Renovar consentimento
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.removeOpenFinanceItem(item.pluggyItemId);
                            if (expandedItemId === item.pluggyItemId) setExpandedItemId(null);
                            await loadStatus();
                            showToast({ text: `Conexão "${item.connectorName}" desvinculada` });
                          }}
                          aria-label={`Desvincular ${item.connectorName}`}
                          className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-folio-muted hover:text-folio-despesa cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Seletor 1-para-1 das contas remotas deste Item */}
                    {isExpanded && (
                      <div className="p-3 rounded-xl bg-folio-elevated border border-folio-line space-y-2.5">
                        {loadingAccounts ? (
                          <div className="text-xs text-folio-muted">Consultando contas no Pluggy...</div>
                        ) : remoteAccounts.length === 0 ? (
                          <div className="text-xs text-folio-muted">Nenhuma conta retornada por este banco ainda.</div>
                        ) : (
                          remoteAccounts.map((ra) => {
                            const sel = draftSelection[ra.pluggyAccountId] ?? {
                              bookId: activeBookId || books[0]?.id || "",
                              folioAccountId: "",
                            };
                            const bookAccs = bookAccountsCache[sel.bookId] ?? [];
                            const expectedType = ra.type === "CREDIT" ? "card" : "checking";
                            const eligibleAccs = bookAccs.filter((a) => a.type === expectedType);

                            return (
                              <div
                                key={ra.pluggyAccountId}
                                className="p-3 rounded-lg bg-folio-surface border border-folio-line flex flex-wrap items-center justify-between gap-3"
                              >
                                <div className="min-w-[180px]">
                                  <div className="flex items-center gap-1.5 text-xs font-bold text-folio-text">
                                    {ra.type === "CREDIT" ? (
                                      <CreditCard className="w-3.5 h-3.5 text-folio-accent-text" />
                                    ) : (
                                      <Landmark className="w-3.5 h-3.5 text-folio-accent-text" />
                                    )}
                                    <span>{ra.marketingName || ra.name}</span>
                                  </div>
                                  <div className="text-[11px] text-folio-muted tabular-nums">
                                    {ra.type === "CREDIT" ? "Cartão" : "Conta corrente"} · Saldo banco:{" "}
                                    <span className="font-semibold text-folio-text-sec">{formatBRL(ra.balanceCents)}</span>
                                    {ra.creditLimitCents != null && ` · Limite ${formatBRL(ra.creditLimitCents)}`}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <select
                                    value={sel.bookId}
                                    onChange={async (e) => {
                                      const nextBook = e.target.value;
                                      await ensureBookAccounts(nextBook);
                                      setDraftSelection((prev) => ({
                                        ...prev,
                                        [ra.pluggyAccountId]: { bookId: nextBook, folioAccountId: "" },
                                      }));
                                    }}
                                    className="h-9 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text"
                                  >
                                    {books.map((b) => (
                                      <option key={b.id} value={b.id}>
                                        Livro {b.name}
                                      </option>
                                    ))}
                                  </select>

                                  <select
                                    value={sel.folioAccountId}
                                    onChange={(e) =>
                                      setDraftSelection((prev) => ({
                                        ...prev,
                                        [ra.pluggyAccountId]: { ...sel, folioAccountId: e.target.value },
                                      }))
                                    }
                                    className="h-9 px-2.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs text-folio-text min-w-[170px]"
                                  >
                                    <option value="">
                                      {eligibleAccs.length === 0
                                        ? `Crie um(a) ${expectedType === "card" ? "Cartão" : "Conta corrente"} primeiro`
                                        : `Selecionar ${expectedType === "card" ? "Cartão" : "Conta corrente"}...`}
                                    </option>
                                    {eligibleAccs.map((a) => (
                                      <option key={a.id} value={a.id}>
                                        {a.name}
                                      </option>
                                    ))}
                                  </select>

                                  <button
                                    type="button"
                                    disabled={!sel.folioAccountId || savingMappingId === ra.pluggyAccountId}
                                    onClick={async () => {
                                      setSavingMappingId(ra.pluggyAccountId);
                                      try {
                                        await api.saveOpenFinanceMapping({
                                          pluggyItemId: item.pluggyItemId,
                                          pluggyAccountId: ra.pluggyAccountId,
                                          pluggyAccountName: ra.marketingName || ra.name,
                                          pluggyAccountType: ra.type,
                                          bookId: sel.bookId,
                                          folioAccountId: sel.folioAccountId,
                                        });
                                        await loadStatus();
                                        showToast({ text: `Conta "${ra.marketingName || ra.name}" vinculada 1-para-1`, tone: "success" });
                                      } catch (err) {
                                        showToast({ text: (err as Error).message, tone: "error" });
                                      } finally {
                                        setSavingMappingId(null);
                                      }
                                    }}
                                    className="folio-btn min-h-9 px-3 py-1.5 bg-folio-accent text-folio-on-accent text-xs"
                                  >
                                    Salvar vínculo
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Mapeamentos ativos 1-para-1 */}
      {mappings.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-folio-text-sec">
            Contas Vinculadas ({mappings.length})
          </h3>
          <div className="divide-y divide-folio-line border border-folio-line rounded-xl overflow-hidden">
            {mappings.map((m) => (
              <div key={m.id} className="p-3 bg-folio-surface flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-bold text-folio-text">
                    <span>{m.pluggyAccountName}</span>
                    <span className="text-folio-muted">→</span>
                    <span className="text-folio-accent-text">
                      {m.folioAccountName || m.folioAccountId} ({m.bookName || "Livro"})
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-folio-elevated text-folio-muted">
                      <Lock className="w-2.5 h-2.5" />
                      Imutável
                    </span>
                  </div>
                  <div className="text-[11px] text-folio-muted tabular-nums">
                    {m.lastSyncedAt
                      ? `Última sincronização: ${new Date(m.lastSyncedAt).toLocaleString("pt-BR")}`
                      : "Ainda não sincronizada"}
                    {m.lastBalanceCents != null && ` · Saldo real: ${formatBRL(m.lastBalanceCents)}`}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={syncingAll}
                    onClick={() => handleSyncNow({ mappingId: m.id })}
                    className="folio-btn min-h-8 px-3 py-1.5 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Sincronizar
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteOpenFinanceMapping(m.id);
                      await loadStatus();
                      showToast({ text: "Vínculo removido (histórico preservado)" });
                    }}
                    aria-label="Desvincular conta"
                    className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-folio-muted hover:text-folio-despesa cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

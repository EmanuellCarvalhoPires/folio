import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Plus,
  RotateCcw,
  Server,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { formatBRL, type AiLogEntry, type McpTokenInfo } from "@folio/shared";
import { api, cloudTransport } from "../api/client";
import type { HealthCheckResult } from "../api/cloudTransport";
import { useApp } from "../context/AppContext";
import { ConfirmDeleteModal } from "../components/Modals";
import { OpenFinancePanel } from "../components/OpenFinancePanel";
import { EmptyState } from "../components/States";

// === LIVROS ===
export function LivrosScreen() {
  const { books, activeBookId, setActiveBookId, setRoute, refreshBooks, showToast } = useApp();
  const [name, setName] = useState("");
  const [type, setType] = useState<"individual" | "comercial">("individual");
  const [color, setColor] = useState("#0D6E6B");
  const [creating, setCreating] = useState(false);
  const [deletingBook, setDeletingBook] = useState<{ id: string; name: string } | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      const res = await api.createBook({ name: name.trim(), type, color });
      await refreshBooks();
      setActiveBookId(res.book.id);
      setName("");
      showToast({ text: `Livro "${res.book.name}" criado` });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-folio-text">Livros</h1>
      </div>

      {books.length === 0 ? (
        <EmptyState
          title="Crie seu primeiro Livro"
          description="Separe suas finanças pessoais das comerciais em livros completamente independentes."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {books.map((b) => {
            const active = b.id === activeBookId;
            return (
              <div
                key={b.id}
                onClick={() => { setActiveBookId(b.id); setRoute("mes"); }}
                className={`bg-folio-surface rounded-2xl p-5 border cursor-pointer transition-transform duration-150 hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${
                  active ? "border-folio-accent border-[1.5px]" : "border-folio-line hover:border-folio-line-strong"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="w-10 h-10 rounded-xl flex items-center justify-center text-white" style={{ backgroundColor: b.color }}>
                      <BookOpen className="w-5 h-5" />
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold text-folio-text">{b.name}</span>
                        {active && <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-folio-accent-soft text-folio-accent-text">Ativo</span>}
                      </div>
                      <div className="text-xs text-folio-muted">
                        {b.type === "comercial" ? "Livro Comercial (agrupado por Categoria)" : "Livro Individual"} · {b.bankCount} banco(s)
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeletingBook({ id: b.id, name: b.name });
                    }}
                    aria-label={`Apagar livro ${b.name}`}
                    className="p-2 rounded-lg text-folio-muted hover:text-folio-despesa hover:bg-folio-despesa-soft cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="mt-4 pt-3 border-t border-folio-line grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-[11px] text-folio-muted">Patrimônio Líquido</div>
                    <div className={`text-sm font-bold tabular-nums ${b.patrimony.netWorthCents < 0 ? "text-folio-despesa" : "text-folio-text"}`}>
                      {formatBRL(b.patrimony.netWorthCents)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-folio-muted">Liquidez</div>
                    <div className="text-sm font-bold tabular-nums text-folio-text">{formatBRL(b.patrimony.liquidityCents)}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-folio-muted">Passivos</div>
                    <div className="text-sm font-bold tabular-nums text-folio-despesa">{formatBRL(b.patrimony.liabilitiesCents)}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Formulário Novo Livro */}
      <form onSubmit={handleCreate} className="bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4 max-w-xl">
        <h2 className="text-sm font-bold text-folio-text">Criar novo Livro</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Nome</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Pessoal, Empresa, Família" className="w-full h-11 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Tipo</label>
            <select value={type} onChange={(e) => setType(e.target.value as "individual" | "comercial")} className="w-full h-11 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text">
              <option value="individual">Individual</option>
              <option value="comercial">Comercial</option>
            </select>
          </div>
        </div>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {[
              { hex: "#0D6E6B", label: "Verde Folio" },
              { hex: "#5B4CE6", label: "Índigo" },
              { hex: "#6A11B3", label: "Roxo" },
              { hex: "#A84400", label: "Laranja" },
              { hex: "#0069A8", label: "Azul" },
              { hex: "#0D7D47", label: "Esmeralda" },
            ].map((c) => (
              <button
                key={c.hex}
                type="button"
                onClick={() => setColor(c.hex)}
                aria-pressed={color === c.hex}
                className={`w-7 h-7 rounded-full cursor-pointer transition-transform duration-150 motion-reduce:transition-none ${color === c.hex ? "ring-2 ring-offset-2 ring-folio-accent" : ""}`}
                style={{ backgroundColor: c.hex }}
                aria-label={`Cor ${c.label}`}
              />
            ))}
          </div>
          <button type="submit" disabled={creating || !name.trim()} className="folio-btn px-5 py-2.5 bg-folio-accent text-folio-on-accent text-sm">
            <Plus className="w-4 h-4" />
            Criar livro
          </button>
        </div>
      </form>

      {deletingBook && (
        <ConfirmDeleteModal
          title={`Apagar livro "${deletingBook.name}"?`}
          message="Todos os bancos, contas, cartões, lançamentos e reservas deste livro serão removidos permanentemente. Isso não pode ser desfeito."
          confirmWord={deletingBook.name}
          onConfirm={async () => {
            await api.deleteBook(deletingBook.id);
            await refreshBooks();
            showToast({ text: `Livro "${deletingBook.name}" apagado` });
          }}
          onClose={() => setDeletingBook(null)}
        />
      )}
    </div>
  );
}

// === CATEGORIAS E ETIQUETAS ===
const CATEGORY_SWATCHES = [
  { hex: "#0D6E6B", label: "Verde Folio" },
  { hex: "#5B4CE6", label: "Índigo" },
  { hex: "#6A11B3", label: "Roxo" },
  { hex: "#A84400", label: "Laranja" },
  { hex: "#0069A8", label: "Azul" },
  { hex: "#0D7D47", label: "Esmeralda" },
  { hex: "#B91C1C", label: "Vermelho" },
  { hex: "#9A5B00", label: "Âmbar" },
] as const;

export function CategoriasScreen() {
  const { overview, activeBookId, refresh, showToast } = useApp();
  const [catName, setCatName] = useState("");
  const [catColor, setCatColor] = useState("#0D6E6B");
  const [tagName, setTagName] = useState("");
  const catInputRef = useRef<HTMLInputElement>(null);

  if (!overview) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-folio-text">Categorias e Etiquetas</h1>
        </div>
        <button
          type="button"
          onClick={() => catInputRef.current?.focus()}
          className="folio-btn min-h-9 px-5 py-2.5 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
        >
          <Plus className="w-4 h-4" />
          Nova categoria
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4">
          <h2 className="text-sm font-bold text-folio-text tabular-nums">Categorias ({overview.categories.length})</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!catName.trim()) return;
              await api.createCategory(activeBookId, { name: catName.trim(), color: catColor, icon: "tags" });
              setCatName("");
              await refresh();
              showToast({ text: "Categoria adicionada" });
            }}
            className="space-y-3"
          >
            <div className="flex gap-2">
              <input ref={catInputRef} value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Nova categoria..." className="flex-1 h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text" />
              <button type="submit" className="folio-btn min-h-10 px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs">
                <Plus className="w-3.5 h-3.5" />
                Adicionar
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Cor da categoria">
              {CATEGORY_SWATCHES.map((swatch) => (
                <button
                  key={swatch.hex}
                  type="button"
                  onClick={() => setCatColor(swatch.hex)}
                  aria-label={`Cor ${swatch.label}`}
                  aria-pressed={catColor === swatch.hex}
                  className={`w-7 h-7 rounded-full cursor-pointer transition-transform duration-150 motion-reduce:transition-none ${
                    catColor === swatch.hex ? "ring-2 ring-offset-2 ring-folio-accent" : ""
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                />
              ))}
            </div>
          </form>

          <div className="divide-y divide-folio-line">
            {overview.categories.map((c) => (
              <div key={c.id} className="py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="w-3.5 h-3.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                  <span className="text-sm font-semibold text-folio-text">{c.name}</span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteCategory(activeBookId, c.id);
                    await refresh();
                    showToast({ text: `Categoria "${c.name}" removida` });
                  }}
                  className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-folio-muted hover:text-folio-despesa cursor-pointer"
                  aria-label={`Remover ${c.name}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4">
          <h2 className="text-sm font-bold text-folio-text tabular-nums">Etiquetas livres ({overview.tags.length})</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!tagName.trim()) return;
              await api.createTag(activeBookId, tagName.trim());
              setTagName("");
              await refresh();
              showToast({ text: "Etiqueta criada" });
            }}
            className="flex gap-2"
          >
            <input value={tagName} onChange={(e) => setTagName(e.target.value)} placeholder="#viagem, #reembolso..." className="flex-1 h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text" />
            <button type="submit" className="folio-btn min-h-10 px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs">
              <Plus className="w-3.5 h-3.5" />
              Criar
            </button>
          </form>

          <div className="flex flex-wrap gap-2">
            {overview.tags.map((t) => (
              <span key={t.id} className="inline-flex items-center gap-1.5 pl-3 pr-1 py-1 rounded-full bg-folio-elevated border border-folio-line text-xs font-semibold text-folio-text-sec">
                <Tag className="w-3 h-3 text-folio-muted" />
                <span>#{t.name}</span>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteTag(activeBookId, t.id);
                    await refresh();
                  }}
                  className="min-w-7 min-h-7 inline-flex items-center justify-center rounded-full text-folio-muted hover:text-folio-despesa cursor-pointer"
                  aria-label={`Remover etiqueta ${t.name}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// === LOG DA IA (GROK BOT — ADR-0005) ===
export function LogIaScreen() {
  const { refresh, showToast } = useApp();
  const [logs, setLogs] = useState<AiLogEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getAiLogs();
      setLogs(res.logs);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-folio-text">Log da IA</h1>
      </div>

      {loading ? (
        <div className="skeleton-block h-40 w-full rounded-2xl" />
      ) : logs.length === 0 ? (
        <EmptyState title="Nenhuma chamada da IA ainda" description="Gere um token MCP em Configurações e conecte o Grok Bot ao endpoint /mcp." />
      ) : (
        <div className="space-y-3">
          {logs.map((l) => (
            <div key={l.id} className="bg-folio-surface border border-folio-line rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-folio-ia-soft text-folio-ia">
                    <Sparkles className="w-3 h-3" />
                    {l.toolName}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-folio-subtle text-folio-text-sec">
                    Livro {l.bookName}
                  </span>
                  <span className="text-xs tabular-nums text-folio-muted">{new Date(l.createdAt).toLocaleString("pt-BR")}</span>
                  {l.requiresChatReason && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-folio-aviso-soft text-folio-aviso">
                      Corrigido por você
                    </span>
                  )}
                  {l.undone && <span className="text-xs font-bold text-folio-muted">· Desfeita</span>}
                </div>
                <div className={`text-sm font-semibold text-folio-text ${l.undone ? "line-through opacity-60" : ""}`}>{l.summary}</div>
                {l.requiresChatReason && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-folio-aviso-soft text-xs font-semibold text-folio-aviso mt-1">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>{l.requiresChatReason}</span>
                  </div>
                )}
              </div>

              {!l.undone && (
                <button
                  type="button"
                  disabled={!l.canUndoDirect}
                  onClick={async () => {
                    try {
                      await api.undoAiLog(l.id);
                      await load();
                      await refresh();
                      showToast({ text: "Chamada da IA desfeita com sucesso" });
                    } catch (err) {
                      showToast({ text: (err as Error).message, tone: "error" });
                    }
                  }}
                  className="folio-btn min-h-8 px-4 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {l.canUndoDirect ? "Desfazer chamada" : "Confirmar no chat do Grok"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// === CONFIGURAÇÕES (Tema + Token MCP com microinteração Copiado! + Segurança) ===
export function ConfigScreen() {
  const { user, theme, setTheme, logout, showToast } = useApp();
  const [tokens, setTokens] = useState<McpTokenInfo[]>([]);
  const [newRawToken, setNewRawToken] = useState<string | null>(null);
  const [revealNewToken, setRevealNewToken] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState("Grok Bot · Nuvem");
  const [newPassword, setNewPassword] = useState("");
  const [newRecoveryKey, setNewRecoveryKey] = useState<string | null>(null);
  const [serverUrlInput, setServerUrlInput] = useState(cloudTransport.getServerUrl());
  const [mcpUrl, setMcpUrl] = useState(cloudTransport.getMcpUrl());
  const [testingConn, setTestingConn] = useState(false);
  const [healthResult, setHealthResult] = useState<HealthCheckResult | null>(null);

  const loadTokens = async () => {
    const res = await api.getMcpTokens();
    setTokens(res.tokens);
  };

  useEffect(() => {
    loadTokens();
  }, []);

  const handleCopy = async (text: string, id: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 2000);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-folio-text">Configurações</h1>
      </div>

      {/* Aparência */}
      <section className="bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4">
        <div>
          <h2 className="text-sm font-bold text-folio-text">Aparência</h2>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {([
            { id: "light", label: "Claro", Icon: Sun },
            { id: "dark", label: "Escuro", Icon: Moon },
            { id: "system", label: "Sistema", Icon: Monitor },
          ] as const).map(({ id, label, Icon }) => {
            const active = theme === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTheme(id)}
                className={`p-4 rounded-xl border text-left flex items-center justify-between cursor-pointer transition-colors duration-150 motion-reduce:transition-none ${
                  active ? "bg-folio-accent-soft border-folio-accent border-[1.5px] text-folio-accent-text" : "bg-folio-elevated border-folio-line text-folio-text-sec hover:border-folio-line-strong"
                }`}
              >
                <span className="inline-flex items-center gap-2 text-sm font-bold">
                  <Icon className="w-4 h-4" />
                  {label}
                </span>
                {active && <Check className="w-4 h-4" />}
              </button>
            );
          })}
        </div>
      </section>

      {/* Servidor da nuvem (URL editável em runtime) */}
      <section className="bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4">
        <h2 className="text-sm font-bold text-folio-text flex items-center gap-2">
          <Server className="w-4 h-4 text-folio-accent-text" />
          Servidor na nuvem
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="url"
            name="folio-server-url"
            autoComplete="off"
            value={serverUrlInput}
            onChange={(e) => setServerUrlInput(e.target.value)}
            placeholder="https://folio-acess.duckdns.org"
            className="flex-1 min-w-[240px] h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-xs font-mono text-folio-text"
          />
          <button
            type="button"
            disabled={testingConn}
            onClick={async () => {
              setTestingConn(true);
              setHealthResult(null);
              const res = await cloudTransport.testConnection(serverUrlInput);
              setHealthResult(res);
              setTestingConn(false);
            }}
            className="folio-btn min-h-10 px-3.5 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
          >
            {testingConn ? "Testando..." : "Testar conexão"}
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const saved = cloudTransport.setServerUrl(serverUrlInput);
                setServerUrlInput(saved);
                setMcpUrl(cloudTransport.getMcpUrl());
                const res = await cloudTransport.testConnection();
                setHealthResult(res);
                showToast({ text: "Endereço do servidor atualizado" });
              } catch (err) {
                showToast({ text: (err as Error).message, tone: "error" });
              }
            }}
            className="folio-btn min-h-10 px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            Salvar servidor
          </button>
          <button
            type="button"
            onClick={() => {
              const def = cloudTransport.resetServerUrl();
              setServerUrlInput(def);
              setMcpUrl(cloudTransport.getMcpUrl());
              setHealthResult(null);
              showToast({ text: "Servidor restaurado para o padrão" });
            }}
            className="min-h-10 px-3 text-xs font-semibold text-folio-muted hover:text-folio-text cursor-pointer"
          >
            Restaurar padrão
          </button>
        </div>
        {healthResult && (
          <div className={`text-xs font-semibold ${healthResult.ok ? "text-folio-receita" : "text-folio-despesa"}`}>
            {healthResult.ok
              ? `Servidor respondendo (${healthResult.latencyMs} ms · ${healthResult.dbDriver})`
              : healthResult.error}
          </div>
        )}
      </section>

      {/* Open Finance Brasil (Meu Pluggy — ADR-0007) */}
      <OpenFinancePanel />

      {/* Token MCP do Grok Bot (ADR-0001) */}
      <section className="bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-folio-text flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-folio-accent-text" />
              Token do MCP (Grok Bot na nuvem)
            </h2>
            <p className="text-xs text-folio-muted mt-0.5">
              Endpoint: <code className="text-folio-text font-semibold">{mcpUrl}</code> · Envie em <code className="text-folio-text">Authorization: Bearer &lt;token&gt;</code>.
            </p>
          </div>
        </div>

        {newRawToken && (
          <div className="p-4 rounded-xl bg-folio-accent-soft border border-folio-accent/40 space-y-2">
            <div className="text-xs font-bold text-folio-accent-text">Token gerado — copie agora (não será exibido por completo novamente):</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-folio-surface border border-folio-line text-xs font-mono text-folio-text overflow-x-auto">
                {revealNewToken ? newRawToken : `${newRawToken.slice(0, 8)}••••••••••••••••${newRawToken.slice(-4)}`}
              </code>
              <button
                type="button"
                onClick={() => setRevealNewToken((v) => !v)}
                className="folio-btn min-h-8 px-3 py-2 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
              >
                {revealNewToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{revealNewToken ? "Ocultar token" : "Revelar token"}</span>
              </button>
              <button
                type="button"
                onClick={() => handleCopy(newRawToken, "new")}
                className="folio-btn min-h-8 px-4 py-2 bg-folio-accent text-folio-on-accent text-xs relative"
              >
                {copiedId === "new" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedId === "new" ? "Copiado!" : "Copiar token"}</span>
              </button>
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} className="flex-1 h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text" />
          <button
            type="button"
            onClick={async () => {
              const res = await api.createMcpToken(newLabel.trim() || "Grok Bot");
              setNewRawToken(res.rawToken);
              setRevealNewToken(false);
              await loadTokens();
              showToast({ text: "Novo token MCP criado" });
            }}
            className="folio-btn min-h-10 px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
          >
            Gerar novo token
          </button>
        </div>

        <div className="divide-y divide-folio-line">
          {tokens.map((t) => (
            <div key={t.id} className="py-3 flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-folio-text">{t.label}</div>
                <div className="text-xs text-folio-muted font-mono">{t.prefix}••••••••{t.last4}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(mcpUrl, t.id)}
                  className="folio-btn min-h-8 px-3 py-1.5 bg-folio-elevated border border-folio-line-strong text-folio-text-sec text-xs"
                >
                  {copiedId === t.id ? <Check className="w-3.5 h-3.5 text-folio-receita" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === t.id ? "URL copiada!" : "Copiar URL MCP"}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteMcpToken(t.id);
                    await loadTokens();
                    showToast({ text: "Token revogado" });
                  }}
                  className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-folio-muted hover:text-folio-despesa cursor-pointer"
                  aria-label="Revogar token"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Segurança */}
      <section className="bg-folio-surface border border-folio-line rounded-2xl p-6 space-y-4">
        <h2 className="text-sm font-bold text-folio-text">Segurança · {user?.email}</h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label className="block text-xs font-semibold text-folio-text-sec mb-1">Nova senha (mín. 6 caracteres)</label>
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full h-10 px-3 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text" />
          </div>
          <button
            type="button"
            disabled={newPassword.length < 6}
            onClick={async () => {
              await api.updatePreferences({ newPassword });
              setNewPassword("");
              showToast({ text: "Senha atualizada" });
            }}
            className="folio-btn px-4 py-2.5 bg-folio-surface border border-folio-line-strong text-folio-text text-xs"
          >
            Atualizar senha
          </button>
          <button
            type="button"
            onClick={async () => {
              const res = await api.rotateRecoveryKey();
              setNewRecoveryKey(res.recoveryKey);
              showToast({ text: "Nova chave de recuperação gerada" });
            }}
            className="folio-btn px-4 py-2.5 bg-folio-elevated border border-folio-line-strong text-folio-text text-xs"
          >
            <KeyRound className="w-3.5 h-3.5" />
            Gerar nova chave de recuperação
          </button>
          <button type="button" onClick={logout} className="folio-btn px-4 py-2.5 bg-folio-despesa-soft text-folio-despesa text-xs">
            <LogOut className="w-3.5 h-3.5" />
            Sair da conta
          </button>
        </div>
        {newRecoveryKey && (
          <div className="p-4 rounded-xl bg-folio-accent-soft border border-folio-accent/40 space-y-2">
            <div className="text-xs font-bold text-folio-accent-text">
              Nova chave de recuperação — copie e guarde em local seguro (não será exibida novamente):
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-folio-surface border border-folio-line text-xs font-mono text-folio-text overflow-x-auto">
                {newRecoveryKey}
              </code>
              <button
                type="button"
                onClick={() => handleCopy(newRecoveryKey, "recovery")}
                className="folio-btn min-h-8 px-4 py-2 bg-folio-accent text-folio-on-accent text-xs"
              >
                {copiedId === "recovery" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedId === "recovery" ? "Copiada!" : "Copiar chave"}</span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

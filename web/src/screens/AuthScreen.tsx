import React, { useState } from "react";
import { ArrowLeft, CheckCircle2, Eye, EyeOff, Wallet } from "lucide-react";
import { api } from "../api/client";
import { useApp } from "../context/AppContext";
import { BankCard } from "../components/BankCard";

export function AuthScreen() {
  const { login, register } = useApp();
  const [view, setView] = useState<"login" | "register" | "recover">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("voce@folio.app");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [keepConnected, setKeepConnected] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recoverMsg, setRecoverMsg] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    setRecoverMsg("");
    try {
      if (view === "login") await login(email.trim(), password);
      else if (view === "register") await register(name.trim(), email.trim(), password);
      else {
        const res = await api.recover(email.trim());
        setRecoverMsg(res.message);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh bg-folio-bg flex flex-col lg:flex-row">
      {/* Lado Esquerdo Editorial (Desktop): Prévia dos Cartões dos 4 Bancos */}
      <div className="hidden lg:flex lg:w-[54%] bg-folio-surface border-r border-folio-line p-12 flex-col justify-between overflow-hidden">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-folio-accent flex items-center justify-center text-folio-on-accent">
            <Wallet className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xl font-bold tracking-tight text-folio-text">Folio</div>
            <div className="text-xs text-folio-muted">Finanças pessoais · Livros isolados</div>
          </div>
        </div>

        <div className="space-y-6 max-w-xl">
          <div className="space-y-2">
            <h1 className="text-3xl font-bold tracking-tight text-folio-text leading-tight">
              Seus livros financeiros e cartões dos bancos principais num só lugar.
            </h1>
            <p className="text-sm text-folio-muted">
              Nubank, Itaú, PicPay, Mercado Pago e Carteira separados com clareza, faturas por ciclo, reservas com CDI e integração direta com o Grok Bot na nuvem.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <BankCard bankSlug="nubank" title="Nubank Ultravioleta" last4="•••• 4829" valueLabel="Fatura atual" valueCents={184250} limitCents={600000} metaText="Fecha 10 · Vence 17" />
            <BankCard bankSlug="itau" title="Itaú Click Platinum" last4="•••• 7314" valueLabel="Fatura atual" valueCents={94520} limitCents={450000} metaText="Fecha 05 · Vence 12" />
            <BankCard bankSlug="picpay" title="PicPay Card Gold" last4="•••• 2190" valueLabel="Fatura atual" valueCents={41890} limitCents={250000} metaText="Fecha 18 · Vence 25" />
            <BankCard bankSlug="mp" title="Mercado Pago Visa" last4="•••• 8841" valueLabel="Fatura atual" valueCents={62000} limitCents={300000} metaText="Fecha 22 · Vence 01" />
          </div>
        </div>

        <div className="text-xs text-folio-muted">
          Windows completo + Android enxuto · Pronto para nuvem do Grok Builder
        </div>
      </div>

      {/* Lado Direito: Card de Autenticação */}
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-folio-surface border border-folio-line rounded-2xl p-8 space-y-6">
          <div className="flex items-center gap-2.5 lg:hidden">
            <div className="w-9 h-9 rounded-xl bg-folio-accent flex items-center justify-center text-folio-on-accent">
              <Wallet className="w-5 h-5" />
            </div>
            <div className="text-lg font-bold text-folio-text">Folio</div>
          </div>

          {view === "recover" ? (
            <div className="space-y-1">
              <button type="button" onClick={() => setView("login")} className="min-h-8 inline-flex items-center gap-1.5 text-xs font-semibold text-folio-muted hover:text-folio-text mb-2 cursor-pointer">
                <ArrowLeft className="w-3.5 h-3.5" />
                Voltar para entrar
              </button>
              <h2 className="text-xl font-bold text-folio-text">Recuperar senha</h2>
              <p className="text-xs text-folio-muted">Informe seu e-mail para receber o link de redefinição.</p>
            </div>
          ) : (
            <div className="space-y-1">
              <h2 className="text-xl font-bold text-folio-text">{view === "login" ? "Entrar no Folio" : "Criar conta no Folio"}</h2>
              <p className="text-xs text-folio-muted">
                {view === "login" ? "Acesse seus livros sincronizados na nuvem." : "Comece com seu primeiro livro financeiro."}
              </p>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {view === "register" && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-semibold text-folio-text-sec mb-1.5">Seu nome</label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex.: Rafael"
                  className="w-full h-11 px-3.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text focus:border-folio-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--folio-focus-ring)]"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-folio-text-sec mb-1.5">E-mail</label>
              <input
                id="auth-email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full h-11 px-3.5 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text focus:border-folio-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--folio-focus-ring)]"
              />
            </div>

            {view !== "recover" && (
              <div>
                <label htmlFor="auth-password" className="block text-xs font-semibold text-folio-text-sec mb-1.5">Senha</label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPass ? "text" : "password"}
                    autoComplete={view === "register" ? "new-password" : "current-password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-11 pl-3.5 pr-11 rounded-lg bg-folio-elevated border border-folio-line-strong text-sm text-folio-text focus:border-folio-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--folio-focus-ring)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    aria-label={showPass ? "Ocultar senha" : "Mostrar senha"}
                    className="absolute right-0 top-0 h-11 w-11 flex items-center justify-center text-folio-muted hover:text-folio-text cursor-pointer"
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {view === "login" && (
              <label className="inline-flex items-center gap-2.5 min-h-8 cursor-pointer select-none text-xs font-medium text-folio-text-sec">
                <input
                  type="checkbox"
                  checked={keepConnected}
                  onChange={(e) => setKeepConnected(e.target.checked)}
                  className="w-4 h-4 rounded border border-folio-line-strong accent-[var(--folio-accent)] cursor-pointer"
                />
                <span>Manter conectado</span>
              </label>
            )}

            {error && <div className="p-3 rounded-lg bg-folio-despesa-soft text-folio-despesa text-xs font-semibold">{error}</div>}
            {recoverMsg && (
              <div className="p-3 rounded-lg bg-folio-receita-soft text-folio-receita text-xs font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{recoverMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="folio-btn w-full h-12 bg-folio-accent hover:bg-folio-accent-hover text-folio-on-accent text-sm"
            >
              {busy ? "Carregando..." : view === "login" ? "Entrar" : view === "register" ? "Criar conta" : "Enviar link de recuperação"}
            </button>
          </form>

          {view !== "recover" && (
            <div className="flex items-center justify-between text-xs pt-2 border-t border-folio-line">
              {view === "login" ? (
                <>
                  <button type="button" onClick={() => setView("recover")} className="min-h-8 inline-flex items-center text-folio-accent-text font-semibold hover:underline cursor-pointer">
                    Esqueci a senha
                  </button>
                  <button type="button" onClick={() => setView("register")} className="min-h-8 inline-flex items-center text-folio-text-sec font-semibold hover:underline cursor-pointer">
                    Criar conta nova
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setView("login")} className="min-h-8 inline-flex items-center text-folio-accent-text font-semibold hover:underline cursor-pointer">
                  Já tenho conta · Entrar
                </button>
              )}
            </div>
          )}

          {view === "login" && (
            <div className="p-3 rounded-xl bg-folio-elevated border border-folio-line text-[11px] text-folio-muted">
              A conta de demonstração <code className="text-folio-text">voce@folio.app</code> entra com a senha definida em DEMO_PASSWORD e traz Nubank, Itaú, PicPay, Mercado Pago e Carteira.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

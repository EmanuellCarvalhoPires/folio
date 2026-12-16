# Folio

App de finanças pessoais para **Windows** (completo, Tauri v2) e **Android** (enxuto, inspirado no Simple Finances), com livros isolados, **Open Finance Brasil (Meu Pluggy)**, Visão Consolidada (**Minhas Finanças** + bancos **Nubank, Itaú, PicPay, Mercado Pago + Carteira**), aba **Neutros** (transferências internas e anulações de reembolso), modelo bancário real em 5 camadas patrimoniais, cartões interativos com Flip 3D, faturas por ciclo (separando **Competência** e **Caixa**, oficial vs. previsto), reservas com CDI Comum/Turbo, investimentos, recorrências dinâmicas e servidor **MCP na nuvem para o Grok Bot** (retornos em reais `*BRL` e projeção de fluxo de caixa no servidor).

## Rodar localmente

```bash
npm install
npm run build
npm run dev
```

- **Frontend:** http://localhost:5173 (conta demo `voce@folio.app` quando `DEMO_PASSWORD` está definida e `SEED_DEMO` não é `false`)
- **API + MCP:** http://localhost:3001 (`/health`, `/api/*`, `/mcp`)

## Testes

```bash
npm test
```

## Deploy na nuvem (VM Oracle / Docker Compose)

Em produção na VM Oracle em `https://folio-acess.duckdns.org` (SQLite WAL + Caddy HTTPS automático + MCP em `/mcp`). Consulte [DEPLOY-GROK-BUILDER.md](DEPLOY-GROK-BUILDER.md) ou suba via Docker Compose:

```bash
docker compose up -d --build
```

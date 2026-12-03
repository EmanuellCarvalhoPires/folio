# Folio

App de finanças pessoais para **Windows** (completo) e **Android** (enxuto, inspirado no Simple Finances), com livros isolados, separação visual dos bancos principais (**Nubank, Itaú, PicPay, Mercado Pago + Carteira**), cartões interativos com Flip 3D, faturas por ciclo, reservas com CDI Comum/Turbo e servidor **MCP na nuvem para o Grok Bot**.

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

## Deploy na nuvem (Grok Builder)

Consulte [DEPLOY-GROK-BUILDER.md](DEPLOY-GROK-BUILDER.md) ou suba via Docker Compose:

```bash
docker compose up -d --build
```

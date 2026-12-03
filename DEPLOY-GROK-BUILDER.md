# Deploy em Produção na Nuvem (Grok Builder)

Este repositório foi estruturado para subir **em 1 passo** na nuvem do **Grok Builder** (ou qualquer host Docker/Node + PostgreSQL) sem alterar código.

## 1. O que sobe num único serviço

O container (`Dockerfile`) entrega **tudo unificado** na porta `$PORT` (padrão `3001`):

- **Frontend (SPA):** `/` — App React + Tailwind v4 fiel ao `folio-v2.pen` (Desktop Windows + modo responsivo Android).
- **API REST + SSE:** `/api/*` — Autenticação, Livros, Bancos, Contas, Cartões, Faturas por ciclo, Reservas (CDI Comum/Turbo), Lançamentos, Transferências, Categorias, Exportação CSV e eventos SSE (`/api/events`).
- **Servidor MCP do Grok Bot:** `POST /mcp` — Protocolo JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) autenticado via `Authorization: Bearer <TOKEN_MCP>`.
- **Healthcheck:** `GET /health` — Retorna `{ ok: true, dbDriver: "postgres" | "sqlite" }`.

## 2. Variáveis de Ambiente na Nuvem

Configure no painel do **Grok Builder**:

| Variável | Obrigatória | Exemplo / Padrão | Descrição |
| --- | --- | --- | --- |
| `PORT` | Não | `3001` | Porta HTTP injetada pelo provedor de nuvem |
| `DATABASE_URL` | **Sim (prod)** | `postgresql://user:pass@host:5432/folio` | Quando inicia com `postgres://` ou `postgresql://`, ativa PostgreSQL nativo e cria todas as tabelas automaticamente no boot. Vazio usa SQLite local. |
| `JWT_SECRET` | **Sim (prod)** | `<string aleatória 32+ chars>` | Assinatura HMAC-SHA256 das sessões |
| `CORS_ORIGIN` | Não | `*` | Origens permitidas (`*` facilita apps Windows/Android) |
| `DEMO_PASSWORD` | Com `SEED_DEMO=true` | senha só no painel | Senha inicial de `voce@folio.app`. Não grave no repositório. |
| `SEED_DEMO` | Não | `false` em prod (`true` p/ demo) | Se `true`, o banco estiver vazio e `DEMO_PASSWORD` estiver definida, popula Nubank, Itaú, PicPay, Mercado Pago e a conta `voce@folio.app`. |

## 3. Comandos de Build e Start (se não usar Docker)

- **Build:** `npm install && npm run build`
- **Start:** `npm start` (executa `node server/dist/index.js`)
- **Docker Compose local/VPS:** `docker compose up -d --build`

## 4. Conectar o Grok Bot ao MCP na Nuvem

1. Abra o Folio no Windows (ou navegador) → **Configurações** → **Token do MCP (Grok Bot)** → **Gerar novo token**.
2. Configure no Grok Bot:
   - **URL MCP:** `https://<seu-dominio-grok-builder>/mcp`
   - **Header:** `Authorization: Bearer fl_live_...`
3. Regras automáticas do MCP (`ADR-0001` e `ADR-0005`):
   - Toda chamada operacional exige o parâmetro `book` (ID ou nome do Livro, ex.: `"Pessoal"`).
   - Criar lançamento é livre, grava no **Log da IA** e dispara evento SSE em tempo real para animar a linha no Windows.
   - Alterar/apagar lançamento já corrigido ou estornado pela pessoa (ou apagar Livro/Banco/Conta/Reserva) retorna `requiresConfirmationInChat: true` para o Grok Bot pedir seu **"sim"** no chat.

## 5. Conectar os Apps Nativos (Windows e Android)

- **Windows (`desktop/`):** defina `VITE_API_URL=https://<seu-dominio>` ao rodar o build do `web/` e empacote com `tauri build` em `desktop/src-tauri/`.
- **Android (`android/`):** configure `BASE_URL = "https://<seu-dominio>"` em `android/app/src/main/java/com/folio/app/data/FolioApi.kt`.

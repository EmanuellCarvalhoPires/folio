# CLAUDE.md — Folio (Repositório de Código)

Monorepo cloud-ready do **Folio** (finanças pessoais, vários livros isolados, Windows + Android + MCP para Grok Bot).

## Fonte Visual e Regras de Domínio

- **Design aprovado no Pencil:** `C:\Users\Trabalho\Documents\Cofre\Projetos\Folio\Design\folio-v3.pen` (página `2026-12-05 - Folio v3` e `Design System`).
- **Design System local:** `web/src/styles/tokens.css` (espelho exato do `Design System/project/tokens.css` aprovado).
- **Vocabulário obrigatório (`GLOSSARY.md`):** Livro, Comercial, Banco, Conta corrente, Carteira, Cartão, Lançamento, Categoria, Etiqueta, Parcelamento, Parcela, Recorrência, Fatura, Estorno, **Reserva** (nunca *Caixinha*), Aporte, Resgate, Pix.
- **Regras de negócio críticas:**
  1. Conta corrente pode ficar negativa (Pix sai mesmo sem saldo); Carteira e Reserva nunca ficam negativas.
  2. Aporte e Resgate são transferências manuais entre Conta corrente e Reserva (não são receita nem despesa).
  3. Fatura agrupa gastos pelo **ciclo de fechamento** do cartão (gasto no dia do fechamento entra na fatura que fecha nesse dia). Botão da fatura só muda o estado (`Paga`, `Em aberto`, `Atrasada`).
  4. Estorno marca o lançamento inteiro, mantém na lista, tira do total da fatura e trava alterações da IA.
  5. Toda chamada MCP (`/mcp`, Bearer Token) exige `bookId` (ou `book`). Alterar/apagar lançamento já corrigido pelo usuário ou apagar estrutura retorna `requiresConfirmationInChat: true` para confirmação no chat do Grok (sem janela de confirmação dentro do app).
  6. Windows exibe animação `200ms ease-out` na linha alterada pela IA via SSE (`/api/events`); Android é enxuto (layout Simple Finances) e apenas atualiza os números.

## Comandos

- `npm run dev` — sobe API (`:3001`) e Web (`:5173`) em paralelo.
- `npm run build` — compila `shared`, `web` e `server`.
- `npm run test` — executa testes de domínio (`shared`) e API/MCP (`server`).
- `npm start` — inicia o servidor de produção (API + MCP + estático `web/dist`).

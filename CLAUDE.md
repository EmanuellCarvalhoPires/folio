# CLAUDE.md — Folio (Repositório de Código)

Monorepo cloud-ready do **Folio** (finanças pessoais, vários livros isolados, Windows + Android + MCP para Grok Bot).

## Fonte Visual e Regras de Domínio

- **Design aprovado no Pencil:** `C:\Users\Trabalho\Documents\Cofre\Projetos\Folio\Design\folio-v3.pen` (página `2026-12-05 - Folio v3` e `Design System`).
- **Design System local:** `web/src/styles/tokens.css` (espelho exato do `Design System/project/tokens.css` aprovado).
- **Vocabulário obrigatório (`GLOSSARY.md`):** Livro, Comercial, Banco, Conta corrente, Carteira, Cartão, Lançamento, Lançamento neutro, Categoria, Etiqueta, Parcelamento, Parcela, Recorrência, Fatura, Fatura projetada, Estorno, **Reserva** (nunca *Caixinha*), Aporte, Resgate, Pix, Transferência interna, Minhas Finanças, Visão Consolidada, Regime de competência, Regime de caixa.
- **Regras de negócio críticas:**
  1. Conta corrente pode ficar negativa (Pix sai mesmo sem saldo); Carteira e Reserva nunca ficam negativas.
  2. Aporte e Resgate são transferências neutras entre Conta corrente e Reserva (não são receita nem despesa).
  3. Fatura agrupa gastos pelo **ciclo de fechamento** (`cycleKey`), distingue mês de consumo (`competenceMonth`, ponto médio `[periodStart, periodEnd]`) de mês de pagamento (`paymentMonth`, vencimento oficial) e separa valor oficial Open Finance (`officialTotalCents`) de previstos manuais/IA (`manualForecastCents`). Pagar fatura cria uma transferência neutra da conta pagadora para o cartão, abatendo a dívida e recompondo o limite (`ADR-0002`/`0008`).
  4. Estorno marca o lançamento inteiro, mantém na lista, tira do total da fatura e trava alterações da IA.
  5. **Open Finance (Pluggy) e Neutros (`ADR-0007`/`0009`/`0010`/`0012`/`0013`):** lançamentos vindos do Open Finance têm valor, data, conta e tipo imutáveis (`403`), permitindo edição de Classificação (descrição legível, Categoria e Etiquetas), reclassificação de neutro (`PATCH /api/books/:bookId/transactions/:txId/internal-transfer`) e encerramento de recorrência projetada (`open_finance_suppressed_recurrences`). Transferências `same_bank`, `cross_bank` (pareadas ou por titularidade própria), investimentos/reservas/rendimentos e estornos/anulações `offset` são neutros em **Minhas Finanças** e no **Banco** individual.
  6. **Recorrências dinâmicas (`recurring_rules`, migration `010`) e competência:** regras mensais sem data fim expandem no servidor e se reconciliam automaticamente quando o Open Finance importa o lançamento real (`±1 dia`, `±R$ 0,10`). Receitas de salário entre os dias 1–10 recebem `competenceOffsetMonths = -1` automático.
  7. **MCP (`/mcp`, Bearer Token, `ADR-0001`/`0005`/`0011`):** toda chamada operacional exige `book` (ID ou nome). Retornos monetários de consulta e projeção vêm **em reais (`*BRL`)** com payloads compactos (`includeTransactions: false` por padrão). `resumo_mes` usa **Competência**; `listar_faturas` e `projecao_fluxo_caixa` usam **Caixa (`paymentMonth`)**; recorrências dinâmicas são geridas por `listar_recorrencias`, `criar_recorrencia` e `apagar_recorrencia`. Alterar/apagar lançamento já corrigido pelo usuário ou apagar estrutura retorna `requiresConfirmationInChat: true`.
  8. Windows exibe animação `200ms ease-out` na linha alterada pela IA via SSE (`/api/events`); Android é enxuto (layout Simple Finances) e apenas atualiza os números.

## Comandos

- `npm run dev` — sobe API (`:3001`) e Web (`:5173`) em paralelo.
- `npm run build` — compila `shared`, `web` e `server`.
- `npm run test` — executa testes de domínio (`shared`) e API/MCP (`server`).
- `npm start` — inicia o servidor de produção (API + MCP + estático `web/dist`).

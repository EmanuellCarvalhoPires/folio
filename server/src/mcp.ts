import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  centsToBRL,
  type InvoiceCycle,
  type PatrimonySummary,
  type Transaction,
} from "@folio/shared";
import type { ServerConfig } from "./config.js";
import type { IdentityModule } from "./auth.js";
import { LedgerError, type Ledger } from "./ledger.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

const MCP_TOOLS = [
  {
    name: "listar_livros",
    description: "Lista todos os livros financeiros da conta do usuário (Pessoal, Comercial, etc.).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "criar_livro",
    description: "Cria um novo Livro financeiro (individual ou comercial) com Carteira e categoria Geral (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        type: { type: "string", enum: ["individual", "comercial"] },
        color: { type: "string" },
      },
    },
  },
  {
    name: "criar_banco",
    description: "Cria um Banco dentro de um Livro (ex.: Nubank, Itaú, PicPay, Mercado Pago) (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "name", "monogram"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        slug: { type: "string", enum: ["nubank", "itau", "picpay", "mp", "custom"] },
        monogram: { type: "string", description: "Sigla de 1 a 3 letras (ex.: Nu, It, PP, MP)." },
        color: { type: "string" },
      },
    },
  },
  {
    name: "criar_conta",
    description: "Cria uma Conta corrente, Cartão ou Carteira dentro de um Livro (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "name", "type"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        type: { type: "string", enum: ["checking", "card", "wallet"] },
        bankName: { type: "string", description: "Nome do banco ao qual a conta/cartão pertence." },
        bankId: { type: "string" },
        balanceBRL: { type: "number", description: "Saldo inicial em reais (para Conta corrente ou Carteira)." },
        last4: { type: "string", description: "Últimos 4 dígitos do cartão." },
        limitBRL: { type: "number", description: "Limite do cartão em reais." },
        closingDay: { type: "number", description: "Dia de fechamento da fatura (1..31)." },
        dueDay: { type: "number", description: "Dia de vencimento da fatura (1..31)." },
        agencyInfo: { type: "string" },
      },
    },
  },
  {
    name: "criar_categoria",
    description: "Cria uma Categoria de lançamentos em um Livro.",
    inputSchema: {
      type: "object",
      required: ["book", "name"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        color: { type: "string" },
        icon: { type: "string" },
      },
    },
  },
  {
    name: "criar_etiqueta",
    description: "Cria uma Etiqueta em um Livro.",
    inputSchema: {
      type: "object",
      required: ["book", "name"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
      },
    },
  },
  {
    name: "criar_reserva",
    description: "Cria uma Reserva vinculada a uma Conta corrente do Livro (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "name", "checkingAccountName", "goalBRL"],
      properties: {
        book: { type: "string" },
        name: { type: "string" },
        checkingAccountName: { type: "string", description: "Nome da Conta corrente vinculada." },
        goalBRL: { type: "number" },
        goalDate: { type: "string", description: "YYYY-MM-DD" },
        cdiAnnualPct: { type: "number" },
        mode: { type: "string", enum: ["comum", "turbo"] },
      },
    },
  },
  {
    name: "movimentar_reserva",
    description: "Faz Aporte ou Resgate entre a Conta corrente e uma Reserva do Livro (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "reserveName", "action", "amountBRL"],
      properties: {
        book: { type: "string" },
        reserveName: { type: "string" },
        action: { type: "string", enum: ["aporte", "resgate"] },
        amountBRL: { type: "number" },
        date: { type: "string", description: "YYYY-MM-DD" },
      },
    },
  },
  {
    name: "resumo_mes",
    description:
      "Retorna o resumo de COMPETÊNCIA de um mês (receitas alocadas por competência, faturas cujo mês de consumo é aquele mês e despesas à vista), com todos os valores em reais (*BRL). Por padrão omite a lista de lançamentos (use includeTransactions: true se precisar detalhar).",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string", description: "ID ou nome do Livro (obrigatório)." },
        year: { type: "number", description: "Ano (ex.: 2026)." },
        month: { type: "number", description: "Mês 1..12." },
        includeTransactions: {
          type: "boolean",
          description: "Se true, inclui a lista enxuta de lançamentos do mês (padrão: false).",
        },
      },
    },
  },
  {
    name: "criar_lancamento",
    description: "Cria um novo lançamento (receita ou despesa) num livro. Livre para a IA, gera entrada no Log da IA e notifica o Windows.",
    inputSchema: {
      type: "object",
      required: ["book", "accountName", "kind", "description", "amountBRL"],
      properties: {
        book: { type: "string" },
        accountName: { type: "string", description: "Nome exato ou inequívoco da conta ou cartão (ex.: Nubank Ultravioleta, Itaú · Conta corrente)." },
        kind: { type: "string", enum: ["income", "expense"] },
        description: { type: "string" },
        amountBRL: { type: "number" },
        date: { type: "string", description: "YYYY-MM-DD" },
        isPix: { type: "boolean" },
        categoryName: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "alterar_lancamento",
    description:
      "Altera lançamento ou sua Classificação (descrição, Categoria existente no Livro e Etiquetas — inclusive em lançamentos do Open Finance, ADR-0012). Classificação é livre enquanto a pessoa não tiver editado manualmente; alterar valor em lançamento manual/corrigido ou reclassificar após edição humana retorna requiresConfirmationInChat: true (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        description: { type: "string", description: "Nova descrição legível do lançamento." },
        restoreBankDescription: {
          type: "boolean",
          description: "Se true (Open Finance), restaura a descrição oficial enviada pelo banco.",
        },
        amountBRL: { type: "number", description: "Novo valor em reais (proibido em Open Finance)." },
        categoryName: {
          type: ["string", "null"],
          description: "Nome de uma Categoria já existente no Livro, ou null para limpar.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Lista de Etiquetas a aplicar (Etiquetas novas são criadas automaticamente no Livro).",
        },
        tagsMode: {
          type: "string",
          enum: ["add", "replace", "remove"],
          description: "Como aplicar `tags`: 'add' (padrão, mescla sem apagar), 'replace' (substitui tudo) ou 'remove'.",
        },
        confirmedInChat: { type: "boolean", description: "True somente após confirmação explícita do usuário no chat do Grok." },
      },
    },
  },
  {
    name: "apagar_lancamento",
    description: "Apaga lançamento salvando snapshot para Desfazer. Lançamento manual ou corrigido/estornado exige confirmedInChat: true (ADR-0005).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        confirmedInChat: { type: "boolean" },
      },
    },
  },
  {
    name: "listar_faturas",
    description:
      "Lista faturas dos cartões de um livro em reais (*BRL), separando valor oficial do Open Finance (officialTotalBRL), diferença não detalhada (unlistedOpenFinanceBRL), previstos manuais/IA (manualForecastBRL) e total projetado (projectedTotalBRL). Filtra por mês de pagamento/vencimento (paymentMonth) por padrão.",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string" },
        paymentMonth: { type: "string", description: "Mês de vencimento/pagamento YYYY-MM (Caixa — padrão: mês atual)." },
        competenceMonth: { type: "string", description: "Filtra pelo mês de consumo/competência YYYY-MM (opcional)." },
        cycle: { type: "string", description: "Filtra pelo ciclo de fechamento YYYY-MM (opcional)." },
        includeTransactions: {
          type: "boolean",
          description: "Se true, inclui os lançamentos enxutos de cada fatura (padrão: false).",
        },
      },
    },
  },
  {
    name: "apagar_estrutura",
    description: "Apaga livro, banco, conta ou reserva de verdade. Sempre exige confirmação explícita no chat do Grok (ADR-0005). Apagar Reserva devolve saldo à Conta corrente.",
    inputSchema: {
      type: "object",
      required: ["book", "entityType", "entityId"],
      properties: {
        book: { type: "string" },
        entityType: { type: "string", enum: ["book", "bank", "account", "reserve"] },
        entityId: { type: "string" },
        confirmedInChat: { type: "boolean" },
      },
    },
  },
  {
    name: "pagar_fatura",
    description: "Paga fatura de cartão (total, parcial ou antecipado) via transferência real da Conta corrente ou Carteira para o Cartão, sem duplicar despesa (ADR-0002).",
    inputSchema: {
      type: "object",
      required: ["book", "cardName"],
      properties: {
        book: { type: "string" },
        cardName: { type: "string", description: "Nome do cartão (ex.: Nubank Ultravioleta)." },
        cycle: { type: "string", description: "Ciclo YYYY-MM (padrão: mês atual)." },
        sourceAccountName: { type: "string", description: "Conta pagadora (padrão: Conta corrente do mesmo banco)." },
        amountBRL: { type: "number", description: "Valor em reais (omita para pagar o restante total da fatura)." },
        date: { type: "string", description: "YYYY-MM-DD (padrão: hoje)." },
      },
    },
  },
  {
    name: "estornar_lancamento",
    description: "Cria lançamento de crédito/estorno vinculado (total ou parcial, no Cartão ou na Conta corrente/Pix) abatendo a categoria original sem inflar Receitas (ADR-0002 + ADR-0008).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        amountBRL: { type: "number", description: "Valor parcial em reais (omita para estorno total)." },
        date: { type: "string", description: "YYYY-MM-DD do crédito/estorno (permite estorno em ciclo posterior)." },
        confirmedInChat: { type: "boolean" },
      },
    },
  },
  {
    name: "efetivar_lancamento",
    description: "Alterna status de um lançamento ou transferência entre Efetivado (realized) e Previsto (pending) (ADR-0008).",
    inputSchema: {
      type: "object",
      required: ["book", "transactionId", "realized"],
      properties: {
        book: { type: "string" },
        transactionId: { type: "string" },
        realized: { type: "boolean", description: "true = Efetivado; false = Previsto." },
      },
    },
  },
  {
    name: "resumo_patrimonio",
    description: "Retorna a hierarquia patrimonial real em 5 camadas (Liquidez, Reservas, Investimentos, Passivos, Patrimônio Líquido) + Saldo livre após faturas e limites dos cartões em reais (*BRL) (ADR-0008).",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string" },
      },
    },
  },
  {
    name: "projecao_fluxo_caixa",
    description:
      "Calcula no servidor a projeção mensal de FLUXO DE CAIXA (por paymentMonth / vencimento real) para N meses futuros (padrão 6), já somando receitas, faturas (oficial + previsto manual/IA), despesas de conta corrente, saldo inicial e saldo final em reais (*BRL). Use sempre esta tool para projeções de saldo futuro.",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string", description: "ID ou nome do Livro (obrigatório)." },
        startMonth: { type: "string", description: "Mês inicial YYYY-MM (padrão: próximo mês)." },
        months: { type: "number", description: "Quantidade de meses (1..24, padrão: 6)." },
      },
    },
  },
  {
    name: "listar_recorrencias",
    description: "Lista as regras de recorrência dinâmica ativa (sem data fim) de um livro em reais (*BRL).",
    inputSchema: {
      type: "object",
      required: ["book"],
      properties: {
        book: { type: "string" },
      },
    },
  },
  {
    name: "criar_recorrencia",
    description:
      "Cria uma regra de recorrência dinâmica (sem data fim por padrão) para receitas ou despesas fixas mensais (ex.: salário, assinaturas). Projetada automaticamente em qualquer horizonte futuro e reconciliada quando o Open Finance importa o lançamento real.",
    inputSchema: {
      type: "object",
      required: ["book", "accountName", "kind", "description", "amountBRL", "dayOfMonth"],
      properties: {
        book: { type: "string" },
        accountName: { type: "string" },
        kind: { type: "string", enum: ["income", "expense"] },
        description: { type: "string" },
        amountBRL: { type: "number" },
        dayOfMonth: { type: "number", description: "Dia do mês (1..31)." },
        startDate: { type: "string", description: "YYYY-MM-DD (padrão: hoje)." },
        endDate: { type: "string", description: "YYYY-MM-DD opcional (omita para sem data fim)." },
        categoryName: { type: "string" },
        isPix: { type: "boolean" },
        competenceOffsetMonths: {
          type: "number",
          description: "0 (padrão) ou -1 para salário recebido no início do mês referente ao mês anterior.",
        },
      },
    },
  },
  {
    name: "apagar_recorrencia",
    description: "Encerra uma regra de recorrência dinâmica ativa do livro.",
    inputSchema: {
      type: "object",
      required: ["book", "ruleId"],
      properties: {
        book: { type: "string" },
        ruleId: { type: "string" },
      },
    },
  },
];

const criarLivroSchema = z.object({
  name: z.string().min(1, "Informe o nome do livro."),
  type: z.enum(["individual", "comercial"]).default("individual"),
  color: z.string().default("#0D6E6B"),
});

const criarBancoSchema = z.object({
  name: z.string().min(1, "Informe o nome do banco."),
  slug: z.enum(["nubank", "itau", "picpay", "mp", "custom"]).default("custom"),
  monogram: z.string().min(1).max(3),
  color: z.string().default("#0D6E6B"),
});

const criarContaSchema = z.object({
  name: z.string().min(1, "Informe o nome da conta."),
  type: z.enum(["checking", "card", "wallet"]),
  bankName: z.string().optional(),
  bankId: z.string().nullable().optional(),
  balanceBRL: z.coerce.number().default(0),
  last4: z.string().max(4).nullable().optional(),
  limitBRL: z.coerce.number().positive().nullable().optional(),
  closingDay: z.coerce.number().int().min(1).max(31).nullable().optional(),
  dueDay: z.coerce.number().int().min(1).max(31).nullable().optional(),
  agencyInfo: z.string().nullable().optional(),
});

const criarCategoriaSchema = z.object({
  name: z.string().min(1, "Informe o nome da categoria."),
  color: z.string().default("#0D6E6B"),
  icon: z.string().default("tags"),
});

const criarEtiquetaSchema = z.object({
  name: z.string().min(1, "Informe o nome da etiqueta."),
});

const criarReservaSchema = z.object({
  name: z.string().min(1, "Informe o nome da Reserva."),
  checkingAccountName: z.string().min(1, "Informe o nome da Conta corrente."),
  goalBRL: z.coerce.number().positive("Informe goalBRL maior que zero."),
  goalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  cdiAnnualPct: z.coerce.number().positive().default(12.15),
  mode: z.enum(["comum", "turbo"]).default("comum"),
});

const movimentarReservaSchema = z.object({
  reserveName: z.string().min(1, "Informe o nome da Reserva."),
  action: z.enum(["aporte", "resgate"]),
  amountBRL: z.coerce.number().positive("Informe amountBRL maior que zero."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const resumoMesSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  includeTransactions: z.boolean().optional().default(false),
});

const listarFaturasSchema = z.object({
  paymentMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  competenceMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  cycle: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  includeTransactions: z.boolean().optional().default(false),
});

const projecaoFluxoCaixaSchema = z.object({
  startMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  months: z.coerce.number().int().min(1).max(24).optional().default(6),
});

const criarRecorrenciaSchema = z.object({
  accountName: z.string().min(1, "Informe accountName."),
  kind: z.enum(["income", "expense"]),
  description: z.string().min(1, "Informe description."),
  amountBRL: z.coerce.number().positive("Informe amountBRL maior que zero."),
  dayOfMonth: z.coerce.number().int().min(1).max(31),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  categoryName: z.string().optional(),
  isPix: z.boolean().optional(),
  competenceOffsetMonths: z.coerce.number().int().min(-1).max(0).optional(),
});

const apagarRecorrenciaSchema = z.object({
  ruleId: z.string().min(1, "Informe ruleId."),
});

function compactPatrimony(p: PatrimonySummary) {
  return {
    liquidityBRL: centsToBRL(p.liquidityCents),
    projectedLiquidityBRL: centsToBRL(p.projectedLiquidityCents),
    reservesBRL: centsToBRL(p.reservesCents),
    investmentsBRL: centsToBRL(p.investmentsCents),
    totalAssetsBRL: centsToBRL(p.totalAssetsCents),
    openInvoicesBRL: centsToBRL(p.openInvoicesCents),
    liabilitiesBRL: centsToBRL(p.liabilitiesCents),
    netWorthBRL: centsToBRL(p.netWorthCents),
    freeBalanceAfterInvoicesBRL: centsToBRL(p.freeBalanceAfterInvoicesCents),
  };
}

function compactTransaction(
  tx: Transaction,
  accountNameById: ReadonlyMap<string, string>,
  categoryNameById?: ReadonlyMap<string, string>
) {
  const out: Record<string, unknown> = {
    id: tx.id,
    date: tx.date,
    accountName: accountNameById.get(tx.accountId) ?? tx.accountId,
    kind: tx.kind,
    description: tx.description,
    amountBRL: centsToBRL(tx.amountCents),
    status: tx.status,
    source: tx.source ?? "manual",
  };
  if (tx.bankDescription && tx.bankDescription !== tx.description) {
    out.bankDescription = tx.bankDescription;
  }
  if (tx.categoryId) {
    out.categoryName = categoryNameById?.get(tx.categoryId) ?? tx.categoryId;
  }
  if (tx.tags.length > 0) {
    out.tags = tx.tags;
  }
  if (tx.invoiceCycleKey) out.invoiceCycleKey = tx.invoiceCycleKey;
  if (tx.installmentNumber != null && tx.installmentTotal != null) {
    out.installment = `${tx.installmentNumber}/${tx.installmentTotal}`;
  }
  if (tx.isPix) out.isPix = true;
  if (tx.refunded) out.refunded = true;
  if (tx.competenceOffsetMonths) out.competenceOffsetMonths = tx.competenceOffsetMonths;
  return out;
}

function compactInvoice(
  inv: InvoiceCycle,
  accountNameById: ReadonlyMap<string, string>,
  includeTransactions: boolean,
  categoryNameById?: ReadonlyMap<string, string>
) {
  const out: Record<string, unknown> = {
    cardId: inv.cardId,
    cardName: inv.cardName,
    last4: inv.last4,
    paymentMonth: inv.paymentMonth,
    competenceMonth: inv.competenceMonth,
    cycleKey: inv.cycleKey,
    closingDate: inv.periodEnd,
    dueDate: inv.dueDate,
    status: inv.status,
    officialTotalBRL: centsToBRL(inv.officialTotalCents),
    manualForecastBRL: centsToBRL(inv.manualForecastCents),
    projectedTotalBRL: centsToBRL(inv.projectedTotalCents),
    paidBRL: centsToBRL(inv.paidCents),
    remainingBRL: centsToBRL(inv.remainingCents),
    limitBRL: centsToBRL(inv.limitCents),
    totalCardDebtBRL: centsToBRL(inv.totalCardDebtCents),
    availableLimitBRL: centsToBRL(inv.availableLimitCents),
    transactionCount: inv.transactions.length,
  };
  if (inv.unlistedOpenFinanceCents > 0) {
    out.unlistedOpenFinanceBRL = centsToBRL(inv.unlistedOpenFinanceCents);
  }
  if (inv.refundedCents > 0) {
    out.refundedBRL = centsToBRL(inv.refundedCents);
  }
  if (includeTransactions) {
    out.transactions = inv.transactions.map((t) => compactTransaction(t, accountNameById, categoryNameById));
  }
  return out;
}

const criarLancamentoSchema = z.object({
  accountName: z.string().min(1, "Informe accountName."),
  kind: z.enum(["income", "expense"]),
  description: z.string().min(1, "Informe description."),
  amountBRL: z.coerce.number().positive("Informe amountBRL maior que zero."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use formato YYYY-MM-DD em date.").optional(),
  isPix: z.boolean().optional(),
  categoryName: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const alterarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  description: z.string().min(1).optional(),
  restoreBankDescription: z.boolean().optional(),
  amountBRL: z.coerce.number().positive().optional(),
  categoryName: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  tagsMode: z.enum(["add", "replace", "remove"]).optional(),
  confirmedInChat: z.boolean().optional(),
});

const apagarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  confirmedInChat: z.boolean().optional(),
});

const apagarEstruturaSchema = z.object({
  entityType: z.enum(["book", "bank", "account", "reserve"]),
  entityId: z.string().min(1, "Informe entityId."),
  confirmedInChat: z.boolean().optional(),
});

const pagarFaturaSchema = z.object({
  cardName: z.string().min(1, "Informe cardName."),
  cycle: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  sourceAccountName: z.string().optional(),
  amountBRL: z.coerce.number().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const estornarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  amountBRL: z.coerce.number().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  confirmedInChat: z.boolean().optional(),
});

const efetivarLancamentoSchema = z.object({
  transactionId: z.string().min(1, "Informe transactionId."),
  realized: z.boolean(),
});

export async function registerMcpRoute(
  app: FastifyInstance,
  deps: { identity: Pick<IdentityModule, "authenticateMcpToken">; ledger: Ledger; config: ServerConfig }
): Promise<void> {
  const { identity, ledger, config } = deps;
  const sessions = new Map<string, { userId: string; createdAt: number }>();

  const mcpRateLimit = config.rateLimitEnabled
    ? { config: { rateLimit: { max: config.rateLimitMaxMcp, timeWindow: "1 minute" } } }
    : {};

  async function authenticateMcp(req: FastifyRequest, reply: FastifyReply): Promise<{ userId: string } | null> {
    const auth = req.headers.authorization || "";
    const rawToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!rawToken) {
      reply.code(401).send({ error: "Token MCP ausente. Envie Authorization: Bearer <token>." });
      return null;
    }
    const authUser = await identity.authenticateMcpToken(rawToken);
    if (!authUser) {
      reply.code(401).send({ error: "Token MCP inválido ou revogado." });
      return null;
    }
    return authUser;
  }

  app.get("/mcp", mcpRateLimit, async (req, reply) => {
    const authUser = await authenticateMcp(req, reply);
    if (!authUser) return;

    const accept = String(req.headers.accept || "");
    if (!accept.includes("text/event-stream")) {
      reply.header("Allow", "POST, GET, DELETE");
      return reply.code(405).send({ error: "Use POST /mcp com JSON-RPC 2.0 ou GET /mcp com Accept: text/event-stream." });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.flushHeaders?.();
    reply.raw.write(`: folio-mcp stream ready\n\n`);
    const keepAlive = setInterval(() => {
      if (!reply.raw.writableEnded) reply.raw.write(`: ping\n\n`);
    }, 25000);
    req.raw.on("close", () => clearInterval(keepAlive));
    req.raw.on("error", () => clearInterval(keepAlive));
  });

  app.delete("/mcp", mcpRateLimit, async (req, reply) => {
    const authUser = await authenticateMcp(req, reply);
    if (!authUser) return;
    const sessionId = String(req.headers["mcp-session-id"] || "");
    if (sessionId) {
      sessions.delete(sessionId);
    }
    return reply.code(204).send();
  });

  app.post("/mcp", mcpRateLimit, async (req, reply) => {
    const authUser = await authenticateMcp(req, reply);
    if (!authUser) return;
    const { userId } = authUser;

    const rpc = (req.body || {}) as JsonRpcRequest;
    const id = rpc.id ?? null;
    const method = rpc.method;

    if (!method || typeof method !== "string") {
      return reply.code(400).send({
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Requisição JSON-RPC inválida." },
      });
    }

    if (method.startsWith("notifications/") || (rpc.id === undefined && method === "initialized")) {
      return reply.code(202).send();
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "initialize") {
      const requestedVersion = String(rpc.params?.protocolVersion || "");
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion) ? requestedVersion : "2025-03-26";
      const sessionId = `mcp_${crypto.randomBytes(16).toString("hex")}`;
      sessions.set(sessionId, { userId, createdAt: Date.now() });
      reply.header("Mcp-Session-Id", sessionId);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          serverInfo: { name: "folio-mcp", version: "2.0.0" },
          capabilities: { tools: { listChanged: false } },
        },
      };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }

    if (method === "tools/call") {
      const toolName = String(rpc.params?.name || "");
      const args = (rpc.params?.arguments || {}) as Record<string, unknown>;

      const ok = (data: unknown) => ({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data },
      });
      const fail = (message: string, extra?: Record<string, unknown>) => ({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, ...extra }) }] },
      });

      try {
        if (toolName === "listar_livros") {
          const books = await ledger.listBooks(userId);
          return ok({
            books: books.map(({ id: bid, name, type, color, totalBalanceCents, bankCount }) => ({
              id: bid,
              name,
              type,
              color,
              totalBalanceBRL: centsToBRL(totalBalanceCents),
              bankCount,
            })),
          });
        }

        if (toolName === "criar_livro") {
          const parsed = criarLivroSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const book = await ledger.createBook(userId, parsed.data);
          return ok({ ok: true, book });
        }

        // ADR-0005: Toda chamada operacional informa o livro. Sem livro, a chamada falha.
        const book = await ledger.resolveBook(userId, args.book ?? args.bookId);
        if (!book) {
          return fail("Livro obrigatório ausente ou não encontrado. Informe `book` (ID ou nome do livro).");
        }

        if (toolName === "criar_banco") {
          const parsed = criarBancoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const bank = await ledger.createBank(userId, book.id, parsed.data);
          return ok({ ok: true, bank });
        }

        if (toolName === "criar_conta") {
          const parsed = criarContaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const account = await ledger.createAccount(userId, book.id, {
            name: parsed.data.name,
            type: parsed.data.type,
            bankId: parsed.data.bankId ?? null,
            bankName: parsed.data.bankName ?? null,
            balanceCents: Math.round(parsed.data.balanceBRL * 100),
            last4: parsed.data.last4 ?? null,
            limitCents: parsed.data.limitBRL != null ? Math.round(parsed.data.limitBRL * 100) : null,
            closingDay: parsed.data.closingDay ?? null,
            dueDay: parsed.data.dueDay ?? null,
            agencyInfo: parsed.data.agencyInfo ?? null,
          });
          return ok({ ok: true, account });
        }

        if (toolName === "criar_categoria") {
          const parsed = criarCategoriaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const category = await ledger.createCategory(userId, book.id, parsed.data);
          return ok({ ok: true, category });
        }

        if (toolName === "criar_etiqueta") {
          const parsed = criarEtiquetaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const tag = await ledger.createTag(userId, book.id, parsed.data.name);
          return ok({ ok: true, tag });
        }

        if (toolName === "criar_reserva") {
          const parsed = criarReservaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const reserve = await ledger.createReserve(userId, book.id, {
            name: parsed.data.name,
            checkingAccountName: parsed.data.checkingAccountName,
            goalCents: Math.round(parsed.data.goalBRL * 100),
            goalDate: parsed.data.goalDate ?? null,
            cdiAnnualPct: parsed.data.cdiAnnualPct,
            mode: parsed.data.mode,
          });
          return ok({ ok: true, reserve });
        }

        if (toolName === "movimentar_reserva") {
          const parsed = movimentarReservaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const moved = await ledger.moveReserve(userId, book.id, parsed.data.reserveName, {
            action: parsed.data.action,
            amountCents: Math.round(parsed.data.amountBRL * 100),
            date: parsed.data.date,
          });
          return ok({ ok: true, reserve: moved.reserve, transactionId: moved.transactionId });
        }

        if (toolName === "resumo_mes") {
          const parsed = resumoMesSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const now = new Date();
          const year = parsed.data.year ?? now.getUTCFullYear();
          const month = parsed.data.month ?? now.getUTCMonth() + 1;
          const ov = await ledger.getCompetenceOverview(userId, book.id, year, month);
          const accNameById = new Map(ov.accounts.map((a) => [a.id, a.name]));
          const catNameById = parsed.data.includeTransactions
            ? new Map((await ledger.getOverview(userId, book.id, year, month)).categories.map((c) => [c.id, c.name]))
            : undefined;
          const payload: Record<string, unknown> = {
            book: { id: ov.book.id, name: ov.book.name },
            mode: "competence",
            month: ov.competenceMonth,
            incomeBRL: centsToBRL(ov.incomeCents),
            checkingExpensesBRL: centsToBRL(ov.checkingExpensesCents),
            cardInvoicesOfficialBRL: centsToBRL(ov.cardInvoicesOfficialCents),
            cardInvoicesManualForecastBRL: centsToBRL(ov.cardInvoicesManualForecastCents),
            cardInvoicesProjectedBRL: centsToBRL(ov.cardInvoicesProjectedCents),
            totalExpensesOfficialBRL: centsToBRL(ov.totalExpensesOfficialCents),
            totalExpensesProjectedBRL: centsToBRL(ov.totalExpensesProjectedCents),
            netProjectedBRL: centsToBRL(ov.netProjectedCents),
            patrimony: compactPatrimony(ov.patrimony),
            accounts: ov.accounts.map((a) => {
              const row: Record<string, unknown> = {
                id: a.id,
                name: a.name,
                type: a.type,
              };
              if (a.type === "card") {
                row.totalDebtBRL = centsToBRL(a.totalDebtCents ?? 0);
                row.availableLimitBRL = centsToBRL(a.availableLimitCents ?? 0);
              } else {
                row.balanceBRL = centsToBRL(a.balanceCents);
                row.projectedBalanceBRL = centsToBRL(a.projectedBalanceCents);
              }
              return row;
            }),
            reserves: ov.reserves.map((r) => ({ id: r.id, name: r.name, balanceBRL: centsToBRL(r.balanceCents) })),
            invoices: ov.invoices.map((inv) => compactInvoice(inv, accNameById, false)),
            transactionCount: ov.transactions.length,
          };
          if (parsed.data.includeTransactions) {
            payload.transactions = ov.transactions.map((t) => compactTransaction(t, accNameById, catNameById));
          }
          return ok(payload);
        }

        if (toolName === "listar_faturas") {
          const parsed = listarFaturasSchema.safeParse(args);
          if (!parsed.success) return fail("Informe paymentMonth, competenceMonth ou cycle no formato YYYY-MM.");
          const defaultMonth = new Date().toISOString().slice(0, 7);
          const filterBy = parsed.data.cycle
            ? "cycle"
            : parsed.data.competenceMonth
              ? "competenceMonth"
              : "paymentMonth";
          const monthValue = parsed.data.cycle ?? parsed.data.competenceMonth ?? parsed.data.paymentMonth ?? defaultMonth;
          const [invoices, patSummary, fullOv] = await Promise.all([
            ledger.getInvoices(userId, book.id, {
              cycle: parsed.data.cycle,
              competenceMonth: parsed.data.competenceMonth,
              paymentMonth: parsed.data.paymentMonth ?? (!parsed.data.cycle && !parsed.data.competenceMonth ? defaultMonth : undefined),
            }),
            ledger.getPatrimonySummary(userId, book.id),
            parsed.data.includeTransactions
              ? ledger.getOverview(userId, book.id, Number(monthValue.slice(0, 4)), Number(monthValue.slice(5, 7)))
              : Promise.resolve(null),
          ]);
          const accNameById = new Map(patSummary.accounts.map((a) => [a.id, a.name]));
          const catNameById = fullOv ? new Map(fullOv.categories.map((c) => [c.id, c.name])) : undefined;
          return ok({
            book: { id: book.id, name: book.name },
            filterBy,
            month: monthValue,
            totals: {
              officialBRL: centsToBRL(invoices.reduce((s, i) => s + i.officialTotalCents, 0)),
              manualForecastBRL: centsToBRL(invoices.reduce((s, i) => s + i.manualForecastCents, 0)),
              projectedBRL: centsToBRL(invoices.reduce((s, i) => s + i.projectedTotalCents, 0)),
              remainingBRL: centsToBRL(invoices.reduce((s, i) => s + i.remainingCents, 0)),
            },
            invoices: invoices.map((inv) =>
              compactInvoice(inv, accNameById, parsed.data.includeTransactions, catNameById)
            ),
          });
        }

        if (toolName === "criar_lancamento") {
          const parsed = criarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const amountCents = Math.round(parsed.data.amountBRL * 100);
          const date = parsed.data.date || new Date().toISOString().slice(0, 10);

          const created = await ledger.createTransaction(
            userId,
            book.id,
            {
              accountName: parsed.data.accountName,
              kind: parsed.data.kind,
              description: parsed.data.description,
              amountCents,
              date,
              categoryName: parsed.data.categoryName ?? null,
              tags: parsed.data.tags ?? [],
              isPix: parsed.data.isPix,
            },
            { kind: "ai", toolName: "criar_lancamento" }
          );
          return ok({
            ok: true,
            transactionId: created.transaction.id,
            logId: created.logId,
            summary: created.summary,
          });
        }

        if (toolName === "alterar_lancamento") {
          const parsed = alterarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const updated = await ledger.updateTransaction(
            userId,
            book.id,
            parsed.data.transactionId,
            {
              description: parsed.data.description,
              restoreBankDescription: parsed.data.restoreBankDescription,
              amountCents: parsed.data.amountBRL !== undefined ? Math.round(parsed.data.amountBRL * 100) : undefined,
              categoryName: parsed.data.categoryName,
              tags: parsed.data.tags,
              tagsMode: parsed.data.tags !== undefined ? parsed.data.tagsMode ?? "add" : undefined,
            },
            { kind: "ai", confirmedInChat: Boolean(parsed.data.confirmedInChat), toolName: "alterar_lancamento" }
          );
          return ok({
            ok: true,
            transactionId: updated.transaction.id,
            description: updated.transaction.description,
            bankDescription: updated.transaction.bankDescription ?? undefined,
            categoryId: updated.transaction.categoryId ?? null,
            tags: updated.transaction.tags,
            propagatedCount: updated.propagatedCount ?? 0,
            logId: updated.logId,
            summary: updated.summary,
          });
        }

        if (toolName === "apagar_lancamento") {
          const parsed = apagarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const deleted = await ledger.deleteTransaction(userId, book.id, parsed.data.transactionId, {
            kind: "ai",
            confirmedInChat: Boolean(parsed.data.confirmedInChat),
            toolName: "apagar_lancamento",
          });
          return ok({ ok: true, logId: deleted.logId, summary: deleted.summary });
        }

        if (toolName === "apagar_estrutura") {
          const parsed = apagarEstruturaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const deleted = await ledger.deleteStructureFromAi(
            userId,
            book.id,
            parsed.data.entityType,
            parsed.data.entityId,
            Boolean(parsed.data.confirmedInChat)
          );
          return ok({ ok: true, summary: deleted.summary, returnedCents: deleted.returnedCents });
        }

        if (toolName === "pagar_fatura") {
          const parsed = pagarFaturaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const cycle = parsed.data.cycle ?? new Date().toISOString().slice(0, 7);
          const paid = await ledger.payInvoice(
            userId,
            book.id,
            {
              cardName: parsed.data.cardName,
              cycleKey: cycle,
              sourceAccountName: parsed.data.sourceAccountName,
              amountCents: parsed.data.amountBRL !== undefined ? Math.round(parsed.data.amountBRL * 100) : undefined,
              date: parsed.data.date,
            },
            { kind: "ai", toolName: "pagar_fatura" }
          );
          return ok({
            ok: true,
            paymentId: paid.paymentId,
            summary: paid.summary,
            invoiceStatus: paid.invoice.status,
            remainingCents: paid.invoice.remainingCents,
            availableLimitCents: paid.invoice.availableLimitCents,
          });
        }

        if (toolName === "estornar_lancamento") {
          const parsed = estornarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const ref = await ledger.refundTransaction(
            userId,
            book.id,
            parsed.data.transactionId,
            {
              amountCents: parsed.data.amountBRL !== undefined ? Math.round(parsed.data.amountBRL * 100) : undefined,
              date: parsed.data.date,
            },
            { kind: "ai", confirmedInChat: Boolean(parsed.data.confirmedInChat), toolName: "estornar_lancamento" }
          );
          return ok({
            ok: true,
            refundTransactionId: ref.refundTransaction?.id,
            originalRefunded: ref.original.refunded,
            summary: ref.summary,
          });
        }

        if (toolName === "efetivar_lancamento") {
          const parsed = efetivarLancamentoSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const res = await ledger.setTransactionStatus(
            userId,
            book.id,
            parsed.data.transactionId,
            parsed.data.realized ? "realized" : "pending",
            { kind: "ai", toolName: "efetivar_lancamento" }
          );
          return ok({
            ok: true,
            transactionId: res.transaction.id,
            status: res.transaction.status,
            summary: res.summary,
          });
        }

        if (toolName === "resumo_patrimonio") {
          const res = await ledger.getPatrimonySummary(userId, book.id);
          return ok({
            book: { id: res.book.id, name: res.book.name },
            patrimony: compactPatrimony(res.patrimony),
            cards: res.accounts
              .filter((a) => a.type === "card")
              .map((c) => ({
                id: c.id,
                name: c.name,
                limitBRL: centsToBRL(c.limitCents ?? 0),
                totalDebtBRL: centsToBRL(c.totalDebtCents ?? 0),
                availableLimitBRL: centsToBRL(c.availableLimitCents ?? 0),
              })),
          });
        }

        if (toolName === "projecao_fluxo_caixa") {
          const parsed = projecaoFluxoCaixaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const proj = await ledger.getCashFlowProjection(userId, book.id, {
            startMonth: parsed.data.startMonth,
            months: parsed.data.months,
          });
          return ok({
            book: proj.book,
            mode: "cash_flow",
            startMonth: proj.startMonth,
            months: proj.months.map((m) => ({
              month: m.month,
              startingBalanceBRL: centsToBRL(m.startingBalanceCents),
              incomeBRL: centsToBRL(m.incomeCents),
              invoicesOfficialBRL: centsToBRL(m.invoicesOfficialCents),
              invoicesManualForecastBRL: centsToBRL(m.invoicesManualForecastCents),
              invoicesProjectedBRL: centsToBRL(m.invoicesProjectedCents),
              checkingExpensesBRL: centsToBRL(m.checkingExpensesCents),
              totalExpensesBRL: centsToBRL(m.totalExpensesCents),
              netBRL: centsToBRL(m.netCents),
              endingBalanceBRL: centsToBRL(m.endingBalanceCents),
              invoices: m.invoices.map((inv) => {
                const row: Record<string, unknown> = {
                  cardName: inv.cardName,
                  paymentMonth: inv.paymentMonth,
                  competenceMonth: inv.competenceMonth,
                  closingDate: inv.closingDate,
                  dueDate: inv.dueDate,
                  status: inv.status,
                  officialTotalBRL: centsToBRL(inv.officialTotalCents),
                  manualForecastBRL: centsToBRL(inv.manualForecastCents),
                  projectedTotalBRL: centsToBRL(inv.projectedTotalCents),
                };
                if (inv.unlistedOpenFinanceCents > 0) {
                  row.unlistedOpenFinanceBRL = centsToBRL(inv.unlistedOpenFinanceCents);
                }
                return row;
              }),
            })),
            lowestMonth: proj.lowestMonth
              ? { month: proj.lowestMonth.month, endingBalanceBRL: centsToBRL(proj.lowestMonth.endingBalanceCents) }
              : null,
            highestMonth: proj.highestMonth
              ? { month: proj.highestMonth.month, endingBalanceBRL: centsToBRL(proj.highestMonth.endingBalanceCents) }
              : null,
            finalEndingBalanceBRL: centsToBRL(proj.finalEndingBalanceCents),
          });
        }

        if (toolName === "listar_recorrencias") {
          const [rules, pat] = await Promise.all([
            ledger.listRecurringRules(userId, book.id),
            ledger.getPatrimonySummary(userId, book.id),
          ]);
          const accNameById = new Map(pat.accounts.map((a) => [a.id, a.name]));
          return ok({
            book: { id: book.id, name: book.name },
            rules: rules.map((r) => {
              const row: Record<string, unknown> = {
                id: r.id,
                accountName: accNameById.get(r.accountId) ?? r.accountId,
                kind: r.kind,
                description: r.description,
                amountBRL: centsToBRL(r.amountCents),
                dayOfMonth: r.dayOfMonth,
                startDate: r.startDate,
              };
              if (r.endDate) row.endDate = r.endDate;
              if (r.competenceOffsetMonths) row.competenceOffsetMonths = r.competenceOffsetMonths;
              return row;
            }),
          });
        }

        if (toolName === "criar_recorrencia") {
          const parsed = criarRecorrenciaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const created = await ledger.createRecurringRule(
            userId,
            book.id,
            {
              accountName: parsed.data.accountName,
              kind: parsed.data.kind,
              description: parsed.data.description,
              amountCents: Math.round(parsed.data.amountBRL * 100),
              dayOfMonth: parsed.data.dayOfMonth,
              startDate: parsed.data.startDate ?? new Date().toISOString().slice(0, 10),
              endDate: parsed.data.endDate ?? null,
              categoryName: parsed.data.categoryName ?? null,
              isPix: parsed.data.isPix,
              competenceOffsetMonths: parsed.data.competenceOffsetMonths,
            },
            { kind: "ai", toolName: "criar_recorrencia" }
          );
          return ok({
            ok: true,
            ruleId: created.rule.id,
            summary: created.summary,
          });
        }

        if (toolName === "apagar_recorrencia") {
          const parsed = apagarRecorrenciaSchema.safeParse(args);
          if (!parsed.success) return fail(parsed.error.issues[0]?.message || "Parâmetros inválidos.");
          const res = await ledger.deleteRecurringRule(userId, book.id, parsed.data.ruleId, {
            kind: "ai",
            toolName: "apagar_recorrencia",
          });
          return ok({ ok: true, summary: res.summary });
        }

        return fail(`Tool MCP desconhecida: ${toolName}`);
      } catch (err) {
        if (err instanceof LedgerError) {
          return fail(err.message, err.extra);
        }
        return fail((err as Error).message || "Erro interno na chamada MCP.");
      }
    }

    return reply.code(400).send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Método MCP não suportado: ${method}` },
    });
  });
}

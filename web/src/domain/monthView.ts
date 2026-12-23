import {
  isTransactionNeutralizedInView,
  type Account,
  type Bank,
  type BankSlug,
  type Category,
  type InternalTransferOverride,
  type Investment,
  type InvestmentType,
  type Reserve,
  type Transaction,
  type TransactionViewScope,
} from "@folio/shared";

export const INVESTMENT_TYPE_LABELS: Record<InvestmentType, string> = {
  cdb: "CDB / RDB",
  tesouro: "Tesouro Direto",
  lci_lca: "LCI / LCA",
  acoes: "Ações",
  fiis: "FIIs",
  fundos: "Fundos",
  cripto: "Cripto",
  outros: "Outros",
};

export interface BankAllocationPalette {
  /** Tom principal do banco para a categoria Investimentos. */
  investment: string;
  /** Tom similar mais suave para diferenciar Reservas de Investimentos no mesmo banco. */
  reserve: string;
}

export const BANK_ALLOCATION_PALETTES: Record<BankSlug, BankAllocationPalette> = {
  nubank: {
    investment: "#8B2CE2",
    reserve: "#C084FC",
  },
  itau: {
    investment: "#EA580C",
    reserve: "#FDBA74",
  },
  picpay: {
    investment: "#11A85E",
    reserve: "#6EE7B7",
  },
  mp: {
    investment: "#0089CC",
    reserve: "#7DD3FC",
  },
  custom: {
    investment: "#0D6E6B",
    reserve: "#5EEAD4",
  },
};

export type AllocationSliceKind = "investment" | "reserve";

export interface AllocationDonutSlice {
  categoryId: string;
  bankId: string;
  bankName: string;
  kind: AllocationSliceKind;
  name: string;
  subtitle: string;
  color: string;
  totalCents: number;
  pct: number;
}

export interface AllocationDonutInput {
  banks: readonly Bank[];
  accounts: readonly Account[];
  investments: readonly Investment[];
  reserves: readonly Reserve[];
  activeBankFilter: string;
}

export interface AllocationDonutResult {
  slices: AllocationDonutSlice[];
  totalCents: number;
}

export type SortCol = "date" | "description" | "bank" | "mode" | "amount";
export type SortDir = "asc" | "desc";

export interface SortLevel {
  col: SortCol;
  dir: SortDir;
}

export type FilterGroup = "origem" | "modalidade" | "banco" | "categoria";

export interface FilterOption {
  id: string;
  label: string;
  group: FilterGroup;
  groupLabel: string;
}

export interface MonthSubGroup {
  key: string;
  label: string;
  items: Transaction[];
}

export interface MonthRowGroup {
  key: string;
  label: string;
  subGroups: MonthSubGroup[];
}

export interface MonthTableViewInput {
  banks: readonly Bank[];
  accounts: readonly Account[];
  categories: readonly Category[];
  transactions: readonly Transaction[];
  activeBankFilter: string;
  includePending: boolean;
  selectedFilters: readonly string[];
  query: string;
  section: "income" | "expense" | "transfer" | null;
  sortLevels: readonly SortLevel[];
  groupDepth: 0 | 1 | 2;
}

export interface MonthTableView {
  viewScope: TransactionViewScope;
  allFilterOptions: FilterOption[];
  negativeAccounts: Account[];
  bankScopedAllStatus: Transaction[];
  tableBaseTransactions: Transaction[];
  tableIncomeTxs: Transaction[];
  tableExpenseTxs: Transaction[];
  tableNeutralTxs: Transaction[];
  incomeCents: number;
  expenseCents: number;
  filtered: Transaction[];
  groupedRows: MonthRowGroup[];
}

export function isOpenFinanceTx(tx: Transaction): boolean {
  return (
    tx.source === "open_finance" ||
    tx.tags.some((t) => t.toLowerCase() === "open-finance" || t.toLowerCase() === "open_finance")
  );
}

export function formatShortDate(iso: string): string {
  const parts = iso.split("-");
  if (parts.length === 3) return `${parts[2]}/${parts[1]}`;
  return iso;
}

export function getBankFilterKey(bank: { id: string; slug: string }): string {
  return bank.slug === "custom" ? bank.id : bank.slug;
}

export function isInternalTransferTx(tx: Transaction): boolean {
  return Boolean(tx.internalTransferScope && tx.internalTransferScope !== "none");
}

export function getModeLabel(tx: Transaction): string {
  if (tx.internalTransferScope === "offset") return "Anulado / Estorno";
  if (tx.internalTransferScope === "cross_bank") return "Transf. entre contas";
  if (tx.internalTransferScope === "same_bank") return "Transf. interna";
  if (tx.refundOfTransactionId) return "Estorno";
  if (tx.isPix) return "Pix";
  if (tx.installmentNumber && tx.installmentTotal) return `Parcela ${tx.installmentNumber}/${tx.installmentTotal}`;
  if (tx.recurrenceGroupId) return "Recorrência";
  if (tx.kind === "income") return "Entrada";
  if (tx.kind === "transfer") return "Transferência";
  return "Lançamento";
}

export function getModeGroupKey(tx: Transaction): string {
  if (tx.internalTransferScope === "offset") return "Anulado / Estorno";
  if (isInternalTransferTx(tx)) return "Transferência interna";
  if (tx.refundOfTransactionId) return "Estorno";
  if (tx.isPix) return "Pix";
  if (tx.installmentNumber && tx.installmentTotal) return "Parcelamento";
  if (tx.recurrenceGroupId) return "Recorrência";
  if (tx.kind === "income") return "Entrada";
  if (tx.kind === "transfer") return "Transferência";
  return "Avulso";
}

/**
 * Calcula o próximo override de Lançamento neutro ao clicar no botão de neutralizar/restaurar.
 * Transferências internas e neutros valem tanto em Minhas Finanças quanto no Banco individual.
 */
export function computeNextInternalTransferOverride(
  tx: Pick<Transaction, "kind" | "internalTransferScope" | "internalTransferOverride">,
  viewScope: TransactionViewScope
): InternalTransferOverride | null {
  const isNeutralizedHere = isTransactionNeutralizedInView(tx, viewScope);
  if (isNeutralizedHere) {
    return tx.internalTransferOverride === "internal" || tx.internalTransferOverride === "same_bank"
      ? null
      : "normal";
  }
  return "same_bank";
}

/**
 * Atualiza a pilha de ordenação (até 2 níveis) ao clicar no cabeçalho de uma coluna.
 */
export function nextSortLevels(prev: readonly SortLevel[], col: SortCol, multi: boolean): SortLevel[] {
  const idx = prev.findIndex((s) => s.col === col);
  if (multi) {
    if (idx >= 0) {
      const next = [...prev];
      next[idx] = { col, dir: next[idx].dir === "asc" ? "desc" : "asc" };
      return next;
    }
    if (prev.length < 2) return [...prev, { col, dir: "asc" }];
    return [prev[0], { col, dir: "asc" }];
  }
  if (idx === 0 && prev.length === 1) {
    return [{ col, dir: prev[0].dir === "asc" ? "desc" : "asc" }];
  }
  return [{ col, dir: col === "date" || col === "amount" ? "desc" : "asc" }];
}

/**
 * Module puro in-process que calcula toda a visão da tabela do Mês (Minhas Finanças ou Banco individual):
 * escopo de neutralização, filtros combinados, ordenação multi-nível e agrupamento em 0/1/2 níveis.
 */
export function buildMonthTableView(input: MonthTableViewInput): MonthTableView {
  const {
    banks,
    accounts,
    categories,
    transactions,
    activeBankFilter,
    includePending,
    selectedFilters,
    query,
    section,
    sortLevels,
    groupDepth,
  } = input;

  const bankById = new Map(banks.map((b) => [b.id, b]));
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const walletAcc = accounts.find((a) => a.type === "wallet");

  const allFilterOptions: FilterOption[] = [
    { id: "orig:planejamento", label: "Previstos & Planejamento", group: "origem", groupLabel: "Origem" },
    { id: "orig:open_finance", label: "Open Finance · Imutáveis", group: "origem", groupLabel: "Origem" },
    { id: "orig:ia", label: "Lançados pela IA", group: "origem", groupLabel: "Origem" },
    { id: "mod:pix", label: "Pix", group: "modalidade", groupLabel: "Modalidade" },
    { id: "mod:parcelamento", label: "Parcelamento", group: "modalidade", groupLabel: "Modalidade" },
    { id: "mod:recorrencia", label: "Recorrência", group: "modalidade", groupLabel: "Modalidade" },
    { id: "mod:transferencia", label: "Transferências", group: "modalidade", groupLabel: "Modalidade" },
    { id: "mod:estornado", label: "Estornados", group: "modalidade", groupLabel: "Modalidade" },
  ];
  for (const b of banks) {
    allFilterOptions.push({ id: `bank:${b.slug}`, label: b.name, group: "banco", groupLabel: "Banco" });
  }
  if (walletAcc) {
    allFilterOptions.push({ id: "bank:carteira", label: "Carteira", group: "banco", groupLabel: "Conta" });
  }
  for (const c of categories) {
    allFilterOptions.push({ id: `cat:${c.id}`, label: c.name, group: "categoria", groupLabel: "Categoria" });
  }

  const negativeAccounts = accounts.filter((a) => a.type === "checking" && a.balanceCents < 0);

  const getBankName = (tx: Transaction): string => {
    const acc = accById.get(tx.accountId);
    const bank = acc?.bankId ? bankById.get(acc.bankId) : null;
    return bank ? bank.name : acc?.name || "Carteira";
  };

  const getGroupValue = (tx: Transaction, col: SortCol): string => {
    switch (col) {
      case "date":
        return formatShortDate(tx.date);
      case "bank":
        return getBankName(tx);
      case "mode":
        return getModeGroupKey(tx);
      case "description":
        return (tx.description[0] || "#").toUpperCase();
      case "amount":
        return tx.amountCents >= 100000
          ? "Acima de R$ 1.000"
          : tx.amountCents >= 20000
            ? "R$ 200 a R$ 1.000"
            : "Até R$ 200";
    }
  };

  const compareByCol = (a: Transaction, b: Transaction, col: SortCol, dir: SortDir): number => {
    let cmp = 0;
    switch (col) {
      case "date":
        cmp = a.date.localeCompare(b.date);
        break;
      case "description":
        cmp = a.description.localeCompare(b.description, "pt-BR");
        break;
      case "bank":
        cmp = getBankName(a).localeCompare(getBankName(b), "pt-BR");
        break;
      case "mode":
        cmp = getModeLabel(a).localeCompare(getModeLabel(b), "pt-BR");
        break;
      case "amount":
        cmp = a.amountCents - b.amountCents;
        break;
    }
    return dir === "asc" ? cmp : -cmp;
  };

  const bankScopedAllStatus =
    activeBankFilter === "todos"
      ? [...transactions]
      : transactions.filter((t) => {
          const acc = accById.get(t.accountId);
          const bank = acc?.bankId ? bankById.get(acc.bankId) : null;
          if (activeBankFilter === "carteira") return acc?.type === "wallet";
          return Boolean(bank && (getBankFilterKey(bank) === activeBankFilter || bank.id === activeBankFilter));
        });

  const q = query.trim().toLowerCase();
  const origFilters = selectedFilters.filter((id) => id.startsWith("orig:"));
  const modFilters = selectedFilters.filter((id) => id.startsWith("mod:"));
  const bankFilters = selectedFilters.filter((id) => id.startsWith("bank:")).map((id) => id.slice(5));
  const catFilters = selectedFilters.filter((id) => id.startsWith("cat:")).map((id) => id.slice(4));

  const tableBaseTransactions = bankScopedAllStatus.filter((t) => {
    if (!includePending && t.status !== "realized") return false;

    if (origFilters.length > 0) {
      const okOrig = origFilters.some((f) => {
        if (f === "orig:planejamento") return !isOpenFinanceTx(t);
        if (f === "orig:open_finance") return isOpenFinanceTx(t);
        if (f === "orig:ia") return t.aiCreated;
        return false;
      });
      if (!okOrig) return false;
    }

    const nonTransferMods = modFilters.filter((f) => f !== "mod:transferencia");
    if (nonTransferMods.length > 0) {
      const okMod = nonTransferMods.some((f) => {
        if (f === "mod:pix") return t.isPix;
        if (f === "mod:parcelamento") return Boolean(t.installmentNumber && t.installmentTotal);
        if (f === "mod:recorrencia") return Boolean(t.recurrenceGroupId);
        if (f === "mod:estornado") return t.refunded;
        return false;
      });
      if (!okMod) return false;
    }

    const acc = accById.get(t.accountId);
    const bank = acc?.bankId ? bankById.get(acc.bankId) : null;

    if (bankFilters.length > 0) {
      const okBank = bankFilters.some((slug) =>
        slug === "carteira" ? acc?.type === "wallet" : bank?.slug === slug
      );
      if (!okBank) return false;
    }

    if (catFilters.length > 0) {
      if (!t.categoryId || !catFilters.includes(t.categoryId)) return false;
    }

    if (q) {
      const catName = t.categoryId ? catById.get(t.categoryId)?.name.toLowerCase() || "" : "";
      const bankName = getBankName(t).toLowerCase();
      const origDesc = (t.bankDescription || "").toLowerCase();
      const match =
        t.description.toLowerCase().includes(q) ||
        origDesc.includes(q) ||
        catName.includes(q) ||
        bankName.includes(q) ||
        t.tags.some((tg) => tg.toLowerCase().includes(q));
      if (!match) return false;
    }
    return true;
  });

  const viewScope: TransactionViewScope =
    activeBankFilter !== "todos" || bankFilters.length === 1 ? "bank" : "all";

  const hasLinkedRefund = new Set<string>();
  for (const t of transactions) {
    if (t.refundOfTransactionId) hasLinkedRefund.add(t.refundOfTransactionId);
  }

  const tableIncomeTxs = tableBaseTransactions.filter(
    (t) => t.kind === "income" && !t.refundOfTransactionId && !isTransactionNeutralizedInView(t, viewScope)
  );
  const tableExpenseTxs = tableBaseTransactions.filter(
    (t) =>
      !isTransactionNeutralizedInView(t, viewScope) &&
      (t.kind === "expense" || (t.kind === "income" && Boolean(t.refundOfTransactionId)))
  );
  const tableNeutralTxs = tableBaseTransactions.filter((t) => isTransactionNeutralizedInView(t, viewScope));

  const incomeCents = tableIncomeTxs.reduce((s, t) => s + t.amountCents, 0);
  let grossExpenseCents = 0;
  let refundCreditsCents = 0;
  for (const t of tableBaseTransactions) {
    if (isTransactionNeutralizedInView(t, viewScope)) continue;
    if (t.kind === "expense") {
      if (t.refunded && !hasLinkedRefund.has(t.id)) continue;
      grossExpenseCents += t.amountCents;
    } else if (t.kind === "income" && t.refundOfTransactionId) {
      refundCreditsCents += t.amountCents;
    }
  }
  const expenseCents = Math.max(0, grossExpenseCents - refundCreditsCents);

  const wantsTransfers = selectedFilters.includes("mod:transferencia");
  const filtered = tableBaseTransactions
    .filter((t) => {
      const isNeutralized = isTransactionNeutralizedInView(t, viewScope);
      if (wantsTransfers || section === "transfer") {
        return isNeutralized;
      }
      if (section === "income") {
        return t.kind === "income" && !t.refundOfTransactionId && !isNeutralized;
      }
      if (section === "expense") {
        return !isNeutralized && (t.kind === "expense" || (t.kind === "income" && Boolean(t.refundOfTransactionId)));
      }
      return true;
    })
    .sort((a, b) => {
      for (const lvl of sortLevels) {
        const c = compareByCol(a, b, lvl.col, lvl.dir);
        if (c !== 0) return c;
      }
      return b.date.localeCompare(a.date);
    });

  const effectiveDepth = Math.min(groupDepth, sortLevels.length) as 0 | 1 | 2;
  let groupedRows: MonthRowGroup[];
  if (effectiveDepth === 0) {
    groupedRows = [{ key: "__flat__", label: "", subGroups: [{ key: "__flat__", label: "", items: filtered }] }];
  } else {
    const lvl1 = sortLevels[0];
    const lvl2 = effectiveDepth === 2 ? sortLevels[1] : null;
    const map1 = new Map<string, Transaction[]>();
    for (const tx of filtered) {
      const k1 = getGroupValue(tx, lvl1.col);
      const arr = map1.get(k1) || [];
      arr.push(tx);
      map1.set(k1, arr);
    }
    groupedRows = Array.from(map1.entries()).map(([k1, items1]) => {
      if (!lvl2) {
        return { key: k1, label: k1, subGroups: [{ key: "__flat__", label: "", items: items1 }] };
      }
      const map2 = new Map<string, Transaction[]>();
      for (const tx of items1) {
        const k2 = getGroupValue(tx, lvl2.col);
        const arr = map2.get(k2) || [];
        arr.push(tx);
        map2.set(k2, arr);
      }
      return {
        key: k1,
        label: k1,
        subGroups: Array.from(map2.entries()).map(([k2, items2]) => ({
          key: `${k1}::${k2}`,
          label: k2,
          items: items2,
        })),
      };
    });
  }

  return {
    viewScope,
    allFilterOptions,
    negativeAccounts,
    bankScopedAllStatus,
    tableBaseTransactions,
    tableIncomeTxs,
    tableExpenseTxs,
    tableNeutralTxs,
    incomeCents,
    expenseCents,
    filtered,
    groupedRows,
  };
}

function parseHexColor(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  return null;
}

function mixHex(baseHex: string, targetHex: string, weight: number, fallback: string): string {
  const a = parseHexColor(baseHex);
  const b = parseHexColor(targetHex);
  if (!a || !b) return fallback;
  const w = Math.max(0, Math.min(1, weight));
  const toHex = (n: number) => Math.round(n).toString(16).padStart(2, "0").toUpperCase();
  const r = a[0] + (b[0] - a[0]) * w;
  const g = a[1] + (b[1] - a[1]) * w;
  const bl = a[2] + (b[2] - a[2]) * w;
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

export function resolveBankAllocationPalette(bank?: Pick<Bank, "slug" | "color"> | null): BankAllocationPalette {
  if (bank && bank.slug !== "custom" && BANK_ALLOCATION_PALETTES[bank.slug]) {
    return BANK_ALLOCATION_PALETTES[bank.slug];
  }
  if (bank?.color && parseHexColor(bank.color)) {
    const base = bank.color.trim();
    return {
      investment: base,
      reserve: mixHex(base, "#FFFFFF", 0.46, "#5EEAD4"),
    };
  }
  return BANK_ALLOCATION_PALETTES.custom;
}

/**
 * Monta as fatias do gráfico de alocação (categorias "Investimentos" e "Reservas" por Banco),
 * usando uma paleta harmônica por Banco que distingue Reservas de Investimentos.
 */
export function buildAllocationDonut(input: AllocationDonutInput): AllocationDonutResult {
  const { banks, accounts, investments, reserves, activeBankFilter } = input;
  if (activeBankFilter === "carteira") {
    return { slices: [], totalCents: 0 };
  }

  const bankById = new Map(banks.map((b) => [b.id, b]));
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const selectedBank =
    activeBankFilter !== "todos"
      ? banks.find((b) => getBankFilterKey(b) === activeBankFilter || b.id === activeBankFilter) ?? null
      : null;

  if (activeBankFilter !== "todos" && !selectedBank) {
    return { slices: [], totalCents: 0 };
  }

  const buckets = new Map<string, { bankId: string; kind: AllocationSliceKind; totalCents: number }>();
  const addToBucket = (bankId: string, kind: AllocationSliceKind, cents: number) => {
    if (cents <= 0) return;
    if (selectedBank && bankId !== selectedBank.id) return;
    const key = `${bankId}::${kind}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.totalCents += cents;
    } else {
      buckets.set(key, { bankId, kind, totalCents: cents });
    }
  };

  for (const inv of investments) {
    addToBucket(inv.bankId, "investment", inv.currentCents);
  }

  for (const res of reserves) {
    const acc = accById.get(res.checkingAccountId);
    if (!acc?.bankId) continue;
    addToBucket(acc.bankId, "reserve", res.balanceCents);
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => {
    if (b.totalCents !== a.totalCents) return b.totalCents - a.totalCents;
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return a.bankId.localeCompare(b.bankId);
  });

  const totalCents = sorted.reduce((sum, item) => sum + item.totalCents, 0);
  if (totalCents <= 0) {
    return { slices: [], totalCents: 0 };
  }

  const kindCount = new Map<AllocationSliceKind, number>();
  for (const item of sorted) {
    kindCount.set(item.kind, (kindCount.get(item.kind) ?? 0) + 1);
  }

  const slices: AllocationDonutSlice[] = sorted.map((item) => {
    const bank = bankById.get(item.bankId) ?? null;
    const palette = resolveBankAllocationPalette(bank);
    const color = item.kind === "reserve" ? palette.reserve : palette.investment;

    const baseLabel = item.kind === "reserve" ? "Reservas" : "Investimentos";
    const bankName = bank?.name ?? "Outros";
    const hasKindCollision = (kindCount.get(item.kind) ?? 0) > 1;
    const shortBankTag = bank?.monogram || bankName;
    const name = hasKindCollision ? `${baseLabel} · ${shortBankTag}` : baseLabel;

    return {
      categoryId: `${item.bankId}:${item.kind}`,
      bankId: item.bankId,
      bankName,
      kind: item.kind,
      name,
      subtitle: bankName,
      color,
      totalCents: item.totalCents,
      pct: Math.round((item.totalCents / totalCents) * 100),
    };
  });

  return { slices, totalCents };
}

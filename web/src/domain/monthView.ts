import {
  isTransactionNeutralizedInView,
  type Account,
  type Bank,
  type Category,
  type InternalTransferOverride,
  type Transaction,
  type TransactionViewScope,
} from "@folio/shared";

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
  if (tx.isPix) return "Pix";
  if (tx.installmentNumber && tx.installmentTotal) return "Parcelamento";
  if (tx.recurrenceGroupId) return "Recorrência";
  if (tx.kind === "income") return "Entrada";
  if (tx.kind === "transfer") return "Transferência";
  return "Avulso";
}

/**
 * Calcula o próximo override de Lançamento neutro ao clicar no botão de neutralizar/restaurar
 * na visão atual ("all" = Minhas Finanças, "bank" = Banco individual).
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
  return viewScope === "bank" ? "same_bank" : "internal";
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
      const match =
        t.description.toLowerCase().includes(q) ||
        catName.includes(q) ||
        bankName.includes(q) ||
        t.tags.some((tg) => tg.toLowerCase().includes(q));
      if (!match) return false;
    }
    return true;
  });

  const viewScope: TransactionViewScope =
    activeBankFilter !== "todos" || bankFilters.length === 1 ? "bank" : "all";

  const wantsTransfers = selectedFilters.includes("mod:transferencia");
  const filtered = tableBaseTransactions
    .filter((t) => {
      const isNeutralized = isTransactionNeutralizedInView(t, viewScope);
      if (wantsTransfers || section === "transfer") {
        return isNeutralized;
      }
      if (section === "income") {
        return t.kind === "income" && !isNeutralized;
      }
      if (section === "expense") {
        return t.kind === "expense" && !isNeutralized;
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
    filtered,
    groupedRows,
  };
}

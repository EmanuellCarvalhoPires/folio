import type { BankSlug } from "@folio/shared";
import { BANK_STYLES } from "./BankCard";

interface BankChipProps {
  slug: BankSlug | "todos" | "carteira";
  label: string;
  monogram?: string;
  selected?: boolean;
  onClick?: () => void;
  compact?: boolean;
}

export function BankChip({ slug, label, monogram, selected = false, onClick, compact = false }: BankChipProps) {
  const isTodos = slug === "todos";
  const st = isTodos
    ? { mono: "ALL", badgeBg: "#0D6E6B", textVar: "var(--folio-accent-text)", softVar: "var(--folio-accent-soft)", ring: "var(--folio-accent)" }
    : BANK_STYLES[slug] || BANK_STYLES.custom;

  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-2 rounded-full border cursor-pointer transition-all duration-150 focus-visible:outline-2 focus-visible:outline-folio-accent shrink-0 ${
        compact ? "min-h-[44px] px-3 py-1.5" : "px-3 py-1.5"
      }`}
      style={{
        backgroundColor: selected ? st.softVar : "var(--folio-surface)",
        borderColor: selected ? st.ring : "var(--folio-line)",
        borderWidth: selected ? 1.5 : 1,
        color: selected ? st.textVar : "var(--folio-text-sec)",
      }}
    >
      <span
        className="w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold text-white shrink-0"
        style={{ backgroundColor: st.badgeBg }}
      >
        {monogram || st.mono}
      </span>
      <span className={`text-[13px] ${selected ? "font-bold" : "font-medium"}`}>{label}</span>
    </button>
  );
}

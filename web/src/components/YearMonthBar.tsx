import { ChevronDown } from "lucide-react";

const YEARS = [2024, 2025, 2026, 2027];
const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

interface YearMonthBarProps {
  year: number;
  month: number;
  onYearChange: (y: number) => void;
  onMonthChange: (m: number) => void;
  compact?: boolean;
}

export function YearMonthBar({ year, month, onYearChange, onMonthChange, compact = false }: YearMonthBarProps) {
  return (
    <div className="flex items-center gap-3 w-full">
      {/* Seletor único de ano em dropdown */}
      <div className="relative shrink-0 pr-3 border-r border-folio-line">
        <select
          aria-label="Selecionar ano"
          value={year}
          onChange={(e) => onYearChange(Number(e.target.value))}
          className={`appearance-none rounded-xl bg-folio-accent text-folio-on-accent font-bold pr-8 pl-3.5 cursor-pointer tabular-nums transition hover:bg-folio-accent-hover ${
            compact ? "min-h-[44px] text-xs" : "h-8 text-xs"
          }`}
        >
          {YEARS.map((y) => (
            <option key={y} value={y} className="bg-folio-surface text-folio-text font-semibold">
              {y}
            </option>
          ))}
        </select>
        <ChevronDown className="w-3.5 h-3.5 text-folio-on-accent pointer-events-none absolute right-5 top-1/2 -translate-y-1/2" />
      </div>

      {/* 12 meses preenchendo toda a largura restante do header */}
      <div
        className={
          compact
            ? "flex items-center gap-1 overflow-x-auto scrollbar-none flex-1"
            : "grid grid-cols-12 gap-1 flex-1 min-w-0"
        }
      >
        {MONTHS.map((label, idx) => {
          const m = idx + 1;
          const active = m === month;
          return (
            <button
              key={label}
              type="button"
              onClick={() => onMonthChange(m)}
              className={`rounded-xl font-semibold transition-all duration-150 cursor-pointer text-center ${
                compact ? "min-h-[44px] px-3.5 text-xs shrink-0" : "h-8 w-full text-xs"
              } ${
                active
                  ? "bg-folio-accent-soft text-folio-accent-text border-[1.5px] border-folio-accent font-bold"
                  : "bg-transparent text-folio-muted border border-transparent hover:bg-folio-elevated hover:text-folio-text"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

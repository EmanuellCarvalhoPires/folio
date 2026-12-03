const YEARS = [2024, 2025, 2026];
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
    <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
      <div className="flex items-center gap-1 pr-2 border-r border-folio-line shrink-0">
        {YEARS.map((y) => {
          const active = y === year;
          return (
            <button
              key={y}
              type="button"
              onClick={() => onYearChange(y)}
              className={`rounded-full font-semibold transition-all duration-150 cursor-pointer ${
                compact ? "min-h-[44px] px-3.5 text-xs" : "px-3 py-1.5 text-xs"
              } ${
                active
                  ? "bg-folio-accent text-folio-on-accent"
                  : "bg-folio-surface text-folio-text-sec border border-folio-line hover:bg-folio-elevated"
              }`}
            >
              {y}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {MONTHS.map((label, idx) => {
          const m = idx + 1;
          const active = m === month;
          return (
            <button
              key={label}
              type="button"
              onClick={() => onMonthChange(m)}
              className={`rounded-full font-semibold transition-all duration-150 cursor-pointer ${
                compact ? "min-h-[44px] px-3.5 text-xs" : "px-3 py-1.5 text-xs"
              } ${
                active
                  ? "bg-folio-accent-soft text-folio-accent-text border-[1.5px] border-folio-accent"
                  : "bg-folio-surface text-folio-muted border border-transparent hover:border-folio-line hover:text-folio-text"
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

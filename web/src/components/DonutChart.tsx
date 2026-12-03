import { formatBRL } from "@folio/shared";

interface Slice {
  categoryId: string;
  name: string;
  color: string;
  totalCents: number;
  pct: number;
}

export function DonutChart({ slices, totalCents, compact = false }: { slices: Slice[]; totalCents: number; compact?: boolean }) {
  const size = compact ? 104 : 116;
  const strokeWidth = compact ? 14 : 16;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let accOffset = 0;

  return (
    <div className="flex items-center gap-5 w-full">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--folio-subtle)"
            strokeWidth={strokeWidth}
          />
          {totalCents > 0 &&
            slices.map((s) => {
              const frac = s.totalCents / totalCents;
              const dash = Math.max(0, frac * circumference - 2);
              const offset = -accOffset;
              accOffset += frac * circumference;
              return (
                <circle
                  key={s.categoryId}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={strokeWidth}
                  strokeDasharray={`${dash} ${circumference}`}
                  strokeDashoffset={offset}
                  strokeLinecap="butt"
                  className="transition-all duration-300 ease-out"
                />
              );
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2">
          <span className="text-[10px] font-semibold text-folio-muted uppercase tracking-wide">
            {totalCents > 0 ? `${slices.length} cat.` : "Sem gastos"}
          </span>
          {totalCents > 0 && (
            <span className="text-[11px] font-bold text-folio-text tabular-nums leading-tight mt-0.5">
              {formatBRL(totalCents)}
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="text-xs font-semibold text-folio-muted mb-1">Distribuição por categoria</div>
        {slices.length === 0 ? (
          <div className="text-xs text-folio-muted">Nenhuma despesa registrada neste mês.</div>
        ) : (
          slices.slice(0, compact ? 3 : 4).map((s) => (
            <div key={s.categoryId} className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                <span className="text-folio-text font-medium truncate">{s.name}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                <span className="font-semibold text-folio-text">{formatBRL(s.totalCents)}</span>
                <span className="text-folio-muted text-[11px]">{s.pct}%</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

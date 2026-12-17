import { formatBRL } from "@folio/shared";

export interface DonutSlice {
  categoryId: string;
  name: string;
  subtitle?: string;
  color: string;
  totalCents: number;
  pct: number;
}

export function DonutChart({
  slices,
  totalCents,
  compact = false,
  title,
  emptyLabel,
  centerEmptyLabel,
  centerEmptyValue,
  unitSingular = "cat.",
  unitPlural = "cat.",
  showValues = false,
  maxLegendItems,
}: {
  slices: DonutSlice[];
  totalCents: number;
  compact?: boolean;
  title?: string;
  emptyLabel?: string;
  centerEmptyLabel?: string;
  centerEmptyValue?: string;
  unitSingular?: string;
  unitPlural?: string;
  showValues?: boolean;
  maxLegendItems?: number;
}) {
  const size = compact ? 100 : 116;
  const strokeWidth = compact ? 9 : 16;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const heading = title ?? (compact ? "Por categoria" : "Distribuição por categoria");
  const emptyText = emptyLabel ?? "Nenhuma despesa registrada neste mês.";
  const unitLabel = slices.length === 1 ? unitSingular : unitPlural;
  const legendLimit = maxLegendItems ?? (compact ? 3 : 4);
  const visibleSlices = slices.slice(0, legendLimit);
  const hiddenSlices = slices.slice(legendLimit);
  const formatSliceTooltip = (s: DonutSlice) =>
    s.subtitle
      ? `${s.name} (${s.subtitle}): ${formatBRL(s.totalCents)} (${s.pct}%)`
      : `${s.name}: ${formatBRL(s.totalCents)} (${s.pct}%)`;

  let accOffset = 0;

  return (
    <div className={`flex items-center w-full min-w-0 ${compact ? "gap-2.5" : "gap-5"}`}>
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
              const gap = slices.length > 1 ? 2 : 0;
              const dash = Math.max(0, frac * circumference - gap);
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
                >
                  <title>{formatSliceTooltip(s)}</title>
                </circle>
              );
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2 pointer-events-none">
          <span className="text-[9px] font-semibold text-folio-muted uppercase tracking-wide">
            {totalCents > 0 ? `${slices.length} ${unitLabel}` : (centerEmptyLabel ?? "Sem gastos")}
          </span>
          {(totalCents > 0 || centerEmptyValue) && (
            <span className={`font-bold text-folio-text tabular-nums leading-tight mt-0.5 whitespace-nowrap ${compact ? "text-[10px]" : "text-[11px]"}`}>
              {totalCents > 0 ? formatBRL(totalCents) : centerEmptyValue}
            </span>
          )}
        </div>
      </div>

      <div className={`flex-1 min-w-0 ${compact && visibleSlices.length >= 4 ? "space-y-1" : "space-y-1.5"}`}>
        <div className="text-xs font-semibold text-folio-muted mb-1 truncate">{heading}</div>
        {slices.length === 0 ? (
          <div className="text-xs text-folio-muted">{emptyText}</div>
        ) : (
          <>
            {visibleSlices.map((s) => (
              <div key={s.categoryId} title={formatSliceTooltip(s)} className="flex items-center justify-between gap-2 text-xs min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                  <span className="text-folio-text font-medium truncate">{s.name}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                  {(!compact || showValues) && <span className="font-semibold text-folio-text text-[11px]">{formatBRL(s.totalCents)}</span>}
                  <span className="text-folio-muted text-[11px] font-semibold">{s.pct}%</span>
                </div>
              </div>
            ))}
            {hiddenSlices.length > 0 && (
              <div
                className="text-[10px] font-medium text-folio-muted truncate"
                title={hiddenSlices.map(formatSliceTooltip).join(" · ")}
              >
                +{hiddenSlices.length} {hiddenSlices.length === 1 ? "outro" : "outros"}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

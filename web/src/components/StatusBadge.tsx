import { CalendarClock, CircleAlert, CircleCheck, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";

export type BadgeKind = "paga" | "aberto" | "atrasada" | "estornado" | "negativo" | "ia";

const CONFIG: Record<BadgeKind, { label: string; bg: string; fg: string; Icon: typeof CircleCheck }> = {
  paga: { label: "Paga", bg: "var(--folio-receita-soft)", fg: "var(--folio-receita)", Icon: CircleCheck },
  aberto: { label: "Em aberto", bg: "var(--folio-aviso-soft)", fg: "var(--folio-aviso)", Icon: CalendarClock },
  atrasada: { label: "Atrasada", bg: "var(--folio-despesa-soft)", fg: "var(--folio-despesa)", Icon: TriangleAlert },
  estornado: { label: "Estornado", bg: "var(--folio-subtle)", fg: "var(--folio-text-sec)", Icon: RotateCcw },
  negativo: { label: "Saldo negativo", bg: "var(--folio-aviso-soft)", fg: "var(--folio-aviso)", Icon: CircleAlert },
  ia: { label: "Alterado pela IA", bg: "var(--folio-ia-soft)", fg: "var(--folio-ia)", Icon: Sparkles },
};

export function StatusBadge({ kind, label }: { kind: BadgeKind; label?: string }) {
  const cfg = CONFIG[kind];
  const Icon = cfg.Icon;
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap"
      style={{ backgroundColor: cfg.bg, color: cfg.fg }}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{label || cfg.label}</span>
    </span>
  );
}

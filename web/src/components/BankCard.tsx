import { ChevronRight, RotateCw, Wifi } from "lucide-react";
import { formatBRL, type BankSlug } from "@folio/shared";

export interface BankVisualStyle {
  mono: string;
  badgeBg: string;
  grad: string;
  glow: string;
  barFill: string;
  ring: string;
  textVar: string;
  softVar: string;
}

export const BANK_STYLES: Record<BankSlug | "carteira", BankVisualStyle> = {
  nubank: {
    mono: "Nu",
    badgeBg: "#8B2CE2",
    grad: "linear-gradient(135deg, #5B0F9E 0%, #3A086B 100%)",
    glow: "radial-gradient(circle at 88% 14%, rgba(192,132,252,0.28), transparent 62%)",
    barFill: "#E9D5FF",
    ring: "var(--bank-nubank)",
    textVar: "var(--bank-nubank)",
    softVar: "var(--bank-nubank-soft)",
  },
  itau: {
    mono: "It",
    badgeBg: "#D96000",
    grad: "linear-gradient(135deg, #0D274D 0%, #193C6E 100%)",
    glow: "radial-gradient(circle at 88% 14%, rgba(251,146,60,0.32), transparent 62%)",
    barFill: "#FDBA74",
    ring: "var(--bank-itau)",
    textVar: "var(--bank-itau)",
    softVar: "var(--bank-itau-soft)",
  },
  picpay: {
    mono: "PP",
    badgeBg: "#11A85E",
    grad: "linear-gradient(135deg, #0A6E3E 0%, #054225 100%)",
    glow: "radial-gradient(circle at 88% 14%, rgba(74,222,128,0.28), transparent 62%)",
    barFill: "#86EFAC",
    ring: "var(--bank-picpay)",
    textVar: "var(--bank-picpay)",
    softVar: "var(--bank-picpay-soft)",
  },
  mp: {
    mono: "MP",
    badgeBg: "#0089CC",
    grad: "linear-gradient(135deg, #005A99 0%, #003566 100%)",
    glow: "radial-gradient(circle at 88% 14%, rgba(56,189,248,0.28), transparent 62%)",
    barFill: "#7DD3FC",
    ring: "var(--bank-mp)",
    textVar: "var(--bank-mp)",
    softVar: "var(--bank-mp-soft)",
  },
  carteira: {
    mono: "R$",
    badgeBg: "#475569",
    grad: "linear-gradient(135deg, #283546 0%, #17202C 100%)",
    glow: "radial-gradient(circle at 88% 14%, rgba(242,196,100,0.22), transparent 62%)",
    barFill: "#CBD5E1",
    ring: "var(--bank-wallet)",
    textVar: "var(--bank-wallet)",
    softVar: "var(--bank-wallet-soft)",
  },
  custom: {
    mono: "BK",
    badgeBg: "#0D6E6B",
    grad: "linear-gradient(135deg, #0D5957 0%, #083433 100%)",
    glow: "radial-gradient(circle at 88% 14%, rgba(56,184,174,0.28), transparent 62%)",
    barFill: "#99F6E4",
    ring: "var(--folio-accent)",
    textVar: "var(--folio-accent-text)",
    softVar: "var(--folio-accent-soft)",
  },
};

export interface BankCardProps {
  bankSlug: BankSlug | "carteira";
  monogram?: string;
  title: string;
  last4: string;
  valueLabel: string;
  valueCents: number;
  usedLimitCents?: number;
  limitCents?: number;
  closingDay?: number | null;
  dueDay?: number | null;
  metaText: string;
  selected?: boolean;
  flipped?: boolean;
  onSelect?: () => void;
  onDoubleClick?: () => void;
  onOpenInvoice?: () => void;
}

export function BankCard({
  bankSlug,
  monogram,
  title,
  last4,
  valueLabel,
  valueCents,
  usedLimitCents,
  limitCents = 0,
  closingDay,
  dueDay,
  metaText,
  selected = false,
  flipped = false,
  onSelect,
  onDoubleClick,
  onOpenInvoice,
}: BankCardProps) {
  const st = BANK_STYLES[bankSlug] || BANK_STYLES.custom;
  const effectiveUsed = usedLimitCents !== undefined ? Math.max(0, usedLimitCents) : Math.max(0, valueCents);
  const pct = limitCents > 0 ? Math.min(100, Math.round((effectiveUsed / limitCents) * 100)) : 50;
  const available = Math.max(0, limitCents - effectiveUsed);
  const bestDay = closingDay ? (closingDay >= 28 ? 1 : closingDay + 1) : null;

  return (
    <div
      className="bank-card-scene select-none cursor-pointer"
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect?.();
        }
      }}
    >
      <div
        className={`bank-card-inner rounded-2xl ${selected ? "is-selected" : ""} ${flipped ? "is-flipped" : ""}`}
        style={{
          boxShadow: selected
            ? `0 0 0 2.5px ${st.ring}, var(--folio-shadow-card-hover)`
            : "var(--folio-shadow-card)",
        }}
      >
        {/* FRENTE DO CARTÃO */}
        <div
          className="bank-card-face p-5 flex flex-col justify-between text-white border border-white/15"
          style={{ backgroundImage: `${st.glow}, ${st.grad}` }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold text-white border border-white/25 shrink-0"
                style={{ backgroundColor: st.badgeBg }}
              >
                {monogram || st.mono}
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-bold leading-tight truncate">{title}</div>
                <div className="text-[11px] font-medium text-white/75">{last4}</div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-7 h-5 rounded bg-white/20 border border-white/35" aria-hidden="true" />
              <Wifi className="w-4 h-4 text-white/75 rotate-90" />
            </div>
          </div>

          <div>
            <div className="text-[11px] font-medium text-white/75">{valueLabel}</div>
            <div className="text-[22px] font-bold tracking-tight tabular-nums leading-tight mt-0.5">
              {formatBRL(valueCents)}
            </div>
          </div>

          <div className="space-y-2">
            <div className="w-full h-1.5 rounded-full bg-white/20 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${pct}%`, backgroundColor: st.barFill }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-white/80 font-medium">
              <span>{metaText}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>

        {/* VERSO DO CARTÃO (FLIP 3D) */}
        <div
          className="bank-card-face bank-card-back p-5 flex flex-col justify-between text-white border border-white/20"
          style={{ backgroundImage: `${st.glow}, ${st.grad}` }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-white/90">{title} · Detalhes</span>
            <RotateCw className="w-4 h-4 text-white/75" />
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div className="text-white/65 text-[11px]">Limite total</div>
              <div className="font-bold tabular-nums text-sm">{limitCents > 0 ? formatBRL(limitCents) : "—"}</div>
            </div>
            <div>
              <div className="text-white/65 text-[11px]">Disponível</div>
              <div className="font-bold tabular-nums text-sm">{limitCents > 0 ? formatBRL(available) : "—"}</div>
            </div>
            <div>
              <div className="text-white/65 text-[11px]">Melhor dia de compra</div>
              <div className="font-bold">{bestDay ? `Dia ${bestDay}` : "—"}</div>
            </div>
            <div>
              <div className="text-white/65 text-[11px]">Fechamento / Venc.</div>
              <div className="font-bold">{closingDay && dueDay ? `Dia ${closingDay} / Dia ${dueDay}` : "—"}</div>
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-white/70">Duplo clique para voltar</span>
            {onOpenInvoice && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenInvoice();
                }}
                className="px-3 py-1 rounded-md bg-white/20 hover:bg-white/30 text-xs font-semibold text-white transition"
              >
                Abrir fatura ›
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

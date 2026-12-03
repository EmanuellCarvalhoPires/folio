import {
  ChevronsUpDown,
  CreditCard,
  Download,
  Landmark,
  LayoutDashboard,
  Moon,
  PiggyBank,
  Settings,
  Sparkles,
  Sun,
  Tags,
  Wallet,
} from "lucide-react";
import { useApp, type RouteId } from "../context/AppContext";

const NAV_ITEMS: { id: RouteId; label: string; Icon: typeof LayoutDashboard }[] = [
  { id: "mes", label: "Mês", Icon: LayoutDashboard },
  { id: "faturas", label: "Faturas", Icon: CreditCard },
  { id: "contas", label: "Contas e Bancos", Icon: Landmark },
  { id: "reservas", label: "Reservas", Icon: PiggyBank },
  { id: "categorias", label: "Categorias", Icon: Tags },
  { id: "log-ia", label: "Log da IA", Icon: Sparkles },
];

export function Sidebar({ onOpenExport }: { onOpenExport: () => void }) {
  const { route, setRoute, books, activeBookId, theme, setTheme } = useApp();
  const activeBook = books.find((b) => b.id === activeBookId);

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  return (
    <aside className="w-[248px] shrink-0 bg-folio-surface border-r border-folio-line flex flex-col justify-between p-4 min-h-screen sticky top-0 h-screen">
      <div className="space-y-5">
        {/* Marca Folio */}
        <div className="flex items-center justify-between px-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[10px] bg-folio-accent flex items-center justify-center text-folio-on-accent">
              <Wallet className="w-[18px] h-[18px]" />
            </div>
            <div>
              <div className="text-[18px] font-bold tracking-tight text-folio-text leading-tight">Folio</div>
              <div className="text-[11px] font-medium text-folio-muted">Finanças pessoais</div>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            title="Alternar tema claro/escuro"
            aria-label="Alternar tema claro/escuro"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-folio-muted hover:bg-folio-subtle hover:text-folio-text transition cursor-pointer"
          >
            {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>

        {/* Seletor de Livro (estilo Simple Finances adaptado ao glossário Folio) */}
        <button
          type="button"
          onClick={() => setRoute("livros")}
          className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl bg-folio-elevated border border-folio-line hover:border-folio-line-strong transition cursor-pointer text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: activeBook?.color || "var(--folio-accent)" }}
            />
            <div className="min-w-0">
              <div className="text-[13px] font-bold text-folio-text truncate">{activeBook?.name || "Sem livro"}</div>
              <div className="text-[11px] font-medium text-folio-muted">
                {activeBook?.type === "comercial" ? "Livro comercial" : "Livro individual"}
              </div>
            </div>
          </div>
          <ChevronsUpDown className="w-4 h-4 text-folio-muted shrink-0" />
        </button>

        {/* Menu Principal */}
        <nav className="space-y-1" aria-label="Navegação principal">
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = route === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setRoute(id)}
                aria-current={active ? "page" : undefined}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-[14px] transition cursor-pointer ${
                  active
                    ? "bg-folio-accent-soft text-folio-accent-text font-bold"
                    : "text-folio-text-sec font-medium hover:bg-folio-subtle hover:text-folio-text"
                }`}
              >
                <Icon className="w-[17px] h-[17px] shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Rodapé */}
      <div className="pt-4 border-t border-folio-line space-y-1">
        <button
          type="button"
          onClick={onOpenExport}
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-[13px] font-medium text-folio-text-sec hover:bg-folio-subtle hover:text-folio-text transition cursor-pointer"
        >
          <Download className="w-4 h-4 text-folio-muted" />
          <span>Exportar PDF/CSV</span>
        </button>
        <button
          type="button"
          onClick={() => setRoute("configuracoes")}
          aria-current={route === "configuracoes" ? "page" : undefined}
          className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-[13px] transition cursor-pointer ${
            route === "configuracoes"
              ? "bg-folio-accent-soft text-folio-accent-text font-bold"
              : "font-medium text-folio-text-sec hover:bg-folio-subtle hover:text-folio-text"
          }`}
        >
          <Settings className="w-4 h-4" />
          <span>Configurações</span>
        </button>
      </div>
    </aside>
  );
}

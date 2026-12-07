import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { User } from "@folio/shared";
import { api, cloudTransport, getStoredToken, setStoredToken, type BookWithStats, type OverviewResponse } from "../api/client";

export type RouteId = "mes" | "contas" | "banco" | "reservas" | "categorias" | "log-ia" | "configuracoes" | "livros";

interface NavEntry {
  route: RouteId;
  bankId: string | null;
}

export interface ToastMessage {
  id: string;
  text: string;
  tone?: "success" | "info" | "error";
  undoLabel?: string;
  onUndo?: () => void;
}

interface AppContextValue {
  user: User | null;
  authLoading: boolean;
  offline: boolean;
  route: RouteId;
  setRoute: (r: RouteId) => void;
  activeBankId: string | null;
  openBankDetail: (bankId: string) => void;
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;
  books: BookWithStats[];
  activeBookId: string;
  setActiveBookId: (id: string) => void;
  year: number;
  setYear: (y: number) => void;
  month: number;
  setMonth: (m: number) => void;
  overview: OverviewResponse | null;
  loadingOverview: boolean;
  overviewError: string | null;
  refresh: () => Promise<void>;
  refreshBooks: () => Promise<void>;
  theme: "light" | "dark" | "system";
  setTheme: (t: "light" | "dark" | "system") => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  toast: ToastMessage | null;
  showToast: (t: Omit<ToastMessage, "id">) => void;
  dismissToast: () => void;
  highlightedAiTxId: string | null;
  activeBankFilter: string;
  setActiveBankFilter: (b: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function applyDomTheme(mode: "light" | "dark" | "system") {
  const effective = mode === "system"
    ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    : mode;
  document.documentElement.setAttribute("data-theme", effective);
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [navState, setNavState] = useState<{ stack: NavEntry[]; index: number }>({
    stack: [{ route: "mes", bankId: null }],
    index: 0,
  });
  const currentNav = navState.stack[navState.index] || { route: "mes" as RouteId, bankId: null };
  const route = currentNav.route;
  const activeBankId = currentNav.bankId;
  const canGoBack = navState.index > 0;
  const canGoForward = navState.index < navState.stack.length - 1;

  const pushNav = useCallback((entry: NavEntry) => {
    setNavState((prev) => {
      const curr = prev.stack[prev.index];
      if (curr && curr.route === entry.route && curr.bankId === entry.bankId) return prev;
      const nextStack = [...prev.stack.slice(0, prev.index + 1), entry];
      const nextIdx = nextStack.length - 1;
      try {
        window.history.pushState({ folioNavIdx: nextIdx }, "");
      } catch {
        /* ignore */
      }
      return { stack: nextStack, index: nextIdx };
    });
  }, []);

  const setRoute = useCallback((r: RouteId) => {
    pushNav({ route: r, bankId: r === "banco" ? activeBankId : null });
  }, [pushNav, activeBankId]);

  const openBankDetail = useCallback((bankId: string) => {
    pushNav({ route: "banco", bankId });
  }, [pushNav]);

  const goBack = useCallback(() => {
    setNavState((prev) => {
      if (prev.index <= 0) return prev;
      return { ...prev, index: prev.index - 1 };
    });
  }, []);

  const goForward = useCallback(() => {
    setNavState((prev) => {
      if (prev.index >= prev.stack.length - 1) return prev;
      return { ...prev, index: prev.index + 1 };
    });
  }, []);

  useEffect(() => {
    try {
      window.history.replaceState({ folioNavIdx: 0 }, "");
    } catch {
      /* ignore */
    }
    const onPopState = (e: PopStateEvent) => {
      const idx = typeof e.state?.folioNavIdx === "number" ? e.state.folioNavIdx : null;
      setNavState((prev) => {
        if (idx !== null && idx >= 0 && idx < prev.stack.length) {
          return { ...prev, index: idx };
        }
        if (prev.index > 0) return { ...prev, index: prev.index - 1 };
        return prev;
      });
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        goForward();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward();
      }
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [goBack, goForward]);
  const [books, setBooks] = useState<BookWithStats[]>([]);
  const [activeBookId, setActiveBookId] = useState<string>("");
  const [year, setYear] = useState<number>(2026);
  const [month, setMonth] = useState<number>(12);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [theme, setThemeState] = useState<"light" | "dark" | "system">("light");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [highlightedAiTxId, setHighlightedAiTxId] = useState<string | null>(null);
  const [activeBankFilter, setActiveBankFilter] = useState<string>("todos");

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const showToast = useCallback((t: Omit<ToastMessage, "id">) => {
    const id = String(Date.now());
    setToast({ id, ...t });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 5000);
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  const refreshBooks = useCallback(async () => {
    const res = await api.getBooks();
    setBooks(res.books);
    setActiveBookId((curr) => {
      if (curr && res.books.some((b) => b.id === curr)) return curr;
      return res.books[0]?.id || "";
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!activeBookId) return;
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const data = await api.getOverview(activeBookId, year, month);
      setOverview(data);
    } catch (err) {
      setOverviewError((err as Error).message || "Falha ao carregar dados da nuvem.");
    } finally {
      setLoadingOverview(false);
    }
  }, [activeBookId, year, month]);

  useEffect(() => {
    (async () => {
      const token = getStoredToken();
      if (!token) {
        setAuthLoading(false);
        return;
      }
      try {
        const { user: u } = await api.me();
        setUser(u);
        setThemeState(u.theme);
        applyDomTheme(u.theme);
        await refreshBooks();
      } catch {
        setStoredToken(null);
      } finally {
        setAuthLoading(false);
      }
    })();
  }, [refreshBooks]);

  useEffect(() => {
    if (user && activeBookId) {
      refresh();
    }
  }, [user, activeBookId, year, month, refresh]);

  // SSE para animação da IA no Windows (200ms ease-out na linha alterada) com reconexão automática
  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    cloudTransport.openEventStream({
      signal: controller.signal,
      onEvent: (data) => {
        if (data.bookId === activeBookId) {
          refresh();
          if (data.transactionId) {
            setHighlightedAiTxId(data.transactionId);
            setTimeout(() => setHighlightedAiTxId(null), 2600);
          }
        }
        if (data.type === "open_finance_synced") {
          refreshBooks();
          showToast({ text: data.summary, tone: "success" });
        } else {
          showToast({ text: `Grok Bot: ${data.summary}`, tone: "info" });
        }
      },
    });
    return () => controller.abort();
  }, [user, activeBookId, refresh, refreshBooks, showToast]);

  const setTheme = useCallback(async (t: "light" | "dark" | "system") => {
    setThemeState(t);
    applyDomTheme(t);
    if (user) {
      try {
        const { user: updated } = await api.updatePreferences({ theme: t });
        setUser(updated);
      } catch {
        /* mantém local */
      }
    }
  }, [user]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    setStoredToken(res.token);
    setUser(res.user);
    setThemeState(res.user.theme);
    applyDomTheme(res.user.theme);
    await refreshBooks();
  }, [refreshBooks]);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const res = await api.register(name, email, password);
    setStoredToken(res.token);
    setUser(res.user);
    setThemeState(res.user.theme);
    applyDomTheme(res.user.theme);
    await refreshBooks();
  }, [refreshBooks]);

  const logout = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setBooks([]);
    setOverview(null);
    setActiveBookId("");
    setNavState({ stack: [{ route: "mes", bankId: null }], index: 0 });
  }, []);

  return (
    <AppContext.Provider
      value={{
        user, authLoading, offline, route, setRoute, activeBankId, openBankDetail,
        canGoBack, canGoForward, goBack, goForward,
        books, activeBookId, setActiveBookId,
        year, setYear, month, setMonth, overview, loadingOverview, overviewError,
        refresh, refreshBooks, theme, setTheme, login, register, logout,
        toast, showToast, dismissToast, highlightedAiTxId, activeBankFilter, setActiveBankFilter,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}

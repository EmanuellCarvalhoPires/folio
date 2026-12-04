import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { User } from "@folio/shared";
import { api, getStoredToken, setStoredToken, type BookWithStats, type OverviewResponse } from "../api/client";

export type RouteId = "mes" | "faturas" | "contas" | "reservas" | "categorias" | "log-ia" | "configuracoes" | "livros";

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
  const [route, setRoute] = useState<RouteId>("mes");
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

  // SSE para animação da IA no Windows (200ms ease-out na linha alterada)
  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const token = getStoredToken();
    void (async () => {
      try {
        const res = await fetch(api.eventsUrl(), {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() || "";
          for (const chunk of chunks) {
            if (!chunk.includes("event: ai")) continue;
            const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
            if (!dataLine) continue;
            const data = JSON.parse(dataLine.slice(6));
            if (data.bookId === activeBookId) {
              refresh();
              if (data.transactionId) {
                setHighlightedAiTxId(data.transactionId);
                setTimeout(() => setHighlightedAiTxId(null), 2600);
              }
            }
            showToast({ text: `Grok Bot: ${data.summary}`, tone: "info" });
          }
        }
      } catch {
        /* SSE opcional */
      }
    })();
    return () => controller.abort();
  }, [user, activeBookId, refresh, showToast]);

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
    setRoute("mes");
  }, []);

  return (
    <AppContext.Provider
      value={{
        user, authLoading, offline, route, setRoute, books, activeBookId, setActiveBookId,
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

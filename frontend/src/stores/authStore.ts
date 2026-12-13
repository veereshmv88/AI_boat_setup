import { create } from "zustand";
import type { User } from "@/types";

export type ThemeMode = "light" | "dark";

interface AppState {
  token: string | null;
  user: User | null;
  activeProjectId: number | null;
  theme: ThemeMode;
  setAuth: (token: string, user: User) => void;
  clearAuth: () => void;
  setActiveProjectId: (id: number | null) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
}

const TOKEN_KEY = "hackathon_ai_token";
const USER_KEY = "hackathon_ai_user";
const PROJECT_KEY = "hackathon_ai_active_project";
const THEME_KEY = "tom_ai_theme";

function loadStoredUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

function loadStoredProjectId(): number | null {
  try {
    const raw = localStorage.getItem(PROJECT_KEY);
    return raw ? Number(raw) : null;
  } catch {
    return null;
  }
}

export function applyThemeClass(theme: ThemeMode): void {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }
}

function loadStoredTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === "dark" || raw === "light") return raw;
    const w = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;
    const cap = w?.Capacitor as { isNativePlatform?: () => boolean } | undefined;
    const isAppShell = Boolean(cap?.isNativePlatform?.() || (w && "pywebview" in w));
    const resolved: ThemeMode = isAppShell ? "dark" : "light";
    applyThemeClass(resolved);
    return resolved;
  } catch {
    return "light";
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  token: localStorage.getItem(TOKEN_KEY),
  user: loadStoredUser(),
  activeProjectId: loadStoredProjectId(),
  theme: loadStoredTheme(),
  setAuth: (token, user) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    set({ token, user });
  },
  clearAuth: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    set({ token: null, user: null });
  },
  setActiveProjectId: (id) => {
    if (id === null) {
      localStorage.removeItem(PROJECT_KEY);
    } else {
      localStorage.setItem(PROJECT_KEY, String(id));
    }
    set({ activeProjectId: id });
  },
  setTheme: (theme) => {
    localStorage.setItem(THEME_KEY, theme);
    applyThemeClass(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, next);
    applyThemeClass(next);
    set({ theme: next });
  },
}));

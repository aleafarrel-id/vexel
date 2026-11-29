import { flushSync } from "react-dom";
import { create } from "zustand";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedThemeMode = "light" | "dark";

export interface TransitionOrigin {
  readonly x: number;
  readonly y: number;
}

const STORAGE_KEY = "vexel:theme:v1";

function getSystemMode(): ResolvedThemeMode {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveMode(preference: ThemePreference): ResolvedThemeMode {
  return preference === "system" ? getSystemMode() : preference;
}

function readStoredPreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // Storage may be unavailable in restricted contexts
  }
  return "system";
}

function writeStoredPreference(preference: ThemePreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Ignore persistence failures
  }
}

export function syncDocumentTheme(mode: ResolvedThemeMode): void {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  html.setAttribute("data-theme", mode);
  html.style.colorScheme = mode;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = mode === "dark" ? "#111318" : "#F8FAFC";
  }
}

interface ThemeState {
  readonly preference: ThemePreference;
  readonly resolvedMode: ResolvedThemeMode;
  readonly setPreference: (next: ThemePreference, origin?: TransitionOrigin) => void;
  readonly syncSystemMode: () => void;
}

const initialPreference = readStoredPreference();
const initialResolved = resolveMode(initialPreference);
syncDocumentTheme(initialResolved);

export const useThemeStore = create<ThemeState>()((set, get) => ({
  preference: initialPreference,
  resolvedMode: initialResolved,

  setPreference: (next, origin) => {
    const prevResolved = get().resolvedMode;
    const nextResolved = resolveMode(next);
    writeStoredPreference(next);

    const applyState = () => {
      syncDocumentTheme(nextResolved);
      set({ preference: next, resolvedMode: nextResolved });
    };

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (
      prevResolved !== nextResolved &&
      typeof document.startViewTransition === "function" &&
      !prefersReducedMotion
    ) {
      const x = origin?.x ?? window.innerWidth - 48;
      const y = origin?.y ?? 28;
      const maxRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
      );

      const transition = document.startViewTransition(() => {
        flushSync(applyState);
      });

      transition.ready
        .then(() => {
          document.documentElement.animate(
            {
              clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${maxRadius}px at ${x}px ${y}px)`],
            },
            {
              duration: 420,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              pseudoElement: "::view-transition-new(root)",
            },
          );
        })
        .catch(() => {
          // Ignore aborted transitions when user switches rapidly
        });
      return;
    }

    applyState();
  },

  syncSystemMode: () => {
    const { preference, resolvedMode } = get();
    if (preference !== "system") return;
    const nextResolved = getSystemMode();
    if (nextResolved !== resolvedMode) {
      syncDocumentTheme(nextResolved);
      set({ resolvedMode: nextResolved });
    }
  },
}));

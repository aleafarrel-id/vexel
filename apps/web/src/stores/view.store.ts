import { create } from "zustand";

export type DriveViewMode = "list" | "tiles";

const VIEW_STORAGE_KEY = "vexel:view:v1";

function readStoredViewMode(): DriveViewMode {
  if (typeof window === "undefined") return "list";
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return "list";
    const parsed = JSON.parse(raw) as { viewMode?: unknown };
    return parsed.viewMode === "tiles" ? "tiles" : "list";
  } catch {
    return "list";
  }
}

function writeStoredViewMode(viewMode: DriveViewMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify({ viewMode }));
  } catch {
    // Keep view switching functional when browser storage is unavailable.
  }
}

interface ViewStoreState {
  readonly viewMode: DriveViewMode;
  readonly setViewMode: (viewMode: DriveViewMode) => void;
}

export const useViewStore = create<ViewStoreState>((set) => ({
  viewMode: readStoredViewMode(),
  setViewMode: (viewMode) => {
    writeStoredViewMode(viewMode);
    set({ viewMode });
  },
}));

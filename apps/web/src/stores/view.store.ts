import type { NodeSortField, SortDirection } from "@vexel/shared/core";
import { create } from "zustand";

export type DriveViewMode = "list" | "tiles";

const VIEW_STORAGE_KEY = "vexel:view:v1";
const VALID_SORT_FIELDS = new Set<NodeSortField>(["name", "size", "updatedAt"]);

interface StoredViewPreferences {
  readonly viewMode: DriveViewMode;
  readonly sortBy: NodeSortField;
  readonly sortDir: SortDirection;
  readonly columnWidths: Record<string, number>;
}

function sanitizeColumnWidths(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 40 && value <= 2400) {
      result[key] = value;
    }
  }
  return result;
}

function readStoredViewPreferences(): StoredViewPreferences {
  const defaults: StoredViewPreferences = {
    viewMode: "list",
    sortBy: "name",
    sortDir: "asc",
    columnWidths: {},
  };
  if (typeof window === "undefined") {
    return defaults;
  }
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as {
      viewMode?: unknown;
      sortBy?: unknown;
      sortDir?: unknown;
      columnWidths?: unknown;
    };
    return {
      viewMode: parsed.viewMode === "tiles" ? "tiles" : "list",
      sortBy:
        typeof parsed.sortBy === "string" && VALID_SORT_FIELDS.has(parsed.sortBy as NodeSortField)
          ? (parsed.sortBy as NodeSortField)
          : "name",
      sortDir: parsed.sortDir === "desc" ? "desc" : "asc",
      columnWidths: sanitizeColumnWidths(parsed.columnWidths),
    };
  } catch {
    return defaults;
  }
}

function writeStoredViewPreferences(prefs: StoredViewPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Keep view preferences functional when browser storage is unavailable.
  }
}

interface ViewStoreState {
  readonly viewMode: DriveViewMode;
  readonly sortBy: NodeSortField;
  readonly sortDir: SortDirection;
  readonly columnWidths: Record<string, number>;
  readonly setViewMode: (viewMode: DriveViewMode) => void;
  readonly setSort: (sortBy: NodeSortField, sortDir: SortDirection) => void;
  readonly setColumnWidths: (updates: Record<string, number>) => void;
}

const initialPrefs = readStoredViewPreferences();

export const useViewStore = create<ViewStoreState>((set, get) => ({
  viewMode: initialPrefs.viewMode,
  sortBy: initialPrefs.sortBy,
  sortDir: initialPrefs.sortDir,
  columnWidths: initialPrefs.columnWidths,
  setViewMode: (viewMode) => {
    const { sortBy, sortDir, columnWidths } = get();
    writeStoredViewPreferences({ viewMode, sortBy, sortDir, columnWidths });
    set({ viewMode });
  },
  setSort: (sortBy, sortDir) => {
    const { viewMode, columnWidths } = get();
    writeStoredViewPreferences({ viewMode, sortBy, sortDir, columnWidths });
    set({ sortBy, sortDir });
  },
  setColumnWidths: (updates) => {
    const { viewMode, sortBy, sortDir, columnWidths } = get();
    const merged = { ...columnWidths, ...sanitizeColumnWidths(updates) };
    writeStoredViewPreferences({ viewMode, sortBy, sortDir, columnWidths: merged });
    set({ columnWidths: merged });
  },
}));

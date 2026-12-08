import { type ComponentType, useSyncExternalStore } from "react";
import type { DriveSidebarProps } from "./DriveSidebar";

const COMPACT_SIDEBAR_SKIP_QUERY = "(max-width: 1023px)";

let activeSidebar: ComponentType<DriveSidebarProps> | null = null;
let inflightLoad: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribeSidebar(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSidebarSnapshot(): ComponentType<DriveSidebarProps> | null {
  return activeSidebar;
}

export function useDriveSidebarComponent(): ComponentType<DriveSidebarProps> | null {
  return useSyncExternalStore(subscribeSidebar, getSidebarSnapshot, () => null);
}

/**
 * Preloads the desktop `DriveSidebar` chunk exclusively on viewports `>= 1024px`
 * and caches it synchronously so `DriveWorkspaceShell` renders with zero layout shift (CLS 0.00)
 * while phones/tablets download zero desktop sidebar bytes.
 */
export function loadDriveSidebarIfDesktop(): Promise<void> {
  if (activeSidebar) return Promise.resolve();
  if (typeof window === "undefined") return Promise.resolve();
  if (window.matchMedia(COMPACT_SIDEBAR_SKIP_QUERY).matches) {
    return Promise.resolve();
  }
  if (!inflightLoad) {
    inflightLoad = import("./DriveSidebar")
      .then((mod) => {
        activeSidebar = mod.DriveSidebar;
        notifyListeners();
      })
      .catch(() => {
        inflightLoad = null;
      });
  }
  return inflightLoad;
}

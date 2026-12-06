import type { NodeDto } from "@vexel/shared/core";
import {
  type ComponentType,
  type MouseEvent,
  type MutableRefObject,
  type ReactNode,
  useSyncExternalStore,
} from "react";

export type DndUniqueId = string | number;

export interface RowDndListeners {
  readonly onMouseDown?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}

export interface DriveDndProviderProps {
  readonly activeDragNodes: readonly NodeDto[];
  readonly onDragStart: (activeId: DndUniqueId) => void;
  readonly onDragEnd: (overId: DndUniqueId | undefined) => void;
  readonly onDragCancel: () => void;
  readonly children: ReactNode;
}

export interface DroppableSidebarTargetProps {
  readonly dropId: string;
  readonly isDisabled: boolean;
  readonly children: ReactNode;
}

export interface DroppableBreadcrumbTargetProps {
  readonly dropId: string;
  readonly isDisabled: boolean;
  readonly children: ReactNode;
}

export interface DriveTableRowDndMountProps {
  readonly node: NodeDto;
  readonly isDropDisabled: boolean;
  readonly listenersMapRef: MutableRefObject<Map<string, RowDndListeners>>;
}

export interface DriveTileDndWrapProps {
  readonly nodeId: string;
  readonly canDrop: boolean;
  readonly children: ReactNode;
}

export interface DriveDndRuntimeImpl {
  readonly Provider: ComponentType<DriveDndProviderProps>;
  readonly DroppableSidebarTarget: ComponentType<DroppableSidebarTargetProps>;
  readonly DroppableBreadcrumbTarget: ComponentType<DroppableBreadcrumbTargetProps>;
  readonly TableRowDndMount: ComponentType<DriveTableRowDndMountProps>;
  readonly TileDndWrap: ComponentType<DriveTileDndWrapProps>;
}

const DESKTOP_DND_SKIP_QUERY = "(pointer: coarse), (max-width: 1023px)";

let activeRuntime: DriveDndRuntimeImpl | null = null;
let inflightLoad: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribeRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getRuntimeSnapshot(): DriveDndRuntimeImpl | null {
  return activeRuntime;
}

export function useDriveDndRuntime(): DriveDndRuntimeImpl | null {
  return useSyncExternalStore(subscribeRuntime, getRuntimeSnapshot, () => null);
}

/**
 * Loads `@dnd-kit/core` runtime exclusively on desktop fine-pointer viewports.
 * Touch phones, tablets, and narrow viewports resolve immediately without downloading DnD code.
 */
export function loadDriveDndRuntimeIfDesktop(): Promise<void> {
  if (activeRuntime) return Promise.resolve();
  if (typeof window === "undefined") return Promise.resolve();
  if (window.matchMedia(DESKTOP_DND_SKIP_QUERY).matches) {
    return Promise.resolve();
  }
  if (!inflightLoad) {
    inflightLoad = import("./DriveDndRuntime")
      .then((mod) => {
        activeRuntime = mod.desktopDriveDndRuntime;
        notifyListeners();
      })
      .catch(() => {
        inflightLoad = null;
      });
  }
  return inflightLoad;
}

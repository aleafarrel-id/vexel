import type { NodeDto } from "@vexel/shared/core";
import { useEffect, useRef } from "react";
import {
  type DriveSelectionController,
  blurFocusedRowControl,
  getActiveVerticalSelectionStride,
  resolveShiftArrowTargetIndex,
  scrollNodeRowIntoView,
} from "./use-drive-selection";

export type DriveShortcutAction =
  | { readonly type: "open"; readonly node: NodeDto }
  | { readonly type: "download" }
  | { readonly type: "rename"; readonly node: NodeDto }
  | { readonly type: "copy" }
  | { readonly type: "move" }
  | { readonly type: "trash" }
  | { readonly type: "permanent-delete" }
  | { readonly type: "toggle-star" }
  | { readonly type: "focus-search" }
  | { readonly type: "new-folder" }
  | { readonly type: "refresh" }
  | {
      readonly type: "navigate";
      readonly targetIndex: number;
      readonly extend: boolean;
    };

export interface ShortcutKeyInput {
  readonly key: string;
  readonly code?: string | undefined;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isInteractiveTarget: boolean;
  readonly isCheckboxTarget?: boolean;
  readonly hasTextSelection?: boolean;
}

export interface DriveShortcutContext {
  readonly items: readonly NodeDto[];
  readonly selectedNodes: readonly NodeDto[];
  readonly focusNodeId?: string | null | undefined;
  readonly verticalStride?: number | undefined;
  readonly isTrashView: boolean;
  readonly canCreateFolder: boolean;
  readonly canSearch: boolean;
  readonly canNavigateSelection?: boolean | undefined;
  readonly canDownload?: boolean | undefined;
  readonly canDownloadCurrentFolder?: boolean | undefined;
  readonly canCopyMove?: boolean | undefined;
  readonly canRename?: boolean | undefined;
  readonly canDelete?: boolean | undefined;
  readonly canStar?: boolean | undefined;
}

export interface DriveShortcutItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly keys: readonly (readonly string[])[];
}

export interface DriveShortcutGroup {
  readonly id: string;
  readonly title: string;
  readonly items: readonly DriveShortcutItem[];
}

export const DRIVE_SHORTCUT_GROUPS: readonly DriveShortcutGroup[] = [
  {
    id: "navigation",
    title: "Navigation & selection",
    items: [
      {
        id: "move-selection",
        label: "Move selection",
        description: "Select the previous or next item in the active list.",
        keys: [["↑"], ["↓"]],
      },
      {
        id: "extend-selection",
        label: "Extend selection",
        description: "Add adjacent items to your current selection.",
        keys: [
          ["Shift", "↑"],
          ["Shift", "↓"],
        ],
      },
      {
        id: "jump-edges",
        label: "Jump to first or last item",
        description: "Select the very top or bottom item in the current view.",
        keys: [["Home"], ["End"]],
      },
      {
        id: "select-all",
        label: "Select or deselect all",
        description: "Select every item in this view, or press again to clear the selection.",
        keys: [["Ctrl / ⌘", "A"]],
      },
      {
        id: "clear-selection",
        label: "Clear selection",
        description: "Deselect all currently selected items.",
        keys: [["Esc"]],
      },
    ],
  },
  {
    id: "item-actions",
    title: "Item actions",
    items: [
      {
        id: "open-preview",
        label: "Open or preview",
        description: "Open a selected folder or preview a single selected file.",
        keys: [["Enter"], ["Space"]],
      },
      {
        id: "download",
        label: "Download",
        description: "Download selected items, or the current folder when nothing is selected.",
        keys: [["Ctrl / ⌘", "Alt / ⌥", "D"]],
      },
      {
        id: "rename",
        label: "Rename item",
        description: "Rename the single selected file or folder.",
        keys: [["F2"]],
      },
      {
        id: "copy-to",
        label: "Copy to folder",
        description: "Open the destination picker to copy selected items.",
        keys: [["Ctrl / ⌘", "C"]],
      },
      {
        id: "move-to",
        label: "Move to folder",
        description: "Open the destination picker to move selected items.",
        keys: [["Ctrl / ⌘", "X"]],
      },
      {
        id: "toggle-star",
        label: "Star or unstar",
        description: "Toggle Starred status on all selected items.",
        keys: [["S"]],
      },
      {
        id: "trash-delete",
        label: "Move to Trash / Delete",
        description: "Move selected items to Trash, or permanently delete when in Trash.",
        keys: [["Delete"], ["Backspace"]],
      },
    ],
  },
  {
    id: "workspace",
    title: "Workspace & search",
    items: [
      {
        id: "focus-search",
        label: "Focus file search",
        description: "Jump straight to the search box in My Files.",
        keys: [["/"]],
      },
      {
        id: "new-folder",
        label: "New folder",
        description: "Create a new folder in the current My Files location.",
        keys: [["Shift", "N"]],
      },
      {
        id: "refresh",
        label: "Refresh view",
        description: "Reload files and folders in the current view.",
        keys: [["R"]],
      },
    ],
  },
];

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "file",
  "range",
  "color",
  "image",
]);

/**
 * Returns true only when focus is inside a text-entry control (never blocking
 * shortcuts when a row selection checkbox has focus).
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(target.type.toLowerCase());
  }
  return target.isContentEditable || target.closest('[contenteditable="true"]') !== null;
}

/**
 * Detects genuinely open interactive modal dialogs or popup menus/listboxes
 * without false-positives from Astryx's always-open top-layer `ToastViewport`
 * (`<div popover="manual">`) or closed popovers sitting in the DOM.
 */
export function hasOpenOverlay(): boolean {
  if (typeof document === "undefined") return false;
  if (document.querySelector("dialog[open]")) return true;
  try {
    const openPopovers = document.querySelectorAll<HTMLElement>("[popover]:popover-open");
    for (const popover of openPopovers) {
      if (
        popover.matches('[role="menu"], [role="listbox"], [role="dialog"]') ||
        popover.querySelector('[role="menu"], [role="listbox"], [role="dialog"]')
      ) {
        return true;
      }
    }
  } catch {
    // Environments without :popover-open selector support fall through safely.
  }
  const ariaDialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
  for (const el of ariaDialogs) {
    if (el.closest("dialog:not([open])")) continue;
    if (el.closest("[popover]")) {
      try {
        if (!el.closest("[popover]:popover-open")) continue;
      } catch {
        continue;
      }
    }
    if (el.offsetParent !== null) return true;
  }
  return false;
}

/**
 * Pure resolver mapping keyboard events to browser-safe Drive actions.
 * Never intercepts browser-reserved combos (Ctrl/Cmd+T/W/N/R/F/S/P or Alt+Arrows).
 */
export function resolveDriveShortcutAction(
  event: ShortcutKeyInput,
  ctx: DriveShortcutContext,
): DriveShortcutAction | null {
  const {
    items,
    selectedNodes,
    isTrashView,
    canCreateFolder,
    canSearch,
    canNavigateSelection = true,
    canDownload = true,
    canDownloadCurrentFolder = false,
    canCopyMove = true,
    canRename = true,
    canDelete = true,
    canStar = true,
  } = ctx;
  const selectedCount = selectedNodes.length;
  const singleSelected = selectedCount === 1 ? (selectedNodes[0] ?? null) : null;

  // Browser-safe Ctrl+Alt+D / Cmd+Option+D (Download) — avoids Ctrl/Cmd+D browser bookmark conflict.
  // Checks `event.code === "KeyD"` as well so macOS Option+D (`∂`) resolves reliably.
  const isAccelAltOnly = (event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey;
  if (isAccelAltOnly) {
    const isKeyD = event.code === "KeyD" || event.key.toLowerCase() === "d";
    if (isKeyD) {
      if (!canDownload || isTrashView) return null;
      if (selectedCount === 0 && !canDownloadCurrentFolder) return null;
      return { type: "download" };
    }
    return null;
  }

  // Browser-safe Ctrl/Cmd+C (Copy to) and Ctrl/Cmd+X (Move to).
  // Never intercept DevTools (Ctrl+Shift+C), Alt combos, or native copying of highlighted text.
  const isAccelOnly = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
  if (isAccelOnly) {
    if (!canCopyMove || event.hasTextSelection || isTrashView || selectedCount === 0) return null;
    const lowerKey = event.key.toLowerCase();
    if (lowerKey === "c") return { type: "copy" };
    if (lowerKey === "x") return { type: "move" };
    return null;
  }

  const hasPrimaryModifier = event.ctrlKey || event.metaKey || event.altKey;
  if (hasPrimaryModifier) return null;

  // Arrow / Home / End navigation across the active node list or Tiles grid
  const isHorizontalArrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
  const isVerticalArrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    canNavigateSelection &&
    items.length > 0 &&
    (isVerticalArrow ||
      (isHorizontalArrow && (!event.isInteractiveTarget || event.isCheckboxTarget)) ||
      event.key === "Home" ||
      event.key === "End")
  ) {
    const activeFocusId = ctx.focusNodeId ?? selectedNodes[selectedNodes.length - 1]?.id ?? null;
    const currentIndex = activeFocusId ? items.findIndex((item) => item.id === activeFocusId) : -1;

    let targetIndex: number;
    if (event.key === "Home") {
      targetIndex = 0;
    } else if (event.key === "End") {
      targetIndex = items.length - 1;
    } else if (currentIndex < 0) {
      targetIndex = event.key === "ArrowDown" || event.key === "ArrowRight" ? 0 : items.length - 1;
    } else {
      targetIndex = resolveShiftArrowTargetIndex({
        key: event.key as "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
        currentIndex,
        itemCount: items.length,
        verticalStride: ctx.verticalStride ?? 1,
      });
    }

    return { type: "navigate", targetIndex, extend: event.shiftKey };
  }

  // Open / preview single selected item (ignore when focus is on a button/link, and let Space toggle checkboxes natively)
  if ((event.key === "Enter" || event.key === " ") && !event.shiftKey) {
    if (event.isInteractiveTarget || isTrashView || !singleSelected) return null;
    if (event.key === " " && event.isCheckboxTarget) return null;
    return { type: "open", node: singleSelected };
  }

  // Rename single selected item
  if (event.key === "F2" && !event.shiftKey) {
    if (!canRename || isTrashView || !singleSelected) return null;
    return { type: "rename", node: singleSelected };
  }

  // Move to Trash or Permanent Delete (in Trash view)
  if ((event.key === "Delete" || event.key === "Backspace") && !event.shiftKey) {
    if (!canDelete || selectedCount === 0) return null;
    return isTrashView ? { type: "permanent-delete" } : { type: "trash" };
  }

  // Focus Drive search input (`/`)
  if (event.key === "/" && !event.shiftKey) {
    if (!canSearch) return null;
    return { type: "focus-search" };
  }

  // Toggle Star (`s` / `S` without modifiers)
  if (event.key.toLowerCase() === "s" && !event.shiftKey) {
    if (!canStar || isTrashView || selectedCount === 0) return null;
    return { type: "toggle-star" };
  }

  // Create new folder (`Shift+N`) - browser-safe alternative to Ctrl+N
  if (event.key.toLowerCase() === "n" && event.shiftKey) {
    if (!canCreateFolder) return null;
    return { type: "new-folder" };
  }

  // Refresh active view (`r` / `R` without modifiers - preserves Ctrl/Cmd+R browser reload)
  if (event.key.toLowerCase() === "r" && !event.shiftKey) {
    return { type: "refresh" };
  }

  return null;
}

const INTERACTIVE_FOCUS_SELECTOR =
  'button, a, [role="button"], [role="menuitem"], [role="tab"], [role="option"], [role="switch"]';
const CHECKBOX_FOCUS_SELECTOR = 'input[type="checkbox"], [role="checkbox"]';

/**
 * Registers browser-safe Drive keyboard shortcuts while guarding editable inputs,
 * genuinely open dialogs/popovers, and focused interactive controls.
 */
export interface UseDriveKeyboardShortcutsParams {
  readonly isEnabled: boolean;
  readonly items: readonly NodeDto[];
  readonly selection: DriveSelectionController<NodeDto>;
  readonly isTrashView: boolean;
  readonly canCreateFolder: boolean;
  readonly canSearch: boolean;
  readonly canNavigateSelection?: boolean | undefined;
  readonly canDownload?: boolean | undefined;
  readonly canDownloadCurrentFolder?: boolean | undefined;
  readonly canCopyMove?: boolean | undefined;
  readonly canRename?: boolean | undefined;
  readonly canDelete?: boolean | undefined;
  readonly canStar?: boolean | undefined;
  readonly onOpenNode: (node: NodeDto) => void;
  readonly onDownload?: (() => void) | undefined;
  readonly onScrollToIndex?: ((index: number) => void) | undefined;
  readonly onRenameNode: (node: NodeDto) => void;
  readonly onCopySelected: () => void;
  readonly onMoveSelected: () => void;
  readonly onRequestTrash: () => void;
  readonly onRequestPermanentDelete: () => void;
  readonly onToggleStar: () => void;
  readonly onFocusSearch: () => void;
  readonly onCreateFolder: () => void;
  readonly onRefresh: () => void;
}

/**
 * Registers browser-safe Drive keyboard shortcuts while guarding editable inputs,
 * genuinely open dialogs/popovers, focused interactive controls, and text selections.
 * Keeps the window listener attached once via a ref to avoid re-subscribing on renders.
 */
export function useDriveKeyboardShortcuts(params: UseDriveKeyboardShortcutsParams) {
  const latestRef = useRef(params);
  latestRef.current = params;

  useEffect(() => {
    if (!params.isEnabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (hasOpenOverlay()) return;
      if (isEditableShortcutTarget(event.target)) return;

      const current = latestRef.current;
      const targetEl = event.target instanceof Element ? event.target : null;
      const isInteractiveTarget = targetEl?.closest(INTERACTIVE_FOCUS_SELECTOR) !== null;
      const isCheckboxTarget = targetEl?.closest(CHECKBOX_FOCUS_SELECTOR) !== null;
      const hasTextSelection =
        event.ctrlKey || event.metaKey
          ? (window.getSelection()?.toString().trim().length ?? 0) > 0
          : false;

      const action = resolveDriveShortcutAction(
        {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isInteractiveTarget,
          isCheckboxTarget,
          hasTextSelection,
        },
        {
          items: current.items,
          selectedNodes: current.selection.selectedNodes,
          focusNodeId: current.selection.getFocusId(),
          verticalStride: getActiveVerticalSelectionStride(),
          isTrashView: current.isTrashView,
          canCreateFolder: current.canCreateFolder,
          canSearch: current.canSearch,
          canNavigateSelection: current.canNavigateSelection,
          canDownload: current.canDownload,
          canDownloadCurrentFolder: current.canDownloadCurrentFolder,
          canCopyMove: current.canCopyMove,
          canRename: current.canRename,
          canDelete: current.canDelete,
          canStar: current.canStar,
        },
      );

      if (!action) return;

      event.preventDefault();
      event.stopPropagation();

      if (event.repeat && action.type !== "navigate") return;

      switch (action.type) {
        case "navigate": {
          const targetNode = current.items[action.targetIndex];
          if (!targetNode) return;
          blurFocusedRowControl();
          if (action.extend) {
            current.selection.toggleItem(targetNode.id, { shiftKey: true });
          } else {
            current.selection.setSelectedIds([targetNode.id]);
          }
          current.onScrollToIndex?.(action.targetIndex);
          scrollNodeRowIntoView(targetNode.id);
          break;
        }
        case "open":
          current.onOpenNode(action.node);
          break;
        case "download":
          current.onDownload?.();
          break;
        case "rename":
          current.onRenameNode(action.node);
          break;
        case "copy":
          current.onCopySelected();
          break;
        case "move":
          current.onMoveSelected();
          break;
        case "trash":
          current.onRequestTrash();
          break;
        case "permanent-delete":
          current.onRequestPermanentDelete();
          break;
        case "toggle-star":
          current.onToggleStar();
          break;
        case "focus-search":
          current.onFocusSearch();
          break;
        case "new-folder":
          current.onCreateFolder();
          break;
        case "refresh":
          current.onRefresh();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [params.isEnabled]);
}

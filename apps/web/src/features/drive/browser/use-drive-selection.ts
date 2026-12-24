import type { NodeDto } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasOpenOverlay, isEditableShortcutTarget } from "./use-drive-keyboard-shortcuts";

export interface DriveSelectionOptions {
  readonly shiftKey?: boolean | undefined;
  readonly additive?: boolean | undefined;
}

export interface DriveSelectionController<T extends { readonly id: string } = NodeDto> {
  readonly selectedIds: ReadonlySet<string>;
  readonly selectedNodes: readonly T[];
  readonly selectedCount: number;
  readonly isAllSelected: boolean;
  readonly isIndeterminate: boolean;
  readonly getFocusId: () => string | null;
  readonly isItemSelected: (id: string) => boolean;
  readonly toggleItem: (id: string, options?: DriveSelectionOptions) => void;
  readonly setItemSelected: (
    id: string,
    selected: boolean,
    options?: DriveSelectionOptions,
  ) => void;
  readonly setSelectedIds: (ids: Iterable<string>) => void;
  readonly setAllSelected: (selected: boolean) => void;
  readonly clearSelection: () => void;
}

/**
 * Pure File Explorer range-selection computation between `anchorId` and `targetId`.
 * Replaces the active selection with the contiguous `[anchor..target]` slice by default,
 * or unions it into `existingSelectedIds` when `additive` (Ctrl/Cmd+Shift) is true.
 */
export function computeRangeSelectionIds<T extends { readonly id: string }>(params: {
  readonly items: readonly T[];
  readonly anchorId: string;
  readonly targetId: string;
  readonly existingSelectedIds?: ReadonlySet<string> | undefined;
  readonly additive?: boolean | undefined;
}): Set<string> | null {
  const startIdx = params.items.findIndex((item) => item.id === params.anchorId);
  const endIdx = params.items.findIndex((item) => item.id === params.targetId);
  if (startIdx === -1 || endIdx === -1) {
    return null;
  }
  const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
  const next =
    params.additive && params.existingSelectedIds
      ? new Set(params.existingSelectedIds)
      : new Set<string>();
  for (let i = from; i <= to; i += 1) {
    const target = params.items[i];
    if (target) next.add(target.id);
  }
  return next;
}

/**
 * Computes the next focus index for Shift+Arrow keyboard range selection.
 * Left/Right step by 1 item (natural in Tiles grid view), while Up/Down step by
 * `verticalStride` (1 in List view, or the rendered column count in Tiles view).
 */
export function resolveShiftArrowTargetIndex(params: {
  readonly key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";
  readonly currentIndex: number;
  readonly itemCount: number;
  readonly verticalStride?: number | undefined;
}): number {
  if (params.itemCount <= 0) return -1;
  const stride = Math.max(1, params.verticalStride ?? 1);
  const delta =
    params.key === "ArrowRight"
      ? 1
      : params.key === "ArrowLeft"
        ? -1
        : params.key === "ArrowDown"
          ? stride
          : -stride;
  return Math.max(0, Math.min(params.itemCount - 1, params.currentIndex + delta));
}

export function getActiveVerticalSelectionStride(): number {
  if (typeof document === "undefined") return 1;
  const virtualRow = document.querySelector<HTMLElement>("[data-vexel-tiles-row]");
  if (virtualRow && virtualRow.children.length > 1) {
    return virtualRow.children.length;
  }
  const staticGrid = document.querySelector<HTMLElement>("[data-vexel-drive-tiles]");
  if (staticGrid) {
    const tracks = window.getComputedStyle(staticGrid).gridTemplateColumns.trim();
    if (tracks && tracks !== "none") {
      const count = tracks.split(/\s+/).length;
      if (count > 1) return count;
    }
  }
  return 1;
}

/**
 * Blurs any focused checkbox/button left inside a table row, tile card, or table header
 * so dismissed selections or keyboard arrow moves never leave stale focus rings or stuck controls.
 */
export function blurFocusedRowControl(): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("[data-vexel-node-row], thead")) {
    active.blur();
  }
}

/**
 * Smoothly keeps a keyboard-focused or Shift-extended Drive item visible inside its scroll container.
 */
export function scrollNodeRowIntoView(nodeId: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const escapedId =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(nodeId)
      : nodeId.replace(/["\\]/g, "\\$&");
  window.requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(`[data-vexel-node-row="${escapedId}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}

export interface UseDriveSelectionOptions {
  readonly isEnabled?: boolean | undefined;
  readonly onScrollToIndex?: ((index: number) => void) | undefined;
}

/**
 * Manages single, multi, and Shift-range row selection for the active list,
 * automatically pruning stale IDs on navigation/refresh and binding
 * Escape (clear) and Ctrl/Cmd+A (select all) when no text input or dialog is active.
 */
export function useDriveSelection<T extends { readonly id: string } = NodeDto>(
  items: readonly T[],
  options?: UseDriveSelectionOptions,
): DriveSelectionController<T> {
  const isEnabled = options?.isEnabled ?? true;
  const onScrollToIndexRef = useRef(options?.onScrollToIndex);
  onScrollToIndexRef.current = options?.onScrollToIndex;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const anchorIdRef = useRef<string | null>(null);
  const focusIdRef = useRef<string | null>(null);
  const shiftKeyDownRef = useRef(false);
  const ctrlMetaKeyDownRef = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const itemIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);

  // Track Shift and Ctrl/Meta modifier state globally so CheckboxInput and Table
  // selection callbacks (which do not forward MouseEvent) also support Shift+Click ranges.
  useEffect(() => {
    if (!isEnabled) {
      shiftKeyDownRef.current = false;
      ctrlMetaKeyDownRef.current = false;
      return;
    }
    const syncModifiers = (event: KeyboardEvent) => {
      shiftKeyDownRef.current = event.shiftKey;
      ctrlMetaKeyDownRef.current = event.ctrlKey || event.metaKey;
    };
    const clearModifiers = () => {
      shiftKeyDownRef.current = false;
      ctrlMetaKeyDownRef.current = false;
    };
    window.addEventListener("keydown", syncModifiers, true);
    window.addEventListener("keyup", syncModifiers, true);
    window.addEventListener("blur", clearModifiers);
    return () => {
      window.removeEventListener("keydown", syncModifiers, true);
      window.removeEventListener("keyup", syncModifiers, true);
      window.removeEventListener("blur", clearModifiers);
    };
  }, [isEnabled]);

  // Clear selection when disabled, or prune stale IDs on folder change or deletion.
  useEffect(() => {
    if (!isEnabled) {
      anchorIdRef.current = null;
      focusIdRef.current = null;
      setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }
    if (anchorIdRef.current && !itemIds.has(anchorIdRef.current)) {
      anchorIdRef.current = null;
    }
    if (focusIdRef.current && !itemIds.has(focusIdRef.current)) {
      focusIdRef.current = null;
    }
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (itemIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [isEnabled, itemIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
    anchorIdRef.current = null;
    focusIdRef.current = null;
    blurFocusedRowControl();
  }, []);

  const applyRangeSelection = useCallback((targetId: string, additive: boolean): boolean => {
    const anchorId = anchorIdRef.current;
    if (!anchorId) return false;
    const currentItems = itemsRef.current;
    const hasBoth =
      currentItems.some((item) => item.id === anchorId) &&
      currentItems.some((item) => item.id === targetId);
    if (!hasBoth) return false;

    setSelectedIds((prev) => {
      const ranged = computeRangeSelectionIds({
        items: currentItems,
        anchorId,
        targetId,
        existingSelectedIds: prev,
        additive,
      });
      return ranged ?? prev;
    });
    focusIdRef.current = targetId;
    return true;
  }, []);

  const setItemSelected = useCallback(
    (id: string, selected: boolean, options?: DriveSelectionOptions) => {
      if (!isEnabled) return;
      const useShift = options?.shiftKey ?? shiftKeyDownRef.current;
      const additive = options?.additive ?? ctrlMetaKeyDownRef.current;
      if (useShift && applyRangeSelection(id, additive)) {
        return;
      }
      setSelectedIds((prev) => {
        const has = prev.has(id);
        if (has === selected) return prev;
        const next = new Set(prev);
        if (selected) {
          next.add(id);
        } else {
          next.delete(id);
        }
        return next;
      });
      anchorIdRef.current = id;
      focusIdRef.current = id;
    },
    [applyRangeSelection, isEnabled],
  );

  const toggleItem = useCallback(
    (id: string, options?: DriveSelectionOptions) => {
      if (!isEnabled) return;
      const useShift = options?.shiftKey ?? shiftKeyDownRef.current;
      const additive = options?.additive ?? ctrlMetaKeyDownRef.current;
      if (useShift && applyRangeSelection(id, additive)) {
        return;
      }

      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      anchorIdRef.current = id;
      focusIdRef.current = id;
    },
    [applyRangeSelection, isEnabled],
  );

  const setSelectedIdsDirect = useCallback(
    (ids: Iterable<string>) => {
      if (!isEnabled) return;
      const next = new Set(ids);
      setSelectedIds(next);
      const first = next.values().next().value;
      anchorIdRef.current = first ?? null;
      focusIdRef.current = first ?? null;
    },
    [isEnabled],
  );

  const setAllSelected = useCallback(
    (selected: boolean) => {
      if (!isEnabled || !selected) {
        clearSelection();
        return;
      }
      const currentItems = itemsRef.current;
      setSelectedIds(new Set(currentItems.map((item) => item.id)));
      anchorIdRef.current = currentItems[0]?.id ?? null;
      focusIdRef.current = currentItems[currentItems.length - 1]?.id ?? null;
    },
    [clearSelection, isEnabled],
  );

  const selectedNodes = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds],
  );

  const selectedCount = selectedNodes.length;
  const isAllSelected = items.length > 0 && selectedCount === items.length;
  const isIndeterminate = selectedCount > 0 && selectedCount < items.length;

  useEffect(() => {
    if (!isEnabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (hasOpenOverlay()) return;
      if (isEditableShortcutTarget(event.target)) return;

      if (event.key === "Escape" && selectedIds.size > 0) {
        event.preventDefault();
        clearSelection();
      } else if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "a"
      ) {
        if (items.length === 0) return;
        event.preventDefault();
        if (event.repeat) return;
        setAllSelected(!isAllSelected);
      } else if (
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (event.key === "ArrowDown" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowLeft" ||
          event.key === "ArrowRight") &&
        anchorIdRef.current !== null &&
        items.length > 0
      ) {
        const currentItems = itemsRef.current;
        const currentFocusId = focusIdRef.current ?? anchorIdRef.current;
        const focusIdx = currentItems.findIndex((item) => item.id === currentFocusId);
        if (focusIdx === -1) return;
        const nextIdx = resolveShiftArrowTargetIndex({
          key: event.key,
          currentIndex: focusIdx,
          itemCount: currentItems.length,
          verticalStride: getActiveVerticalSelectionStride(),
        });
        const nextItem = currentItems[nextIdx];
        if (!nextItem) return;
        event.preventDefault();
        blurFocusedRowControl();
        applyRangeSelection(nextItem.id, false);
        onScrollToIndexRef.current?.(nextIdx);
        scrollNodeRowIntoView(nextItem.id);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    applyRangeSelection,
    clearSelection,
    isAllSelected,
    isEnabled,
    items.length,
    selectedIds.size,
    setAllSelected,
  ]);

  const isItemSelected = useCallback((id: string) => selectedIds.has(id), [selectedIds]);
  const getFocusId = useCallback(() => focusIdRef.current ?? anchorIdRef.current, []);

  return useMemo(
    () => ({
      selectedIds,
      selectedNodes,
      selectedCount,
      isAllSelected,
      isIndeterminate,
      getFocusId,
      isItemSelected,
      toggleItem,
      setItemSelected,
      setSelectedIds: setSelectedIdsDirect,
      setAllSelected,
      clearSelection,
    }),
    [
      clearSelection,
      getFocusId,
      isAllSelected,
      isIndeterminate,
      isItemSelected,
      selectedCount,
      selectedIds,
      selectedNodes,
      setAllSelected,
      setItemSelected,
      setSelectedIdsDirect,
      toggleItem,
    ],
  );
}

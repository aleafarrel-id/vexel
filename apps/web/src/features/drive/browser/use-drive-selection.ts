import type { NodeDto } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasOpenOverlay, isEditableShortcutTarget } from "./use-drive-keyboard-shortcuts";

export interface DriveSelectionController<T extends { readonly id: string } = NodeDto> {
  readonly selectedIds: ReadonlySet<string>;
  readonly selectedNodes: readonly T[];
  readonly selectedCount: number;
  readonly isAllSelected: boolean;
  readonly isIndeterminate: boolean;
  readonly isItemSelected: (id: string) => boolean;
  readonly toggleItem: (id: string, options?: { readonly shiftKey?: boolean }) => void;
  readonly setItemSelected: (id: string, selected: boolean) => void;
  readonly setSelectedIds: (ids: Iterable<string>) => void;
  readonly setAllSelected: (selected: boolean) => void;
  readonly clearSelection: () => void;
}

/**
 * Blurs any focused checkbox/button left inside a table row, tile card, or table header
 * so dismissed selections never leave stale focus rings or stuck hover-revealed controls.
 */
export function blurFocusedRowControl(): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("[data-vexel-node-row], thead")) {
    active.blur();
  }
}

/**
 * Manages single, multi, and Shift-range row selection for the active list,
 * automatically pruning stale IDs on navigation/refresh and binding
 * Escape (clear) and Ctrl/Cmd+A (select all) when no text input or dialog is active.
 */
export function useDriveSelection<T extends { readonly id: string } = NodeDto>(
  items: readonly T[],
): DriveSelectionController<T> {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const anchorIdRef = useRef<string | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const itemIds = useMemo(() => new Set(items.map((item) => item.id)), [items]);

  // Prune selections that are no longer present after folder change or deletion.
  useEffect(() => {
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
  }, [itemIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
    anchorIdRef.current = null;
    blurFocusedRowControl();
  }, []);

  const setItemSelected = useCallback((id: string, selected: boolean) => {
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
  }, []);

  const toggleItem = useCallback((id: string, options?: { readonly shiftKey?: boolean }) => {
    const anchorId = anchorIdRef.current;
    if (options?.shiftKey && anchorId) {
      const currentItems = itemsRef.current;
      const startIdx = currentItems.findIndex((item) => item.id === anchorId);
      const endIdx = currentItems.findIndex((item) => item.id === id);
      if (startIdx !== -1 && endIdx !== -1) {
        const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = from; i <= to; i += 1) {
            const target = currentItems[i];
            if (target) next.add(target.id);
          }
          return next;
        });
        return;
      }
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
  }, []);

  const setSelectedIdsDirect = useCallback((ids: Iterable<string>) => {
    const next = new Set(ids);
    setSelectedIds(next);
    const first = next.values().next().value;
    anchorIdRef.current = first ?? null;
  }, []);

  const setAllSelected = useCallback(
    (selected: boolean) => {
      if (!selected) {
        clearSelection();
        return;
      }
      const currentItems = itemsRef.current;
      setSelectedIds(new Set(currentItems.map((item) => item.id)));
      anchorIdRef.current = currentItems[0]?.id ?? null;
    },
    [clearSelection],
  );

  const selectedNodes = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds],
  );

  const selectedCount = selectedNodes.length;
  const isAllSelected = items.length > 0 && selectedCount === items.length;
  const isIndeterminate = selectedCount > 0 && selectedCount < items.length;

  useEffect(() => {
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
        setAllSelected(!isAllSelected);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [clearSelection, isAllSelected, items.length, selectedIds.size, setAllSelected]);

  const isItemSelected = useCallback((id: string) => selectedIds.has(id), [selectedIds]);

  return useMemo(
    () => ({
      selectedIds,
      selectedNodes,
      selectedCount,
      isAllSelected,
      isIndeterminate,
      isItemSelected,
      toggleItem,
      setItemSelected,
      setSelectedIds: setSelectedIdsDirect,
      setAllSelected,
      clearSelection,
    }),
    [
      clearSelection,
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

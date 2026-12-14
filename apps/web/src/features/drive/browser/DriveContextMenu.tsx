import { ContextMenu, type ContextMenuOption } from "@astryxdesign/core/ContextMenu";
import {
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ContextMenuTargetKind } from "./context-menu-items";
import type { DriveSelectionController } from "./use-drive-selection";

const EDITABLE_CONTEXT_TARGET_SELECTOR =
  'input, textarea, [contenteditable="true"], [contenteditable=""]';

export function isEditableContextTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(EDITABLE_CONTEXT_TARGET_SELECTOR));
}

export interface DriveContextMenuProps {
  readonly children: ReactNode;
  readonly selection: DriveSelectionController;
  readonly isDisabled?: boolean | undefined;
  readonly label?: string | undefined;
  readonly getItems: (targetKind: ContextMenuTargetKind) => ContextMenuOption[];
}

const EMPTY_MENU_ITEMS: ContextMenuOption[] = [];

/**
 * Adaptive OneDrive-style right-click (desktop) and long-press (touch) context
 * menu wrapping the file browser viewport with zero per-row DOM overhead.
 */
export const DriveContextMenu = memo(function DriveContextMenu({
  children,
  selection,
  isDisabled = false,
  label = "File actions",
  getItems,
}: DriveContextMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [targetKind, setTargetKind] = useState<ContextMenuTargetKind>("canvas");
  const contextTargetRef = useRef<ContextMenuTargetKind | null>(null);
  const lastTouchNodeIdRef = useRef<string | null>(null);

  const selectForContextAction = useCallback(
    (nodeId: string | null) => {
      if (nodeId) {
        if (!selection.isItemSelected(nodeId)) {
          selection.setSelectedIds([nodeId]);
        }
        contextTargetRef.current = "item";
        setTargetKind("item");
        return;
      }
      if (selection.selectedCount > 0) {
        selection.clearSelection();
      }
      contextTargetRef.current = "canvas";
      setTargetKind("canvas");
    },
    [selection],
  );

  const handleContextMenuCapture = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (isDisabled) {
        if (!isEditableContextTarget(event.target)) {
          event.preventDefault();
        }
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('thead, [role="menu"], [role="dialog"]')) {
        contextTargetRef.current = "canvas";
        setTargetKind("canvas");
        return;
      }
      const rowEl = target?.closest<HTMLElement>("[data-vexel-node-row]") ?? null;
      const nodeId = rowEl?.dataset.vexelNodeRow ?? null;
      selectForContextAction(nodeId);
    },
    [isDisabled, selectForContextAction],
  );

  // While the custom context menu is open, prevent any right-click on the menu
  // popover wrapper, tooltips, or surrounding workspace chrome from leaking the
  // browser's native context menu on top of Vexel's menu.
  useEffect(() => {
    if (!isOpen) return;
    const suppressNativeContextMenu = (event: globalThis.MouseEvent) => {
      if (isEditableContextTarget(event.target)) return;
      event.preventDefault();
    };
    document.addEventListener("contextmenu", suppressNativeContextMenu, { capture: true });
    return () => {
      document.removeEventListener("contextmenu", suppressNativeContextMenu, { capture: true });
    };
  }, [isOpen]);

  const handleTouchStartCapture = useCallback((event: TouchEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const rowEl = target?.closest<HTMLElement>("[data-vexel-node-row]") ?? null;
    lastTouchNodeIdRef.current = rowEl?.dataset.vexelNodeRow ?? null;
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setIsOpen(nextOpen);
      if (!nextOpen) {
        contextTargetRef.current = null;
        lastTouchNodeIdRef.current = null;
        return;
      }
      // iOS Safari opens ContextMenu via long-press without firing a `contextmenu` event.
      if (contextTargetRef.current === null) {
        selectForContextAction(lastTouchNodeIdRef.current);
      }
    },
    [selectForContextAction],
  );

  const items = isOpen ? getItems(targetKind) : EMPTY_MENU_ITEMS;

  return (
    <ContextMenu
      data-vexel-context-trigger=""
      label={label}
      presentation="adaptive"
      menuWidth={212}
      size="sm"
      isDisabled={isDisabled}
      items={items}
      onOpenChange={handleOpenChange}
      onContextMenuCapture={handleContextMenuCapture}
      onTouchStartCapture={handleTouchStartCapture}
    >
      {children}
    </ContextMenu>
  );
});

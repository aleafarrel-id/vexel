import { useEffect, useRef } from "react";

export interface UseDialogAutoFocusOptions {
  /** Select all existing text after focusing (ideal for rename inputs). */
  readonly selectAll?: boolean | undefined;
}

/**
 * Reliably focuses an input or action control inside an Astryx Dialog whenever
 * `isOpen` becomes true, surviving menu-close focus restoration and lazy mounts.
 */
export function useDialogAutoFocus<T extends HTMLElement = HTMLInputElement>(
  isOpen: boolean,
  options?: UseDialogAutoFocusOptions,
) {
  const ref = useRef<T | null>(null);
  const selectAll = options?.selectAll ?? false;

  useEffect(() => {
    if (!isOpen) return;
    let raf1 = 0;
    let raf2 = 0;

    const applyFocus = () => {
      const el = ref.current;
      if (!el || document.activeElement === el) return;
      el.focus({ preventScroll: true });
      if (selectAll && el instanceof HTMLInputElement && el.value.length > 0) {
        el.select();
      }
    };

    // Run across two animation frames so focus lands after Dialog.showModal()
    // and any closing DropdownMenu/ContextMenu focus-restoration microtask.
    raf1 = window.requestAnimationFrame(() => {
      applyFocus();
      raf2 = window.requestAnimationFrame(applyFocus);
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [isOpen, selectAll]);

  return ref;
}

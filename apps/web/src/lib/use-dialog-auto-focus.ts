import { type KeyboardEvent, useEffect, useRef } from "react";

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

/**
 * Enables smooth horizontal ArrowLeft / ArrowRight (plus Home / End) focus cycling
 * across enabled buttons inside a dialog action bar (`<HStack onKeyDown={handleDialogActionsKeyDown}>`).
 */
export function handleDialogActionsKeyDown(event: KeyboardEvent<HTMLElement>): void {
  if (
    event.key !== "ArrowLeft" &&
    event.key !== "ArrowRight" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return;
  }

  const target = event.target as HTMLElement | null;
  if (!target || target.tagName === "INPUT" || target.tagName === "TEXTAREA") {
    return;
  }

  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled):not([aria-disabled="true"]), a[href]:not([aria-disabled="true"])',
    ),
  ).filter((el) => el.getClientRects().length > 0);

  if (buttons.length <= 1) return;

  const currentIndex = buttons.findIndex((btn) => btn === target || btn.contains(target));
  if (currentIndex < 0) return;

  const isRtl =
    typeof window !== "undefined" &&
    window.getComputedStyle(event.currentTarget).direction === "rtl";
  const nextDelta = isRtl ? -1 : 1;

  let nextIndex = currentIndex;
  if (event.key === "ArrowRight") {
    nextIndex = (currentIndex + nextDelta + buttons.length) % buttons.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (currentIndex - nextDelta + buttons.length) % buttons.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = buttons.length - 1;
  }

  if (nextIndex === currentIndex) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[nextIndex]?.focus({ preventScroll: true });
}

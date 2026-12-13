import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useCallback } from "react";

/**
 * Returns `tooltip` only on hover-capable fine-pointer devices (desktop),
 * suppressing redundant button-label tooltips on touchscreens while keeping
 * `label` for accessibility and leaving media scrubbers / truncated text tooltips active.
 */
export function useDesktopTooltip() {
  const isTouchOnly = useMediaQuery("(hover: none), (pointer: coarse)");
  return useCallback(
    (text: string | undefined): string | undefined => (isTouchOnly ? undefined : text),
    [isTouchOnly],
  );
}

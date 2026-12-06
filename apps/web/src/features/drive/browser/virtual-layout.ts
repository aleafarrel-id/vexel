import type { NodeDto } from "@vexel/shared/core";

export const TILE_MIN_WIDTH_PX = 184; // 11.5rem at 16px root
export const TILE_GAP_PX = 12; // var(--spacing-3)
export const LIST_DEFAULT_ROW_HEIGHT_PX = 53;
export const TILE_ESTIMATED_ROW_HEIGHT_PX = 188;
export const TILE_VIRTUALIZE_THRESHOLD = 120;
export const TILE_PHONE_VIRTUALIZE_THRESHOLD = 24;
export const LIST_VIRTUALIZE_THRESHOLD = 80;
export const LIST_PHONE_VIRTUALIZE_THRESHOLD = 28;
export const LIST_WINDOW_OVERSCAN = 8;
export const LIST_WINDOW_STEP = 6; // Even step preserves row parity on surviving rows
export const LIST_WINDOW_HYSTERESIS = 3;

export interface ListWindowRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Computes a hysteresis-buffered, even-stepped row window for Astryx `<Table>`.
 * - Folders up to `virtualizeThreshold` render all rows without scroll-driven React updates.
 * - Larger lists snap `start` to even multiples of `LIST_WINDOW_STEP` and keep the current range
 *   stable until the viewport approaches either buffer edge, eliminating per-frame table re-renders
 *   and `data-parity` thrashing during fast scrolling.
 */
export function computeStableListWindow(params: {
  readonly totalCount: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly rowHeight: number;
  readonly prevRange: ListWindowRange | null;
  readonly virtualizeThreshold?: number | undefined;
}): { readonly range: ListWindowRange; readonly lastVisibleIndex: number } {
  const {
    totalCount,
    scrollTop,
    viewportHeight,
    rowHeight,
    prevRange,
    virtualizeThreshold = LIST_VIRTUALIZE_THRESHOLD,
  } = params;
  if (totalCount <= 0) {
    return { range: { start: 0, end: -1 }, lastVisibleIndex: -1 };
  }

  const safeRowHeight = Math.max(20, rowHeight);
  const safeViewportHeight = Math.max(safeRowHeight, viewportHeight);
  const clampedScrollTop = Math.max(0, scrollTop);
  const visStart = Math.max(0, Math.floor(clampedScrollTop / safeRowHeight));
  const visEnd = Math.min(
    totalCount - 1,
    Math.ceil((clampedScrollTop + safeViewportHeight) / safeRowHeight),
  );

  if (totalCount <= virtualizeThreshold) {
    const fullEnd = totalCount - 1;
    if (prevRange && prevRange.start === 0 && prevRange.end === fullEnd) {
      return { range: prevRange, lastVisibleIndex: visEnd };
    }
    return { range: { start: 0, end: fullEnd }, lastVisibleIndex: visEnd };
  }

  if (
    prevRange &&
    prevRange.start >= 0 &&
    prevRange.end < totalCount &&
    prevRange.start <= prevRange.end &&
    (prevRange.start === 0 || visStart >= prevRange.start + LIST_WINDOW_HYSTERESIS) &&
    (prevRange.end === totalCount - 1 || visEnd <= prevRange.end - LIST_WINDOW_HYSTERESIS)
  ) {
    return { range: prevRange, lastVisibleIndex: visEnd };
  }

  const rawStart = Math.max(0, visStart - LIST_WINDOW_OVERSCAN);
  const start = Math.floor(rawStart / LIST_WINDOW_STEP) * LIST_WINDOW_STEP;
  const rawEnd = Math.min(totalCount - 1, visEnd + LIST_WINDOW_OVERSCAN);
  const end = Math.min(
    totalCount - 1,
    Math.ceil((rawEnd + 1) / LIST_WINDOW_STEP) * LIST_WINDOW_STEP - 1,
  );

  if (prevRange && prevRange.start === start && prevRange.end === end) {
    return { range: prevRange, lastVisibleIndex: visEnd };
  }
  return { range: { start, end }, lastVisibleIndex: visEnd };
}

/**
 * Computes the responsive grid column count:
 * - Extra narrow (`< 330px`): 1 column
 * - Phone portrait (`330px - 539px`): 2 compact columns so thumbnails remain scannable.
 * - Tablet & Desktop (`>= 540px`): dynamic columns matching `minmax(11.5rem, 1fr)`.
 */
export function computeTileColumnCount(
  containerWidthPx: number,
  minTileWidthPx = TILE_MIN_WIDTH_PX,
  gapPx = TILE_GAP_PX,
): number {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return 1;
  }
  if (containerWidthPx < 330) {
    return 1;
  }
  if (containerWidthPx < 540) {
    return 2;
  }
  return Math.max(2, Math.floor((containerWidthPx + gapPx) / (minTileWidthPx + gapPx)));
}

/**
 * Flattens paginated cursor responses into a single deduplicated item list,
 * preserving server ordering while guarding against items shifting across page boundaries.
 */
export function flattenUniqueNodes(
  pages: readonly { readonly items: readonly NodeDto[] }[] | undefined,
): NodeDto[] {
  if (!pages || pages.length === 0) return [];
  const seen = new Set<string>();
  const result: NodeDto[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

/**
 * Determines whether the virtualizer has scrolled close enough to the end of
 * the currently loaded items/rows to prefetch the next cursor page.
 */
export function shouldPrefetchNextPage(params: {
  readonly lastVisibleIndex: number | undefined;
  readonly totalLoadedCount: number;
  readonly threshold: number;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
}): boolean {
  const { lastVisibleIndex, totalLoadedCount, threshold, hasNextPage, isFetchingNextPage } = params;
  if (!hasNextPage || isFetchingNextPage || totalLoadedCount <= 0) return false;
  if (lastVisibleIndex === undefined) return false;
  return lastVisibleIndex >= Math.max(0, totalLoadedCount - threshold);
}

import type { NodeDto } from "@vexel/shared";

export const TILE_MIN_WIDTH_PX = 184; // 11.5rem at 16px root
export const TILE_GAP_PX = 12; // var(--spacing-3)
export const LIST_DEFAULT_ROW_HEIGHT_PX = 53;
export const TILE_ESTIMATED_ROW_HEIGHT_PX = 188;

/**
 * Computes the responsive grid column count matching
 * `repeat(auto-fill, minmax(11.5rem, 1fr))` with `gap: var(--spacing-3)`.
 */
export function computeTileColumnCount(
  containerWidthPx: number,
  minTileWidthPx = TILE_MIN_WIDTH_PX,
  gapPx = TILE_GAP_PX,
): number {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return 1;
  }
  return Math.max(1, Math.floor((containerWidthPx + gapPx) / (minTileWidthPx + gapPx)));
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

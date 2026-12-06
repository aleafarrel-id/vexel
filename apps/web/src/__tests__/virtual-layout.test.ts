import { describe, expect, it } from "bun:test";
import type { NodeDto } from "@vexel/shared/core";
import {
  LIST_PHONE_VIRTUALIZE_THRESHOLD,
  LIST_VIRTUALIZE_THRESHOLD,
  LIST_WINDOW_STEP,
  computeStableListWindow,
  computeTileColumnCount,
  flattenUniqueNodes,
  shouldPrefetchNextPage,
} from "../features/drive/browser/virtual-layout";

function makeNode(id: string): NodeDto {
  return {
    id,
    parentId: null,
    type: "FILE",
    name: `file-${id}.txt`,
    size: 1024,
    mimeType: "text/plain",
    thumbnailStatus: "NONE",
    isStarred: false,
    isShared: false,
    deletedAt: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

describe("computeStableListWindow", () => {
  it("returns full range without scroll thrashing when count is at or below threshold", () => {
    const first = computeStableListWindow({
      totalCount: LIST_VIRTUALIZE_THRESHOLD,
      scrollTop: 0,
      viewportHeight: 500,
      rowHeight: 53,
      prevRange: null,
    });
    expect(first.range).toEqual({ start: 0, end: LIST_VIRTUALIZE_THRESHOLD - 1 });

    const scrolled = computeStableListWindow({
      totalCount: LIST_VIRTUALIZE_THRESHOLD,
      scrollTop: 1200,
      viewportHeight: 500,
      rowHeight: 53,
      prevRange: first.range,
    });
    expect(scrolled.range).toBe(first.range);
    expect(scrolled.lastVisibleIndex).toBeGreaterThan(20);
  });

  it("supports custom phone virtualization thresholds", () => {
    const res = computeStableListWindow({
      totalCount: 60,
      scrollTop: 0,
      viewportHeight: 530,
      rowHeight: 53,
      prevRange: null,
      virtualizeThreshold: LIST_PHONE_VIRTUALIZE_THRESHOLD,
    });
    expect(res.range.start).toBe(0);
    expect(res.range.end).toBeLessThan(59);
  });

  it("snaps start to even step multiples and preserves range within hysteresis buffer", () => {
    const initial = computeStableListWindow({
      totalCount: 500,
      scrollTop: 0,
      viewportHeight: 530,
      rowHeight: 53,
      prevRange: null,
    });
    expect(initial.range.start).toBe(0);
    expect(initial.range.start % LIST_WINDOW_STEP).toBe(0);
    expect(initial.range.start % 2).toBe(0);

    const slightScroll = computeStableListWindow({
      totalCount: 500,
      scrollTop: 120,
      viewportHeight: 530,
      rowHeight: 53,
      prevRange: initial.range,
    });
    expect(slightScroll.range).toBe(initial.range);

    const deepScroll = computeStableListWindow({
      totalCount: 500,
      scrollTop: 5300,
      viewportHeight: 530,
      rowHeight: 53,
      prevRange: initial.range,
    });
    expect(deepScroll.range.start).toBeGreaterThan(0);
    expect(deepScroll.range.start % LIST_WINDOW_STEP).toBe(0);
    expect(deepScroll.range.start % 2).toBe(0);
    expect(deepScroll.range.end).toBeGreaterThanOrEqual(deepScroll.lastVisibleIndex);
  });

  it("handles empty lists safely", () => {
    const res = computeStableListWindow({
      totalCount: 0,
      scrollTop: 100,
      viewportHeight: 500,
      rowHeight: 53,
      prevRange: null,
    });
    expect(res).toEqual({ range: { start: 0, end: -1 }, lastVisibleIndex: -1 });
  });
});

describe("drive virtual-layout helpers", () => {
  it("computes responsive grid column counts matching CSS minmax(11.5rem, 1fr)", () => {
    expect(computeTileColumnCount(0)).toBe(1);
    expect(computeTileColumnCount(320)).toBe(1);
    expect(computeTileColumnCount(380)).toBe(2);
    expect(computeTileColumnCount(800)).toBe(4);
    expect(computeTileColumnCount(1000)).toBe(5);
    expect(computeTileColumnCount(1200)).toBe(6);
  });

  it("flattens cursor pages in order while deduplicating overlapping IDs", () => {
    const flattened = flattenUniqueNodes([
      { items: [makeNode("1"), makeNode("2"), makeNode("3")] },
      { items: [makeNode("3"), makeNode("4")] },
    ]);
    expect(flattened.map((n) => n.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("triggers next-page prefetch only near the end when idle and hasNextPage is true", () => {
    expect(
      shouldPrefetchNextPage({
        lastVisibleIndex: 86,
        totalLoadedCount: 100,
        threshold: 15,
        hasNextPage: true,
        isFetchingNextPage: false,
      }),
    ).toBe(true);

    expect(
      shouldPrefetchNextPage({
        lastVisibleIndex: 50,
        totalLoadedCount: 100,
        threshold: 15,
        hasNextPage: true,
        isFetchingNextPage: false,
      }),
    ).toBe(false);

    expect(
      shouldPrefetchNextPage({
        lastVisibleIndex: 99,
        totalLoadedCount: 100,
        threshold: 15,
        hasNextPage: true,
        isFetchingNextPage: true,
      }),
    ).toBe(false);

    expect(
      shouldPrefetchNextPage({
        lastVisibleIndex: 99,
        totalLoadedCount: 100,
        threshold: 15,
        hasNextPage: false,
        isFetchingNextPage: false,
      }),
    ).toBe(false);
  });
});

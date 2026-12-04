import { describe, expect, test } from "bun:test";
import type { NodeDto } from "@vexel/shared";
import {
  LIST_VIRTUALIZE_THRESHOLD,
  LIST_WINDOW_STEP,
  computeStableListWindow,
  computeTileColumnCount,
  flattenUniqueNodes,
  shouldPrefetchNextPage,
} from "./virtual-layout";

function makeNode(id: string): NodeDto {
  return {
    id,
    parentId: null,
    type: "FILE",
    name: `${id}.txt`,
    size: 100,
    mimeType: "text/plain",
    isStarred: false,
    isShared: false,
    thumbnailStatus: "NONE",
    deletedAt: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

describe("computeStableListWindow", () => {
  test("returns full range without scroll thrashing when count is at or below threshold", () => {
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
    // Reference identity preserved -> zero React state update on scroll
    expect(scrolled.range).toBe(first.range);
    expect(scrolled.lastVisibleIndex).toBeGreaterThan(20);
  });

  test("snaps start to even step multiples and preserves range within hysteresis buffer", () => {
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

    // Small scroll stays inside hysteresis buffer -> exact same object reference
    const slightScroll = computeStableListWindow({
      totalCount: 500,
      scrollTop: 120,
      viewportHeight: 530,
      rowHeight: 53,
      prevRange: initial.range,
    });
    expect(slightScroll.range).toBe(initial.range);

    // Deep scroll shifts to a new even-stepped window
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

  test("handles empty lists safely", () => {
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

describe("computeTileColumnCount", () => {
  test("computes responsive grid column counts with minimum of 1", () => {
    expect(computeTileColumnCount(0)).toBe(1);
    expect(computeTileColumnCount(200)).toBe(1);
    expect(computeTileColumnCount(360)).toBe(2);
    expect(computeTileColumnCount(400)).toBe(2);
    expect(computeTileColumnCount(800)).toBe(4);
  });
});

describe("flattenUniqueNodes", () => {
  test("deduplicates nodes across pages while preserving order", () => {
    const a = makeNode("a");
    const b = makeNode("b");
    const c = makeNode("c");
    expect(flattenUniqueNodes([{ items: [a, b] }, { items: [b, c] }])).toEqual([a, b, c]);
  });
});

describe("shouldPrefetchNextPage", () => {
  test("triggers only near end when next page exists and is not already fetching", () => {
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
        lastVisibleIndex: 40,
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
  });
});

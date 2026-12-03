import { describe, expect, it } from "bun:test";
import type { NodeDto } from "@vexel/shared";
import {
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

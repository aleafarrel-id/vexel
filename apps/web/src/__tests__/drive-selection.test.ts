import { describe, expect, it } from "bun:test";
import {
  computeRangeSelectionIds,
  resolveShiftArrowTargetIndex,
} from "../features/drive/browser/use-drive-selection";

const ITEMS = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }] as const;

describe("computeRangeSelectionIds", () => {
  it("selects a forward contiguous range from anchor to target", () => {
    const result = computeRangeSelectionIds({
      items: ITEMS,
      anchorId: "b",
      targetId: "d",
    });
    expect(result ? [...result] : null).toEqual(["b", "c", "d"]);
  });

  it("selects a backward contiguous range when target precedes anchor", () => {
    const result = computeRangeSelectionIds({
      items: ITEMS,
      anchorId: "d",
      targetId: "a",
    });
    expect(result ? [...result] : null).toEqual(["a", "b", "c", "d"]);
  });

  it("replaces previous out-of-range selections on non-additive Shift+Click shrink", () => {
    const result = computeRangeSelectionIds({
      items: ITEMS,
      anchorId: "b",
      targetId: "c",
      existingSelectedIds: new Set(["b", "c", "d", "e"]),
      additive: false,
    });
    expect(result ? [...result] : null).toEqual(["b", "c"]);
  });

  it("preserves existing selections when additive (Ctrl/Cmd+Shift) is true", () => {
    const result = computeRangeSelectionIds({
      items: ITEMS,
      anchorId: "d",
      targetId: "e",
      existingSelectedIds: new Set(["a"]),
      additive: true,
    });
    expect(result ? [...result] : null).toEqual(["a", "d", "e"]);
  });

  it("returns null when anchor or target is no longer in the list", () => {
    expect(
      computeRangeSelectionIds({
        items: ITEMS,
        anchorId: "missing",
        targetId: "c",
      }),
    ).toBeNull();
  });
});

describe("resolveShiftArrowTargetIndex", () => {
  it("steps horizontally by 1 with ArrowLeft/ArrowRight and clamps to list bounds", () => {
    expect(
      resolveShiftArrowTargetIndex({
        key: "ArrowRight",
        currentIndex: 1,
        itemCount: 10,
        verticalStride: 4,
      }),
    ).toBe(2);
    expect(
      resolveShiftArrowTargetIndex({
        key: "ArrowLeft",
        currentIndex: 0,
        itemCount: 10,
        verticalStride: 4,
      }),
    ).toBe(0);
  });

  it("steps vertically by grid column stride in Tiles view and by 1 in List view", () => {
    expect(
      resolveShiftArrowTargetIndex({
        key: "ArrowDown",
        currentIndex: 1,
        itemCount: 10,
        verticalStride: 4,
      }),
    ).toBe(5);
    expect(
      resolveShiftArrowTargetIndex({
        key: "ArrowUp",
        currentIndex: 5,
        itemCount: 10,
        verticalStride: 4,
      }),
    ).toBe(1);
    expect(
      resolveShiftArrowTargetIndex({
        key: "ArrowDown",
        currentIndex: 2,
        itemCount: 5,
        verticalStride: 1,
      }),
    ).toBe(3);
  });
});

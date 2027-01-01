import { describe, expect, it } from "bun:test";
import {
  PTR_MAX_PULL_PX,
  PTR_TRIGGER_PX,
  computePullDistance,
  resolvePullPhase,
} from "../components/PullToRefreshSurface";

describe("PullToRefreshSurface physics & state helpers", () => {
  it("clamps non-positive or NaN deltas to 0", () => {
    expect(computePullDistance(0)).toBe(0);
    expect(computePullDistance(-50)).toBe(0);
    expect(computePullDistance(Number.NaN)).toBe(0);
  });

  it("applies monotonic rubber-band damping bounded below PTR_MAX_PULL_PX", () => {
    const d1 = computePullDistance(40);
    const d2 = computePullDistance(120);
    const d3 = computePullDistance(600);
    expect(d1).toBeGreaterThan(0);
    expect(d2).toBeGreaterThan(d1);
    expect(d3).toBeGreaterThan(d2);
    expect(d3).toBeLessThanOrEqual(PTR_MAX_PULL_PX);
  });

  it("transitions phases cleanly across idle, pulling, ready, and refreshing", () => {
    expect(resolvePullPhase(0, false)).toBe("idle");
    expect(resolvePullPhase(PTR_TRIGGER_PX - 1, false)).toBe("pulling");
    expect(resolvePullPhase(PTR_TRIGGER_PX, false)).toBe("ready");
    expect(resolvePullPhase(0, true)).toBe("refreshing");
  });
});

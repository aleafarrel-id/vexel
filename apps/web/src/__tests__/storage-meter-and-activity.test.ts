import { describe, expect, test } from "bun:test";
import type { AdminActivityPointDto } from "@vexel/shared/core";
import { resolveStorageMeter } from "../features/drive/layout/storage-meter";
import {
  buildChartGeometry,
  formatChartDateShort,
  sliceActivityWindow,
  summarizeActivity,
} from "../features/settings/panels/activity-chart-math";

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

describe("resolveStorageMeter", () => {
  test("prefers personal finite quota over disk or cloud plan", () => {
    const meter = resolveStorageMeter({
      storageUsed: 512 * MIB,
      storageQuota: 2 * GIB,
      disk: {
        totalBytes: 100 * GIB,
        freeBytes: 50 * GIB,
        availableBytes: 50 * GIB,
        usedBytes: 50 * GIB,
      },
      planCapacityBytes: 10 * GIB,
      workspaceStorageUsed: 3 * GIB,
    });
    expect(meter).toEqual({
      label: "512.0 MiB / 2.0 GiB",
      value: 512 * MIB,
      max: 2 * GIB,
      hasCapacity: true,
    });
  });

  test("uses explicit workspace storage cap ahead of full physical host disk when configured", () => {
    const meter = resolveStorageMeter({
      storageUsed: 256 * MIB,
      storageQuota: -1,
      disk: {
        totalBytes: 2000 * GIB,
        freeBytes: 1500 * GIB,
        availableBytes: 1500 * GIB,
        usedBytes: 500 * GIB,
      },
      planCapacityBytes: 100 * GIB,
      workspaceStorageUsed: 2 * GIB,
    });
    expect(meter).toEqual({
      label: "2.0 GiB / 100.0 GiB",
      value: 2 * GIB,
      max: 100 * GIB,
      hasCapacity: true,
    });
  });

  test("uses S3/R2 plan capacity and workspace usage when quota is unlimited and disk is null", () => {
    const meter = resolveStorageMeter({
      storageUsed: 256 * MIB,
      storageQuota: -1,
      disk: null,
      planCapacityBytes: 10 * GIB,
      workspaceStorageUsed: 2 * GIB,
    });
    expect(meter).toEqual({
      label: "2.0 GiB / 10.0 GiB",
      value: 2 * GIB,
      max: 10 * GIB,
      hasCapacity: true,
    });
  });

  test("clamps progress bar value while preserving true overage label when S3/R2 usage exceeds plan", () => {
    const meter = resolveStorageMeter({
      storageUsed: 12 * GIB,
      storageQuota: -1,
      disk: null,
      planCapacityBytes: 10 * GIB,
      workspaceStorageUsed: 12 * GIB,
    });
    expect(meter).toEqual({
      label: "12.0 GiB / 10.0 GiB",
      value: 10 * GIB,
      max: 10 * GIB,
      hasCapacity: true,
    });
  });

  test("falls back to capacity-less meter when unlimited with neither disk nor cloud plan", () => {
    const meter = resolveStorageMeter({
      storageUsed: 512 * MIB,
      storageQuota: -1,
      disk: null,
      planCapacityBytes: null,
      workspaceStorageUsed: null,
    });
    expect(meter).toEqual({
      label: "512.0 MiB used",
      value: 0,
      max: 100,
      hasCapacity: false,
    });
  });
});

describe("activity-chart-math", () => {
  const sampleSeries: AdminActivityPointDto[] = Array.from({ length: 30 }, (_, idx) => ({
    date: `2026-11-${String(idx + 1).padStart(2, "0")}`,
    filesAdded: idx === 28 ? 3 : idx === 29 ? 2 : 0,
    bytesAdded: idx === 28 ? 30 * MIB : idx === 29 ? 10 * MIB : 0,
  }));

  test("slices trailing window and computes accurate totals and peaks", () => {
    const last7 = sliceActivityWindow(sampleSeries, 7);
    expect(last7).toHaveLength(7);
    expect(last7[0]?.date).toBe("2026-11-24");
    expect(last7[6]?.date).toBe("2026-11-30");

    expect(summarizeActivity(last7)).toEqual({
      totalBytes: 40 * MIB,
      totalFiles: 5,
      peakBytes: 30 * MIB,
      peakFiles: 3,
      activeDays: 2,
    });
  });

  test("builds bounded SVG geometry without NaN for both active and zero-only series", () => {
    const activeGeom = buildChartGeometry({
      points: sliceActivityWindow(sampleSeries, 7),
      metric: "bytes",
      width: 640,
      height: 186,
    });
    expect(activeGeom.maxValue).toBe(30 * MIB);
    expect(activeGeom.coords).toHaveLength(7);
    expect(activeGeom.linePath.startsWith("M ")).toBe(true);
    expect(activeGeom.areaPath.endsWith(" Z")).toBe(true);
    expect(activeGeom.linePath).not.toContain("NaN");

    const zeroSeries = sampleSeries.slice(0, 7);
    const zeroGeom = buildChartGeometry({
      points: zeroSeries,
      metric: "files",
      width: 640,
      height: 186,
    });
    expect(zeroGeom.maxValue).toBeGreaterThan(0);
    expect(zeroGeom.coords.every((c) => c.y === zeroGeom.baselineY)).toBe(true);
  });

  test("formats UTC calendar dates cleanly", () => {
    expect(formatChartDateShort("2026-12-03")).toBe("Dec 3");
  });
});

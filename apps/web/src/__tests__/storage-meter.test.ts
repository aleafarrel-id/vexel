import { describe, expect, it } from "bun:test";
import { UNLIMITED_QUOTA } from "@vexel/shared/core";
import { resolveStorageMeter } from "../features/drive/layout/storage-meter";

describe("resolveStorageMeter", () => {
  it("uses personal quota for quota-limited accounts even if disk info is passed", () => {
    const meter = resolveStorageMeter({
      storageUsed: 2 * 1024 ** 3,
      storageQuota: 10 * 1024 ** 3,
      disk: {
        totalBytes: 500 * 1024 ** 3,
        availableBytes: 200 * 1024 ** 3,
        freeBytes: 200 * 1024 ** 3,
        usedBytes: 300 * 1024 ** 3,
      },
    });

    expect(meter).toEqual({
      label: "2.0 GiB / 10.0 GiB",
      value: 2 * 1024 ** 3,
      max: 10 * 1024 ** 3,
      hasCapacity: true,
    });
  });

  it("uses detected local disk capacity for unlimited accounts", () => {
    const totalBytes = 100 * 1024 ** 3;
    const usedBytes = 25 * 1024 ** 3;
    const meter = resolveStorageMeter({
      storageUsed: 512,
      storageQuota: UNLIMITED_QUOTA,
      disk: {
        totalBytes,
        availableBytes: totalBytes - usedBytes,
        freeBytes: totalBytes - usedBytes,
        usedBytes,
      },
    });

    expect(meter).toEqual({
      label: "25.0 GiB / 100.0 GiB",
      value: usedBytes,
      max: totalBytes,
      hasCapacity: true,
    });
  });

  it("falls back to usage-only label for unlimited accounts without local disk info", () => {
    const meter = resolveStorageMeter({
      storageUsed: 1024 * 1024,
      storageQuota: UNLIMITED_QUOTA,
      disk: null,
    });

    expect(meter).toEqual({
      label: "1.0 MiB used",
      value: 0,
      max: 100,
      hasCapacity: false,
    });
  });
});

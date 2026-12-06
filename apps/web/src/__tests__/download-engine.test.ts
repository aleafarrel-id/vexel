import { describe, expect, it } from "bun:test";
import {
  computeDownloadPercent,
  parseArchiveFileName,
  parseHeaderNonNegativeInt,
} from "../features/drive/downloads/download-engine";

describe("download-engine helpers", () => {
  it("parses RFC 5987 UTF-8 and quoted filenames from Content-Disposition", () => {
    expect(
      parseArchiveFileName(
        `attachment; filename="fallback.zip"; filename*=UTF-8''Folder%20Besar%202026.zip`,
        "default.zip",
      ),
    ).toBe("Folder Besar 2026.zip");

    expect(parseArchiveFileName(`attachment; filename="Photos.zip"`, "default.zip")).toBe(
      "Photos.zip",
    );

    expect(parseArchiveFileName(null, "vexel-download.zip")).toBe("vexel-download.zip");
  });

  it("sanitizes path separators in resolved archive filenames", () => {
    expect(parseArchiveFileName(`attachment; filename="../bad/name.zip"`, "default.zip")).toBe(
      ".._bad_name.zip",
    );
  });

  it("parses non-negative integer response headers safely", () => {
    expect(parseHeaderNonNegativeInt("1048576")).toBe(1048576);
    expect(parseHeaderNonNegativeInt("0")).toBe(0);
    expect(parseHeaderNonNegativeInt("-12")).toBe(0);
    expect(parseHeaderNonNegativeInt("invalid")).toBe(0);
    expect(parseHeaderNonNegativeInt(null)).toBe(0);
  });

  it("computes bounded streaming download percentages", () => {
    expect(computeDownloadPercent(0, 1000, "preparing")).toBeNull();
    expect(computeDownloadPercent(500, 0, "downloading")).toBeNull();
    expect(computeDownloadPercent(0, 1000, "downloading")).toBe(0);
    expect(computeDownloadPercent(500, 1000, "downloading")).toBe(50);
    // Clamps at 99% while ZIP central directory is still finalizing
    expect(computeDownloadPercent(1050, 1000, "downloading")).toBe(99);
    expect(computeDownloadPercent(1050, 1000, "completed")).toBe(100);
  });
});

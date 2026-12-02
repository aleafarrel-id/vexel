import { describe, expect, it } from "bun:test";
import {
  MAX_OFFICE_PREVIEW_BYTES,
  OfficePreviewSizeError,
  clampOfficeZoom,
  fetchOfficeBytesWithProgress,
  formatOfficePreviewError,
} from "../features/preview/office/office-fetch";

describe("office-fetch helpers", () => {
  it("clamps zoom values cleanly within configured bounds", () => {
    expect(clampOfficeZoom(10)).toBe(50);
    expect(clampOfficeZoom(124.6)).toBe(125);
    expect(clampOfficeZoom(450, 50, 250)).toBe(250);
  });

  it("rejects oversized Office files before issuing a network request", async () => {
    const controller = new AbortController();
    await expect(
      fetchOfficeBytesWithProgress(
        "node-large",
        MAX_OFFICE_PREVIEW_BYTES + 1,
        controller.signal,
        () => {},
        "document",
      ),
    ).rejects.toBeInstanceOf(OfficePreviewSizeError);
  });

  it("maps parser error codes into calm, jargon-free English messages", () => {
    const encryptedErr = Object.assign(new Error("Encrypted"), { code: "encrypted" });
    expect(formatOfficePreviewError(encryptedErr, "document")).toContain("password-protected");

    const corruptErr = Object.assign(new Error("Invalid zip"), { code: "not-ooxml" });
    expect(formatOfficePreviewError(corruptErr, "spreadsheet")).toContain("damaged");

    const sizeErr = new OfficePreviewSizeError(MAX_OFFICE_PREVIEW_BYTES);
    expect(formatOfficePreviewError(sizeErr, "presentation")).toContain("preview limit");

    const unknownErr = new Error("Internal WASM trap at 0x1234");
    const formatted = formatOfficePreviewError(unknownErr, "document");
    expect(formatted).not.toContain("WASM");
    expect(formatted).toContain("Unable to display this document");
  });
});

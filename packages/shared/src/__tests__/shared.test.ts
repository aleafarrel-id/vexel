import { describe, expect, it } from "bun:test";
import {
  StorageKeySchema,
  isWithinMaterializedPath,
  preserveFileExtension,
  resolveContentDisposition,
  sanitizeNodeName,
  splitFileNameExtension,
} from "../index";

describe("@vexel/shared security & domain helpers", () => {
  it("forces attachment and CSP sandbox on SVG and HTML files to prevent stored XSS", () => {
    const svg = resolveContentDisposition({
      mimeType: "image/svg+xml",
      fileName: "payload.svg",
    });
    expect(svg.dispositionType).toBe("attachment");
    expect(svg.securityHeaders["X-Content-Type-Options"]).toBe("nosniff");
    expect(svg.securityHeaders["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");

    const html = resolveContentDisposition({
      mimeType: "text/html; charset=utf-8",
      fileName: "login.html",
    });
    expect(html.dispositionType).toBe("attachment");
  });

  it("allows inline disposition only for allowlisted media unless forceDownload is set", () => {
    const webp = resolveContentDisposition({
      mimeType: "image/webp",
      fileName: "photo.webp",
    });
    expect(webp.dispositionType).toBe("inline");

    const forced = resolveContentDisposition({
      mimeType: "image/webp",
      fileName: "photo.webp",
      forceDownload: true,
    });
    expect(forced.dispositionType).toBe("attachment");
  });

  it("normalizes filenames to NFC and rejects traversal or slash characters", () => {
    const decomposed = "Cafe\u0301.pdf"; // NFD
    const valid = sanitizeNodeName(decomposed);
    expect(valid).toEqual({ ok: true, name: "Café.pdf" });

    expect(sanitizeNodeName("..").ok).toBe(false);
    expect(sanitizeNodeName("sub/file.txt").ok).toBe(false);
    expect(sanitizeNodeName("sub\\file.txt").ok).toBe(false);
    expect(sanitizeNodeName("null\x00byte.txt").ok).toBe(false);
  });

  it("locks original file extensions during rename even if removed or changed", () => {
    expect(splitFileNameExtension("report.pdf")).toEqual({ stem: "report", extension: ".pdf" });
    expect(splitFileNameExtension(".env")).toEqual({ stem: ".env", extension: "" });
    expect(splitFileNameExtension("README")).toEqual({ stem: "README", extension: "" });

    expect(preserveFileExtension("report.pdf", "quarterly")).toBe("quarterly.pdf");
    expect(preserveFileExtension("report.pdf", "quarterly.pdf")).toBe("quarterly.pdf");
    expect(preserveFileExtension("report.pdf", "quarterly.PDF")).toBe("quarterly.pdf");
    expect(preserveFileExtension("report.pdf", "quarterly.exe")).toBe("quarterly.exe.pdf");
    expect(preserveFileExtension("report.pdf", "quarterly...")).toBe("quarterly.pdf");
    expect(preserveFileExtension("report.pdf", "...")).toBe("....pdf");
    expect(preserveFileExtension("README", "CHANGELOG")).toBe("CHANGELOG");

    // ReDoS regression: 50k dots followed by non-dot must resolve in linear time (no regex backtracking)
    const startMs = performance.now();
    const longDots = `${".".repeat(50_000)}x`;
    expect(preserveFileExtension("report.pdf", longDots)).toBe(`${longDots}.pdf`);
    expect(performance.now() - startMs).toBeLessThan(100);
  });

  it("enforces strict ShareScope ancestry boundaries", () => {
    const rootId = "01937a8c-0000-7000-8000-000000000001";
    const rootPath = `/${rootId}/`;
    const childId = "01937a8c-0000-7000-8000-000000000002";
    const childPath = `/${rootId}/${childId}/`;
    const siblingId = "01937a8c-0000-7000-8000-000000000003";
    const siblingPath = `/${siblingId}/`;

    expect(
      isWithinMaterializedPath({
        rootId,
        rootPath,
        targetId: childId,
        targetPath: childPath,
      }),
    ).toBe(true);

    expect(
      isWithinMaterializedPath({
        rootId,
        rootPath,
        targetId: siblingId,
        targetPath: siblingPath,
      }),
    ).toBe(false);
  });

  it("rejects path traversal in StorageKeySchema", () => {
    expect(StorageKeySchema.safeParse("blobs/01937a8c-0000-7000-8000-000000000001").success).toBe(
      true,
    );
    expect(StorageKeySchema.safeParse("blobs/../secret.key").success).toBe(false);
  });
});

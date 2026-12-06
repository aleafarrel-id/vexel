import { describe, expect, it } from "bun:test";
import type { ShareDto } from "@vexel/shared/core";
import {
  formatNodePathLabel,
  formatNodeTypeLabel,
  formatShareAccessSummary,
} from "../features/drive/browser/details-meta";

describe("DriveDetailsPane metadata helpers", () => {
  it("formats folder and file type labels cleanly", () => {
    expect(formatNodeTypeLabel({ type: "FOLDER", name: "Docs", mimeType: null })).toBe("Folder");
    expect(
      formatNodeTypeLabel({
        type: "FILE",
        name: "Sertifikat.pdf",
        mimeType: "application/pdf",
      }),
    ).toBe("PDF File");
    expect(
      formatNodeTypeLabel({
        type: "FILE",
        name: "unknownfile",
        mimeType: null,
      }),
    ).toBe("File");
  });

  it("constructs breadcrumb and destination paths accurately", () => {
    expect(
      formatNodePathLabel({
        node: { name: "Cert.pdf" },
        destination: { id: "my-files", label: "My Files" },
        breadcrumbs: [
          { id: "1", name: "Documents" },
          { id: "2", name: "Mahasiswa" },
        ],
        isSearchActive: false,
      }),
    ).toBe("My Files > Documents > Mahasiswa > Cert.pdf");

    expect(
      formatNodePathLabel({
        node: { name: "Cert.pdf" },
        destination: { id: "my-files", label: "My Files" },
        breadcrumbs: [{ id: "1", name: "Documents" }],
        isSearchActive: true,
      }),
    ).toBe("My Files > Search > Cert.pdf");
  });

  it("summarizes private, direct-link, inherited, and trashed share states", () => {
    const now = 1_800_000_000_000;
    expect(formatShareAccessSummary({ isShared: false }, false, undefined, now)).toEqual({
      headline: "This item is not shared",
      detail: "Private - only you can access it.",
    });

    expect(formatShareAccessSummary({ isShared: true }, true, undefined, now).headline).toBe(
      "Access paused in Trash",
    );

    expect(formatShareAccessSummary({ isShared: true }, false, [], now).headline).toBe(
      "Shared via parent folder",
    );

    const activeShare: ShareDto = {
      id: "s1",
      token: "tok",
      nodeId: "n1",
      permission: "VIEWER",
      requiresPassword: true,
      expiresAt: now + 86_400_000,
      allowDownload: false,
      downloadCount: 0,
      maxDownloads: 5,
      createdAt: now,
    };
    const direct = formatShareAccessSummary({ isShared: true }, false, [activeShare], now);
    expect(direct.headline).toBe("Anyone with the link");
    expect(direct.detail).toContain("Can view");
    expect(direct.detail).toContain("Downloads off");
    expect(direct.detail).toContain("Password protected");
  });
});

import { describe, expect, test } from "bun:test";
import type { ShareDto } from "@vexel/shared/core";
import {
  buildCreateSharePayload,
  buildShareLinkUrl,
  buildUpdateSharePayload,
  createInitialShareDraft,
  getShareStateLabel,
  parseMaxDownloads,
  resolveExpiryTimestamp,
  sortOwnerShares,
  validateShareDraft,
} from "../features/share/share-form";

const NOW_MS = 1_770_000_000_000;

function makeShare(overrides: Partial<ShareDto> = {}): ShareDto {
  return {
    id: "01950000-0000-7000-8000-000000000001",
    token: "abc123XYZ",
    nodeId: "01950000-0000-7000-8000-000000000099",
    permission: "VIEWER",
    allowDownload: true,
    requiresPassword: false,
    expiresAt: null,
    maxDownloads: null,
    downloadCount: 0,
    createdAt: NOW_MS - 10_000,
    ...overrides,
  };
}

describe("share-form helpers", () => {
  test("buildShareLinkUrl builds encoded public share URLs", () => {
    expect(buildShareLinkUrl("tok_123", "https://drive.example.com")).toBe(
      "https://drive.example.com/s/tok_123",
    );
  });

  test("resolveExpiryTimestamp maps presets cleanly", () => {
    expect(resolveExpiryTimestamp("keep", NOW_MS)).toBeUndefined();
    expect(resolveExpiryTimestamp("never", NOW_MS)).toBeNull();
    expect(resolveExpiryTimestamp("24h", NOW_MS)).toBe(NOW_MS + 24 * 60 * 60 * 1000);
    expect(resolveExpiryTimestamp("7d", NOW_MS)).toBe(NOW_MS + 7 * 24 * 60 * 60 * 1000);
    expect(resolveExpiryTimestamp("30d", NOW_MS)).toBe(NOW_MS + 30 * 24 * 60 * 60 * 1000);
  });

  test("parseMaxDownloads validates positive integer bounds", () => {
    expect(parseMaxDownloads("10")).toBe(10);
    expect(parseMaxDownloads(" 1 ")).toBe(1);
    expect(parseMaxDownloads("0")).toBeNull();
    expect(parseMaxDownloads("-5")).toBeNull();
    expect(parseMaxDownloads("abc")).toBeNull();
    expect(parseMaxDownloads("1000001")).toBeNull();
  });

  test("validateShareDraft requires a password only when newly enabling protection", () => {
    const newDraft = {
      ...createInitialShareDraft(null, false),
      hasPassword: true,
      passwordInput: "   ",
    };
    expect(validateShareDraft(newDraft, null)).toBe(
      "Enter a password or turn off password protection.",
    );

    const existingProtected = makeShare({ requiresPassword: true });
    const existingDraft = createInitialShareDraft(existingProtected, false);
    expect(validateShareDraft(existingDraft, existingProtected)).toBeNull();

    const invalidLimitDraft = {
      ...createInitialShareDraft(null, false),
      hasDownloadLimit: true,
      maxDownloadsInput: "0",
    };
    expect(validateShareDraft(invalidLimitDraft, null)).toBe(
      "Enter a valid download limit (1 or higher).",
    );
  });

  test("buildCreateSharePayload forces VIEWER on single files and attaches optional fields", () => {
    const draft = {
      permission: "EDITOR" as const,
      allowDownload: false,
      expiryPreset: "7d" as const,
      hasPassword: true,
      passwordInput: "  secret123  ",
      hasDownloadLimit: true,
      maxDownloadsInput: "25",
    };

    const filePayload = buildCreateSharePayload("node-file", draft, false, NOW_MS);
    expect(filePayload).toEqual({
      nodeId: "node-file",
      permission: "VIEWER",
      allowDownload: false,
      password: "secret123",
      expiresAt: NOW_MS + 7 * 24 * 60 * 60 * 1000,
      maxDownloads: 25,
    });

    const folderPayload = buildCreateSharePayload("node-folder", draft, true, NOW_MS);
    expect(folderPayload.permission).toBe("EDITOR");
  });

  test("buildUpdateSharePayload returns null when unchanged and minimal diff when modified", () => {
    const existing = makeShare({
      permission: "VIEWER",
      allowDownload: true,
      requiresPassword: true,
      expiresAt: NOW_MS + 86_400_000,
      maxDownloads: 5,
    });

    const initialDraft = createInitialShareDraft(existing, true);
    expect(buildUpdateSharePayload(existing, initialDraft, true, NOW_MS)).toBeNull();

    const clearedDraft = {
      ...initialDraft,
      permission: "EDITOR" as const,
      allowDownload: false,
      expiryPreset: "never" as const,
      hasPassword: false,
      hasDownloadLimit: false,
    };
    expect(buildUpdateSharePayload(existing, clearedDraft, true, NOW_MS)).toEqual({
      permission: "EDITOR",
      allowDownload: false,
      expiresAt: null,
      password: null,
      maxDownloads: null,
    });
  });

  test("getShareStateLabel distinguishes active, expired, and download-capped links", () => {
    expect(getShareStateLabel(makeShare(), NOW_MS)).toEqual({
      label: "Active",
      tone: "active",
    });
    expect(getShareStateLabel(makeShare({ expiresAt: NOW_MS - 1 }), NOW_MS)).toEqual({
      label: "Expired",
      tone: "inactive",
    });
    expect(getShareStateLabel(makeShare({ maxDownloads: 3, downloadCount: 3 }), NOW_MS)).toEqual({
      label: "Download limit reached",
      tone: "inactive",
    });
    expect(
      getShareStateLabel(
        makeShare({
          node: {
            id: "01950000-0000-7000-8000-000000000099",
            parentId: null,
            name: "Deleted.pdf",
            type: "FILE",
            size: 128,
            mimeType: "application/pdf",
            thumbnailStatus: "NONE",
            deletedAt: NOW_MS - 500,
          },
        }),
        NOW_MS,
      ),
    ).toEqual({
      label: "In Trash",
      tone: "inactive",
    });
  });

  test("sortOwnerShares sorts deterministically by name, downloads, expiry, and creation date", () => {
    const shares: ShareDto[] = [
      makeShare({
        id: "s1",
        downloadCount: 2,
        expiresAt: null,
        createdAt: 100,
        node: {
          id: "n1",
          parentId: null,
          name: "Zebra.pdf",
          type: "FILE",
          size: 10,
          mimeType: "application/pdf",
          thumbnailStatus: "NONE",
          deletedAt: null,
        },
      }),
      makeShare({
        id: "s2",
        downloadCount: 9,
        expiresAt: NOW_MS + 1000,
        createdAt: 300,
        node: {
          id: "n2",
          parentId: null,
          name: "Alpha",
          type: "FOLDER",
          size: 0,
          mimeType: null,
          thumbnailStatus: "NONE",
          deletedAt: null,
        },
      }),
    ];

    expect(sortOwnerShares(shares, "name", "asc").map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(sortOwnerShares(shares, "downloads", "desc").map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(sortOwnerShares(shares, "expiresAt", "asc").map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(sortOwnerShares(shares, "createdAt", "desc").map((s) => s.id)).toEqual(["s2", "s1"]);
  });
});

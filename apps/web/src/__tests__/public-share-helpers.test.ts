import { describe, expect, test } from "bun:test";
import type { NodeDto } from "@vexel/shared/core";
import {
  classifyPublicShareError,
  sortGuestNodes,
} from "../features/public-share/public-share-helpers";
import { ApiClientError } from "../lib/api-client";
import {
  getPublicShareContentUrl,
  getPublicShareDownloadUrl,
  getPublicShareThumbnailUrl,
} from "../lib/queries/public-share.queries";

function makeNode(
  overrides: Partial<NodeDto> & { readonly id: string; readonly name: string },
): NodeDto {
  return {
    parentId: null,
    type: "FILE",
    size: 100,
    mimeType: "text/plain",
    thumbnailStatus: "NONE",
    isStarred: false,
    isShared: true,
    deletedAt: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("public-share helpers", () => {
  test("builds encoded public share content, download, and thumbnail URLs", () => {
    expect(getPublicShareContentUrl("tok_1", "node-1")).toBe("/api/s/tok_1/nodes/node-1/content");
    expect(getPublicShareContentUrl("tok_1", "node-1", { proxy: true })).toBe(
      "/api/s/tok_1/nodes/node-1/content?proxy=1",
    );
    expect(getPublicShareDownloadUrl("tok_1", "node-1")).toBe(
      "/api/s/tok_1/nodes/node-1/content?download=1",
    );
    expect(getPublicShareThumbnailUrl("tok_1", "node-1")).toBe(
      "/api/s/tok_1/nodes/node-1/thumbnail",
    );
  });

  test("classifies SHARE_NOT_FOUND, SHARE_EXPIRED, SHARE_DOWNLOAD_LIMIT_REACHED, and network errors", () => {
    expect(
      classifyPublicShareError(new ApiClientError("Not found", "SHARE_NOT_FOUND", 404)).kind,
    ).toBe("not-found");
    expect(classifyPublicShareError(new ApiClientError("Expired", "SHARE_EXPIRED", 410)).kind).toBe(
      "expired",
    );
    expect(
      classifyPublicShareError(
        new ApiClientError("Limit reached", "SHARE_DOWNLOAD_LIMIT_REACHED", 410),
      ).kind,
    ).toBe("download-limit");
    const generic = classifyPublicShareError(new Error("Offline"));
    expect(generic.kind).toBe("error");
    expect(generic.canRetry).toBe(true);
  });

  test("sortGuestNodes always groups folders before files and respects sort field & direction", () => {
    const items: NodeDto[] = [
      makeNode({ id: "1", name: "zebra.txt", type: "FILE", size: 500 }),
      makeNode({ id: "2", name: "Beta", type: "FOLDER", size: 0 }),
      makeNode({ id: "3", name: "alpha.txt", type: "FILE", size: 100 }),
      makeNode({ id: "4", name: "alpha", type: "FOLDER", size: 0 }),
    ];

    expect(sortGuestNodes(items, "name", "asc").map((n) => n.name)).toEqual([
      "alpha",
      "Beta",
      "alpha.txt",
      "zebra.txt",
    ]);
    expect(sortGuestNodes(items, "size", "desc").map((n) => n.name)).toEqual([
      "Beta",
      "alpha",
      "zebra.txt",
      "alpha.txt",
    ]);
  });

  test("sortGuestNodes sorts numbered folders and files in natural order (1, 2, ..., 10)", () => {
    const items: NodeDto[] = [
      makeNode({ id: "1", name: "Tugas 10", type: "FOLDER" }),
      makeNode({ id: "2", name: "Tugas 2", type: "FOLDER" }),
      makeNode({ id: "3", name: "Tugas 1", type: "FOLDER" }),
      makeNode({ id: "4", name: "UTS", type: "FOLDER" }),
      makeNode({ id: "5", name: "Tugas 9", type: "FOLDER" }),
    ];

    expect(sortGuestNodes(items, "name", "asc").map((n) => n.name)).toEqual([
      "Tugas 1",
      "Tugas 2",
      "Tugas 9",
      "Tugas 10",
      "UTS",
    ]);
    expect(sortGuestNodes(items, "name", "desc").map((n) => n.name)).toEqual([
      "UTS",
      "Tugas 10",
      "Tugas 9",
      "Tugas 2",
      "Tugas 1",
    ]);
  });
});

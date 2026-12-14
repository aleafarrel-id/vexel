import { describe, expect, it } from "bun:test";
import type { ArchiveEntryDto } from "@vexel/shared/core";
import {
  buildArchiveFolderIndex,
  filterArchiveFiles,
  getArchiveBreadcrumbs,
} from "../features/preview/archive/archive-tree";

function makeEntry(overrides: Partial<ArchiveEntryDto> & { path: string }): ArchiveEntryDto {
  const parts = overrides.path.split("/");
  const name = parts[parts.length - 1] ?? overrides.path;
  const parentPath = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
  return {
    name,
    parentPath,
    isDirectory: false,
    isSymlink: false,
    size: 100,
    compressedSize: 50,
    isEncrypted: false,
    extractable: true,
    lastModified: null,
    ...overrides,
  };
}

describe("archive-tree virtual folder index", () => {
  it("synthesizes implicit parent folders when archives omit explicit directory entries", () => {
    const index = buildArchiveFolderIndex([
      makeEntry({ path: "src/components/App.tsx", size: 400 }),
      makeEntry({ path: "src/index.ts", size: 100 }),
      makeEntry({ path: "README.md", size: 50 }),
    ]);

    const rootRows = index.childrenByFolder.get("") ?? [];
    expect(
      rootRows.map((r) => (r.kind === "folder" ? `dir:${r.path}` : `file:${r.entry.path}`)),
    ).toEqual(["dir:src", "file:README.md"]);

    const srcFolder = rootRows[0];
    expect(srcFolder?.kind).toBe("folder");
    if (srcFolder?.kind === "folder") {
      expect(srcFolder.itemCount).toBe(2);
      expect(srcFolder.totalSize).toBe(500);
    }

    const srcRows = index.childrenByFolder.get("src") ?? [];
    expect(
      srcRows.map((r) => (r.kind === "folder" ? `dir:${r.path}` : `file:${r.entry.path}`)),
    ).toEqual(["dir:src/components", "file:src/index.ts"]);

    const compRows = index.childrenByFolder.get("src/components") ?? [];
    expect(compRows).toHaveLength(1);
    expect(compRows[0]?.kind === "file" ? compRows[0].entry.name : "").toBe("App.tsx");
  });

  it("builds breadcrumbs and filters files case-insensitively", () => {
    expect(getArchiveBreadcrumbs("src/components", "bundle.zip")).toEqual([
      { label: "bundle.zip", path: "" },
      { label: "src", path: "src" },
      { label: "components", path: "src/components" },
    ]);

    const index = buildArchiveFolderIndex([
      makeEntry({ path: "docs/Guide.md" }),
      makeEntry({ path: "src/App.tsx" }),
    ]);
    const matches = filterArchiveFiles(index.allFiles, "guide");
    expect(matches.map((m) => m.entry.path)).toEqual(["docs/Guide.md"]);
  });

  it("hides macOS __MACOSX resource fork metadata from the virtual folder tree", () => {
    const index = buildArchiveFolderIndex([
      makeEntry({ path: "__MACOSX", isDirectory: true }),
      makeEntry({ path: "__MACOSX/._README.md", size: 212 }),
      makeEntry({ path: "__MACOSX/docs/._Guide.md", size: 212 }),
      makeEntry({ path: "README.md", size: 50 }),
      makeEntry({ path: "docs/Guide.md", size: 100 }),
    ]);

    const rootRows = index.childrenByFolder.get("") ?? [];
    expect(
      rootRows.map((r) => (r.kind === "folder" ? `dir:${r.path}` : `file:${r.entry.path}`)),
    ).toEqual(["dir:docs", "file:README.md"]);
    expect(index.allFiles.map((f) => f.path)).toEqual(["docs/Guide.md", "README.md"]);
  });
});

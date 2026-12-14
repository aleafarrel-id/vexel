import type { ArchiveEntryDto } from "@vexel/shared/core";

export interface ArchiveFolderRow {
  readonly kind: "folder";
  readonly path: string;
  readonly name: string;
  readonly parentPath: string;
  readonly itemCount: number;
  readonly totalSize: number;
}

export interface ArchiveFileRow {
  readonly kind: "file";
  readonly entry: ArchiveEntryDto;
}

export type ArchiveDisplayRow = ArchiveFolderRow | ArchiveFileRow;

export interface ArchiveFolderIndex {
  /** Direct children (folders first, then files) keyed by normalized folder path (`""` for root). */
  readonly childrenByFolder: ReadonlyMap<string, readonly ArchiveDisplayRow[]>;
  /** All file entries across the archive (used for instant client-side search). */
  readonly allFiles: readonly ArchiveEntryDto[];
}

export interface ArchiveBreadcrumbSegment {
  readonly label: string;
  readonly path: string;
}

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Builds an O(n) virtual folder index from flat archive entries.
 * Automatically synthesizes missing parent directories when archives omit explicit folder entries.
 */
export function buildArchiveFolderIndex(entries: readonly ArchiveEntryDto[]): ArchiveFolderIndex {
  const folderStats = new Map<
    string,
    { name: string; parentPath: string; itemCount: number; totalSize: number }
  >();
  const directFolderChildren = new Map<string, Set<string>>();
  const directFileChildren = new Map<string, ArchiveFileRow[]>();
  const allFiles: ArchiveEntryDto[] = [];

  const ensureFolderChain = (folderPath: string): void => {
    if (!folderPath) return;
    let current = folderPath;
    while (current) {
      if (folderStats.has(current)) {
        break;
      }
      const lastSlash = current.lastIndexOf("/");
      const parentPath = lastSlash >= 0 ? current.slice(0, lastSlash) : "";
      const name = lastSlash >= 0 ? current.slice(lastSlash + 1) : current;
      folderStats.set(current, {
        name,
        parentPath,
        itemCount: 0,
        totalSize: 0,
      });
      let siblings = directFolderChildren.get(parentPath);
      if (!siblings) {
        siblings = new Set<string>();
        directFolderChildren.set(parentPath, siblings);
      }
      siblings.add(current);
      current = parentPath;
    }
  };

  for (const entry of entries) {
    // Hide macOS Finder AppleDouble resource fork noise from the consumer file tree
    if (entry.path === "__MACOSX" || entry.path.startsWith("__MACOSX/")) {
      continue;
    }
    if (entry.isDirectory) {
      ensureFolderChain(entry.path);
      continue;
    }

    allFiles.push(entry);
    if (entry.parentPath) {
      ensureFolderChain(entry.parentPath);
    }

    let filesInParent = directFileChildren.get(entry.parentPath);
    if (!filesInParent) {
      filesInParent = [];
      directFileChildren.set(entry.parentPath, filesInParent);
    }
    filesInParent.push({ kind: "file", entry });

    // Propagate file count & uncompressed size up the virtual folder chain
    let ancestor = entry.parentPath;
    while (ancestor) {
      const stats = folderStats.get(ancestor);
      if (!stats) break;
      stats.itemCount += 1;
      stats.totalSize += entry.size;
      ancestor = stats.parentPath;
    }
  }

  const allParentPaths = new Set<string>([
    "",
    ...directFolderChildren.keys(),
    ...directFileChildren.keys(),
    ...folderStats.keys(),
  ]);

  const childrenByFolder = new Map<string, readonly ArchiveDisplayRow[]>();
  for (const folderPath of allParentPaths) {
    const subFolderPaths = [...(directFolderChildren.get(folderPath) ?? [])];
    const folderRows: ArchiveFolderRow[] = subFolderPaths
      .map((subPath) => {
        const stats = folderStats.get(subPath);
        if (!stats) return null;
        return {
          kind: "folder" as const,
          path: subPath,
          name: stats.name,
          parentPath: stats.parentPath,
          itemCount: stats.itemCount,
          totalSize: stats.totalSize,
        };
      })
      .filter((row): row is ArchiveFolderRow => row !== null)
      .sort((a, b) => naturalCollator.compare(a.name, b.name));

    const fileRows = [...(directFileChildren.get(folderPath) ?? [])].sort((a, b) =>
      naturalCollator.compare(a.entry.name, b.entry.name),
    );

    childrenByFolder.set(folderPath, [...folderRows, ...fileRows]);
  }

  allFiles.sort((a, b) => naturalCollator.compare(a.path, b.path));

  return { childrenByFolder, allFiles };
}

/**
 * Splits a normalized folder path into clickable breadcrumb segments starting at the archive root.
 */
export function getArchiveBreadcrumbs(
  currentPath: string,
  rootLabel = "Archive",
): ArchiveBreadcrumbSegment[] {
  const segments: ArchiveBreadcrumbSegment[] = [{ label: rootLabel, path: "" }];
  if (!currentPath) return segments;

  const parts = currentPath.split("/").filter(Boolean);
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    segments.push({ label: part, path: acc });
  }
  return segments;
}

/**
 * Filters archive file entries client-side by case-insensitive filename/path match.
 */
export function filterArchiveFiles(
  allFiles: readonly ArchiveEntryDto[],
  rawQuery: string,
): readonly ArchiveFileRow[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const matches: ArchiveFileRow[] = [];
  for (const entry of allFiles) {
    if (entry.name.toLowerCase().includes(query) || entry.path.toLowerCase().includes(query)) {
      matches.push({ kind: "file", entry });
    }
  }
  return matches;
}

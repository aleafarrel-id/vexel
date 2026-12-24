export const MAX_DROPPED_FILES = 5_000;
export const MAX_DROPPED_EMPTY_FOLDERS = 500;
export const MAX_DROPPED_DEPTH = 50;

const OS_JUNK_NAMES_LOWER = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

/**
 * Returns true for common OS metadata files that should not pollute uploaded folders.
 */
export function isOsJunkFileName(fileName: string): boolean {
  const trimmed = fileName.trim();
  const lower = trimmed.toLowerCase();
  if (OS_JUNK_NAMES_LOWER.has(lower)) return true;
  if (trimmed.startsWith("._")) return true;
  return false;
}

export interface DroppedFileItem {
  readonly file: File;
  readonly relativePath: string;
}

export interface ExtractedDroppedBatch {
  readonly files: DroppedFileItem[];
  readonly emptyFolders: string[][];
  readonly skippedJunkCount: number;
  readonly filesTruncated: boolean;
  readonly foldersTruncated: boolean;
  readonly depthTruncated: boolean;
  /** True when any file, empty-folder, or depth cap was hit. */
  readonly truncated: boolean;
}

interface WebkitFileEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitFileEntry[]) => void,
      error?: (err: unknown) => void,
    ) => void;
  };
}

interface TraversalState {
  readonly files: DroppedFileItem[];
  readonly emptyFolders: string[][];
  skippedJunkCount: number;
  filesTruncated: boolean;
  foldersTruncated: boolean;
  depthTruncated: boolean;
}

async function readEntryTree(
  entry: WebkitFileEntry,
  parentSegments: readonly string[],
  state: TraversalState,
  depth: number,
): Promise<{ readonly hasContent: boolean; readonly localTruncated: boolean }> {
  if (depth > MAX_DROPPED_DEPTH) {
    state.depthTruncated = true;
    return { hasContent: false, localTruncated: true };
  }

  if (entry.isFile && entry.file) {
    if (isOsJunkFileName(entry.name)) {
      state.skippedJunkCount += 1;
      return { hasContent: false, localTruncated: false };
    }
    if (state.files.length >= MAX_DROPPED_FILES) {
      state.filesTruncated = true;
      return { hasContent: false, localTruncated: true };
    }
    try {
      const file = await new Promise<File>((resolve, reject) => {
        entry.file?.(resolve, reject);
      });
      const relativePath =
        parentSegments.length > 0 ? `${parentSegments.join("/")}/${entry.name}` : entry.name;
      state.files.push({ file, relativePath });
      return { hasContent: true, localTruncated: false };
    } catch {
      // Skip unreadable file entry without aborting the rest of a dropped folder.
      return { hasContent: false, localTruncated: false };
    }
  }

  if (entry.isDirectory && entry.createReader) {
    const dirSegments = [...parentSegments, entry.name];
    const reader = entry.createReader();
    let hasContent = false;
    let localTruncated = false;
    let batch: WebkitFileEntry[];
    try {
      do {
        batch = await new Promise<WebkitFileEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        for (const child of batch) {
          if (state.files.length >= MAX_DROPPED_FILES) {
            state.filesTruncated = true;
            localTruncated = true;
            break;
          }
          const childRes = await readEntryTree(child, dirSegments, state, depth + 1);
          if (childRes.hasContent) {
            hasContent = true;
          }
          if (childRes.localTruncated) {
            localTruncated = true;
          }
        }
        if (state.filesTruncated && state.files.length >= MAX_DROPPED_FILES) {
          break;
        }
      } while (batch.length > 0);
    } catch {
      // Return any entries successfully collected before the directory read error.
    }

    if (!hasContent && !localTruncated && dirSegments.length <= MAX_DROPPED_DEPTH) {
      if (state.emptyFolders.length >= MAX_DROPPED_EMPTY_FOLDERS) {
        state.foldersTruncated = true;
        return { hasContent: false, localTruncated: true };
      }
      state.emptyFolders.push(dirSegments);
      return { hasContent: true, localTruncated: false };
    }
    return { hasContent, localTruncated };
  }

  return { hasContent: false, localTruncated: false };
}

/**
 * Extracts dropped files, empty nested directories, OS junk counts, and cap truncation
 * from a browser DragEvent. Must be called synchronously inside the `drop` handler
 * before `DataTransfer.items` clears.
 */
export async function extractDroppedBatch(
  dataTransfer: DataTransfer,
): Promise<ExtractedDroppedBatch> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: WebkitFileEntry[] = [];
  for (const item of items) {
    const maybeGetEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => WebkitFileEntry | null }
    ).webkitGetAsEntry;
    if (typeof maybeGetEntry === "function") {
      const entry = maybeGetEntry.call(item);
      if (entry) entries.push(entry);
    }
  }

  const state: TraversalState = {
    files: [],
    emptyFolders: [],
    skippedJunkCount: 0,
    filesTruncated: false,
    foldersTruncated: false,
    depthTruncated: false,
  };

  if (entries.length > 0) {
    for (const entry of entries) {
      if (state.files.length >= MAX_DROPPED_FILES) {
        state.filesTruncated = true;
        break;
      }
      await readEntryTree(entry, [], state, 1);
    }
    return {
      ...state,
      truncated: state.filesTruncated || state.foldersTruncated || state.depthTruncated,
    };
  }

  for (const file of Array.from(dataTransfer.files)) {
    if (isOsJunkFileName(file.name)) {
      state.skippedJunkCount += 1;
      continue;
    }
    if (state.files.length >= MAX_DROPPED_FILES) {
      state.filesTruncated = true;
      break;
    }
    state.files.push({
      file,
      relativePath: file.webkitRelativePath || file.name,
    });
  }

  return {
    ...state,
    truncated: state.filesTruncated || state.foldersTruncated || state.depthTruncated,
  };
}

/**
 * Backwards-compatible helper returning only the extracted non-junk files list.
 */
export async function extractDroppedItems(dataTransfer: DataTransfer): Promise<DroppedFileItem[]> {
  const batch = await extractDroppedBatch(dataTransfer);
  return batch.files;
}

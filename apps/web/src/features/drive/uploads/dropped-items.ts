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

async function readEntryTree(
  entry: WebkitFileEntry,
  prefix = "",
): Promise<Array<{ file: File; relativePath: string }>> {
  if (entry.isFile && entry.file) {
    try {
      const file = await new Promise<File>((resolve, reject) => {
        entry.file?.(resolve, reject);
      });
      return [{ file, relativePath: `${prefix}${entry.name}` }];
    } catch {
      // Skip unreadable file entry without aborting the rest of a dropped folder.
      return [];
    }
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const collected: Array<{ file: File; relativePath: string }> = [];
    let batch: WebkitFileEntry[];
    try {
      do {
        batch = await new Promise<WebkitFileEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        for (const child of batch) {
          const nested = await readEntryTree(child, `${prefix}${entry.name}/`);
          collected.push(...nested);
        }
      } while (batch.length > 0);
    } catch {
      // Return any entries successfully collected before the directory read error.
    }
    return collected;
  }
  return [];
}

/**
 * Extracts dropped files and nested directories from a browser DragEvent.
 * Must be called synchronously inside the `drop` handler before `DataTransfer.items` clears.
 */
export async function extractDroppedItems(
  dataTransfer: DataTransfer,
): Promise<Array<{ file: File; relativePath: string }>> {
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

  if (entries.length > 0) {
    const results: Array<{ file: File; relativePath: string }> = [];
    for (const entry of entries) {
      results.push(...(await readEntryTree(entry)));
    }
    return results;
  }

  return Array.from(dataTransfer.files).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}

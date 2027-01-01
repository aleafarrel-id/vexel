import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { NodeRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { ByteRange, StorageAdapter } from "../storage/adapter";

/** Maximum total file entries allowed in a single streaming ZIP archive request. */
export const MAX_ARCHIVE_FILES = 5_000;
/** Maximum total nodes (files + folders) loaded for a single streaming ZIP archive request. */
export const MAX_ARCHIVE_NODES = MAX_ARCHIVE_FILES + 5_000;
/** Maximum total estimated bytes allowed in a single streaming folder-ZIP download (10 GiB). */
export const MAX_ARCHIVE_ESTIMATED_BYTES = 10 * 1024 * 1024 * 1024;
/** Bounded per-container concurrency cap for on-the-fly folder ZIP downloads. */
const MAX_CONCURRENT_ZIP_DOWNLOADS = 4;
let activeZipDownloads = 0;

/**
 * Parses an HTTP `Range: bytes=start-end` header per RFC 9110 §14.1.2.
 * Multi-range headers (`bytes=0-10, 20-30`) return `null` so callers serve `200 OK`
 * full content per RFC 9110 §14.1.2/§14.2 rather than failing with `416`.
 */
export function parseHttpByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
): ByteRange | null {
  if (!rangeHeader) return null;
  const trimmedHeader = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmedHeader)) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Unsupported range unit.", { totalSize });
  }
  const spec = trimmedHeader.slice("bytes=".length).trim();
  // RFC 9110 §14.1.2: servers that do not support multipart/byteranges MAY ignore multi-range
  // headers and respond with the full representation (`200 OK`).
  if (spec.includes(",")) {
    return null;
  }
  if (totalSize <= 0) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Cannot slice an empty file.", { totalSize });
  }

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Malformed Range header.", { totalSize });
  }

  const [, startStr = "", endStr = ""] = match;
  if (startStr === "" && endStr === "") {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Empty byte range.", { totalSize });
  }

  if (startStr === "") {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Invalid suffix byte range.", { totalSize });
    }
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  const end = endStr === "" ? totalSize - 1 : Math.min(Number.parseInt(endStr, 10), totalSize - 1);

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Requested byte range is out of bounds.", {
      totalSize,
    });
  }

  return { start, end };
}

function isCompressibleMime(mimeType: string | null): boolean {
  if (!mimeType) return false;
  return (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType === "image/svg+xml"
  );
}

/**
 * Formats a collision-resistant, cross-OS-safe UTC timestamped filename for
 * multi-item ZIP archive downloads (e.g. `Vexel-2026-12-14_075227Z.zip`).
 */
export function formatMultiItemArchiveFileName(now: Date = new Date()): string {
  const yyyy = String(now.getUTCFullYear()).padStart(4, "0");
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const min = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  return `Vexel-${yyyy}-${mm}-${dd}_${hh}${min}${ss}Z.zip`;
}

export interface ArchiveZipStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly archiveFileName: string;
  readonly estimatedBytes: number;
  readonly fileCount: number;
}

function disambiguateArchiveName(
  usedLowerNames: Set<string>,
  rawName: string,
  isFolder: boolean,
): string {
  const initialLower = rawName.normalize("NFC").toLowerCase();
  if (!usedLowerNames.has(initialLower)) {
    usedLowerNames.add(initialLower);
    return rawName;
  }

  const lastDot = isFolder ? -1 : rawName.lastIndexOf(".");
  const hasExt = lastDot > 0 && lastDot < rawName.length - 1;
  const stem = hasExt ? rawName.slice(0, lastDot) : rawName;
  const ext = hasExt ? rawName.slice(lastDot) : "";

  for (let attempt = 2; attempt <= 10_000; attempt += 1) {
    const candidate = `${stem} (${attempt})${ext}`;
    const lower = candidate.normalize("NFC").toLowerCase();
    if (!usedLowerNames.has(lower)) {
      usedLowerNames.add(lower);
      return candidate;
    }
  }

  const fallback = `${stem} (${Bun.randomUUIDv7().slice(-6)})${ext}`;
  usedLowerNames.add(fallback.normalize("NFC").toLowerCase());
  return fallback;
}

/**
 * Validates archive size/count caps before incrementing share download counters or
 * starting storage streams.
 */
export function validateArchiveSubtreeLimits(allSubtreeNodes: readonly NodeRow[]): {
  readonly fileCount: number;
  readonly estimatedBytes: number;
} {
  if (allSubtreeNodes.length > MAX_ARCHIVE_NODES) {
    throw new AppError(
      "VALIDATION_ERROR",
      400,
      `Archive exceeds the maximum limit of ${MAX_ARCHIVE_NODES} items.`,
    );
  }
  const fileEntries = allSubtreeNodes.filter(
    (n): n is NodeRow & { storageKey: string } => n.type === "FILE" && n.storageKey !== null,
  );
  if (fileEntries.length > MAX_ARCHIVE_FILES) {
    throw new AppError(
      "VALIDATION_ERROR",
      400,
      `Archive exceeds the maximum limit of ${MAX_ARCHIVE_FILES} files.`,
    );
  }
  const estimatedBytes = fileEntries.reduce((sum, entry) => sum + Math.max(0, entry.size), 0);
  if (estimatedBytes > MAX_ARCHIVE_ESTIMATED_BYTES) {
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      413,
      "Selected items exceed the maximum folder ZIP download size.",
    );
  }
  return { fileCount: fileEntries.length, estimatedBytes };
}

/**
 * Streams an on-the-fly ZIP archive from a pre-validated list of root nodes and
 * their active subtree descendants without buffering full files in memory.
 */
export function buildArchiveZipStream(params: {
  readonly storage: StorageAdapter;
  readonly selectedRoots: readonly NodeRow[];
  readonly allSubtreeNodes: readonly NodeRow[];
  readonly signal?: AbortSignal | undefined;
}): ArchiveZipStreamResult {
  const { storage, selectedRoots, allSubtreeNodes, signal } = params;
  validateArchiveSubtreeLimits(allSubtreeNodes);

  const byId = new Map(allSubtreeNodes.map((n) => [n.id, n]));
  // Deduplicate selected roots so descendants of an already-selected folder are not top-level roots
  const sortedRoots = [...selectedRoots].sort((a, b) => a.path.length - b.path.length);
  const topLevelRoots: NodeRow[] = [];
  for (const candidate of sortedRoots) {
    const covered = topLevelRoots.some(
      (existing) => existing.type === "FOLDER" && candidate.path.startsWith(existing.path),
    );
    if (!covered) {
      topLevelRoots.push(candidate);
    }
  }
  const selectedSet = new Set(topLevelRoots.map((n) => n.id));

  // Disambiguate colliding top-level names case-insensitively (resolves both `Notes.txt` vs
  // `notes.txt` and file `docs` vs folder `docs/` collisions cleanly without hex prefixes).
  const usedTopLevelLower = new Set<string>();
  const topLevelNameById = new Map<string, string>();
  for (const root of topLevelRoots) {
    const safeName = disambiguateArchiveName(usedTopLevelLower, root.name, root.type === "FOLDER");
    topLevelNameById.set(root.id, safeName);
  }

  // Resolve each node's relative archive path from its highest selected ancestor
  const resolveArchiveEntryPath = (node: NodeRow): string => {
    const segments = node.path.split("/").filter((s) => s.length > 0);
    let startIdx = 0;
    for (let i = 0; i < segments.length; i += 1) {
      const segId = segments[i];
      if (segId && selectedSet.has(segId)) {
        startIdx = i;
        break;
      }
    }
    const names = segments.slice(startIdx).map((id, idx) => {
      if (idx === 0) {
        return topLevelNameById.get(id) ?? byId.get(id)?.name ?? id;
      }
      return byId.get(id)?.name ?? id;
    });
    return names.join("/");
  };

  const fileEntries = allSubtreeNodes.filter(
    (n): n is NodeRow & { storageKey: string } => n.type === "FILE" && n.storageKey !== null,
  );
  // Preserve empty folders (folders with no child nodes in the archive subtree)
  const parentIdsWithChildren = new Set<string>();
  for (const node of allSubtreeNodes) {
    if (node.parentId) parentIdsWithChildren.add(node.parentId);
  }
  const emptyFolderEntries = allSubtreeNodes.filter(
    (n) => n.type === "FOLDER" && !parentIdsWithChildren.has(n.id),
  );

  const archiveFileName =
    selectedRoots.length === 1 && selectedRoots[0]
      ? `${selectedRoots[0].name}.zip`
      : formatMultiItemArchiveFileName();
  const estimatedBytes = fileEntries.reduce((sum, entry) => sum + Math.max(0, entry.size), 0);
  if (activeZipDownloads >= MAX_CONCURRENT_ZIP_DOWNLOADS) {
    throw new AppError(
      "ARCHIVE_BUSY",
      503,
      "Too many folder downloads are in progress. Please try again shortly.",
      { retryAfterSec: 5 },
    );
  }
  activeZipDownloads += 1;
  let slotReleased = false;
  let pullStarted = false;
  let unreadWatchdog: ReturnType<typeof setTimeout> | null = null;
  let onExternalAbort: (() => void) | null = null;

  const releaseSlot = () => {
    if (unreadWatchdog) {
      clearTimeout(unreadWatchdog);
      unreadWatchdog = null;
    }
    if (signal && onExternalAbort) {
      signal.removeEventListener("abort", onExternalAbort);
      onExternalAbort = null;
    }
    if (slotReleased) return;
    slotReleased = true;
    activeZipDownloads = Math.max(0, activeZipDownloads - 1);
  };

  const fileCount = fileEntries.length;

  let streamAborted = false;
  let activeReader: { cancel(reason?: unknown): Promise<void> } | null = null;
  let resumePull: (() => void) | null = null;

  const wakePull = () => {
    if (resumePull) {
      const wake = resumePull;
      resumePull = null;
      wake();
    }
  };

  const stopProducer = (
    controller?: ReadableStreamDefaultController<Uint8Array>,
    err?: unknown,
  ) => {
    if (!streamAborted) {
      streamAborted = true;
    }
    releaseSlot();
    wakePull();
    const readerToCancel = activeReader;
    activeReader = null;
    if (readerToCancel) {
      void readerToCancel.cancel().catch(() => undefined);
    }
    if (controller && err !== undefined) {
      try {
        controller.error(err);
      } catch {
        // stream already closed or errored
      }
    }
  };

  const waitForBackpressure = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (streamAborted || (controller.desiredSize !== null && controller.desiredSize > 0)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      resumePull = resolve;
    });
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onExternalAbort = () => stopProducer();
      if (signal) {
        if (signal.aborted) {
          stopProducer();
          return;
        }
        signal.addEventListener("abort", onExternalAbort, { once: true });
      }
      // Safety net: release the ZIP concurrency slot if a caller never reads or cancels the stream.
      unreadWatchdog = setTimeout(() => {
        if (!pullStarted) {
          stopProducer();
        }
      }, 30_000);
      unreadWatchdog.unref?.();

      // Run producer asynchronously so `start()` returns immediately and Web Streams
      // invokes `pull()` whenever the consumer drains queued chunks (prevents deadlock).
      const zip = new Zip((err, chunk, final) => {
        if (streamAborted) return;
        if (err) {
          stopProducer(controller, err);
          return;
        }
        if (chunk.byteLength > 0) {
          try {
            controller.enqueue(chunk);
          } catch {
            stopProducer();
            return;
          }
        }
        if (final) {
          releaseSlot();
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      });

      void (async () => {
        try {
          const usedEntryNamesLower = new Set<string>();
          const usedDirPrefixesLower = new Set<string>();

          const registerDirPrefixes = (entryPath: string) => {
            const parts = entryPath.split("/");
            let prefix = "";
            for (let i = 0; i < parts.length - 1; i += 1) {
              prefix = prefix ? `${prefix}/${parts[i]}` : (parts[i] ?? "");
              if (prefix) usedDirPrefixesLower.add(prefix.normalize("NFC").toLowerCase());
            }
          };

          /**
           * Compensate for fflate's local-TZ DOS header getters so emitted DOS timestamps
           * represent exact UTC wall-clock time matching `decodeDosDateTime` (`Date.UTC`).
           */
          const toFflateUtcMtime = (epochMs: number): Date => {
            const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
            const d = new Date(safeMs);
            return new Date(safeMs + d.getTimezoneOffset() * 60_000);
          };

          for (const folderNode of emptyFolderEntries) {
            if (streamAborted) break;
            const rawDirPath = resolveArchiveEntryPath(folderNode).replace(/\/+$/, "");
            if (!rawDirPath) continue;
            const lower = rawDirPath.normalize("NFC").toLowerCase();
            if (usedEntryNamesLower.has(lower) || usedDirPrefixesLower.has(lower)) continue;
            usedDirPrefixesLower.add(lower);
            registerDirPrefixes(`${rawDirPath}/_`);
            const dirEntry = new ZipPassThrough(`${rawDirPath}/`);
            dirEntry.mtime = toFflateUtcMtime(folderNode.updatedAt);
            zip.add(dirEntry);
            dirEntry.push(new Uint8Array(0), true);
          }

          for (const fileNode of fileEntries) {
            if (streamAborted) break;

            let entryPath = resolveArchiveEntryPath(fileNode);
            let lower = entryPath.normalize("NFC").toLowerCase();
            if (usedEntryNamesLower.has(lower) || usedDirPrefixesLower.has(lower)) {
              const slashIdx = entryPath.lastIndexOf("/");
              const dirPart = slashIdx >= 0 ? entryPath.slice(0, slashIdx + 1) : "";
              const basePart = slashIdx >= 0 ? entryPath.slice(slashIdx + 1) : entryPath;
              const combinedUsed = new Set<string>([
                ...usedEntryNamesLower,
                ...usedDirPrefixesLower,
              ]);
              const lastDot = basePart.lastIndexOf(".");
              const hasExt = lastDot > 0 && lastDot < basePart.length - 1;
              const stem = hasExt ? basePart.slice(0, lastDot) : basePart;
              const ext = hasExt ? basePart.slice(lastDot) : "";
              for (let attempt = 2; attempt <= 10_000; attempt += 1) {
                const candidate = `${dirPart}${stem} (${attempt})${ext}`;
                const candidateLower = candidate.normalize("NFC").toLowerCase();
                if (!combinedUsed.has(candidateLower)) {
                  entryPath = candidate;
                  lower = candidateLower;
                  break;
                }
              }
            }
            usedEntryNamesLower.add(lower);
            registerDirPrefixes(entryPath);

            const zipEntry = isCompressibleMime(fileNode.mimeType)
              ? new ZipDeflate(entryPath, { level: 6 })
              : new ZipPassThrough(entryPath);
            zipEntry.mtime = toFflateUtcMtime(fileNode.updatedAt);

            zip.add(zipEntry);

            const { stream: fileStream } = await storage.getStream({
              key: fileNode.storageKey,
              knownSize: fileNode.size,
            });
            if (streamAborted) {
              await fileStream.cancel().catch(() => undefined);
              break;
            }

            const reader = fileStream.getReader();
            activeReader = reader;
            try {
              while (!streamAborted) {
                await waitForBackpressure(controller);
                if (streamAborted) break;
                const { done, value } = await reader.read();
                if (streamAborted) break;
                if (done) {
                  zipEntry.push(new Uint8Array(0), true);
                  break;
                }
                if (value && value.byteLength > 0) {
                  zipEntry.push(value, false);
                }
              }
            } finally {
              if (activeReader === reader) {
                activeReader = null;
              }
              try {
                reader.releaseLock();
              } catch {
                // already released
              }
            }
          }

          if (!streamAborted) {
            zip.end();
          }
        } catch (err) {
          stopProducer(controller, err);
        } finally {
          releaseSlot();
        }
      })();
    },
    pull() {
      pullStarted = true;
      if (unreadWatchdog) {
        clearTimeout(unreadWatchdog);
        unreadWatchdog = null;
      }
      wakePull();
    },
    async cancel() {
      const readerToCancel = activeReader;
      stopProducer();
      if (readerToCancel) {
        await readerToCancel.cancel().catch(() => undefined);
      }
    },
  });

  return { stream, archiveFileName, estimatedBytes, fileCount };
}

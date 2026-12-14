import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { NodeRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { ByteRange, StorageAdapter } from "../storage/adapter";

/** Maximum total file entries allowed in a single streaming ZIP archive request. */
export const MAX_ARCHIVE_FILES = 5_000;
/** Maximum total estimated bytes allowed in a single streaming folder-ZIP download (10 GiB). */
export const MAX_ARCHIVE_ESTIMATED_BYTES = 10 * 1024 * 1024 * 1024;
/** Bounded per-container concurrency cap for on-the-fly folder ZIP downloads. */
const MAX_CONCURRENT_ZIP_DOWNLOADS = 4;
let activeZipDownloads = 0;

/**
 * Parses an HTTP `Range: bytes=start-end` header per RFC 9110 §14.1.2.
 */
export function parseHttpByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
): ByteRange | null {
  if (!rangeHeader) return null;
  if (!rangeHeader.startsWith("bytes=")) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Unsupported range unit.", { totalSize });
  }
  if (totalSize <= 0) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Cannot slice an empty file.", { totalSize });
  }

  const spec = rangeHeader.slice("bytes=".length).trim();
  // Reject multi-part ranges to keep streaming deterministic and simple
  if (spec.includes(",")) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Multipart byte ranges are not supported.", {
      totalSize,
    });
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

/**
 * Streams an on-the-fly ZIP archive from a pre-validated list of root nodes and
 * their active subtree descendants without buffering full files in memory.
 */
export function buildArchiveZipStream(params: {
  readonly storage: StorageAdapter;
  readonly selectedRoots: readonly NodeRow[];
  readonly allSubtreeNodes: readonly NodeRow[];
}): ArchiveZipStreamResult {
  const { storage, selectedRoots, allSubtreeNodes } = params;
  const byId = new Map(allSubtreeNodes.map((n) => [n.id, n]));
  const selectedSet = new Set(selectedRoots.map((n) => n.id));

  // Resolve each node's relative archive path from the highest selected ancestor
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
    const names = segments.slice(startIdx).map((id) => byId.get(id)?.name ?? id);
    return names.join("/");
  };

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

  const archiveFileName =
    selectedRoots.length === 1 && selectedRoots[0]
      ? `${selectedRoots[0].name}.zip`
      : formatMultiItemArchiveFileName();
  const estimatedBytes = fileEntries.reduce((sum, entry) => sum + Math.max(0, entry.size), 0);
  if (estimatedBytes > MAX_ARCHIVE_ESTIMATED_BYTES) {
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      413,
      "Selected items exceed the maximum folder ZIP download size.",
    );
  }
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
  const releaseSlot = () => {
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
          const usedEntryNames = new Set<string>();

          for (const fileNode of fileEntries) {
            if (streamAborted) break;

            let entryPath = resolveArchiveEntryPath(fileNode);
            if (usedEntryNames.has(entryPath)) {
              entryPath = `${fileNode.id.slice(-6)}_${entryPath}`;
            }
            usedEntryNames.add(entryPath);

            const zipEntry = isCompressibleMime(fileNode.mimeType)
              ? new ZipDeflate(entryPath, { level: 6 })
              : new ZipPassThrough(entryPath);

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

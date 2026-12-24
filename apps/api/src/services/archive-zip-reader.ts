import { createInflateRaw } from "node:zlib";
import type { ArchiveEntryDto } from "@vexel/shared";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import {
  type ArchiveSecurityLimits,
  createByteLimitTransformStream,
  detectArchiveMagicFormat,
  isSuspiciousCompressionRatio,
  isZipPosixSymlink,
  normalizeArchiveEntryPath,
} from "./archive-security";

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_DIR_HEADER_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const ZIP64_EXTRA_HEADER_ID = 0x0001;
const AES_EXTRA_HEADER_ID = 0x9901;

const MAX_EOCD_SEARCH_WINDOW = 65_577; // 22-byte EOCD + max 65535-byte comment + 20-byte ZIP64 locator
const MIN_ZIP_SIZE = 22;
const COMPRESSION_STORE = 0;
const COMPRESSION_DEFLATE = 8;
const COMPRESSION_AES = 99;
const HEADER_SIZE_SLACK_BYTES = 65_536;

export interface ParsedZipEntry {
  readonly dto: ArchiveEntryDto;
  readonly localHeaderOffset: number;
  readonly compressionMethod: number;
}

export interface ParsedZipManifest {
  readonly format: "zip";
  readonly isEncrypted: boolean;
  readonly headerEncrypted: false;
  readonly totalEntries: number;
  readonly totalUncompressedSize: number;
  readonly truncated: boolean;
  readonly entries: readonly ParsedZipEntry[];
  readonly entriesByPath: ReadonlyMap<string, ParsedZipEntry>;
  readonly approxBytes: number;
}

function readUint64AsSafeNumber(view: DataView, offset: number): number {
  const raw = view.getBigUint64(offset, true);
  if (raw > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AppError("INVALID_ARCHIVE", 422, "Archive contains an unsupported 64-bit size.");
  }
  return Number(raw);
}

function decodeDosDateTime(dosTime: number, dosDate: number): string | null {
  if (dosDate === 0 && dosTime === 0) return null;
  const year = ((dosDate >>> 9) & 0x7f) + 1980;
  const month = (dosDate >>> 5) & 0x0f;
  const day = dosDate & 0x1f;
  const hour = (dosTime >>> 11) & 0x1f;
  const minute = (dosTime >>> 5) & 0x3f;
  const second = (dosTime & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// PKWARE APPNOTE.TXT Appendix D: IBM Code Page 437 upper-half mapping (0x80..0xFF)
const CP437_HIGH_TABLE =
  "ÇüéâäàåçêëèïîìÄÅ" +
  "ÉæÆôöòûùÿÖÜ¢£¥₧ƒ" +
  "áíóúñÑªº¿⌐¬½¼¡«»" +
  "░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧" +
  "╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀" +
  "αßΓπΣσµτΦΘΩδ∞φε∩" +
  "≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0";

function decodeCp437(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const byte = bytes[i] ?? 0;
    out += byte < 0x80 ? String.fromCharCode(byte) : (CP437_HIGH_TABLE[byte - 0x80] ?? "?");
  }
  return out;
}

function decodeEntryName(bytes: Uint8Array, isUtf8: boolean): string {
  if (isUtf8) {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  // Per PKWARE ZIP spec, entries without General Purpose Bit 11 use IBM CP437
  return decodeCp437(bytes);
}

interface ExtraFieldOverrides {
  uncompressedSize: number;
  compressedSize: number;
  localHeaderOffset: number;
  hasAesExtra: boolean;
}

function parseCentralDirExtraFields(
  bytes: Uint8Array,
  start: number,
  length: number,
  initial: {
    uncompressedSize: number;
    compressedSize: number;
    localHeaderOffset: number;
  },
): ExtraFieldOverrides {
  const result: ExtraFieldOverrides = {
    uncompressedSize: initial.uncompressedSize,
    compressedSize: initial.compressedSize,
    localHeaderOffset: initial.localHeaderOffset,
    hasAesExtra: false,
  };

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = start;
  const end = Math.min(bytes.byteLength, start + length);

  while (cursor + 4 <= end) {
    const headerId = view.getUint16(cursor, true);
    const dataSize = view.getUint16(cursor + 2, true);
    const dataStart = cursor + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > end) break;

    if (headerId === ZIP64_EXTRA_HEADER_ID) {
      let zCursor = dataStart;
      if (result.uncompressedSize === 0xffffffff && zCursor + 8 <= dataEnd) {
        result.uncompressedSize = readUint64AsSafeNumber(view, zCursor);
        zCursor += 8;
      }
      if (result.compressedSize === 0xffffffff && zCursor + 8 <= dataEnd) {
        result.compressedSize = readUint64AsSafeNumber(view, zCursor);
        zCursor += 8;
      }
      if (result.localHeaderOffset === 0xffffffff && zCursor + 8 <= dataEnd) {
        result.localHeaderOffset = readUint64AsSafeNumber(view, zCursor);
      }
    } else if (headerId === AES_EXTRA_HEADER_ID) {
      result.hasAesExtra = true;
    }

    cursor = dataEnd;
  }

  return result;
}

function findEocdOffset(tail: Uint8Array): number {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let pos = tail.byteLength - 22; pos >= 0; pos -= 1) {
    if (view.getUint32(pos, true) !== EOCD_SIGNATURE) continue;
    const commentLen = view.getUint16(pos + 20, true);
    if (pos + 22 + commentLen === tail.byteLength) {
      return pos;
    }
  }
  return -1;
}

/**
 * Inspects a ZIP or ZIP64 archive using strictly bounded Range reads via `StorageAdapter.readRange`
 * without downloading or buffering the full archive.
 */
export async function inspectZipArchive(params: {
  readonly storage: StorageAdapter;
  readonly storageKey: string;
  readonly fileSize: number;
  readonly limits: ArchiveSecurityLimits;
  readonly preverifiedHead?: Uint8Array | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<ParsedZipManifest> {
  const { storage, storageKey, fileSize, limits, preverifiedHead, signal } = params;

  if (fileSize < MIN_ZIP_SIZE) {
    throw new AppError("INVALID_ARCHIVE", 422, "This file is not a valid ZIP archive.");
  }

  // 1. Verify magic bytes at head of file (reuses pre-read head bytes when available to save an RTT)
  const head =
    preverifiedHead ??
    (await storage.readRange({
      key: storageKey,
      range: { start: 0, end: Math.min(7, fileSize - 1) },
      knownSize: fileSize,
      signal,
    }));
  if (detectArchiveMagicFormat(head) !== "zip") {
    throw new AppError("INVALID_ARCHIVE", 422, "This file is not a valid ZIP archive.");
  }

  // 2. Read tail window to locate End of Central Directory (EOCD)
  const tailStart = Math.max(0, fileSize - MAX_EOCD_SEARCH_WINDOW);
  const tail = await storage.readRange({
    key: storageKey,
    range: { start: tailStart, end: fileSize - 1 },
    knownSize: fileSize,
    signal,
  });

  const eocdRelOffset = findEocdOffset(tail);
  if (eocdRelOffset < 0) {
    throw new AppError("INVALID_ARCHIVE", 422, "Could not locate ZIP central directory.");
  }

  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const diskNumber = tailView.getUint16(eocdRelOffset + 4, true);
  const cdStartDisk = tailView.getUint16(eocdRelOffset + 6, true);
  if (
    (diskNumber !== 0 && diskNumber !== 0xffff) ||
    (cdStartDisk !== 0 && cdStartDisk !== 0xffff)
  ) {
    throw new AppError(
      "INVALID_ARCHIVE",
      422,
      "Multi-volume split ZIP archives are not supported.",
    );
  }

  let cdEntriesTotal = tailView.getUint16(eocdRelOffset + 10, true);
  let cdSize = tailView.getUint32(eocdRelOffset + 12, true);
  let cdOffset = tailView.getUint32(eocdRelOffset + 16, true);

  // 3. Resolve ZIP64 EOCD if present
  const needsZip64 = cdEntriesTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff;
  const zip64LocatorRelOffset = eocdRelOffset - 20;
  if (needsZip64) {
    if (
      zip64LocatorRelOffset < 0 ||
      tailView.getUint32(zip64LocatorRelOffset, true) !== ZIP64_EOCD_LOCATOR_SIGNATURE
    ) {
      throw new AppError("INVALID_ARCHIVE", 422, "Missing ZIP64 directory locator.");
    }
    const zip64EocdOffset = readUint64AsSafeNumber(tailView, zip64LocatorRelOffset + 8);
    if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > fileSize) {
      throw new AppError("INVALID_ARCHIVE", 422, "Malformed ZIP64 directory locator.");
    }
    const zip64Record = await storage.readRange({
      key: storageKey,
      range: { start: zip64EocdOffset, end: zip64EocdOffset + 55 },
      knownSize: fileSize,
      signal,
    });
    if (zip64Record.byteLength < 56) {
      throw new AppError("INVALID_ARCHIVE", 422, "Truncated ZIP64 directory record.");
    }
    const zView = new DataView(zip64Record.buffer, zip64Record.byteOffset, zip64Record.byteLength);
    if (zView.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) {
      throw new AppError("INVALID_ARCHIVE", 422, "Malformed ZIP64 directory record.");
    }
    const zDiskNumber = zView.getUint32(16, true);
    const zCdStartDisk = zView.getUint32(20, true);
    if (zDiskNumber !== 0 || zCdStartDisk !== 0) {
      throw new AppError(
        "INVALID_ARCHIVE",
        422,
        "Multi-volume split ZIP archives are not supported.",
      );
    }
    cdEntriesTotal = readUint64AsSafeNumber(zView, 32);
    cdSize = readUint64AsSafeNumber(zView, 40);
    cdOffset = readUint64AsSafeNumber(zView, 48);
  }

  // Handle empty valid ZIP archive cleanly
  if (cdEntriesTotal === 0 || cdSize === 0) {
    return {
      format: "zip",
      isEncrypted: false,
      headerEncrypted: false,
      totalEntries: 0,
      totalUncompressedSize: 0,
      truncated: false,
      entries: [],
      entriesByPath: new Map(),
      approxBytes: 256,
    };
  }

  if (cdSize > limits.maxCentralDirBytes) {
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      413,
      "Archive directory metadata exceeds the preview safety limit. Download the full archive instead.",
    );
  }

  if (cdOffset < 0 || cdOffset + cdSize > fileSize) {
    throw new AppError("INVALID_ARCHIVE", 422, "ZIP central directory bounds are corrupted.");
  }

  // 4. Read the bounded Central Directory slice
  const cdBytes = await storage.readRange({
    key: storageKey,
    range: { start: cdOffset, end: cdOffset + cdSize - 1 },
    knownSize: fileSize,
    signal,
  });

  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const entries: ParsedZipEntry[] = [];
  const entriesByPath = new Map<string, ParsedZipEntry>();
  let cursor = 0;
  let parsedCount = 0;
  let anyEncrypted = false;
  let totalUncompressedSize = 0;
  let approxBytes = 256;
  let truncated = false;

  while (cursor + 46 <= cdBytes.byteLength) {
    if (cdView.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIGNATURE) {
      throw new AppError("INVALID_ARCHIVE", 422, "Corrupted ZIP central directory header.");
    }

    if (entries.length >= limits.maxEntries) {
      truncated = true;
      break;
    }

    const flags = cdView.getUint16(cursor + 8, true);
    const compressionMethod = cdView.getUint16(cursor + 10, true);
    const dosTime = cdView.getUint16(cursor + 12, true);
    const dosDate = cdView.getUint16(cursor + 14, true);
    const rawCompressedSize = cdView.getUint32(cursor + 20, true);
    const rawUncompressedSize = cdView.getUint32(cursor + 24, true);
    const fileNameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    const externalAttr = cdView.getUint32(cursor + 38, true);
    const rawLocalHeaderOffset = cdView.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const extraStart = nameStart + fileNameLen;
    const nextCursor = extraStart + extraLen + commentLen;
    if (nextCursor > cdBytes.byteLength) {
      throw new AppError("INVALID_ARCHIVE", 422, "Truncated ZIP central directory entry.");
    }

    const isUtf8 = (flags & 0x0800) !== 0;
    const rawName = decodeEntryName(cdBytes.subarray(nameStart, extraStart), isUtf8);

    const resolved = parseCentralDirExtraFields(cdBytes, extraStart, extraLen, {
      uncompressedSize: rawUncompressedSize,
      compressedSize: rawCompressedSize,
      localHeaderOffset: rawLocalHeaderOffset,
    });

    cursor = nextCursor;
    parsedCount += 1;

    const normalized = normalizeArchiveEntryPath(rawName, limits);
    if (!normalized) {
      // Silently drop unsafe Zip Slip / absolute / control-char entries
      continue;
    }

    const isSymlink = isZipPosixSymlink(externalAttr);
    const isDirectory = normalized.isTrailingSlashDirectory && !isSymlink;
    const isEncrypted =
      (flags & 0x0001) !== 0 ||
      (flags & 0x0040) !== 0 ||
      compressionMethod === COMPRESSION_AES ||
      resolved.hasAesExtra;
    if (isEncrypted) {
      anyEncrypted = true;
    }

    const supportedMethod =
      compressionMethod === COMPRESSION_STORE || compressionMethod === COMPRESSION_DEFLATE;
    const suspiciousRatio = isSuspiciousCompressionRatio(
      resolved.uncompressedSize,
      resolved.compressedSize,
      limits.maxCompressionRatio,
    );
    const offsetValid =
      resolved.localHeaderOffset >= 0 && resolved.localHeaderOffset + 30 <= fileSize;

    // Note: maxExtractBytes is evaluated dynamically per-request so Admin Settings updates
    // take effect immediately even for manifests already cached in memory.
    const extractable =
      !isDirectory &&
      !isSymlink &&
      !isEncrypted &&
      supportedMethod &&
      !suspiciousRatio &&
      offsetValid;

    const dto: ArchiveEntryDto = {
      path: normalized.path,
      name: normalized.name,
      parentPath: normalized.parentPath,
      isDirectory,
      isSymlink,
      size: isDirectory ? 0 : resolved.uncompressedSize,
      compressedSize: isDirectory ? 0 : resolved.compressedSize,
      isEncrypted,
      extractable,
      lastModified: decodeDosDateTime(dosTime, dosDate),
    };

    const parsedEntry: ParsedZipEntry = {
      dto,
      localHeaderOffset: resolved.localHeaderOffset,
      compressionMethod,
    };

    // Keep first safe entry if duplicate paths exist in a crafted archive, and only
    // accumulate uncompressed size once per unique entry path.
    if (!entriesByPath.has(dto.path)) {
      if (!isDirectory && !isSymlink) {
        totalUncompressedSize += resolved.uncompressedSize;
      }
      entriesByPath.set(dto.path, parsedEntry);
      entries.push(parsedEntry);
      approxBytes += dto.path.length * 2 + 192;
    }
  }

  if (cdEntriesTotal > parsedCount && entries.length >= limits.maxEntries) {
    truncated = true;
  }

  return {
    format: "zip",
    isEncrypted: anyEncrypted,
    headerEncrypted: false,
    totalEntries: Math.max(entries.length, truncated ? cdEntriesTotal : entries.length),
    totalUncompressedSize,
    truncated,
    entries,
    entriesByPath,
    approxBytes,
  };
}

/**
 * Streams a single verified entry from a ZIP archive via Range read + `STORE`/`DEFLATE`
 * piped through a live anti-Zip-Bomb byte-limiting TransformStream.
 */
export async function extractZipEntryStream(params: {
  readonly storage: StorageAdapter;
  readonly storageKey: string;
  readonly fileSize: number;
  readonly entry: ParsedZipEntry;
  readonly limits: ArchiveSecurityLimits;
  readonly signal?: AbortSignal | undefined;
}): Promise<ReadableStream<Uint8Array>> {
  const { storage, storageKey, fileSize, entry, limits, signal } = params;
  const { dto, localHeaderOffset, compressionMethod } = entry;

  if (dto.isDirectory || dto.isSymlink) {
    throw new AppError(
      "UNSUPPORTED_ARCHIVE_ENTRY",
      422,
      "Directories and symbolic links cannot be extracted.",
    );
  }
  if (dto.isEncrypted) {
    throw new AppError(
      "UNSUPPORTED_ARCHIVE_ENTRY",
      422,
      "Encrypted archive entries cannot be extracted online. Download the full archive instead.",
    );
  }
  if (compressionMethod !== COMPRESSION_STORE && compressionMethod !== COMPRESSION_DEFLATE) {
    throw new AppError(
      "UNSUPPORTED_ARCHIVE_ENTRY",
      422,
      "This entry uses an unsupported compression method. Download the full archive instead.",
    );
  }
  if (!dto.extractable) {
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      413,
      "This entry exceeds safety limits for single-file extraction. Download the full archive instead.",
    );
  }

  // Read 30-byte Local File Header to determine exact compressed payload start offset
  if (dto.size > limits.maxExtractBytes) {
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      413,
      "This file exceeds the maximum single-file extraction limit. Download the full archive instead.",
    );
  }

  if (localHeaderOffset < 0 || localHeaderOffset + 30 > fileSize) {
    throw new AppError("INVALID_ARCHIVE", 422, "Corrupted ZIP local file header offset.");
  }

  const localHeader = await storage.readRange({
    key: storageKey,
    range: { start: localHeaderOffset, end: localHeaderOffset + 29 },
    knownSize: fileSize,
    signal,
  });
  if (localHeader.byteLength < 30) {
    throw new AppError("INVALID_ARCHIVE", 422, "Truncated ZIP local file header.");
  }
  const lhView = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength);
  if (lhView.getUint32(0, true) !== LOCAL_FILE_HEADER_SIGNATURE) {
    throw new AppError("INVALID_ARCHIVE", 422, "Corrupted ZIP local file header signature.");
  }

  const localNameLen = lhView.getUint16(26, true);
  const localExtraLen = lhView.getUint16(28, true);
  const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;

  if (dto.compressedSize === 0 && dto.size === 0) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }

  const dataEnd = dataStart + dto.compressedSize - 1;
  if (dto.compressedSize <= 0 || dataStart < 0 || dataEnd >= fileSize) {
    throw new AppError("INVALID_ARCHIVE", 422, "Corrupted ZIP entry payload bounds.");
  }

  const maxAllowedBytes = Math.min(dto.size + HEADER_SIZE_SLACK_BYTES, limits.maxExtractBytes);
  if (compressionMethod === COMPRESSION_STORE && dto.compressedSize > maxAllowedBytes) {
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      413,
      "This entry exceeds the maximum single-file extraction limit. Download the full archive instead.",
    );
  }

  const { stream: compressedStream } = await storage.getStream({
    key: storageKey,
    range: { start: dataStart, end: dataEnd },
    knownSize: fileSize,
  });

  if (compressionMethod === COMPRESSION_STORE) {
    const reader = compressedStream.getReader();
    let onAbort: (() => void) | null = null;
    const cancelUpstream = () => {
      if (onAbort) {
        signal?.removeEventListener("abort", onAbort);
        onAbort = null;
      }
      void reader.cancel().catch(() => undefined);
    };
    const abortableStream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (signal?.aborted) {
          cancelUpstream();
          controller.error(new DOMException("Archive extraction aborted.", "AbortError"));
          return;
        }
        onAbort = () => {
          cancelUpstream();
          try {
            controller.error(new DOMException("Archive extraction aborted.", "AbortError"));
          } catch {
            // already closed
          }
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      },
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            if (onAbort) {
              signal?.removeEventListener("abort", onAbort);
              onAbort = null;
            }
            reader.releaseLock();
            controller.close();
            return;
          }
          if (value && value.byteLength > 0) {
            controller.enqueue(value);
          }
        } catch (err) {
          if (onAbort) {
            signal?.removeEventListener("abort", onAbort);
            onAbort = null;
          }
          try {
            reader.releaseLock();
          } catch {
            // already released
          }
          controller.error(err);
        }
      },
      cancel() {
        cancelUpstream();
      },
    });

    return abortableStream.pipeThrough(
      createByteLimitTransformStream(maxAllowedBytes, cancelUpstream),
    );
  }

  // DEFLATE (method 8): stream compressed chunks through node:zlib InflateRaw with
  // dual-layer live byte-limit enforcement + strict ReadableStream backpressure (anti-OOM).
  const inflate = createInflateRaw();
  const reader = compressedStream.getReader();
  let cleanedUp = false;
  let bytesDecompressed = 0;
  let onAbort: (() => void) | null = null;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (onAbort) {
      signal?.removeEventListener("abort", onAbort);
      onAbort = null;
    }
    void reader.cancel().catch(() => undefined);
    inflate.destroy();
  };

  const decompressedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      const fail = (err: unknown) => {
        cleanup();
        try {
          controller.error(err);
        } catch {
          // stream already closed or errored
        }
      };

      if (signal?.aborted) {
        fail(new DOMException("Archive extraction aborted.", "AbortError"));
        return;
      }

      onAbort = () => fail(new DOMException("Archive extraction aborted.", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });

      inflate.on("data", (chunk: Buffer) => {
        if (cleanedUp) return;
        bytesDecompressed += chunk.byteLength;
        if (bytesDecompressed > maxAllowedBytes) {
          fail(
            new AppError(
              "ARCHIVE_TOO_LARGE",
              413,
              "Extracted file exceeded the maximum allowed safety size limit.",
            ),
          );
          return;
        }
        try {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            inflate.pause();
          }
        } catch {
          cleanup();
        }
      });

      inflate.on("end", () => {
        if (onAbort) {
          signal?.removeEventListener("abort", onAbort);
          onAbort = null;
        }
        if (cleanedUp) return;
        cleanedUp = true;
        try {
          controller.close();
        } catch {
          // already closed
        }
      });

      inflate.on("error", () => {
        fail(new AppError("INVALID_ARCHIVE", 422, "Failed to decompress corrupted ZIP entry."));
      });

      void (async () => {
        try {
          while (!cleanedUp) {
            const { done, value } = await reader.read();
            if (done) {
              if (!cleanedUp) inflate.end();
              break;
            }
            if (value && value.byteLength > 0 && !cleanedUp) {
              if (!inflate.write(value)) {
                await new Promise<void>((resolve) => {
                  const doneWait = () => {
                    inflate.off("drain", doneWait);
                    inflate.off("close", doneWait);
                    inflate.off("error", doneWait);
                    resolve();
                  };
                  inflate.once("drain", doneWait);
                  inflate.once("close", doneWait);
                  inflate.once("error", doneWait);
                });
              }
            }
          }
        } catch (err) {
          fail(err);
        } finally {
          try {
            reader.releaseLock();
          } catch {
            // already released
          }
        }
      })();
    },
    pull() {
      if (!cleanedUp && inflate.isPaused()) {
        inflate.resume();
      }
    },
    cancel() {
      cleanup();
    },
  });

  return decompressedStream.pipeThrough(createByteLimitTransformStream(maxAllowedBytes, cleanup));
}

import type { ArchiveFormat } from "@vexel/shared";
import { AppError } from "../errors/app-error";

export interface ArchiveSecurityLimits {
  readonly maxCentralDirBytes: number;
  readonly maxEntries: number;
  readonly maxExtractBytes: number;
  readonly maxCompressionRatio: number;
  readonly maxPathDepth: number;
  readonly maxPathLength: number;
}

export const DEFAULT_ARCHIVE_SECURITY_LIMITS: ArchiveSecurityLimits = {
  maxCentralDirBytes: 8 * 1024 * 1024, // 8 MiB
  maxEntries: 5_000,
  maxExtractBytes: 256 * 1024 * 1024, // 256 MiB
  maxCompressionRatio: 100,
  maxPathDepth: 32,
  maxPathLength: 1024,
};

/** Control characters (NUL..US, DEL) and Unicode BiDi override characters (Trojan Source). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional security validation of untrusted archive entry paths
const UNSAFE_PATH_CHARS_REGEX = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const WINDOWS_DRIVE_PREFIX_REGEX = /^[a-zA-Z]:/;

export interface NormalizedArchivePath {
  readonly path: string;
  readonly name: string;
  readonly parentPath: string;
  readonly isTrailingSlashDirectory: boolean;
}

/**
 * Normalizes and validates an untrusted archive entry path against Zip Slip,
 * absolute paths, drive letters, NUL/control bytes, BiDi overrides, and extreme depth/length.
 * Returns `null` when the entry path is unsafe or empty and must be skipped/rejected.
 */
export function normalizeArchiveEntryPath(
  rawPath: string,
  limits: Pick<
    ArchiveSecurityLimits,
    "maxPathDepth" | "maxPathLength"
  > = DEFAULT_ARCHIVE_SECURITY_LIMITS,
): NormalizedArchivePath | null {
  if (!rawPath || rawPath.length > limits.maxPathLength) {
    return null;
  }
  if (UNSAFE_PATH_CHARS_REGEX.test(rawPath)) {
    return null;
  }

  let normalized = rawPath.normalize("NFC").replace(/\\/g, "/");
  if (normalized.startsWith("/") || WINDOWS_DRIVE_PREFIX_REGEX.test(normalized)) {
    return null;
  }

  const isTrailingSlashDirectory = normalized.endsWith("/");
  normalized = normalized.replace(/\/+$/, "");

  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  if (!normalized || normalized === ".") {
    return null;
  }

  const rawSegments = normalized.split("/");
  const cleanSegments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      return null;
    }
    cleanSegments.push(segment);
  }

  if (cleanSegments.length === 0 || cleanSegments.length > limits.maxPathDepth) {
    return null;
  }

  const joined = cleanSegments.join("/");
  if (joined.length > limits.maxPathLength) {
    return null;
  }

  const name = cleanSegments[cleanSegments.length - 1] ?? "";
  const parentPath = cleanSegments.length > 1 ? cleanSegments.slice(0, -1).join("/") : "";

  return {
    path: joined,
    name,
    parentPath,
    isTrailingSlashDirectory,
  };
}

/**
 * Verifies archive format strictly via file header magic bytes (never trusts file extensions alone).
 */
export function detectArchiveMagicFormat(headBytes: Uint8Array): ArchiveFormat | null {
  if (headBytes.byteLength >= 4) {
    // ZIP local file header (PK\x03\x04), empty archive EOCD (PK\x05\x06), spanned (PK\x07\x08), ZIP64 EOCD (PK\x06\x06)
    if (
      headBytes[0] === 0x50 &&
      headBytes[1] === 0x4b &&
      ((headBytes[2] === 0x03 && headBytes[3] === 0x04) ||
        (headBytes[2] === 0x05 && headBytes[3] === 0x06) ||
        (headBytes[2] === 0x06 && headBytes[3] === 0x06) ||
        (headBytes[2] === 0x07 && headBytes[3] === 0x08))
    ) {
      return "zip";
    }
  }

  // RAR5: Rar!\x1a\x07\x01\x00
  if (
    headBytes.byteLength >= 8 &&
    headBytes[0] === 0x52 &&
    headBytes[1] === 0x61 &&
    headBytes[2] === 0x72 &&
    headBytes[3] === 0x21 &&
    headBytes[4] === 0x1a &&
    headBytes[5] === 0x07 &&
    headBytes[6] === 0x01 &&
    headBytes[7] === 0x00
  ) {
    return "rar";
  }

  // RAR4: Rar!\x1a\x07\x00
  if (
    headBytes.byteLength >= 7 &&
    headBytes[0] === 0x52 &&
    headBytes[1] === 0x61 &&
    headBytes[2] === 0x72 &&
    headBytes[3] === 0x21 &&
    headBytes[4] === 0x1a &&
    headBytes[5] === 0x07 &&
    headBytes[6] === 0x00
  ) {
    return "rar";
  }

  return null;
}

/** Checks POSIX S_IFLNK mode bit stored in the upper 16 bits of ZIP external file attributes. */
export function isZipPosixSymlink(externalFileAttributes: number): boolean {
  const unixMode = (externalFileAttributes >>> 16) & 0o170000;
  return unixMode === 0o120000;
}

/**
 * Flags suspicious decompression ratios (> `maxRatio` for files > 1 MiB) as potential Zip Bombs.
 */
export function isSuspiciousCompressionRatio(
  uncompressedSize: number,
  compressedSize: number,
  maxRatio: number,
): boolean {
  if (uncompressedSize <= 1024 * 1024) {
    return false;
  }
  if (compressedSize <= 0) {
    return true;
  }
  return uncompressedSize / compressedSize > maxRatio;
}

/**
 * Live byte-counting TransformStream that aborts decompression immediately if actual output
 * exceeds `maxBytes` (defends against spoofed ZIP/RAR uncompressedSize headers and Zip Bombs).
 */
export function createByteLimitTransformStream(
  maxBytes: number,
  onLimitExceeded?: () => void,
): TransformStream<Uint8Array, Uint8Array> {
  let bytesEmitted = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.byteLength === 0) return;
      bytesEmitted += chunk.byteLength;
      if (bytesEmitted > maxBytes) {
        onLimitExceeded?.();
        controller.error(
          new AppError(
            "ARCHIVE_TOO_LARGE",
            413,
            "Extracted file exceeded the maximum allowed safety size limit.",
          ),
        );
        return;
      }
      controller.enqueue(chunk);
    },
  });
}

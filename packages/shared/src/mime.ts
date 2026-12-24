import { toWellFormedUtf16 } from "./sanitize";

const HEADER_UNSAFE_UNICODE_REGEX =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional defensive stripping of control/BiDi chars in headers
  /[\x00-\x1F\x7F\u0080-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Strict RFC 6838 MIME type token syntax (`type/subtype` without parameters or control chars).
 */
export const MIME_TYPE_REGEX =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;

/**
 * Active document/script MIME types normalized to `application/octet-stream` when served
 * as attachments so browsers and S3-compatible providers never execute them as active content.
 */
export const DANGEROUS_ATTACHMENT_MIME_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/xml",
  "application/xml",
  "application/javascript",
  "text/javascript",
]);

/**
 * Normalizes a client-supplied MIME string (stripping parameters after `;`) and validates
 * it against RFC 6838 syntax. Returns `null` if malformed.
 */
export function normalizeMimeType(mimeType: string | null | undefined): string | null {
  if (!mimeType) return null;
  const primary = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!primary || !MIME_TYPE_REGEX.test(primary)) {
    return null;
  }
  return primary;
}

export type RasterImageMimeType =
  | "image/jpeg"
  | "image/png"
  | "image/gif"
  | "image/webp"
  | "image/avif";

/**
 * Inspects leading binary magic bytes to verify an untrusted buffer is strictly one of the
 * 5 supported raster image formats (JPEG, PNG, GIF, WebP, AVIF). Rejects SVG/XML, HTML,
 * PDF, TIFF, and unknown payloads before passing bytes to native decoders (`sharp`) or `blob:` URLs.
 */
export function detectRasterImageMagicBytes(bytes: Uint8Array): RasterImageMimeType | null {
  if (bytes.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  // AVIF (ISO BMFF): ....ftyp followed by avif / avis / mif1+avif compatible brand
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brandEnd = Math.min(bytes.byteLength, 32);
    let boxStr = "";
    for (let i = 8; i < brandEnd; i += 1) {
      boxStr += String.fromCharCode(bytes[i] ?? 0);
    }
    if (boxStr.includes("avif") || boxStr.includes("avis")) {
      return "image/avif";
    }
  }

  return null;
}

/**
 * Strict allowlist of raster image MIME types eligible for server-side WebP thumbnailing.
 * Explicitly excludes `image/svg+xml` to eliminate SSRF/XXE/librsvg DoS vectors.
 */
export const THUMBNAIL_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export function isThumbnailableMime(mimeType: string | null | undefined): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return THUMBNAIL_IMAGE_MIME_TYPES.has(normalized);
}

/**
 * Video MIME types and extensions eligible for client-extracted poster frames
 * that the server sanitizes and re-encodes through `sharp` as 400x400 WebP.
 */
export const THUMBNAIL_VIDEO_MIME_TYPES: ReadonlySet<string> = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

const THUMBNAIL_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(["mp4", "webm", "m4v", "mov"]);

/** Maximum byte size accepted for a client-extracted poster upload (512 KiB). */
export const MAX_CLIENT_THUMBNAIL_BYTES = 512 * 1024;

/** Maximum document source size eligible for automatic background thumbnail extraction (16 MiB). */
export const MAX_CLIENT_THUMBNAIL_SOURCE_BYTES = 16 * 1024 * 1024;

export function isVideoThumbnailable(
  fileName: string | null | undefined,
  mimeType: string | null | undefined,
): boolean {
  const normalizedMime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (THUMBNAIL_VIDEO_MIME_TYPES.has(normalizedMime)) {
    return true;
  }
  const lowerName = fileName?.trim().toLowerCase() ?? "";
  const dot = lowerName.lastIndexOf(".");
  if (dot <= 0 || dot === lowerName.length - 1) return false;
  return THUMBNAIL_VIDEO_EXTENSIONS.has(lowerName.slice(dot + 1));
}

export type DocumentThumbnailKind = "pdf" | "docx" | "pptx" | "xlsx";

const DOCUMENT_THUMBNAIL_MIME_KINDS: ReadonlyMap<string, DocumentThumbnailKind> = new Map([
  ["application/pdf", "pdf"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
]);

const DOCUMENT_THUMBNAIL_EXTENSION_KINDS: ReadonlyMap<string, DocumentThumbnailKind> = new Map([
  ["pdf", "pdf"],
  ["docx", "docx"],
  ["pptx", "pptx"],
  ["xlsx", "xlsx"],
]);

/**
 * Resolves which browser-rendered document engine (PDF.js or OOXML/WASM) can produce a
 * first-page thumbnail. Plain text, code, and legacy binary Office formats return `null`
 * and intentionally keep their file-type icon.
 */
export function resolveDocumentThumbnailKind(
  fileName: string | null | undefined,
  mimeType: string | null | undefined,
): DocumentThumbnailKind | null {
  const normalizedMime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const byMime = DOCUMENT_THUMBNAIL_MIME_KINDS.get(normalizedMime);
  if (byMime) return byMime;

  const lowerName = fileName?.trim().toLowerCase() ?? "";
  const dot = lowerName.lastIndexOf(".");
  if (dot <= 0 || dot === lowerName.length - 1) return null;
  return DOCUMENT_THUMBNAIL_EXTENSION_KINDS.get(lowerName.slice(dot + 1)) ?? null;
}

/**
 * True when the browser may extract a thumbnail frame client-side (video poster or
 * first document page) and upload it for server-side sanitization.
 */
export function isClientThumbnailable(
  fileName: string | null | undefined,
  mimeType: string | null | undefined,
): boolean {
  return (
    isVideoThumbnailable(fileName, mimeType) ||
    resolveDocumentThumbnailKind(fileName, mimeType) !== null
  );
}

/**
 * Strict allowlist of MIME types safe to render inline from the primary origin.
 * Never add image/svg+xml, text/html, text/xml, or application/javascript.
 */
export const SAFE_INLINE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/mp4",
  "application/pdf",
  "text/plain",
]);

export interface ContentDispositionResult {
  readonly dispositionType: "inline" | "attachment";
  readonly contentDispositionHeader: string;
  readonly safeContentType: string;
  readonly securityHeaders: Readonly<Record<string, string>>;
}

export function resolveContentDisposition(params: {
  mimeType: string | null | undefined;
  fileName: string;
  forceDownload?: boolean;
}): ContentDispositionResult {
  const effectiveMime = normalizeMimeType(params.mimeType) ?? "application/octet-stream";

  const canServeInline = !params.forceDownload && SAFE_INLINE_MIME_TYPES.has(effectiveMime);
  const dispositionType = canServeInline ? "inline" : "attachment";

  const safeFileName = toWellFormedUtf16(params.fileName).replace(HEADER_UNSAFE_UNICODE_REGEX, "_");
  const asciiFallback = safeFileName.replace(/[^\x20-\x7E]|["\\]/g, "_");
  const encodedUtf8 = encodeURIComponent(safeFileName);
  const contentDispositionHeader = `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;

  // Allowlist normalization: all non-inline attachments are served as `application/octet-stream`
  // so unlisted active XML/HTML/script types can never execute in browsers or S3 previews.
  const safeContentType =
    dispositionType === "attachment"
      ? "application/octet-stream"
      : effectiveMime === "text/plain"
        ? "text/plain; charset=utf-8"
        : effectiveMime;

  const securityHeaders: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
  };

  if (
    dispositionType === "attachment" ||
    effectiveMime === "application/pdf" ||
    effectiveMime === "text/plain"
  ) {
    securityHeaders["Content-Security-Policy"] = "default-src 'none'; sandbox";
  }

  return {
    dispositionType,
    contentDispositionHeader,
    safeContentType,
    securityHeaders,
  };
}

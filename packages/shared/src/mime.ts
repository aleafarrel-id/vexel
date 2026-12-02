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

/** Maximum byte size accepted for a client-extracted video poster upload (512 KiB). */
export const MAX_CLIENT_THUMBNAIL_BYTES = 512 * 1024;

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
  const normalizedMime = (params.mimeType ?? "application/octet-stream")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  const effectiveMime = normalizedMime || "application/octet-stream";

  const canServeInline = !params.forceDownload && SAFE_INLINE_MIME_TYPES.has(effectiveMime);
  const dispositionType = canServeInline ? "inline" : "attachment";

  const asciiFallback = params.fileName.replace(/[^\x20-\x7E]|["\\]/g, "_");
  const encodedUtf8 = encodeURIComponent(params.fileName);
  const contentDispositionHeader = `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;

  const safeContentType =
    effectiveMime === "text/plain" ? "text/plain; charset=utf-8" : effectiveMime;

  const securityHeaders: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
  };

  if (dispositionType === "attachment") {
    securityHeaders["Content-Security-Policy"] = "default-src 'none'; sandbox";
  }

  return {
    dispositionType,
    contentDispositionHeader,
    safeContentType,
    securityHeaders,
  };
}

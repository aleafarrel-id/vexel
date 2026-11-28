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

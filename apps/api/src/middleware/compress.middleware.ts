import type { MiddlewareHandler } from "hono";
import { compress } from "hono/compress";

/**
 * Returns true for streaming binary/download endpoints or Range requests where
 * on-the-fly HTTP compression would break `Content-Length` progress reporting,
 * waste CPU on already-compressed media/archives, or interfere with byte-range seeks.
 */
export function shouldBypassCompression(path: string, hasRangeHeader: boolean): boolean {
  if (hasRangeHeader) return true;
  if (!path.startsWith("/api/")) return false;
  return (
    path.endsWith("/content") ||
    path.endsWith("/thumbnail") ||
    path.endsWith("/archive") ||
    path.endsWith("/archive-extract") ||
    path.startsWith("/api/admin/backups/")
  );
}

/**
 * Selective HTTP compression middleware (`gzip` / `deflate`) for JSON API responses
 * and static SPA assets (JS, CSS, HTML, SVG, WASM) while preserving zero-copy streaming
 * and exact `Content-Length` on file content, thumbnails, and ZIP archives.
 */
export function createCompressionMiddleware(): MiddlewareHandler {
  const honoCompress = compress({ threshold: 1024 });

  return async (c, next) => {
    if (shouldBypassCompression(c.req.path, c.req.header("Range") !== undefined)) {
      await next();
      return;
    }
    await honoCompress(c, next);
  };
}

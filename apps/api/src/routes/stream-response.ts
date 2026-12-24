import { resolveContentDisposition } from "@vexel/shared";
import type { Context } from "hono";

export type HttpStreamOutcome =
  | {
      readonly kind: "redirect";
      readonly url: string;
      readonly headers: Record<string, string>;
    }
  | {
      readonly kind: "stream";
      readonly status: 200 | 206;
      readonly stream: ReadableStream<Uint8Array>;
      readonly headers: Record<string, string>;
    }
  | {
      readonly kind: "head";
      readonly status: 200 | 206;
      readonly headers: Record<string, string>;
    }
  | {
      readonly kind: "not-modified";
      readonly headers: Record<string, string>;
    };

/**
 * Translates a `HttpStreamOutcome` (presigned redirect or direct ReadableStream)
 * into a Hono HTTP response while preserving all security & caching headers.
 */
export function sendStreamOutcome(c: Context, outcome: HttpStreamOutcome): Response {
  if (outcome.kind === "redirect") {
    for (const [k, v] of Object.entries(outcome.headers)) {
      c.header(k, v);
    }
    return c.redirect(outcome.url, 302);
  }

  if (outcome.kind === "not-modified") {
    return new Response(null, {
      status: 304,
      headers: outcome.headers,
    });
  }

  if (outcome.kind === "head") {
    return new Response(null, {
      status: outcome.status,
      headers: outcome.headers,
    });
  }

  // Defense-in-depth: if a HEAD request still produced a stream outcome (e.g. thumbnail),
  // immediately cancel the stream so Hono's HEAD wrapper never leaks an unread body.
  if (c.req.method === "HEAD") {
    void outcome.stream.cancel().catch(() => undefined);
    return new Response(null, {
      status: outcome.status,
      headers: outcome.headers,
    });
  }

  return new Response(outcome.stream, {
    status: outcome.status,
    headers: outcome.headers,
  });
}

export interface ZipArchiveResponseMeta {
  readonly estimatedBytes?: number | undefined;
  readonly fileCount?: number | undefined;
}

/**
 * Wraps a streaming ZIP archive in a `200 OK` attachment response with anti-XSS
 * disposition headers, `private, no-store` cache control, and optional size/count
 * hints so clients can render real-time download progress.
 */
export function createZipArchiveResponse(
  stream: ReadableStream<Uint8Array>,
  archiveFileName: string,
  meta?: ZipArchiveResponseMeta,
): Response {
  const disposition = resolveContentDisposition({
    mimeType: "application/zip",
    fileName: archiveFileName,
    forceDownload: true,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/zip",
    "Content-Disposition": disposition.contentDispositionHeader,
    "Cache-Control": "private, no-store",
    ...disposition.securityHeaders,
  };

  if (typeof meta?.estimatedBytes === "number" && Number.isFinite(meta.estimatedBytes)) {
    headers["X-Archive-Estimated-Bytes"] = String(Math.max(0, Math.floor(meta.estimatedBytes)));
  }
  if (typeof meta?.fileCount === "number" && Number.isFinite(meta.fileCount)) {
    headers["X-Archive-File-Count"] = String(Math.max(0, Math.floor(meta.fileCount)));
  }

  return new Response(stream, {
    status: 200,
    headers,
  });
}

/**
 * Wraps a single extracted archive entry in a strictly sandboxed attachment response.
 * Always serves `application/octet-stream`, `nosniff`, `CSP: default-src 'none'; sandbox`,
 * and `Content-Disposition: attachment` so active payloads (HTML/SVG/JS/XML) inside untrusted
 * archives can never execute in the Vexel origin.
 */
export function createArchiveExtractResponse(
  stream: ReadableStream<Uint8Array>,
  fileName: string,
): Response {
  const disposition = resolveContentDisposition({
    mimeType: "application/octet-stream",
    fileName,
    forceDownload: true,
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": disposition.contentDispositionHeader,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
    },
  });
}

/**
 * Returns the exact sandboxed attachment headers for a `HEAD /archive-extract`
 * probe without opening an extraction stream or holding a semaphore slot.
 */
export function createArchiveExtractHeadResponse(
  fileName: string,
  declaredSize?: number | undefined,
): Response {
  const disposition = resolveContentDisposition({
    mimeType: "application/octet-stream",
    fileName,
    forceDownload: true,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": disposition.contentDispositionHeader,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, no-store",
  };
  if (typeof declaredSize === "number" && Number.isFinite(declaredSize) && declaredSize >= 0) {
    headers["Content-Length"] = String(Math.floor(declaredSize));
  }

  return new Response(null, {
    status: 200,
    headers,
  });
}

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

  return new Response(outcome.stream, {
    status: outcome.status,
    headers: outcome.headers,
  });
}

/**
 * Wraps a streaming ZIP archive in a `200 OK` attachment response with anti-XSS
 * disposition headers and `private, no-store` cache control.
 */
export function createZipArchiveResponse(
  stream: ReadableStream<Uint8Array>,
  archiveFileName: string,
): Response {
  const disposition = resolveContentDisposition({
    mimeType: "application/zip",
    fileName: archiveFileName,
    forceDownload: true,
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": disposition.contentDispositionHeader,
      "Cache-Control": "private, no-store",
      ...disposition.securityHeaders,
    },
  });
}

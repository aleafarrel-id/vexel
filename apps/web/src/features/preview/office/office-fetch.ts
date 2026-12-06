import { formatBytes } from "@vexel/shared/core";
import { getNodeContentUrl } from "../../../lib/queries/nodes.queries";

/** Upper bound for client-side in-memory Office document preview (32 MiB). */
export const MAX_OFFICE_PREVIEW_BYTES = 32 * 1024 * 1024;

export const OFFICE_ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 250] as const;

export function clampOfficeZoom(raw: number, minPercent = 50, maxPercent = 300): number {
  return Math.min(maxPercent, Math.max(minPercent, Math.round(raw)));
}

export type OfficeErrorKind =
  | "too-large"
  | "password-protected"
  | "legacy-format"
  | "corrupt"
  | "resource-limit"
  | "unknown";

export class OfficePreviewSizeError extends Error {
  readonly code = "too-large" as const;

  constructor(maxBytes: number) {
    super(
      `This file exceeds the ${formatBytes(maxBytes)} preview limit. Download it to open locally.`,
    );
    this.name = "OfficePreviewSizeError";
  }
}

/**
 * Classifies `@silurus/ooxml` and network errors into calm, jargon-free English
 * messages suitable for consumer-facing UI.
 */
export function formatOfficePreviewError(error: unknown, documentLabel: string): string {
  if (error instanceof OfficePreviewSizeError) {
    return error.message;
  }

  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : null;

  switch (code) {
    case "encrypted":
    case "invalid-password":
    case "unsupported-encryption":
      return `This ${documentLabel} is password-protected and cannot be previewed here. Download it to open locally.`;
    case "legacy-binary-format":
      return "Older binary Office formats cannot be previewed in the browser. Download this file to open it locally.";
    case "not-ooxml":
      return "This file appears to be damaged or in an unsupported format. Download it to open locally.";
    case "ooxml-decoded-image-limit":
    case "font-source-limit":
      return `This ${documentLabel} is too complex to render in the browser. Download it to view the full file.`;
    default:
      break;
  }

  if (error instanceof Error && error.name === "OoxmlResourceLimitError") {
    return `This ${documentLabel} is too large or complex to preview here. Download it to open locally.`;
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    // Preserve our own clean fetch errors; hide raw internal parser stack/jargon.
    if (error.message.startsWith("Unable to load ")) {
      return error.message;
    }
  }

  return `Unable to display this ${documentLabel}. Download the file to open it locally.`;
}

/**
 * Streams an Office document through Vexel's same-origin proxy endpoint with
 * determinate progress updates and a strict client memory cap.
 */
export async function fetchOfficeBytesWithProgress(
  nodeId: string,
  expectedTotalBytes: number,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
  documentLabel: string,
  contentUrl?: string,
): Promise<ArrayBuffer> {
  if (expectedTotalBytes > MAX_OFFICE_PREVIEW_BYTES) {
    throw new OfficePreviewSizeError(MAX_OFFICE_PREVIEW_BYTES);
  }

  const res = await fetch(contentUrl ?? getNodeContentUrl(nodeId, { proxy: true }), {
    credentials: "include",
    signal,
  });
  if (!res.ok) {
    throw new Error(`Unable to load ${documentLabel}.`);
  }

  const headerLen = Number(res.headers.get("content-length") ?? 0);
  if (headerLen > MAX_OFFICE_PREVIEW_BYTES) {
    throw new OfficePreviewSizeError(MAX_OFFICE_PREVIEW_BYTES);
  }

  const totalBytes = headerLen > 0 ? headerLen : expectedTotalBytes;

  if (!res.body) {
    const buffer = await res.arrayBuffer();
    if (buffer.byteLength > MAX_OFFICE_PREVIEW_BYTES) {
      throw new OfficePreviewSizeError(MAX_OFFICE_PREVIEW_BYTES);
    }
    onProgress(100);
    return buffer;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      loaded += value.byteLength;
      if (loaded > MAX_OFFICE_PREVIEW_BYTES) {
        await reader.cancel();
        throw new OfficePreviewSizeError(MAX_OFFICE_PREVIEW_BYTES);
      }
      chunks.push(value);
      if (totalBytes > 0) {
        onProgress(Math.min(99, Math.round((loaded / totalBytes) * 100)));
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress(100);
  return merged.buffer;
}

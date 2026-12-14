import { parseApiError } from "../../../lib/api-client";
import { type DownloadTaskStatus, useDownloadStore } from "../../../stores/download.store";
import { useUploadStore } from "../../../stores/upload.store";

const PROGRESS_THROTTLE_MS = 120;
const activeControllers = new Map<string, AbortController>();

/**
 * Extracts a safe attachment filename from a `Content-Disposition` header,
 * supporting both RFC 5987 `filename*=UTF-8''...` and standard quoted `filename="..."`.
 */
export function parseArchiveFileName(
  disposition: string | null | undefined,
  fallbackFileName: string,
): string {
  const header = disposition ?? "";
  let rawName: string | undefined;

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      rawName = decodeURIComponent(utf8Match[1].trim());
    } catch {
      rawName = undefined;
    }
  }

  if (!rawName) {
    const quotedMatch = /filename="([^"]+)"/i.exec(header);
    rawName = quotedMatch?.[1];
  }

  const resolved = (rawName ?? fallbackFileName).trim();
  return (resolved.length > 0 ? resolved : fallbackFileName).replace(/[/\\]/g, "_");
}

/**
 * Parses a non-negative integer response header (such as `X-Archive-Estimated-Bytes`).
 */
export function parseHeaderNonNegativeInt(raw: string | null | undefined): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Computes a calm, bounded percentage for streaming ZIP downloads.
 * Clamps active progress at 99% until the ZIP stream finishes writing its central directory,
 * and returns `null` when total size is unavailable so the UI can show indeterminate progress.
 */
export function computeDownloadPercent(
  loadedBytes: number,
  estimatedBytes: number,
  status: DownloadTaskStatus,
): number | null {
  if (status === "completed") return 100;
  if (status === "preparing" || estimatedBytes <= 0) return null;
  if (loadedBytes <= 0) return 0;
  return Math.min(99, Math.round((loadedBytes / estimatedBytes) * 100));
}

function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}

export interface StartArchiveDownloadParams {
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly displayLabel: string;
  readonly fallbackFileName: string;
}

/**
 * Streams a ZIP archive download from the API with live byte/speed progress in
 * `useDownloadStore` and instant `AbortController` cancellation support.
 */
export async function startArchiveDownload(params: StartArchiveDownloadParams): Promise<void> {
  const downloadStore = useDownloadStore.getState();
  const task = downloadStore.addTask({ fileName: params.displayLabel });
  useUploadStore.getState().setCollapsed(false);

  const controller = new AbortController();
  activeControllers.set(task.id, controller);

  try {
    const res = await fetch(params.url, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params.body),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw await parseApiError(res, "Unable to download archive.");
    }

    const fileName = parseArchiveFileName(
      res.headers.get("Content-Disposition"),
      params.fallbackFileName,
    );
    const estimatedBytes =
      parseHeaderNonNegativeInt(res.headers.get("X-Archive-Estimated-Bytes")) ||
      parseHeaderNonNegativeInt(res.headers.get("Content-Length"));
    const fileCount = parseHeaderNonNegativeInt(res.headers.get("X-Archive-File-Count"));

    useDownloadStore.getState().updateTask(task.id, {
      status: "downloading",
      fileName,
      estimatedBytes,
      fileCount,
    });

    let blob: Blob;
    let totalLoaded = 0;

    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let windowBytes = 0;
      let windowStart = performance.now();
      let lastReportAt = windowStart;
      let currentSpeed = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          // Copy into a standalone ArrayBuffer slice if backed by a SharedArrayBuffer
          const chunk =
            value.buffer instanceof ArrayBuffer
              ? (value as Uint8Array<ArrayBuffer>)
              : new Uint8Array(value);
          chunks.push(chunk);
          totalLoaded += chunk.byteLength;
          windowBytes += chunk.byteLength;

          const now = performance.now();
          if (now - lastReportAt >= PROGRESS_THROTTLE_MS) {
            const elapsedSec = Math.max((now - windowStart) / 1000, 0.05);
            currentSpeed = Math.round(windowBytes / elapsedSec);
            if (now - windowStart >= 1500) {
              windowBytes = 0;
              windowStart = now;
            }
            lastReportAt = now;
            useDownloadStore.getState().updateTask(task.id, {
              loadedBytes: totalLoaded,
              bytesPerSec: currentSpeed,
            });
          }
        }
      } finally {
        reader.releaseLock();
      }

      blob = new Blob(chunks, { type: "application/zip" });
    } else {
      blob = await res.blob();
      totalLoaded = blob.size;
    }

    if (controller.signal.aborted) {
      useDownloadStore.getState().removeTask(task.id);
      return;
    }

    triggerBrowserBlobDownload(blob, fileName);

    useDownloadStore.getState().updateTask(task.id, {
      status: "completed",
      loadedBytes: totalLoaded,
      estimatedBytes: Math.max(estimatedBytes, totalLoaded),
      bytesPerSec: 0,
      errorMessage: null,
    });
  } catch (err) {
    if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      useDownloadStore.getState().removeTask(task.id);
      return;
    }
    const message = err instanceof Error ? err.message : "Unable to download archive.";
    useDownloadStore.getState().updateTask(task.id, {
      status: "error",
      bytesPerSec: 0,
      errorMessage: message,
    });
    throw err;
  } finally {
    activeControllers.delete(task.id);
  }
}

export function cancelDownloadTask(taskId: string): void {
  const controller = activeControllers.get(taskId);
  if (controller) {
    controller.abort();
    activeControllers.delete(taskId);
  }
  useDownloadStore.getState().removeTask(taskId);
}

export function resetAllDownloadTasks(): void {
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();
  useDownloadStore.getState().clearAll();
}

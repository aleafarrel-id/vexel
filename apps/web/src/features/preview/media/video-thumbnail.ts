import { MAX_CLIENT_THUMBNAIL_BYTES, isVideoThumbnailable } from "@vexel/shared/core";
import { getNodeContentUrl, getNodeThumbnailUrl } from "../../../lib/queries/nodes.queries";

const MAX_CONCURRENT_EXTRACTIONS = 2;
const MAX_CACHED_VIDEO_POSTERS = 64;
const THUMB_MAX_DIMENSION = 400;
const EXTRACTION_TIMEOUT_MS = 12_000;

const objectUrlCache = new Map<string, string>();
const inFlightCache = new Map<string, Promise<string | null>>();
const failedIds = new Set<string>();

function setCachedVideoThumbnailUrl(nodeId: string, objectUrl: string): void {
  const existing = objectUrlCache.get(nodeId);
  if (existing && existing !== objectUrl) {
    URL.revokeObjectURL(existing);
    objectUrlCache.delete(nodeId);
  }
  while (objectUrlCache.size >= MAX_CACHED_VIDEO_POSTERS) {
    const oldestKey = objectUrlCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = objectUrlCache.get(oldestKey);
    objectUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
  objectUrlCache.set(nodeId, objectUrl);
}

let activeCount = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (activeCount < MAX_CONCURRENT_EXTRACTIONS) {
    activeCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeCount += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export function getCachedVideoThumbnailUrl(nodeId: string): string | null {
  const cached = objectUrlCache.get(nodeId);
  if (!cached) return null;
  // Refresh LRU recency on hit.
  objectUrlCache.delete(nodeId);
  objectUrlCache.set(nodeId, cached);
  return cached;
}

/**
 * Revokes all cached in-memory video poster object URLs and resets failed state
 * (called on sign-out to prevent cross-account retention).
 */
export function clearVideoThumbnailCache(): void {
  for (const url of objectUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  objectUrlCache.clear();
  failedIds.clear();
}

export function canExtractVideoThumbnail(
  fileName: string,
  mimeType: string | null | undefined,
): boolean {
  return isVideoThumbnailable(fileName, mimeType);
}

/**
 * Decodes a single representative frame from a same-origin streamed video in
 * the browser, returns a local object URL immediately for snappy tile display,
 * and persists the frame once via `PUT /api/nodes/:id/thumbnail` so the server
 * sanitizes and caches it permanently as a 400x400 WebP thumbnail.
 */
export function requestVideoThumbnail(nodeId: string): Promise<string | null> {
  const cached = objectUrlCache.get(nodeId);
  if (cached) return Promise.resolve(cached);
  if (failedIds.has(nodeId)) return Promise.resolve(null);

  const pending = inFlightCache.get(nodeId);
  if (pending) return pending;

  const task = (async () => {
    await acquireSlot();
    try {
      const blob = await captureVideoFrameBlob(getNodeContentUrl(nodeId, { proxy: true }));
      if (!blob || blob.size === 0 || blob.size > MAX_CLIENT_THUMBNAIL_BYTES) {
        failedIds.add(nodeId);
        return null;
      }

      const objectUrl = URL.createObjectURL(blob);
      setCachedVideoThumbnailUrl(nodeId, objectUrl);

      // Persist in the background so future loads & devices receive the cached WebP directly.
      void persistVideoThumbnail(nodeId, blob);

      return objectUrl;
    } catch {
      failedIds.add(nodeId);
      return null;
    } finally {
      inFlightCache.delete(nodeId);
      releaseSlot();
    }
  })();

  inFlightCache.set(nodeId, task);
  return task;
}

async function persistVideoThumbnail(nodeId: string, blob: Blob): Promise<void> {
  try {
    await fetch(getNodeThumbnailUrl(nodeId), {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": blob.type || "image/webp" },
      body: blob,
    });
  } catch {
    // Best-effort persistence; local preview remains visible for this session.
  }
}

function captureVideoFrameBlob(src: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    let settled = false;
    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      video.pause();
      video.removeAttribute("src");
      video.load();
      resolve(blob);
    };

    const timeoutId = window.setTimeout(() => finish(null), EXTRACTION_TIMEOUT_MS);

    const drawFrame = () => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) {
        finish(null);
        return;
      }
      const scale = Math.min(1, THUMB_MAX_DIMENSION / Math.max(vw, vh));
      const width = Math.max(1, Math.round(vw * scale));
      const height = Math.max(1, Math.round(vh * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        finish(null);
        return;
      }
      ctx.drawImage(video, 0, 0, width, height);

      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob && webpBlob.size > 0) {
            finish(webpBlob);
            return;
          }
          canvas.toBlob((jpegBlob) => finish(jpegBlob), "image/jpeg", 0.8);
        },
        "image/webp",
        0.78,
      );
    };

    video.addEventListener(
      "loadedmetadata",
      () => {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const targetTime = dur > 0 ? Math.min(1, Math.max(0.1, dur * 0.15)) : 0;
        if (targetTime <= 0) {
          video.addEventListener("loadeddata", drawFrame, { once: true });
          return;
        }
        try {
          video.currentTime = targetTime;
        } catch {
          video.addEventListener("loadeddata", drawFrame, { once: true });
        }
      },
      { once: true },
    );

    video.addEventListener("seeked", drawFrame, { once: true });
    video.addEventListener("error", () => finish(null), { once: true });
    video.src = src;
  });
}

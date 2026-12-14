import { type DocumentThumbnailKind, MAX_CLIENT_THUMBNAIL_BYTES } from "@vexel/shared/core";
import { getNodeContentUrl, patchNodeThumbnailCache } from "../../lib/queries/nodes.queries";

export type ClientThumbnailKind = "video" | DocumentThumbnailKind;

const MAX_CONCURRENT_VIDEO_JOBS = 2;
const MAX_CONCURRENT_DOCUMENT_JOBS = 1;
const MAX_CACHED_CLIENT_THUMBNAILS = 64;

interface ConcurrencyPool {
  readonly maxConcurrent: number;
  active: number;
  readonly waiters: Array<() => void>;
}

interface InFlightTask {
  readonly controller: AbortController;
  readonly promise: Promise<string | null>;
  subscribers: number;
}

const videoPool: ConcurrencyPool = {
  maxConcurrent: MAX_CONCURRENT_VIDEO_JOBS,
  active: 0,
  waiters: [],
};

const documentPool: ConcurrencyPool = {
  maxConcurrent: MAX_CONCURRENT_DOCUMENT_JOBS,
  active: 0,
  waiters: [],
};

const objectUrlCache = new Map<string, string>();
const inFlightCache = new Map<string, InFlightTask>();
const permanentlyFailedIds = new Set<string>();
const sessionSkippedIds = new Set<string>();

function acquirePoolSlot(pool: ConcurrencyPool, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (pool.active < pool.maxConcurrent) {
    pool.active += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const idx = pool.waiters.indexOf(wake);
      if (idx >= 0) pool.waiters.splice(idx, 1);
      resolve(false);
    };
    const wake = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        resolve(false);
        return;
      }
      pool.active += 1;
      resolve(true);
    };
    pool.waiters.push(wake);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function releasePoolSlot(pool: ConcurrencyPool): void {
  pool.active = Math.max(0, pool.active - 1);
  while (pool.waiters.length > 0 && pool.active < pool.maxConcurrent) {
    const next = pool.waiters.shift();
    if (next) next();
  }
}

function setCachedClientThumbnailUrl(nodeId: string, objectUrl: string): void {
  const existing = objectUrlCache.get(nodeId);
  if (existing && existing !== objectUrl) {
    URL.revokeObjectURL(existing);
    objectUrlCache.delete(nodeId);
  }
  while (objectUrlCache.size >= MAX_CACHED_CLIENT_THUMBNAILS) {
    const oldestKey = objectUrlCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = objectUrlCache.get(oldestKey);
    objectUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
  objectUrlCache.set(nodeId, objectUrl);
}

function getCachedClientThumbnailUrl(nodeId: string): string | null {
  const cached = objectUrlCache.get(nodeId);
  if (!cached) return null;
  objectUrlCache.delete(nodeId);
  objectUrlCache.set(nodeId, cached);
  return cached;
}

let cacheEpoch = 0;

export function clearClientThumbnailCache(): void {
  cacheEpoch += 1;
  for (const task of inFlightCache.values()) {
    task.controller.abort();
  }
  inFlightCache.clear();
  for (const url of objectUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  objectUrlCache.clear();
  permanentlyFailedIds.clear();
  sessionSkippedIds.clear();
}

async function persistClientThumbnail(nodeId: string, blob: Blob): Promise<void> {
  try {
    const res = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/thumbnail`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": blob.type || "image/webp" },
      body: blob,
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      readonly thumbnailStatus?: "READY" | undefined;
      readonly thumbnailVersion?: string | null | undefined;
    };
    if (data.thumbnailStatus === "READY") {
      patchNodeThumbnailCache({
        nodeId,
        thumbnailStatus: "READY",
        thumbnailVersion: data.thumbnailVersion ?? null,
      });
    }
  } catch {
    // Best-effort persistence; local object URL stays visible for the current session.
  }
}

async function markThumbnailUnavailable(nodeId: string): Promise<void> {
  try {
    const res = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/thumbnail/unavailable`, {
      method: "POST",
      credentials: "include",
    });
    if (!res.ok) return;
    const data = (await res.json()) as {
      readonly thumbnailStatus?: "NONE" | "PENDING" | "PROCESSING" | "READY" | "FAILED" | undefined;
    };
    if (data.thumbnailStatus === "FAILED" || data.thumbnailStatus === "READY") {
      patchNodeThumbnailCache({
        nodeId,
        thumbnailStatus: data.thumbnailStatus,
      });
    }
  } catch {
    // Best-effort persistence; permanentlyFailedIds already prevents retry this session.
  }
}

function getOrCreateInFlightTask(params: {
  readonly nodeId: string;
  readonly kind: ClientThumbnailKind;
  readonly expectedSize?: number | undefined;
}): InFlightTask {
  const existing = inFlightCache.get(params.nodeId);
  if (existing && !existing.controller.signal.aborted) return existing;

  const myEpoch = cacheEpoch;
  const controller = new AbortController();
  const pool = params.kind === "video" ? videoPool : documentPool;

  const promise = (async () => {
    let acquired = false;
    try {
      acquired = await acquirePoolSlot(pool, controller.signal);
      if (!acquired || myEpoch !== cacheEpoch) return null;

      const contentUrl = getNodeContentUrl(params.nodeId, { proxy: true });
      let resultBlob: Blob | null = null;

      if (params.kind === "video") {
        const { captureVideoPosterBlob } = await import("./media/video-thumbnail");
        resultBlob = await captureVideoPosterBlob(contentUrl, controller.signal);
        if (controller.signal.aborted || myEpoch !== cacheEpoch) return null;
        if (!resultBlob || resultBlob.size === 0 || resultBlob.size > MAX_CLIENT_THUMBNAIL_BYTES) {
          sessionSkippedIds.add(params.nodeId);
          return null;
        }
      } else {
        const { captureDocumentThumbnailBlob } = await import("./document-thumbnail");
        const outcome = await captureDocumentThumbnailBlob({
          contentUrl,
          kind: params.kind,
          expectedSize: params.expectedSize,
          signal: controller.signal,
        });
        if (outcome.kind === "aborted" || controller.signal.aborted || myEpoch !== cacheEpoch) {
          return null;
        }
        if (outcome.kind === "too-large" || outcome.kind === "transient-error") {
          sessionSkippedIds.add(params.nodeId);
          return null;
        }
        if (outcome.kind === "unavailable") {
          permanentlyFailedIds.add(params.nodeId);
          void markThumbnailUnavailable(params.nodeId);
          return null;
        }
        if (outcome.blob.size > MAX_CLIENT_THUMBNAIL_BYTES) {
          sessionSkippedIds.add(params.nodeId);
          return null;
        }
        resultBlob = outcome.blob;
      }

      if (myEpoch !== cacheEpoch || controller.signal.aborted) {
        return null;
      }

      const objectUrl = URL.createObjectURL(resultBlob);
      setCachedClientThumbnailUrl(params.nodeId, objectUrl);
      void persistClientThumbnail(params.nodeId, resultBlob);
      return objectUrl;
    } finally {
      if (inFlightCache.get(params.nodeId)?.controller === controller) {
        inFlightCache.delete(params.nodeId);
      }
      if (acquired) {
        releasePoolSlot(pool);
      }
    }
  })();

  const entry: InFlightTask = { controller, promise, subscribers: 0 };
  inFlightCache.set(params.nodeId, entry);
  return entry;
}

/**
 * Extracts a client-side thumbnail (video frame or document first page/slide/sheet)
 * lazily with strict per-engine concurrency, ref-counted viewport abort support, and
 * persistent server WebP caching.
 */
export function requestClientThumbnail(params: {
  readonly nodeId: string;
  readonly kind: ClientThumbnailKind;
  readonly expectedSize?: number | undefined;
  readonly signal: AbortSignal;
}): Promise<string | null> {
  const { nodeId, kind, expectedSize, signal } = params;

  const cached = getCachedClientThumbnailUrl(nodeId);
  if (cached) return Promise.resolve(cached);
  if (permanentlyFailedIds.has(nodeId) || sessionSkippedIds.has(nodeId)) {
    return Promise.resolve(null);
  }
  if (signal.aborted) return Promise.resolve(null);

  const entry = getOrCreateInFlightTask({ nodeId, kind, expectedSize });
  entry.subscribers += 1;

  let released = false;
  const cleanupSubscriber = () => {
    if (released) return;
    released = true;
    signal.removeEventListener("abort", cleanupSubscriber);
    entry.subscribers = Math.max(0, entry.subscribers - 1);
    if (entry.subscribers === 0) {
      if (inFlightCache.get(nodeId) === entry) {
        inFlightCache.delete(nodeId);
      }
      entry.controller.abort();
    }
  };

  signal.addEventListener("abort", cleanupSubscriber, { once: true });

  return entry.promise.then(
    (url) => {
      cleanupSubscriber();
      return signal.aborted ? null : url;
    },
    () => {
      cleanupSubscriber();
      return null;
    },
  );
}

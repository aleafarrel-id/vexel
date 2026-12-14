import type { UploadPartUrlDto, UploadSessionDto, UploadedPartDto } from "@vexel/shared/core";
import { ApiClientError, apiClient, formatRetryWait, parseApiError } from "../../../lib/api-client";
import { authKeys } from "../../../lib/queries/auth.queries";
import { nodeKeys } from "../../../lib/queries/nodes.queries";
import { publicShareKeys } from "../../../lib/queries/public-share.queries";
import { systemKeys } from "../../../lib/queries/system.queries";
import { queryClient } from "../../../lib/query-client";
import {
  type UploadEnqueueInput,
  type UploadTask,
  useUploadStore,
} from "../../../stores/upload.store";

const MAX_CONCURRENT_FILES = 2;
const MAX_CONCURRENT_CHUNKS = 3;
const MAX_PART_ATTEMPTS = 3;
const MAX_INIT_RATE_LIMIT_RETRIES = 2;
const MAX_AUTO_RETRY_WAIT_MS = 15_000;
const BASE_RETRY_DELAY_MS = 1000;

const activeControllers = new Map<string, AbortController>();
const runningTaskIds = new Set<string>();
let activeFileCount = 0;

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "AbortError"
    : err instanceof Error && err.name === "AbortError";
}

class LocalFileReadError extends Error {
  constructor() {
    super("Could not read file. Close any app using it and try again.");
    this.name = "LocalFileReadError";
  }
}

async function assertBlobReadable(blob: Blob): Promise<void> {
  if (blob.size <= 0) return;
  try {
    await blob.slice(0, 1).arrayBuffer();
  } catch {
    throw new LocalFileReadError();
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function shareHeaders(shareToken: string | null): Record<string, string> {
  return shareToken ? { "X-Share-Token": shareToken } : {};
}

async function initUploadSession(task: UploadTask, signal: AbortSignal): Promise<UploadSessionDto> {
  for (let attempt = 0; attempt <= MAX_INIT_RATE_LIMIT_RETRIES; attempt += 1) {
    const res = await fetch("/api/uploads/init", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        parentId: task.parentId,
        fileName: task.fileName,
        mimeType: task.file.type || "application/octet-stream",
        totalSize: task.totalBytes,
        ...(task.shareToken ? { shareToken: task.shareToken } : {}),
      }),
      signal,
    });
    if (res.ok) {
      return (await res.json()) as UploadSessionDto;
    }
    const apiError = await parseApiError(res, "Unable to start upload.");
    const retryWaitMs =
      apiError.status === 429
        ? apiError.retryAfterSec
          ? apiError.retryAfterSec * 1000
          : BASE_RETRY_DELAY_MS * 2 ** (attempt + 1)
        : null;
    if (
      retryWaitMs !== null &&
      attempt < MAX_INIT_RATE_LIMIT_RETRIES &&
      retryWaitMs <= MAX_AUTO_RETRY_WAIT_MS
    ) {
      await sleep(retryWaitMs, signal);
      continue;
    }
    throw apiError;
  }
  throw new Error("Unable to start upload.");
}

async function uploadPartViaProxy(params: {
  readonly uploadId: string;
  readonly partNumber: number;
  readonly chunk: Blob;
  readonly shareToken: string | null;
  readonly signal: AbortSignal;
}): Promise<UploadedPartDto> {
  const { uploadId, partNumber, chunk, shareToken, signal } = params;
  try {
    const partRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/part/${partNumber}`, {
      method: "PUT",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
        ...shareHeaders(shareToken),
      },
      body: chunk,
      signal,
    });
    if (!partRes.ok) {
      throw await parseApiError(partRes, `Failed uploading part ${partNumber}.`);
    }
    return (await partRes.json()) as UploadedPartDto;
  } catch (err) {
    if (err instanceof TypeError) {
      await assertBlobReadable(chunk);
    }
    throw err;
  }
}

async function uploadSinglePart(params: {
  readonly uploadId: string;
  readonly partNumber: number;
  readonly chunk: Blob;
  readonly shareToken: string | null;
  readonly directUpload: boolean;
  readonly onFallbackToProxy: () => void;
  readonly signal: AbortSignal;
}): Promise<UploadedPartDto> {
  const { uploadId, partNumber, chunk, shareToken, directUpload, onFallbackToProxy, signal } =
    params;

  if (directUpload) {
    const urlRes = await fetch(
      `/api/uploads/${encodeURIComponent(uploadId)}/part-url/${partNumber}`,
      { credentials: "include", headers: shareHeaders(shareToken), signal },
    );
    if (!urlRes.ok) {
      throw await parseApiError(urlRes, "Unable to prepare part upload.");
    }
    const { url } = (await urlRes.json()) as UploadPartUrlDto;

    try {
      const putRes = await fetch(url, {
        method: "PUT",
        body: chunk,
        signal,
      });
      if (!putRes.ok) {
        throw new Error(`Storage provider rejected part ${partNumber} (${putRes.status}).`);
      }
      const etag = putRes.headers.get("etag") ?? putRes.headers.get("ETag");
      if (!etag) {
        // Bucket CORS is likely missing ExposeHeaders: ["ETag"]; fall back to server proxy.
        onFallbackToProxy();
        return uploadPartViaProxy({ uploadId, partNumber, chunk, shareToken, signal });
      }
      return { partNumber, etag };
    } catch (err) {
      if (isAbortError(err)) throw err;
      // Direct browser-to-S3/R2 PUT blocked by CORS or network; transparently fall back to API proxy.
      if (err instanceof TypeError) {
        await assertBlobReadable(chunk);
        onFallbackToProxy();
        return uploadPartViaProxy({ uploadId, partNumber, chunk, shareToken, signal });
      }
      throw err;
    }
  }

  return uploadPartViaProxy({ uploadId, partNumber, chunk, shareToken, signal });
}

async function uploadPartWithRetry(params: {
  readonly uploadId: string;
  readonly partNumber: number;
  readonly chunk: Blob;
  readonly shareToken: string | null;
  readonly getDirectUpload: () => boolean;
  readonly onFallbackToProxy: () => void;
  readonly signal: AbortSignal;
}): Promise<UploadedPartDto> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_PART_ATTEMPTS; attempt += 1) {
    try {
      return await uploadSinglePart({
        uploadId: params.uploadId,
        partNumber: params.partNumber,
        chunk: params.chunk,
        shareToken: params.shareToken,
        directUpload: params.getDirectUpload(),
        onFallbackToProxy: params.onFallbackToProxy,
        signal: params.signal,
      });
    } catch (err) {
      if (isAbortError(err) || err instanceof LocalFileReadError) throw err;
      lastError = err;
      if (attempt < MAX_PART_ATTEMPTS - 1) {
        const retryWaitMs =
          err instanceof ApiClientError && err.status === 429 && err.retryAfterSec
            ? Math.min(err.retryAfterSec * 1000, MAX_AUTO_RETRY_WAIT_MS)
            : BASE_RETRY_DELAY_MS * 2 ** attempt;
        await sleep(retryWaitMs, params.signal);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Upload failed.");
}

async function completeUploadSession(
  uploadId: string,
  parts: readonly UploadedPartDto[],
  shareToken: string | null,
  signal: AbortSignal,
): Promise<void> {
  const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
  const res = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...shareHeaders(shareToken) },
    body: JSON.stringify({ parts: sorted }),
    signal,
  });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to finalize upload.");
  }
}

async function abortServerUpload(uploadId: string, shareToken: string | null): Promise<void> {
  try {
    await fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {
      method: "DELETE",
      credentials: "include",
      headers: shareHeaders(shareToken),
      keepalive: true,
    });
  } catch {
    // Housekeeping purges stale upload sessions if the abort request fails.
  }
}

async function runUploadTask(taskId: string): Promise<void> {
  const store = useUploadStore.getState();
  const initialTask = store.tasks.find((t) => t.id === taskId);
  if (!initialTask || initialTask.status !== "queued") {
    runningTaskIds.delete(taskId);
    activeFileCount = Math.max(0, activeFileCount - 1);
    return;
  }

  const controller = new AbortController();
  activeControllers.set(taskId, controller);
  store.updateTask(taskId, { status: "uploading", errorMessage: null, bytesPerSec: 0 });

  try {
    if (initialTask.totalBytes <= 0) {
      throw new Error("Empty files (0 bytes) cannot be uploaded.");
    }

    let resolvedParentId = initialTask.parentId;
    if (initialTask.folderSegments && initialTask.folderSegments.length > 0) {
      resolvedParentId = await ensureFolderPath(
        initialTask.folderSegments,
        initialTask.parentId,
        sharedFolderCache,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      useUploadStore.getState().updateTask(taskId, {
        parentId: resolvedParentId,
        folderSegments: undefined,
      });
    }

    let uploadId = initialTask.uploadId;
    let chunkSize = initialTask.chunkSize;
    let totalParts = initialTask.totalParts;
    let directUpload = initialTask.directUpload;

    if (!uploadId) {
      const taskForInit =
        resolvedParentId === initialTask.parentId
          ? initialTask
          : { ...initialTask, parentId: resolvedParentId };
      const session = await initUploadSession(taskForInit, controller.signal);
      if (
        controller.signal.aborted ||
        !useUploadStore.getState().tasks.some((t) => t.id === taskId)
      ) {
        void abortServerUpload(session.uploadId, initialTask.shareToken);
        return;
      }
      uploadId = session.uploadId;
      chunkSize = session.chunkSize;
      totalParts = session.totalParts;
      directUpload = session.directUpload;
      useUploadStore.getState().updateTask(taskId, {
        uploadId,
        chunkSize,
        totalParts,
        directUpload,
      });
    }

    const completedMap = new Map<number, UploadedPartDto>();
    for (const part of initialTask.uploadedParts) {
      completedMap.set(part.partNumber, part);
    }

    const remainingPartNumbers: number[] = [];
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      if (!completedMap.has(partNumber)) {
        remainingPartNumbers.push(partNumber);
      }
    }

    let uploadedBytesSoFar = 0;
    for (const partNumber of completedMap.keys()) {
      const start = (partNumber - 1) * chunkSize;
      const end = Math.min(start + chunkSize, initialTask.totalBytes);
      uploadedBytesSoFar += Math.max(0, end - start);
    }

    const startedAt = performance.now();
    let bytesTransferredThisRun = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < remainingPartNumbers.length) {
        if (controller.signal.aborted) return;
        const partNumber = remainingPartNumbers[cursor];
        cursor += 1;
        if (partNumber === undefined) return;

        const start = (partNumber - 1) * chunkSize;
        const end = Math.min(start + chunkSize, initialTask.totalBytes);
        const chunk = initialTask.file.slice(start, end);

        const uploadedPart = await uploadPartWithRetry({
          uploadId,
          partNumber,
          chunk,
          shareToken: initialTask.shareToken,
          getDirectUpload: () => directUpload,
          onFallbackToProxy: () => {
            directUpload = false;
            useUploadStore.getState().updateTask(taskId, { directUpload: false });
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        completedMap.set(partNumber, uploadedPart);
        uploadedBytesSoFar += chunk.size;
        bytesTransferredThisRun += chunk.size;

        const elapsedSec = Math.max(0.15, (performance.now() - startedAt) / 1000);
        useUploadStore.getState().updateTask(taskId, {
          loadedBytes: Math.min(uploadedBytesSoFar, initialTask.totalBytes),
          bytesPerSec: Math.round(bytesTransferredThisRun / elapsedSec),
          uploadedParts: Array.from(completedMap.values()),
        });
      }
    };

    const workerCount = Math.min(MAX_CONCURRENT_CHUNKS, Math.max(1, remainingPartNumbers.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (controller.signal.aborted) return;

    await completeUploadSession(
      uploadId,
      Array.from(completedMap.values()),
      initialTask.shareToken,
      controller.signal,
    );

    useUploadStore.getState().updateTask(taskId, {
      status: "completed",
      loadedBytes: initialTask.totalBytes,
      bytesPerSec: 0,
      errorMessage: null,
    });

    if (initialTask.shareToken) {
      await queryClient.invalidateQueries({
        queryKey: publicShareKeys.byToken(initialTask.shareToken),
      });
    } else {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    }
  } catch (err) {
    if (controller.signal.aborted) {
      return;
    }
    // Abort any sibling concurrent chunk workers immediately so they cannot overwrite
    // the errored task's store state or race with a subsequent Retry.
    controller.abort();
    const message =
      err instanceof ApiClientError && err.status === 429
        ? `Upload limit reached. Wait ${formatRetryWait(err.retryAfterSec)} and tap Retry.`
        : err instanceof TypeError
          ? "Network connection interrupted. Try again."
          : err instanceof Error && err.message.trim().length > 0
            ? err.message
            : "Upload failed.";
    const isExpiredOrMissingSession =
      err instanceof ApiClientError && (err.status === 404 || err.status === 410);
    useUploadStore.getState().updateTask(taskId, {
      status: "error",
      bytesPerSec: 0,
      errorMessage: message,
      ...(isExpiredOrMissingSession ? { uploadId: null, uploadedParts: [], loadedBytes: 0 } : {}),
    });
  } finally {
    if (activeControllers.get(taskId) === controller) {
      activeControllers.delete(taskId);
    }
    runningTaskIds.delete(taskId);
    activeFileCount = Math.max(0, activeFileCount - 1);
    pumpUploadQueue();
  }
}

export function pumpUploadQueue(): void {
  while (activeFileCount < MAX_CONCURRENT_FILES) {
    const nextQueued = useUploadStore
      .getState()
      .tasks.find((t) => t.status === "queued" && !runningTaskIds.has(t.id));
    if (!nextQueued) break;
    runningTaskIds.add(nextQueued.id);
    activeFileCount += 1;
    void runUploadTask(nextQueued.id);
  }
}

export function enqueueFileUploads(entries: readonly UploadEnqueueInput[]): void {
  if (entries.length === 0) return;
  useUploadStore.getState().addTasks(entries);
  pumpUploadQueue();
}

export function pauseUploadTask(taskId: string): void {
  const controller = activeControllers.get(taskId);
  if (controller) {
    controller.abort();
  }
  useUploadStore.getState().updateTask(taskId, { status: "paused", bytesPerSec: 0 });
}

export function resumeUploadTask(taskId: string): void {
  useUploadStore.getState().updateTask(taskId, {
    status: "queued",
    errorMessage: null,
  });
  pumpUploadQueue();
}

export function retryUploadTask(taskId: string): void {
  useUploadStore.getState().updateTask(taskId, {
    status: "queued",
    errorMessage: null,
  });
  pumpUploadQueue();
}

export function cancelUploadTask(taskId: string): void {
  const task = useUploadStore.getState().tasks.find((t) => t.id === taskId);
  const controller = activeControllers.get(taskId);
  if (controller) {
    controller.abort();
  }
  useUploadStore.getState().removeTask(taskId);
  if (task?.uploadId && task.status !== "completed") {
    void abortServerUpload(task.uploadId, task.shareToken);
  }
}

/**
 * Aborts active/paused server upload sessions during page unload (`pagehide`)
 * using `keepalive: true` so S3/R2 Ongoing Multipart Uploads do not leak.
 */
export function abortActiveUploadsOnPageHide(): void {
  const tasks = useUploadStore.getState().tasks;
  for (const task of tasks) {
    if (task.uploadId && task.status !== "completed") {
      void abortServerUpload(task.uploadId, task.shareToken);
    }
  }
}

/**
 * Aborts all active transfers and clears the upload queue (called on sign-out).
 */
export function resetAllUploadTasks(): void {
  uploadSessionEpoch += 1;
  folderSessionController.abort();
  folderSessionController = new AbortController();
  const tasks = useUploadStore.getState().tasks;
  for (const task of tasks) {
    if (task.uploadId && task.status !== "completed") {
      void abortServerUpload(task.uploadId, task.shareToken);
    }
  }
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();
  sharedFolderCache.clear();
  inFlightFolderPromises.clear();
  useUploadStore.getState().clearAll();
}

let uploadSessionEpoch = 0;
let folderSessionController = new AbortController();
const sharedFolderCache = new Map<string, string>();
const inFlightFolderPromises = new Map<string, Promise<string | null>>();

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException("Upload cancelled.", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Upload cancelled.", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

const MAX_FOLDER_LOOKUP_PAGES = 20;

async function createOrLookupSingleFolder(
  parentId: string | null,
  segment: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) {
    throw new DOMException("Upload cancelled.", "AbortError");
  }
  const res = await apiClient.api.nodes.folder.$post(
    {
      json: { parentId, name: segment },
    },
    { init: signal ? { signal } : undefined },
  );
  if (res.ok) {
    const data = (await res.json()) as { node: { id: string } };
    void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    return data.node.id;
  }

  // Folder may already exist; paginate through children of parentId to find it.
  let cursor: string | undefined;
  for (let page = 0; page < MAX_FOLDER_LOOKUP_PAGES; page += 1) {
    if (signal?.aborted) {
      throw new DOMException("Upload cancelled.", "AbortError");
    }
    const listRes = await apiClient.api.nodes.$get(
      {
        query: {
          ...(parentId ? { parentId } : {}),
          ...(cursor ? { cursor } : {}),
          limit: "250",
        },
      },
      { init: signal ? { signal } : undefined },
    );
    if (!listRes.ok) {
      throw await parseApiError(res, `Unable to create folder "${segment}".`);
    }
    const listData = (await listRes.json()) as {
      items: Array<{ id: string; name: string; type: string }>;
      nextCursor?: string | null;
    };
    const match = listData.items.find(
      (item) => item.type === "FOLDER" && item.name.toLowerCase() === segment.toLowerCase(),
    );
    if (match) {
      return match.id;
    }
    if (!listData.nextCursor) {
      break;
    }
    cursor = listData.nextCursor;
  }
  throw await parseApiError(res, `Unable to create folder "${segment}".`);
}

async function ensureFolderPath(
  segments: readonly string[],
  rootParentId: string | null,
  cache: Map<string, string>,
  signal?: AbortSignal,
): Promise<string | null> {
  const myEpoch = uploadSessionEpoch;
  let parentId = rootParentId;
  let pathKey = rootParentId ?? "root";

  for (const segment of segments) {
    if (signal?.aborted) {
      throw new DOMException("Upload cancelled.", "AbortError");
    }
    pathKey = `${pathKey}/${segment}`;
    const existing = cache.get(pathKey);
    if (existing) {
      parentId = existing;
      continue;
    }

    let pending = inFlightFolderPromises.get(pathKey);
    if (!pending) {
      const capturedParentId = parentId;
      const capturedPathKey = pathKey;
      // Bind shared folder creation/lookup to the session-wide controller (never a single task's
      // AbortSignal) so cancelling Task A never aborts sibling Task B awaiting the same folder.
      pending = createOrLookupSingleFolder(
        capturedParentId,
        segment,
        folderSessionController.signal,
      )
        .then((id) => {
          if (myEpoch === uploadSessionEpoch) {
            cache.set(capturedPathKey, id);
          }
          return id;
        })
        .finally(() => {
          if (inFlightFolderPromises.get(capturedPathKey) === pending) {
            inFlightFolderPromises.delete(capturedPathKey);
          }
        });
      pending.catch(() => undefined);
      inFlightFolderPromises.set(pathKey, pending);
    }

    const resolvedId = await raceWithAbort(pending, signal);
    if (signal?.aborted) {
      throw new DOMException("Upload cancelled.", "AbortError");
    }
    if (!resolvedId) {
      throw new Error(`Unable to resolve folder "${segment}".`);
    }
    parentId = resolvedId;
  }

  return parentId;
}

/**
 * Enqueues dropped or selected folder hierarchies immediately so the upload UI
 * appears on frame 1, then lazily resolves nested folder paths as tasks run.
 */
export function enqueueStructuredUpload(
  items: readonly { readonly file: File; readonly relativePath?: string | undefined }[],
  rootParentId: string | null,
): void {
  if (items.length === 0) return;

  // Clear per-batch folder cache so deleted/renamed folders from earlier sessions are recreated cleanly.
  if (
    activeFileCount === 0 &&
    !useUploadStore.getState().tasks.some((t) => t.status === "queued")
  ) {
    sharedFolderCache.clear();
  }

  const entries: UploadEnqueueInput[] = items.map((item) => {
    const rawPath = item.relativePath || item.file.webkitRelativePath || "";
    const segments = rawPath.split("/").filter(Boolean);
    const folderSegments = segments.length > 1 ? segments.slice(0, -1) : undefined;
    return {
      file: item.file,
      parentId: rootParentId,
      ...(folderSegments && folderSegments.length > 0 ? { folderSegments } : {}),
    };
  });

  enqueueFileUploads(entries);
}

export { extractDroppedItems } from "./dropped-items";

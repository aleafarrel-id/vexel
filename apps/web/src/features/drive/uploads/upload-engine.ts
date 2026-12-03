import type { UploadPartUrlDto, UploadSessionDto, UploadedPartDto } from "@vexel/shared";
import { apiClient, parseApiError } from "../../../lib/api-client";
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
const BASE_RETRY_DELAY_MS = 1000;

const activeControllers = new Map<string, AbortController>();
let activeFileCount = 0;

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "AbortError"
    : err instanceof Error && err.name === "AbortError";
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
  if (!res.ok) {
    throw await parseApiError(res, "Unable to start upload.");
  }
  return (await res.json()) as UploadSessionDto;
}

async function uploadPartViaProxy(params: {
  readonly uploadId: string;
  readonly partNumber: number;
  readonly chunk: Blob;
  readonly shareToken: string | null;
  readonly signal: AbortSignal;
}): Promise<UploadedPartDto> {
  const { uploadId, partNumber, chunk, shareToken, signal } = params;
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
      if (isAbortError(err)) throw err;
      lastError = err;
      if (attempt < MAX_PART_ATTEMPTS - 1) {
        await sleep(BASE_RETRY_DELAY_MS * 2 ** attempt, params.signal);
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
    });
  } catch {
    // Housekeeping purges stale upload sessions if the abort request fails.
  }
}

async function runUploadTask(taskId: string): Promise<void> {
  const store = useUploadStore.getState();
  const initialTask = store.tasks.find((t) => t.id === taskId);
  if (!initialTask || initialTask.status !== "queued") return;

  const controller = new AbortController();
  activeControllers.set(taskId, controller);
  store.updateTask(taskId, { status: "uploading", errorMessage: null, bytesPerSec: 0 });

  try {
    if (initialTask.totalBytes <= 0) {
      throw new Error("Empty files (0 bytes) cannot be uploaded.");
    }

    let uploadId = initialTask.uploadId;
    let chunkSize = initialTask.chunkSize;
    let totalParts = initialTask.totalParts;
    let directUpload = initialTask.directUpload;

    if (!uploadId) {
      const session = await initUploadSession(initialTask, controller.signal);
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
    if (isAbortError(err)) {
      return;
    }
    const message =
      err instanceof TypeError
        ? "Network connection interrupted. Try again."
        : err instanceof Error && err.message.trim().length > 0
          ? err.message
          : "Upload failed.";
    useUploadStore.getState().updateTask(taskId, {
      status: "error",
      bytesPerSec: 0,
      errorMessage: message,
    });
  } finally {
    activeControllers.delete(taskId);
    activeFileCount = Math.max(0, activeFileCount - 1);
    pumpUploadQueue();
  }
}

export function pumpUploadQueue(): void {
  while (activeFileCount < MAX_CONCURRENT_FILES) {
    const nextQueued = useUploadStore.getState().tasks.find((t) => t.status === "queued");
    if (!nextQueued) break;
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
 * Aborts all active transfers and clears the upload queue (called on sign-out).
 */
export function resetAllUploadTasks(): void {
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();
  useUploadStore.getState().clearAll();
}

async function ensureFolderPath(
  segments: readonly string[],
  rootParentId: string | null,
  cache: Map<string, string>,
): Promise<string | null> {
  let parentId = rootParentId;
  let pathKey = rootParentId ?? "root";

  for (const segment of segments) {
    pathKey = `${pathKey}/${segment}`;
    const existing = cache.get(pathKey);
    if (existing) {
      parentId = existing;
      continue;
    }

    const res = await apiClient.api.nodes.folder.$post({
      json: { parentId, name: segment },
    });
    if (res.ok) {
      const data = (await res.json()) as { node: { id: string } };
      cache.set(pathKey, data.node.id);
      parentId = data.node.id;
    } else {
      // Folder may already exist; look up matching child in parentId.
      const listRes = await apiClient.api.nodes.$get({
        query: parentId ? { parentId } : {},
      });
      if (!listRes.ok) {
        throw await parseApiError(res, `Unable to create folder "${segment}".`);
      }
      const listData = (await listRes.json()) as {
        items: Array<{ id: string; name: string; type: string }>;
      };
      const match = listData.items.find((item) => item.type === "FOLDER" && item.name === segment);
      if (!match) {
        throw await parseApiError(res, `Unable to create folder "${segment}".`);
      }
      cache.set(pathKey, match.id);
      parentId = match.id;
    }
  }

  return parentId;
}

/**
 * Recreates nested folder hierarchies from `webkitRelativePath` (folder picker or
 * recursive OS drop) and enqueues all contained files into their target folders.
 */
export async function enqueueStructuredUpload(
  items: readonly { readonly file: File; readonly relativePath?: string | undefined }[],
  rootParentId: string | null,
): Promise<void> {
  const folderCache = new Map<string, string>();
  const entries: UploadEnqueueInput[] = [];

  for (const item of items) {
    const rawPath = item.relativePath || item.file.webkitRelativePath || "";
    const segments = rawPath.split("/").filter(Boolean);
    const folderSegments = segments.length > 1 ? segments.slice(0, -1) : [];

    const targetParentId =
      folderSegments.length > 0
        ? await ensureFolderPath(folderSegments, rootParentId, folderCache)
        : rootParentId;
    entries.push({ file: item.file, parentId: targetParentId });
  }

  if (folderCache.size > 0) {
    await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
  }
  enqueueFileUploads(entries);
}

interface WebkitFileEntry {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitFileEntry[]) => void,
      error?: (err: unknown) => void,
    ) => void;
  };
}

async function readEntryTree(
  entry: WebkitFileEntry,
  prefix = "",
): Promise<Array<{ file: File; relativePath: string }>> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file?.(resolve, reject);
    });
    return [{ file, relativePath: `${prefix}${entry.name}` }];
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const collected: Array<{ file: File; relativePath: string }> = [];
    let batch: WebkitFileEntry[];
    do {
      batch = await new Promise<WebkitFileEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      for (const child of batch) {
        const nested = await readEntryTree(child, `${prefix}${entry.name}/`);
        collected.push(...nested);
      }
    } while (batch.length > 0);
    return collected;
  }
  return [];
}

/**
 * Extracts dropped files and nested directories from a browser DragEvent.
 */
export async function extractDroppedItems(
  dataTransfer: DataTransfer,
): Promise<Array<{ file: File; relativePath: string }>> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: WebkitFileEntry[] = [];
  for (const item of items) {
    const maybeGetEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => WebkitFileEntry | null }
    ).webkitGetAsEntry;
    if (typeof maybeGetEntry === "function") {
      const entry = maybeGetEntry.call(item);
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const results: Array<{ file: File; relativePath: string }> = [];
    for (const entry of entries) {
      results.push(...(await readEntryTree(entry)));
    }
    return results;
  }

  return Array.from(dataTransfer.files).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}

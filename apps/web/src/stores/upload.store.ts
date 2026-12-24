import type { UploadedPartDto } from "@vexel/shared/core";
import { create } from "zustand";

export type UploadTaskStatus = "queued" | "uploading" | "paused" | "completed" | "error";

export interface UploadTask {
  readonly id: string;
  readonly file: File;
  readonly fileName: string;
  readonly parentId: string | null;
  /** Original destination parent ID before lazy subfolder resolution (preserved for 404 retries). */
  readonly rootParentId: string | null;
  readonly folderSegments?: readonly string[] | undefined;
  readonly shareToken: string | null;
  readonly status: UploadTaskStatus;
  readonly retryable: boolean;
  readonly totalBytes: number;
  readonly loadedBytes: number;
  readonly bytesPerSec: number;
  readonly uploadId: string | null;
  readonly chunkSize: number;
  readonly totalParts: number;
  readonly directUpload: boolean;
  readonly uploadedParts: readonly UploadedPartDto[];
  readonly errorMessage: string | null;
  readonly createdAt: number;
}

export interface UploadEnqueueInput {
  readonly file: File;
  readonly parentId: string | null;
  readonly folderSegments?: readonly string[] | undefined;
  readonly shareToken?: string | null | undefined;
}

interface UploadStoreState {
  readonly tasks: readonly UploadTask[];
  readonly isCollapsed: boolean;
  readonly addTasks: (entries: readonly UploadEnqueueInput[]) => readonly UploadTask[];
  readonly updateTask: (id: string, patch: Partial<UploadTask>) => void;
  readonly removeTask: (id: string) => void;
  readonly dismissFinished: () => void;
  readonly clearAll: () => void;
  readonly setCollapsed: (isCollapsed: boolean) => void;
}

function createTaskId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `upload-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildUploadBatchDedupeKey(params: {
  readonly shareToken: string | null;
  readonly rootParentId: string | null;
  readonly folderSegments?: readonly string[] | undefined;
  readonly fileName: string;
}): string {
  const segKey = (params.folderSegments ?? [])
    .map((s) => s.normalize("NFC").toLowerCase())
    .join("/");
  return `${params.shareToken ?? ""}::${params.rootParentId ?? "root"}::${segKey}::${params.fileName.normalize("NFC").toLowerCase()}`;
}

export const useUploadStore = create<UploadStoreState>((set, get) => ({
  tasks: [],
  isCollapsed: false,
  addTasks: (entries) => {
    const now = Date.now();
    // Track case-insensitive destination paths of already active tasks + earlier entries in this batch
    // so duplicate filenames are caught immediately instead of uploading 100% into a guaranteed 409.
    const activeKeys = new Set<string>();
    for (const existing of get().tasks) {
      if (
        existing.status === "queued" ||
        existing.status === "uploading" ||
        existing.status === "paused"
      ) {
        activeKeys.add(
          buildUploadBatchDedupeKey({
            shareToken: existing.shareToken,
            rootParentId: existing.rootParentId,
            folderSegments: existing.folderSegments,
            fileName: existing.fileName,
          }),
        );
      }
    }

    const created: UploadTask[] = entries.map((entry) => {
      const shareToken = entry.shareToken ?? null;
      const folderSegments =
        entry.folderSegments && entry.folderSegments.length > 0 ? entry.folderSegments : undefined;
      const isEmpty = entry.file.size <= 0;
      const dedupeKey = buildUploadBatchDedupeKey({
        shareToken,
        rootParentId: entry.parentId,
        folderSegments,
        fileName: entry.file.name,
      });
      const isDuplicate = !isEmpty && activeKeys.has(dedupeKey);
      if (!isEmpty && !isDuplicate) {
        activeKeys.add(dedupeKey);
      }

      const status: UploadTaskStatus = isEmpty || isDuplicate ? "error" : "queued";
      const errorMessage = isEmpty
        ? "Empty files (0 B) cannot be uploaded."
        : isDuplicate
          ? "Duplicate file name already queued in this folder."
          : null;

      return {
        id: createTaskId(),
        file: entry.file,
        fileName: entry.file.name,
        parentId: entry.parentId,
        rootParentId: entry.parentId,
        ...(folderSegments ? { folderSegments } : {}),
        shareToken,
        status,
        retryable: !isEmpty && !isDuplicate,
        totalBytes: entry.file.size,
        loadedBytes: 0,
        bytesPerSec: 0,
        uploadId: null,
        chunkSize: 0,
        totalParts: 0,
        directUpload: false,
        uploadedParts: [],
        errorMessage,
        createdAt: now,
      };
    });

    set((state) => ({
      tasks: [...created, ...state.tasks],
      isCollapsed: false,
    }));
    return created;
  },
  updateTask: (id, patch) => {
    set((state) => ({
      tasks: state.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
    }));
  },
  removeTask: (id) => {
    set((state) => ({
      tasks: state.tasks.filter((task) => task.id !== id),
    }));
  },
  dismissFinished: () => {
    set((state) => ({
      tasks: state.tasks.filter((task) => task.status !== "completed" && task.status !== "error"),
    }));
  },
  clearAll: () => set({ tasks: [], isCollapsed: false }),
  setCollapsed: (isCollapsed) => set({ isCollapsed }),
}));

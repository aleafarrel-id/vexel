import type { UploadedPartDto } from "@vexel/shared/core";
import { create } from "zustand";

export type UploadTaskStatus = "queued" | "uploading" | "paused" | "completed" | "error";

export interface UploadTask {
  readonly id: string;
  readonly file: File;
  readonly fileName: string;
  readonly parentId: string | null;
  readonly folderSegments?: readonly string[] | undefined;
  readonly shareToken: string | null;
  readonly status: UploadTaskStatus;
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

export const useUploadStore = create<UploadStoreState>((set) => ({
  tasks: [],
  isCollapsed: false,
  addTasks: (entries) => {
    const now = Date.now();
    const created: UploadTask[] = entries.map((entry) => {
      const isEmpty = entry.file.size <= 0;
      return {
        id: createTaskId(),
        file: entry.file,
        fileName: entry.file.name,
        parentId: entry.parentId,
        ...(entry.folderSegments && entry.folderSegments.length > 0
          ? { folderSegments: entry.folderSegments }
          : {}),
        shareToken: entry.shareToken ?? null,
        status: isEmpty ? "error" : "queued",
        totalBytes: entry.file.size,
        loadedBytes: 0,
        bytesPerSec: 0,
        uploadId: null,
        chunkSize: 0,
        totalParts: 0,
        directUpload: false,
        uploadedParts: [],
        errorMessage: isEmpty ? "Empty files (0 B) cannot be uploaded." : null,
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

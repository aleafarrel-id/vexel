import { create } from "zustand";

export type DownloadTaskStatus = "preparing" | "downloading" | "completed" | "error";

export interface DownloadTask {
  readonly id: string;
  readonly fileName: string;
  readonly status: DownloadTaskStatus;
  readonly loadedBytes: number;
  readonly estimatedBytes: number;
  readonly fileCount: number;
  readonly bytesPerSec: number;
  readonly errorMessage: string | null;
  readonly createdAt: number;
}

export interface DownloadTaskCreateInput {
  readonly fileName: string;
  readonly estimatedBytes?: number | undefined;
  readonly fileCount?: number | undefined;
}

interface DownloadStoreState {
  readonly tasks: readonly DownloadTask[];
  readonly addTask: (input: DownloadTaskCreateInput) => DownloadTask;
  readonly updateTask: (id: string, patch: Partial<DownloadTask>) => void;
  readonly removeTask: (id: string) => void;
  readonly dismissFinished: () => void;
  readonly clearAll: () => void;
}

function createDownloadTaskId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `download-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const useDownloadStore = create<DownloadStoreState>((set) => ({
  tasks: [],
  addTask: (input) => {
    const task: DownloadTask = {
      id: createDownloadTaskId(),
      fileName: input.fileName,
      status: "preparing",
      loadedBytes: 0,
      estimatedBytes: input.estimatedBytes ?? 0,
      fileCount: input.fileCount ?? 0,
      bytesPerSec: 0,
      errorMessage: null,
      createdAt: Date.now(),
    };
    set((state) => ({
      tasks: [task, ...state.tasks],
    }));
    return task;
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
  clearAll: () => set({ tasks: [] }),
}));

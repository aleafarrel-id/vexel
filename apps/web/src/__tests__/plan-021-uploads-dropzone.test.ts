import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prioritizeUploadTasksForDisplay } from "../features/drive/uploads/UploadQueueCard";
import {
  MAX_DROPPED_DEPTH,
  MAX_DROPPED_FILES,
  extractDroppedBatch,
  isOsJunkFileName,
} from "../features/drive/uploads/dropped-items";
import {
  createEmptyDroppedFolders,
  dismissFinishedUploadTasks,
  enqueueFileUploads,
  enqueueStructuredUpload,
  resetAllUploadTasks,
  retryUploadTask,
} from "../features/drive/uploads/upload-engine";
import { useUploadStore } from "../stores/upload.store";

interface FakeEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (file: File) => void, err?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (ok: (entries: FakeEntry[]) => void, err?: (err: unknown) => void) => void;
  };
}

function makeFakeFileEntry(name: string, content = "abc"): FakeEntry {
  const file = new File([content], name, { type: "text/plain" });
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (ok) => ok(file),
  };
}

function makeFakeDirEntry(name: string, children: FakeEntry[]): FakeEntry {
  let consumed = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => ({
      readEntries: (ok) => {
        if (consumed) {
          ok([]);
          return;
        }
        consumed = true;
        ok(children);
      },
    }),
  };
}

function makeDataTransfer(entries: FakeEntry[]): DataTransfer {
  return {
    items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })),
    files: [],
  } as unknown as DataTransfer;
}

async function waitForTaskState(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for upload task state transition.");
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAllUploadTasks();
});

describe("Plan 021: Dropzone extraction, empty folders, OS junk & bounds", () => {
  it("recognizes OS metadata junk filenames case-insensitively", () => {
    expect(isOsJunkFileName(".DS_Store")).toBe(true);
    expect(isOsJunkFileName(".ds_store")).toBe(true);
    expect(isOsJunkFileName("Thumbs.db")).toBe(true);
    expect(isOsJunkFileName("desktop.ini")).toBe(true);
    expect(isOsJunkFileName("._report.pdf")).toBe(true);
    expect(isOsJunkFileName(".env")).toBe(false);
    expect(isOsJunkFileName(".gitignore")).toBe(false);
    expect(isOsJunkFileName("notes.txt")).toBe(false);
  });

  it("preserves empty root and nested subfolders while filtering OS junk files", async () => {
    const dt = makeDataTransfer([
      makeFakeDirEntry("EmptyRoot", []),
      makeFakeDirEntry("JunkOnlyFolder", [
        makeFakeFileEntry(".DS_Store"),
        makeFakeFileEntry("Thumbs.db"),
        makeFakeFileEntry("._appledouble"),
      ]),
      makeFakeDirEntry("Project", [
        makeFakeFileEntry("readme.md", "hello"),
        makeFakeFileEntry("desktop.ini"),
        makeFakeDirEntry("EmptyChild", [makeFakeDirEntry("DeepEmpty", [])]),
      ]),
    ]);

    const batch = await extractDroppedBatch(dt);
    expect(batch.truncated).toBe(false);
    expect(batch.skippedJunkCount).toBe(4);
    expect(batch.files.map((item) => item.relativePath)).toEqual(["Project/readme.md"]);
    expect(batch.emptyFolders).toEqual([
      ["EmptyRoot"],
      ["JunkOnlyFolder"],
      ["Project", "EmptyChild", "DeepEmpty"],
    ]);
  });

  it("bounds excessive file counts and nesting depth cleanly without hanging", async () => {
    const manyFiles = Array.from(
      { length: MAX_DROPPED_FILES + 25 },
      (_, idx) => new File(["x"], `file-${idx}.txt`, { type: "text/plain" }),
    );
    const dtFiles = {
      items: [],
      files: manyFiles,
    } as unknown as DataTransfer;

    const batch = await extractDroppedBatch(dtFiles);
    expect(batch.truncated).toBe(true);
    expect(batch.files).toHaveLength(MAX_DROPPED_FILES);

    // Build a directory chain deeper than MAX_DROPPED_DEPTH alongside a valid shallow empty folder
    let deepEntry: FakeEntry = makeFakeFileEntry("leaf.txt");
    for (let i = MAX_DROPPED_DEPTH + 3; i >= 1; i -= 1) {
      deepEntry = makeFakeDirEntry(`d${i}`, [deepEntry]);
    }
    const deepBatch = await extractDroppedBatch(
      makeDataTransfer([deepEntry, makeFakeDirEntry("ValidShallowEmpty", [])]),
    );
    expect(deepBatch.truncated).toBe(true);
    expect(deepBatch.depthTruncated).toBe(true);
    expect(deepBatch.filesTruncated).toBe(false);
    expect(deepBatch.files).toHaveLength(0);
    // Sibling shallow empty folder must NOT be poisoned by deep branch's depth truncation!
    expect(deepBatch.emptyFolders).toEqual([["ValidShallowEmpty"]]);
  });
});

describe("Plan 021: Duplicate batch detection & queue hygiene", () => {
  it("flags case-insensitive duplicate filenames upfront in same batch and against active tasks", () => {
    const firstBatch = useUploadStore.getState().addTasks([
      { file: new File(["a"], "Report.PDF"), parentId: "folder-1" },
      { file: new File(["b"], "report.pdf"), parentId: "folder-1" },
      { file: new File(["c"], "report.pdf"), parentId: "folder-2" },
      { file: new File(["d"], "Report.PDF"), parentId: "folder-1", shareToken: "tok-1" },
    ]);

    expect(firstBatch[0]?.status).toBe("queued");
    expect(firstBatch[0]?.retryable).toBe(true);

    // Same folder, different case -> immediately flagged non-retryable error
    expect(firstBatch[1]?.status).toBe("error");
    expect(firstBatch[1]?.retryable).toBe(false);
    expect(firstBatch[1]?.errorMessage).toContain("Duplicate");

    // Different folder or share scope -> allowed
    expect(firstBatch[2]?.status).toBe("queued");
    expect(firstBatch[3]?.status).toBe("queued");

    // Adding another duplicate while first task is still active/paused -> also flagged upfront
    const secondBatch = useUploadStore
      .getState()
      .addTasks([{ file: new File(["e"], "REPORT.pdf"), parentId: "folder-1" }]);
    expect(secondBatch[0]?.status).toBe("error");
    expect(secondBatch[0]?.retryable).toBe(false);
  });

  it("aborts lingering server upload sessions when dismissing finished transfers", async () => {
    const abortedRequests: Array<{ url: string; method: string; shareToken: string | null }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      abortedRequests.push({
        url,
        method: init?.method ?? "GET",
        shareToken: headers.get("X-Share-Token"),
      });
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    const [failedWithSession, completedWithSession] = useUploadStore.getState().addTasks([
      { file: new File(["abc"], "broken.bin"), parentId: null, shareToken: "share-abc" },
      { file: new File(["xyz"], "done.bin"), parentId: null },
    ]);

    if (!failedWithSession || !completedWithSession) {
      throw new Error("Expected tasks to be created");
    }
    useUploadStore.getState().updateTask(failedWithSession.id, {
      status: "error",
      uploadId: "up-leaked-1",
    });
    useUploadStore.getState().updateTask(completedWithSession.id, {
      status: "completed",
      uploadId: "up-done-2",
    });

    dismissFinishedUploadTasks();
    await Promise.resolve();

    expect(useUploadStore.getState().tasks).toHaveLength(0);
    expect(abortedRequests).toEqual([
      {
        url: "/api/uploads/up-leaked-1",
        method: "DELETE",
        shareToken: "share-abc",
      },
    ]);
  });
});

describe("Plan 021: Upload engine 409 abort, 409-only folder lookup & 404 cache recovery", () => {
  it("aborts server upload session on 409 NAME_CONFLICT and blocks Retry loop", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);

      if (method === "POST" && url.endsWith("/api/uploads/init")) {
        return new Response(
          JSON.stringify({
            uploadId: "up-conflict-1",
            chunkSize: 1024,
            totalParts: 1,
            directUpload: false,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "PUT" && url.includes("/api/uploads/up-conflict-1/part/1")) {
        return new Response(JSON.stringify({ partNumber: 1, etag: '"etag-1"' }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "POST" && url.endsWith("/api/uploads/up-conflict-1/complete")) {
        return new Response(
          JSON.stringify({
            code: "NAME_CONFLICT",
            message: "A file with this name already exists.",
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "DELETE" && url.endsWith("/api/uploads/up-conflict-1")) {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({}), { status: 500 });
    }) as typeof fetch;

    enqueueFileUploads([{ file: new File(["hello"], "dup.txt"), parentId: null }]);

    await waitForTaskState(() => useUploadStore.getState().tasks[0]?.status === "error");

    const task = useUploadStore.getState().tasks[0];
    if (!task) throw new Error("Expected failed task");
    expect(task.retryable).toBe(false);
    expect(task.uploadId).toBeNull();
    expect(calls).toContain("DELETE /api/uploads/up-conflict-1");

    // Calling retryUploadTask must be a no-op for non-retryable tasks
    const callCountBeforeRetry = calls.length;
    retryUploadTask(task.id);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(useUploadStore.getState().tasks[0]?.status).toBe("error");
    expect(calls.length).toBe(callCountBeforeRetry);
  });

  it("does NOT scan folder listings on non-409 folder creation failures (e.g. 429/500)", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);

      if (method === "POST" && url.includes("/api/nodes/folder")) {
        return new Response(
          JSON.stringify({ code: "RATE_LIMITED", message: "Too many requests" }),
          { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "10" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as typeof fetch;

    enqueueStructuredUpload(
      [{ file: new File(["hello"], "a.txt"), relativePath: "Photos/a.txt" }],
      null,
    );

    await waitForTaskState(() => useUploadStore.getState().tasks[0]?.status === "error");

    expect(calls.filter((c) => c.startsWith("GET ") && c.includes("/api/nodes"))).toHaveLength(0);
    expect(useUploadStore.getState().tasks[0]?.retryable).toBe(true);
  });

  it("uses case-insensitive folder cache keys, invalidates cache on 404, and recreates folder on Retry", async () => {
    let folderCreateCalls = 0;
    let initAttempts = 0;
    const initParentIds: Array<string | null> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (method === "POST" && url.includes("/api/nodes/folder")) {
        folderCreateCalls += 1;
        return new Response(JSON.stringify({ node: { id: `folder-v${folderCreateCalls}` } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (method === "POST" && url.endsWith("/api/uploads/init")) {
        initAttempts += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { parentId: string | null };
        initParentIds.push(body.parentId);

        // Simulate folder-v1 deleted before init -> 404
        if (initAttempts === 1) {
          return new Response(
            JSON.stringify({ code: "NODE_NOT_FOUND", message: "Target folder was deleted." }),
            { status: 404, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            uploadId: `up-ok-${initAttempts}`,
            chunkSize: 1024,
            totalParts: 1,
            directUpload: false,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (method === "PUT" && url.includes("/part/1")) {
        return new Response(JSON.stringify({ partNumber: 1, etag: '"e1"' }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (method === "POST" && url.endsWith("/complete")) {
        return new Response(JSON.stringify({ node: { id: "file-node-1" } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    // First batch contains two differently-cased paths ("Album/first.txt" and "album/second.txt"):
    // 1. Both share the same case-insensitive cache entry (only 1 POST /api/nodes/folder initially).
    // 2. When init #1 returns 404 (folder deleted mid-batch), cache is invalidated even while the
    //    batch is active, so Retry recreates the folder as folder-v2 cleanly!
    enqueueStructuredUpload(
      [
        { file: new File(["hello"], "first.txt"), relativePath: "Album/first.txt" },
        { file: new File(["world"], "second.txt"), relativePath: "album/second.txt" },
      ],
      "root-parent",
    );

    await waitForTaskState(() => {
      const tasks = useUploadStore.getState().tasks;
      return (
        tasks.some((t) => t.fileName === "first.txt" && t.status === "error") &&
        tasks.some((t) => t.fileName === "second.txt" && t.status === "completed")
      );
    });

    const failedTask = useUploadStore.getState().tasks.find((t) => t.fileName === "first.txt");
    if (!failedTask) throw new Error("Expected failed first.txt task");
    expect(failedTask.retryable).toBe(true);
    expect(failedTask.parentId).toBe("root-parent");
    expect(failedTask.folderSegments).toEqual(["Album"]);
    // Only 1 folder creation call for both "Album" and "album" thanks to case-insensitive cache!
    expect(folderCreateCalls).toBe(1);
    expect(initParentIds).toEqual(["folder-v1", "folder-v1"]);

    // Retrying must recreate the deleted folder (folder-v2) because 404 invalidated sharedFolderCache!
    retryUploadTask(failedTask.id);
    await waitForTaskState(
      () => useUploadStore.getState().tasks.filter((t) => t.status === "completed").length === 2,
    );

    expect(folderCreateCalls).toBe(2);
    expect(initParentIds).toEqual(["folder-v1", "folder-v1", "folder-v2"]);
  });

  it("creates empty dropped folders on Public Share EDITOR links and resolves 409 conflicts via share nodes", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);

      if (method === "POST" && url.includes("/api/s/tok-edit/folder")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name: string };
        if (body.name === "Existing") {
          return new Response(JSON.stringify({ code: "NAME_CONFLICT", message: "Folder exists" }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ node: { id: `guest-dir-${body.name}` } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (method === "GET" && url.includes("/api/s/tok-edit/nodes")) {
        return new Response(
          JSON.stringify({
            items: [{ id: "guest-existing-id", name: "existing", type: "FOLDER" }],
            breadcrumbs: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const result = await createEmptyDroppedFolders(
      [
        ["Existing", "NestedEmpty"],
        ["existing", "nestedempty"], // duplicate casing -> deduplicated
      ],
      "share-sub-1",
      "tok-edit",
    );

    expect(result).toEqual({ createdCount: 1, existingCount: 0, failedCount: 0 });
    expect(calls.some((c) => c.startsWith("POST ") && c.includes("/api/s/tok-edit/folder"))).toBe(
      true,
    );
    expect(calls.some((c) => c.startsWith("GET ") && c.includes("/api/s/tok-edit/nodes"))).toBe(
      true,
    );
  });

  it("preserves retryable=true when 409 folder lookup GET fails with transient 500/429", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (method === "POST" && url.includes("/api/nodes/folder")) {
        return new Response(JSON.stringify({ code: "NAME_CONFLICT", message: "Folder exists" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "GET" && url.includes("/api/nodes")) {
        return new Response(
          JSON.stringify({
            error: { code: "INTERNAL_ERROR", message: "Temporary database outage" },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    enqueueStructuredUpload(
      [{ file: new File(["x"], "a.txt"), relativePath: "SharedDir/a.txt" }],
      null,
    );
    await waitForTaskState(() => useUploadStore.getState().tasks[0]?.status === "error");

    const task = useUploadStore.getState().tasks[0];
    expect(task?.retryable).toBe(true);
    expect(task?.errorMessage).toContain("Temporary database outage");
  });

  it("pins uploading/paused/error/queued uploads ahead of completed rows in UploadQueueCard display order", () => {
    const tasks = useUploadStore.getState().addTasks([
      { file: new File(["a"], "done-1.txt"), parentId: null },
      { file: new File(["b"], "queued-1.txt"), parentId: null },
      { file: new File(["c"], "error-1.txt"), parentId: null },
      { file: new File(["d"], "paused-1.txt"), parentId: null },
      { file: new File(["e"], "uploading-1.txt"), parentId: null },
    ]);
    const [tDone, tQueued, tError, tPaused, tUploading] = tasks;
    if (!tDone || !tQueued || !tError || !tPaused || !tUploading) {
      throw new Error("Expected 5 tasks");
    }
    useUploadStore.getState().updateTask(tDone.id, { status: "completed" });
    useUploadStore.getState().updateTask(tError.id, { status: "error" });
    useUploadStore.getState().updateTask(tPaused.id, { status: "paused" });
    useUploadStore.getState().updateTask(tUploading.id, { status: "uploading" });

    const ordered = prioritizeUploadTasksForDisplay(useUploadStore.getState().tasks);
    expect(ordered.map((t) => t.status)).toEqual([
      "uploading",
      "paused",
      "error",
      "queued",
      "completed",
    ]);
  });
});

describe("Plan 021: Global drop guard & paused beforeunload wiring invariants", () => {
  it("installs a global window Files-only dragover/drop navigation guard in App.tsx", () => {
    const appSource = readFileSync(join(import.meta.dir, "../App.tsx"), "utf8");
    expect(appSource).toContain('Array.from(types).includes("Files")');
    expect(appSource).toContain("event.defaultPrevented");
    expect(appSource).toContain('event.dataTransfer.dropEffect = "none"');
    expect(appSource).toContain('window.addEventListener("dragover"');
    expect(appSource).toContain('window.addEventListener("drop"');
  });

  it("protects paused uploads with beforeunload and bounds rendered rows in UploadQueueCard.tsx", () => {
    const cardSource = readFileSync(
      join(import.meta.dir, "../features/drive/uploads/UploadQueueCard.tsx"),
      "utf8",
    );
    expect(cardSource).toContain("if (activeTotalCount === 0 && pausedCount === 0) return;");
    expect(cardSource).toContain("dismissFinishedUploadTasks()");
    expect(cardSource).toContain("isError && task.retryable && task.totalBytes > 0");
    expect(cardSource).toContain("INITIAL_VISIBLE_UPLOAD_ROWS");
  });

  it("wires OS drag-and-drop upload dropzone for Public Share EDITOR in PublicShareWorkspace.tsx", () => {
    const shareSource = readFileSync(
      join(import.meta.dir, "../features/public-share/PublicShareWorkspace.tsx"),
      "utf8",
    );
    expect(shareSource).toContain("useDriveDropzone");
    expect(shareSource).toContain(
      'isEnabled: info.type === "FOLDER" && isEditor && !isCoarsePointer',
    );
    expect(shareSource).toContain("shareToken: token");
    expect(shareSource).toContain("<DriveDropOverlay");
  });
});

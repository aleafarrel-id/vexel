import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalDiskAdapter } from "../local.adapter";

function bytesToReadableStream(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

describe("LocalDiskAdapter (Sharded Blobs, Multipart & HTTP Range)", () => {
  let tempDir: string;
  let adapter: LocalDiskAdapter;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-storage-test-"));
    adapter = new LocalDiskAdapter(tempDir);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("shards UUIDv7 keys using trailing entropy bits and blocks path traversal", () => {
    const id = "01937a8c-0000-7000-8000-00000000ab9f";
    const resolved = adapter.resolveShardedPath(`blobs/${id}`);
    expect(resolved.endsWith(join("blobs", "ab", "9f", id))).toBe(true);

    expect(() => adapter.resolveShardedPath("blobs/../secret.key")).toThrow();
    expect(() => adapter.resolveShardedPath("etc/passwd")).toThrow();
  });

  it("streams writes atomically, computes SHA-256, and serves exact HTTP byte ranges", async () => {
    const payload = new TextEncoder().encode("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const key = `blobs/${Bun.randomUUIDv7()}`;

    const putRes = await adapter.putStream({
      key,
      stream: bytesToReadableStream([payload.slice(0, 10), payload.slice(10)]),
    });
    expect(putRes.size).toBe(36);
    expect(putRes.checksumSha256).toHaveLength(64);

    const sliced = await adapter.getStream({
      key,
      range: { start: 10, end: 15 },
    });
    expect(sliced.size).toBe(36);
    expect(sliced.contentLength).toBe(6);
    const slicedText = await new Response(sliced.stream).text();
    expect(slicedText).toBe("ABCDEF");

    await expect(adapter.getStream({ key, range: { start: 30, end: 50 } })).rejects.toMatchObject({
      code: "RANGE_NOT_SATISFIABLE",
      status: 416,
    });
  });

  it("assembles out-of-order multipart chunks via streaming and cleans up temp parts", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId } = await adapter.initMultipartUpload({
      key,
      mimeType: "application/octet-stream",
    });

    const p2 = await adapter.uploadPart({
      key,
      providerUploadId,
      partNumber: 2,
      data: new TextEncoder().encode("WORLD!"),
    });
    const p1 = await adapter.uploadPart({
      key,
      providerUploadId,
      partNumber: 1,
      data: new TextEncoder().encode("HELLO "),
    });

    const completed = await adapter.completeMultipartUpload({
      key,
      providerUploadId,
      parts: [p2, p1],
    });
    expect(completed.size).toBe(12);

    const full = await adapter.getStream({ key });
    expect(await new Response(full.stream).text()).toBe("HELLO WORLD!");

    await adapter.deleteMany([key]);
    expect(await adapter.stat(key)).toBeNull();
  });

  it("reads exact inclusive byte ranges via readRange and rejects out-of-bounds or aborted reads", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    const payload = new TextEncoder().encode("0123456789ABCDEF");
    await adapter.putStream({
      key,
      stream: new Blob([payload]).stream(),
      contentLength: payload.byteLength,
    });

    const head = await adapter.readRange({ key, range: { start: 0, end: 3 } });
    expect(new TextDecoder().decode(head)).toBe("0123");

    const mid = await adapter.readRange({
      key,
      range: { start: 6, end: 10 },
      knownSize: payload.byteLength,
    });
    expect(new TextDecoder().decode(mid)).toBe("6789A");

    const tail = await adapter.readRange({ key, range: { start: 12, end: 15 } });
    expect(new TextDecoder().decode(tail)).toBe("CDEF");

    await expect(adapter.readRange({ key, range: { start: 10, end: 20 } })).rejects.toThrow(
      /out of bounds/i,
    );

    const ac = new AbortController();
    ac.abort();
    await expect(
      adapter.readRange({ key, range: { start: 0, end: 2 }, signal: ac.signal }),
    ).rejects.toThrow(/aborted/i);

    await adapter.delete(key);
  });

  it("lists stale local multipart upload directories via listStaleMultipartUploads and ignores fresh ones (Plan 012)", async () => {
    const { utimes } = await import("node:fs/promises");
    const { join } = await import("node:path");

    const staleKey = `blobs/${Bun.randomUUIDv7()}`;
    const freshKey = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId: staleId } = await adapter.initMultipartUpload({
      key: staleKey,
      mimeType: "application/octet-stream",
    });
    const { providerUploadId: freshId } = await adapter.initMultipartUpload({
      key: freshKey,
      mimeType: "application/octet-stream",
    });

    const staleDir = join(tempDir, "tmp", "uploads", staleId);
    const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await utimes(staleDir, oldDate, oldDate);

    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    const staleList = await adapter.listStaleMultipartUploads(cutoffMs);
    expect(staleList.map((item) => item.providerUploadId)).toContain(staleId);
    expect(staleList.map((item) => item.providerUploadId)).not.toContain(freshId);

    // Abort using the returned key/providerUploadId must succeed cleanly
    const staleItem = staleList.find((item) => item.providerUploadId === staleId);
    expect(staleItem).toBeDefined();
    if (staleItem) {
      await adapter.abortMultipartUpload({
        key: staleItem.key,
        providerUploadId: staleItem.providerUploadId,
      });
    }
    const afterAbort = await adapter.listStaleMultipartUploads(cutoffMs);
    expect(afterAbort.map((item) => item.providerUploadId)).not.toContain(staleId);

    await adapter.abortMultipartUpload({ key: freshKey, providerUploadId: freshId });
  });

  it("rejects uploadPart after abortMultipartUpload without recreating temp upload dir (Plan 013)", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId } = await adapter.initMultipartUpload({
      key,
      mimeType: "application/octet-stream",
    });
    await adapter.abortMultipartUpload({ key, providerUploadId });

    await expect(
      adapter.uploadPart({
        key,
        providerUploadId,
        partNumber: 1,
        data: new TextEncoder().encode("late-part"),
      }),
    ).rejects.toMatchObject({ status: 404, code: "UPLOAD_SESSION_NOT_FOUND" });
  });
});

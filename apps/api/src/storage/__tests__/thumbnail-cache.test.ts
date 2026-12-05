import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StorageAdapter } from "../adapter";
import {
  ThumbnailCache,
  computeStrongEtag,
  matchesIfNoneMatch,
  resolveThumbnailOutcome,
} from "../thumbnail-cache";

describe("ThumbnailCache & smart R2 caching", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempCache(maxBytes?: number) {
    const dir = await mkdtemp(join(tmpdir(), "vexel-thumb-cache-"));
    tempDirs.push(dir);
    return new ThumbnailCache({ cacheDir: dir, maxBytes });
  }

  it("evaluates strong ETags and If-None-Match headers accurately", () => {
    const etag = computeStrongEtag(["thumb", "thumbs/n1.webp", "1700000000000"]);
    expect(etag).toMatch(/^"v1-[0-9a-f]{24}"$/);
    expect(matchesIfNoneMatch(etag, etag)).toBe(true);
    expect(matchesIfNoneMatch(`W/${etag}`, etag)).toBe(true);
    expect(matchesIfNoneMatch(`"other", ${etag}`, etag)).toBe(true);
    expect(matchesIfNoneMatch("*", etag)).toBe(true);
    expect(matchesIfNoneMatch('"other"', etag)).toBe(false);
    expect(matchesIfNoneMatch(undefined, etag)).toBe(false);
  });

  it("caches S3/R2 thumbnails on disk after first read and serves 304 without touching R2", async () => {
    const cache = await makeTempCache();
    let getStreamCalls = 0;
    let statCalls = 0;
    const sampleWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);

    const fakeS3: StorageAdapter = {
      driverName: "s3",
      supportsPresignedUrls: true,
      async ping() {
        return true;
      },
      async getDiskSpace() {
        return null;
      },
      async putStream() {
        return { size: 0, etag: '"0"', checksumSha256: "0" };
      },
      async getStream() {
        getStreamCalls += 1;
        return {
          size: sampleWebp.byteLength,
          contentLength: sampleWebp.byteLength,
          stream: new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(sampleWebp);
              c.close();
            },
          }),
        };
      },
      async stat() {
        statCalls += 1;
        return { size: sampleWebp.byteLength, etag: '"abc"' };
      },
      async delete() {},
      async deleteMany() {},
      async initMultipartUpload() {
        return { providerUploadId: "u1" };
      },
      async uploadPart() {
        return { partNumber: 1, etag: '"p1"' };
      },
      async completeMultipartUpload() {
        return { size: 0, etag: '"0"', checksumSha256: "0" };
      },
      async abortMultipartUpload() {},
      async getPresignedDownloadUrl() {
        return "https://r2.example.com/presigned";
      },
    };

    // 1. First request: cache miss -> fetches from R2 ONCE (0 HeadObject calls)
    const first = await resolveThumbnailOutcome({
      storage: fakeS3,
      cache,
      thumbnailKey: "thumbs/node-1.webp",
      updatedAt: "1700000000000",
    });
    expect(first?.kind).toBe("stream");
    expect(getStreamCalls).toBe(1);
    expect(statCalls).toBe(0);
    if (first?.kind === "stream") {
      expect(first.headers["Cache-Control"]).toBe("private, max-age=86400");
      expect(first.headers.ETag).toBeDefined();
    }

    // Wait a tick for async cache write-through to settle
    await new Promise((r) => setTimeout(r, 30));

    // 2. Second request (new client / no If-None-Match): served from disk cache -> 0 R2 reads!
    const second = await resolveThumbnailOutcome({
      storage: fakeS3,
      cache,
      thumbnailKey: "thumbs/node-1.webp",
      updatedAt: "1700000000000",
    });
    expect(second?.kind).toBe("stream");
    expect(getStreamCalls).toBe(1);
    expect(statCalls).toBe(0);

    // 3. Third request with If-None-Match -> 304 Not Modified -> 0 R2 reads & 0 disk reads!
    const etag = first?.kind === "stream" ? first.headers.ETag : "";
    const third = await resolveThumbnailOutcome({
      storage: fakeS3,
      cache,
      thumbnailKey: "thumbs/node-1.webp",
      updatedAt: "1700000000000",
      ifNoneMatch: etag,
    });
    expect(third?.kind).toBe("not-modified");
    expect(getStreamCalls).toBe(1);
    expect(statCalls).toBe(0);

    // 4. Cache invalidation when thumbnail updates/deletes
    await cache.delete("thumbs/node-1.webp");
    expect(await cache.get("thumbs/node-1.webp")).toBeNull();
  });
});

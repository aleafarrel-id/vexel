import { describe, expect, it } from "bun:test";
import type { StorageAdapter } from "../adapter";
import {
  ThumbnailCache,
  computeStrongEtag,
  computeThumbnailVersion,
  matchesIfNoneMatch,
  resolveThumbnailOutcome,
} from "../thumbnail-cache";

describe("ThumbnailCache & smart R2 caching", () => {
  function makeCache(maxBytes?: number) {
    return new ThumbnailCache({ maxBytes });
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

  it("caches S3/R2 thumbnails in bounded memory LRU and serves immutable headers when ?v matches", async () => {
    const cache = makeCache();
    let getStreamCalls = 0;
    let statCalls = 0;
    const sampleWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
    const thumbKey = "thumbs/node-1.webp";
    const expectedVersion = computeThumbnailVersion(thumbKey);
    expect(expectedVersion).toBeTruthy();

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
      async readRange({ range }) {
        return sampleWebp.slice(range.start, range.end + 1);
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

    // 1. First request without ?v: cache miss -> fetches from R2 ONCE, returns private, no-cache
    const first = await resolveThumbnailOutcome({
      storage: fakeS3,
      cache,
      thumbnailKey: thumbKey,
      thumbnailVersion: expectedVersion,
    });
    expect(first?.kind).toBe("stream");
    expect(getStreamCalls).toBe(1);
    expect(statCalls).toBe(0);
    if (first?.kind === "stream") {
      expect(first.headers["Cache-Control"]).toBe("private, no-cache");
      expect(first.headers.ETag).toBeDefined();
    }

    // 2. Second request WITH matching ?v: served from in-memory LRU -> 0 R2 reads & private immutable!
    const second = await resolveThumbnailOutcome({
      storage: fakeS3,
      cache,
      thumbnailKey: thumbKey,
      thumbnailVersion: expectedVersion,
      requestedVersion: expectedVersion ?? undefined,
    });
    expect(second?.kind).toBe("stream");
    expect(getStreamCalls).toBe(1);
    expect(statCalls).toBe(0);
    if (second?.kind === "stream") {
      expect(second.headers["Cache-Control"]).toBe("private, max-age=31536000, immutable");
    }

    // 3. Third request with If-None-Match -> 304 Not Modified -> 0 R2 reads!
    const etag = first?.kind === "stream" ? first.headers.ETag : "";
    const third = await resolveThumbnailOutcome({
      storage: fakeS3,
      cache,
      thumbnailKey: thumbKey,
      thumbnailVersion: expectedVersion,
      requestedVersion: expectedVersion ?? undefined,
      ifNoneMatch: etag,
    });
    expect(third?.kind).toBe("not-modified");
    expect(getStreamCalls).toBe(1);
    expect(statCalls).toBe(0);

    // 4. Cache invalidation when thumbnail updates/deletes
    await cache.delete(thumbKey);
    expect(await cache.get(thumbKey)).toBeNull();
  });

  it("evicts least-recently-used entries strictly within maxBytes", async () => {
    const cache = makeCache(2048);
    const chunkA = new Uint8Array(900).fill(1);
    const chunkB = new Uint8Array(900).fill(2);
    const chunkC = new Uint8Array(900).fill(3);

    await cache.put("thumbs/a.webp", chunkA);
    await cache.put("thumbs/b.webp", chunkB);
    expect(cache.sizeBytes).toBe(1800);

    // Touch A so B becomes least-recently-used
    expect(await cache.get("thumbs/a.webp")).not.toBeNull();

    // Adding C (900 bytes) exceeds 2048 -> evicts B, keeps A and C
    await cache.put("thumbs/c.webp", chunkC);
    expect(cache.sizeBytes).toBeLessThanOrEqual(2048);
    expect(await cache.get("thumbs/b.webp")).toBeNull();
    expect(await cache.get("thumbs/a.webp")).not.toBeNull();
    expect(await cache.get("thumbs/c.webp")).not.toBeNull();
  });
});

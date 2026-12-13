import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NodeDtoSchema,
  ShareDtoSchema,
  UploadSessionDtoSchema,
  UploadedPartDtoSchema,
} from "@vexel/shared";
import sharp from "sharp";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import type { StorageAdapter } from "../storage/adapter";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });
const ShareEnvelopeSchema = z.object({ share: ShareDtoSchema });

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  return setCookieHeader.split(";")[0] ?? "";
}

describe("Smart Caching Integration (R2/S3 Read Reduction, ETag/304 & Anti-IDOR)", () => {
  let tempDir: string;
  let db: DatabaseContext;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-smart-cache-it-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    db = await initializeDatabase(env);
  });

  afterEach(async () => {
    await db.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("serves S3/R2 thumbnails via write-through cache + 304, cuts HeadObject, and preserves anti-IDOR", async () => {
    const backing = new LocalDiskAdapter(join(tempDir, "s3-backing"));
    let getStreamCalls = 0;
    let statCalls = 0;

    // Simulate an S3/R2 adapter backed by local disk so we can count exact R2 Class B reads
    const trackedS3: StorageAdapter = {
      driverName: "s3",
      supportsPresignedUrls: true,
      ping: () => backing.ping(),
      getDiskSpace: () => Promise.resolve(null),
      putStream: (p) => backing.putStream(p),
      getStream: (p) => {
        getStreamCalls += 1;
        return backing.getStream(p);
      },
      readRange: (p) => backing.readRange(p),
      stat: (k) => {
        statCalls += 1;
        return backing.stat(k);
      },
      delete: (k) => backing.delete(k),
      deleteMany: (ks) => backing.deleteMany(ks),
      initMultipartUpload: (p) => backing.initMultipartUpload(p),
      uploadPart: (p) => backing.uploadPart(p),
      completeMultipartUpload: (p) => backing.completeMultipartUpload(p),
      abortMultipartUpload: (p) => backing.abortMultipartUpload(p),
      getPresignedDownloadUrl: async (p) =>
        `https://r2.example.com/${encodeURIComponent(p.key)}?sig=fresh`,
    };

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app, thumbnailService } = createApp({ env, db, storage: trackedS3 });

    // 1. Setup Alice (admin) & Bob (member)
    const aliceSetup = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
    expect(aliceSetup.status).toBe(201);
    const aliceCookie = extractCookiePair(aliceSetup.headers.get("set-cookie"));

    await db.repos.settings.set("registration_mode", "OPEN");
    const bobReg = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Bob",
        email: "bob@example.com",
        password: "Password1234!",
      }),
    });
    expect(bobReg.status).toBe(201);
    const bobCookie = extractCookiePair(bobReg.headers.get("set-cookie"));

    // 2. Upload PNG photo -> ThumbnailService generates WebP and populates ThumbnailCache
    const pngBytes = new Uint8Array(
      await sharp({
        create: { width: 600, height: 400, channels: 3, background: { r: 40, g: 140, b: 220 } },
      })
        .png()
        .toBuffer(),
    );

    const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({
        parentId: null,
        fileName: "photo.png",
        totalSize: pngBytes.byteLength,
        mimeType: "image/png",
      }),
    });
    expect(initRes.status).toBe(201);
    const session = UploadSessionDtoSchema.parse(await initRes.json());
    const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
      method: "PUT",
      headers: { Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: pngBytes,
    });
    const part = UploadedPartDtoSchema.parse(await partRes.json());
    const completeRes = await app.request(
      `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
        body: JSON.stringify({ parts: [part] }),
      },
    );
    expect(completeRes.status).toBe(201);
    const { node: photoNode } = NodeEnvelopeSchema.parse(await completeRes.json());
    await thumbnailService.waitForIdle();

    // Reset S3 counters after upload/thumbnail generation
    getStreamCalls = 0;
    statCalls = 0;

    // 3. First thumbnail GET without ?v -> served from write-through LRU cache: 0 S3 calls, private no-cache!
    const thumb1 = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/thumbnail`, {
      headers: { Cookie: aliceCookie },
    });
    expect(thumb1.status).toBe(200);
    expect(thumb1.headers.get("cache-control")).toBe("private, no-cache");
    const thumbEtag = thumb1.headers.get("etag");
    expect(thumbEtag).toBeTruthy();
    expect(getStreamCalls).toBe(0);
    expect(statCalls).toBe(0);

    // 4. Repeat thumbnail GET with If-None-Match -> 304 Not Modified, 0 S3 calls
    const thumb304 = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/thumbnail`, {
      headers: { Cookie: aliceCookie, "If-None-Match": thumbEtag ?? "" },
    });
    expect(thumb304.status).toBe(304);
    expect(getStreamCalls).toBe(0);
    expect(statCalls).toBe(0);

    // 5. Anti-IDOR: Bob cannot bypass auth via If-None-Match (must get 404, never 304!)
    const bobAttempt = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/thumbnail`, {
      headers: { Cookie: bobCookie, "If-None-Match": "*" },
    });
    expect(bobAttempt.status).toBe(404);

    // 6. Public share thumbnail also uses cache + 304 without touching S3
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({ nodeId: photoNode.id, permission: "VIEWER" }),
    });
    const { share } = ShareEnvelopeSchema.parse(await shareRes.json());
    const shareThumb200 = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${photoNode.id}/thumbnail`,
    );
    expect(shareThumb200.status).toBe(200);
    expect(getStreamCalls).toBe(0);

    const shareThumb304 = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${photoNode.id}/thumbnail`,
      { headers: { "If-None-Match": shareThumb200.headers.get("etag") ?? "" } },
    );
    expect(shareThumb304.status).toBe(304);
    expect(getStreamCalls).toBe(0);

    // 7. Proxy content GET skips HeadObject (statCalls === 0) and returns 304 on If-None-Match
    const proxy200 = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/content?proxy=1`, {
      headers: { Cookie: aliceCookie },
    });
    expect(proxy200.status).toBe(200);
    expect(statCalls).toBe(0);
    expect(getStreamCalls).toBe(1);
    const contentEtag = proxy200.headers.get("etag") ?? "";
    expect(contentEtag).toBeTruthy();

    const proxy304 = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/content?proxy=1`, {
      headers: { Cookie: aliceCookie, "If-None-Match": contentEtag },
    });
    expect(proxy304.status).toBe(304);
    expect(statCalls).toBe(0);
    expect(getStreamCalls).toBe(1);

    // 8. Replacing video thumbnail via PUT /api/nodes/:id/thumbnail updates ETag & avoids stale 304
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    const vInit = UploadSessionDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/uploads/init`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
          body: JSON.stringify({
            parentId: null,
            fileName: "clip.mp4",
            totalSize: mp4Bytes.byteLength,
            mimeType: "video/mp4",
          }),
        })
      ).json(),
    );
    const vPart = UploadedPartDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/uploads/${vInit.uploadId}/part/1`, {
          method: "PUT",
          headers: { Origin: APP_ORIGIN, Cookie: aliceCookie },
          body: mp4Bytes,
        })
      ).json(),
    );
    const vComplete = await app.request(`${APP_ORIGIN}/api/uploads/${vInit.uploadId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({ parts: [vPart] }),
    });
    const { node: videoNode } = NodeEnvelopeSchema.parse(await vComplete.json());

    const firstPosterBytes = new Uint8Array(
      await sharp({
        create: { width: 320, height: 240, channels: 3, background: { r: 30, g: 160, b: 90 } },
      })
        .webp()
        .toBuffer(),
    );
    const putThumb1 = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Origin: APP_ORIGIN, Cookie: aliceCookie, "Content-Type": "image/webp" },
      body: firstPosterBytes,
    });
    expect(putThumb1.status).toBe(200);
    const vThumb1 = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      headers: { Cookie: aliceCookie },
    });
    expect(vThumb1.status).toBe(200);
    const vEtag1 = vThumb1.headers.get("etag") ?? "";

    const updatedThumbBytes = new Uint8Array(
      await sharp({
        create: { width: 320, height: 240, channels: 3, background: { r: 220, g: 60, b: 60 } },
      })
        .webp()
        .toBuffer(),
    );
    await Bun.sleep(5); // ensure updatedAt advances
    const putThumb2 = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      method: "PUT",
      headers: {
        Origin: APP_ORIGIN,
        Cookie: aliceCookie,
        "Content-Type": "image/webp",
      },
      body: updatedThumbBytes,
    });
    expect(putThumb2.status).toBe(200);

    const staleCheck = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      headers: { Cookie: aliceCookie, "If-None-Match": vEtag1 },
    });
    expect(staleCheck.status).toBe(200);
    expect(staleCheck.headers.get("etag")).not.toBe(vEtag1);
    expect(getStreamCalls).toBe(1); // still 0 S3 reads for thumbnail!

    // 9. Permanent delete cleans up thumbnail cache
    await app.request(`${APP_ORIGIN}/api/nodes/trash`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({ nodeIds: [photoNode.id] }),
    });
    const emptyRes = await app.request(`${APP_ORIGIN}/api/nodes/trash/empty`, {
      method: "DELETE",
      headers: { Origin: APP_ORIGIN, Cookie: aliceCookie },
    });
    expect(emptyRes.status).toBe(200);
    const afterDelete = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/thumbnail`, {
      headers: { Cookie: aliceCookie },
    });
    expect(afterDelete.status).toBe(404);
  });
});

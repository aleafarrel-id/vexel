import { describe, expect, it } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { CreateBucketCommand, HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import {
  ArchivePreviewResponseSchema,
  MIN_S3_PART_SIZE_BYTES,
  UploadSessionDtoSchema,
} from "@vexel/shared";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { initializeDatabase } from "../db";
import { createStorageAdapter } from "../storage/factory";

const RUN_REAL_INFRA = process.env.REAL_INFRA_TEST === "1";

function buildMinimalZip(fileName: string, content: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(fileName);
  const compressed = new Uint8Array(deflateRawSync(content));

  const lfh = new Uint8Array(30 + nameBytes.byteLength);
  const lv = new DataView(lfh.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(6, 0x0800, true);
  lv.setUint16(8, 8, true);
  lv.setUint16(12, 0x5421, true);
  lv.setUint32(18, compressed.byteLength, true);
  lv.setUint32(22, content.byteLength, true);
  lv.setUint16(26, nameBytes.byteLength, true);
  lfh.set(nameBytes, 30);

  const cdfh = new Uint8Array(46 + nameBytes.byteLength);
  const cv = new DataView(cdfh.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, (3 << 8) | 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, 8, true);
  cv.setUint16(14, 0x5421, true);
  cv.setUint32(20, compressed.byteLength, true);
  cv.setUint32(24, content.byteLength, true);
  cv.setUint16(28, nameBytes.byteLength, true);
  cv.setUint32(42, 0, true);
  cdfh.set(nameBytes, 46);

  const cdOffset = lfh.byteLength + compressed.byteLength;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cdfh.byteLength, true);
  ev.setUint32(16, cdOffset, true);

  const out = new Uint8Array(cdOffset + cdfh.byteLength + eocd.byteLength);
  out.set(lfh, 0);
  out.set(compressed, lfh.byteLength);
  out.set(cdfh, cdOffset);
  out.set(eocd, cdOffset + cdfh.byteLength);
  return out;
}

async function ensureS3Bucket(params: {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}): Promise<void> {
  const client = new S3Client({
    region: params.region,
    endpoint: params.endpoint,
    forcePathStyle: params.forcePathStyle,
    credentials: {
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
    },
  });
  try {
    await client.send(new HeadBucketCommand({ Bucket: params.bucket }));
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: params.bucket }));
  } finally {
    client.destroy();
  }
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  return setCookieHeader.split(";")[0] ?? "";
}

describe.skipIf(!RUN_REAL_INFRA)(
  "Real Infrastructure Integration (Live PostgreSQL 17 + Real S3/RustFS)",
  () => {
    it("exercises real Postgres migrations, real S3 Range/Multipart/Presigned URLs, Archive Preview, Natural Sort, Metrics, and Multi-Replica DB Rate Limiting", async () => {
      const appOrigin = "http://localhost:8080";
      const s3Endpoint = process.env.REAL_S3_ENDPOINT ?? "http://127.0.0.1:9000";
      const s3Bucket = process.env.REAL_S3_BUCKET ?? "vexel-ci-test";
      const s3Region = process.env.REAL_S3_REGION ?? "us-east-1";
      const s3AccessKeyId = process.env.REAL_S3_ACCESS_KEY_ID ?? "vexel_dev_s3_admin";
      const s3SecretAccessKey = process.env.REAL_S3_SECRET_ACCESS_KEY ?? "vexel_dev_s3_secret_123";
      const databaseUrl =
        process.env.REAL_DATABASE_URL ??
        "postgresql://vexel:vexel_dev_password@127.0.0.1:5432/vexel";
      const metricsToken = "real-infra-metrics-token-123456";

      await ensureS3Bucket({
        endpoint: s3Endpoint,
        region: s3Region,
        bucket: s3Bucket,
        accessKeyId: s3AccessKeyId,
        secretAccessKey: s3SecretAccessKey,
        forcePathStyle: true,
      });

      const keyPrefix = `ci-${Bun.randomUUIDv7()}`;
      const env = parseEnv({
        NODE_ENV: "test",
        APP_URL: appOrigin,
        APP_SECRET: "a".repeat(64),
        TRUST_PROXY: "true",
        DB_DRIVER: "postgres",
        DATABASE_URL: databaseUrl,
        DB_SSL: "disable",
        STORAGE_DRIVER: "s3",
        S3_BUCKET: s3Bucket,
        S3_REGION: s3Region,
        S3_ENDPOINT: s3Endpoint,
        S3_PUBLIC_ENDPOINT: s3Endpoint,
        S3_ACCESS_KEY_ID: s3AccessKeyId,
        S3_SECRET_ACCESS_KEY: s3SecretAccessKey,
        S3_FORCE_PATH_STYLE: "true",
        S3_DIRECT_TRANSFER: "true",
        S3_KEY_PREFIX: keyPrefix,
        METRICS_TOKEN: metricsToken,
      });

      const db = await initializeDatabase(env);
      const storage = createStorageAdapter(env);
      const replicaA = createApp({ env, db, storage });
      const replicaB = createApp({ env, db, storage });

      const createdKeys: string[] = [];

      try {
        // 1. Live ping against real Postgres + real S3
        expect(await db.ping()).toBe(true);
        expect(await storage.ping()).toBe(true);

        // 2. Direct S3 putStream, stat, readRange, getStream (byte range), and delete
        const directKey = `blobs/direct-${Bun.randomUUIDv7()}.bin`;
        createdKeys.push(directKey);
        const payload = new TextEncoder().encode("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
        await storage.putStream({
          key: directKey,
          contentLength: payload.byteLength,
          mimeType: "application/octet-stream",
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue(payload);
              controller.close();
            },
          }),
        });

        const stat = await storage.stat(directKey);
        expect(stat?.size).toBe(payload.byteLength);

        const rangeBytes = await storage.readRange({
          key: directKey,
          range: { start: 10, end: 15 },
          knownSize: payload.byteLength,
        });
        expect(new TextDecoder().decode(rangeBytes)).toBe("ABCDEF");

        // 3. Real S3 Presigned Multipart PUT + ETag + completeMultipartUpload + Presigned GET
        const mpKey = `blobs/multipart-${Bun.randomUUIDv7()}.bin`;
        createdKeys.push(mpKey);
        const partPayload = new Uint8Array(MIN_S3_PART_SIZE_BYTES);
        partPayload.fill(0x41); // 'A'
        const { providerUploadId } = await storage.initMultipartUpload({
          key: mpKey,
          mimeType: "application/octet-stream",
        });
        expect(providerUploadId).toBeTruthy();
        expect(storage.getPresignedPartUploadUrl).toBeDefined();
        const presignedPut = await storage.getPresignedPartUploadUrl?.({
          key: mpKey,
          providerUploadId,
          partNumber: 1,
          expiresInSec: 300,
          contentLength: partPayload.byteLength,
        });
        expect(presignedPut).toBeTruthy();

        const putRes = await fetch(presignedPut ?? "", {
          method: "PUT",
          headers: { "Content-Length": String(partPayload.byteLength) },
          body: partPayload,
        });
        expect(putRes.ok).toBe(true);
        const etag = putRes.headers.get("etag");
        expect(etag).toBeTruthy();

        const completed = await storage.completeMultipartUpload({
          key: mpKey,
          providerUploadId,
          parts: [{ partNumber: 1, etag: etag ?? "" }],
        });
        expect(completed.size).toBe(MIN_S3_PART_SIZE_BYTES);

        const presignedGet = await storage.getPresignedDownloadUrl?.({
          key: mpKey,
          fileName: "test.bin",
          mimeType: "application/octet-stream",
          inline: false,
          expiresInSec: 300,
        });
        const getRes = await fetch(presignedGet ?? "");
        expect(getRes.ok).toBe(true);
        expect(getRes.headers.get("content-disposition")).toContain("attachment");
        expect((await getRes.arrayBuffer()).byteLength).toBe(MIN_S3_PART_SIZE_BYTES);

        // 4. End-to-end API against real Postgres + real S3 (Setup/Login, Natural Sort, Archive Preview, Metrics, Multi-Replica Rate Limit)
        const statusRes = await replicaA.app.request(`${appOrigin}/api/system/status`);
        expect(statusRes.status).toBe(200);
        expect(statusRes.headers.get("x-request-id")).toBeTruthy();
        const sysStatus = (await statusRes.json()) as { needsSetup: boolean };

        let adminCookie: string;
        const adminEmail = "admin-ci@vexel.local";
        const adminPassword = "ci-real-infra-password-123";
        if (sysStatus.needsSetup) {
          const setupRes = await replicaA.app.request(`${appOrigin}/api/setup`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: appOrigin },
            body: JSON.stringify({
              name: "CI Admin",
              email: adminEmail,
              password: adminPassword,
            }),
          });
          expect(setupRes.status).toBe(201);
          adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));
        } else {
          const loginRes = await replicaA.app.request(`${appOrigin}/api/auth/login`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: appOrigin,
              "X-Forwarded-For": "203.0.113.200",
            },
            body: JSON.stringify({ email: adminEmail, password: adminPassword }),
          });
          expect(loginRes.status).toBe(200);
          adminCookie = extractCookiePair(loginRes.headers.get("set-cookie"));
        }

        // Natural sort on real PostgreSQL 17
        const rootFolderRes = await replicaA.app.request(`${appOrigin}/api/nodes/folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: appOrigin, Cookie: adminCookie },
          body: JSON.stringify({ name: `Sort-${Bun.randomUUIDv7()}`, parentId: null }),
        });
        expect(rootFolderRes.status).toBe(201);
        const parentId = ((await rootFolderRes.json()) as { node: { id: string } }).node.id;

        for (const folderName of ["Tugas 10", "Tugas 2", "Tugas 1"]) {
          const res = await replicaA.app.request(`${appOrigin}/api/nodes/folder`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: appOrigin,
              Cookie: adminCookie,
            },
            body: JSON.stringify({ name: folderName, parentId }),
          });
          expect(res.status).toBe(201);
        }

        const listRes = await replicaB.app.request(
          `${appOrigin}/api/nodes?parentId=${parentId}&sortBy=name&sortDir=asc`,
          { headers: { Cookie: adminCookie } },
        );
        expect(listRes.status).toBe(200);
        const listed = (await listRes.json()) as { items: Array<{ name: string }> };
        expect(listed.items.map((n) => n.name)).toEqual(["Tugas 1", "Tugas 2", "Tugas 10"]);

        // Real S3 Range-read Archive Preview + Single-File Extraction via Replica B
        const zipBytes = buildMinimalZip(
          "notes/hello.txt",
          new TextEncoder().encode("Hello from Real Postgres + Real S3!"),
        );
        const initUploadRes = await replicaA.app.request(`${appOrigin}/api/uploads/init`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: appOrigin, Cookie: adminCookie },
          body: JSON.stringify({
            parentId,
            fileName: "bundle.zip",
            mimeType: "application/zip",
            totalSize: zipBytes.byteLength,
          }),
        });
        expect(initUploadRes.status).toBe(201);
        const uploadSession = UploadSessionDtoSchema.parse(await initUploadRes.json());

        const partUrlRes = await replicaA.app.request(
          `${appOrigin}/api/uploads/${uploadSession.uploadId}/part-url/1`,
          { headers: { Cookie: adminCookie } },
        );
        expect(partUrlRes.status).toBe(200);
        const { url: signedPartUrl } = (await partUrlRes.json()) as { url: string };

        const zipPutRes = await fetch(signedPartUrl, {
          method: "PUT",
          headers: { "Content-Length": String(zipBytes.byteLength) },
          body: zipBytes,
        });
        expect(zipPutRes.ok).toBe(true);
        const zipEtag = zipPutRes.headers.get("etag") ?? "";

        const completeZipRes = await replicaA.app.request(
          `${appOrigin}/api/uploads/${uploadSession.uploadId}/complete`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: appOrigin,
              Cookie: adminCookie,
            },
            body: JSON.stringify({ parts: [{ partNumber: 1, etag: zipEtag }] }),
          },
        );
        expect(completeZipRes.status).toBe(201);
        const zipNodeId = ((await completeZipRes.json()) as { node: { id: string } }).node.id;

        const previewRes = await replicaB.app.request(
          `${appOrigin}/api/nodes/${zipNodeId}/archive-preview`,
          { headers: { Cookie: adminCookie } },
        );
        expect(previewRes.status).toBe(200);
        const parsedPreview = ArchivePreviewResponseSchema.parse(await previewRes.json());
        expect(parsedPreview.entries.map((e) => e.path)).toEqual(["notes/hello.txt"]);

        const extractRes = await replicaB.app.request(
          `${appOrigin}/api/nodes/${zipNodeId}/archive-extract?entryPath=${encodeURIComponent("notes/hello.txt")}`,
          { headers: { Cookie: adminCookie } },
        );
        expect(extractRes.status).toBe(200);
        expect(await extractRes.text()).toBe("Hello from Real Postgres + Real S3!");

        // 5. Real PostgreSQL multi-replica rate limit sharing
        const testIp = `198.51.100.${Math.floor(Math.random() * 150) + 10}`;
        for (let i = 0; i < 10; i += 1) {
          const target = i < 5 ? replicaA.app : replicaB.app;
          const res = await target.request(`${appOrigin}/api/auth/login`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: appOrigin,
              "X-Forwarded-For": testIp,
            },
            body: JSON.stringify({ email: "nonexistent@vexel.local", password: "wrong-pass" }),
          });
          expect(res.status).toBe(401);
        }
        const blockedOnB = await replicaB.app.request(`${appOrigin}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: appOrigin,
            "X-Forwarded-For": testIp,
          },
          body: JSON.stringify({ email: "nonexistent@vexel.local", password: "wrong-pass" }),
        });
        expect(blockedOnB.status).toBe(429);

        // 6. Prometheus metrics endpoint
        const metricsRes = await replicaA.app.request(`${appOrigin}/api/metrics`, {
          headers: { Authorization: `Bearer ${metricsToken}` },
        });
        expect(metricsRes.status).toBe(200);
        expect(await metricsRes.text()).toContain("vexel_http_requests_total");
      } finally {
        await storage.deleteMany(createdKeys).catch(() => undefined);
        await replicaA.thumbnailService.stop();
        await replicaB.thumbnailService.stop();
        await db.close();
      }
    }, 30_000);
  },
);

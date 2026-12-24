import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { request as httpRequest } from "node:http";
import { S3CompatibleAdapter } from "../s3.adapter";

/**
 * Direct loopback HTTP helper (bypasses proxy env vars in offline CI/sandboxes
 * while exercising the exact signed URL path, query string, headers, and body).
 */
function loopbackRequest(
  targetUrl: string,
  options: { method: "GET" | "PUT"; body?: Uint8Array },
): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const parsed = new URL(targetUrl);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method,
        headers: options.body
          ? { "Content-Length": options.body.byteLength.toString() }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") headers[k.toLowerCase()] = v;
            else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(", ");
          }
          resolvePromise({
            status: res.statusCode ?? 0,
            headers,
            body: new Uint8Array(Buffer.concat(chunks)),
          });
        });
      },
    );
    req.on("error", rejectPromise);
    if (options.body) req.write(options.body);
    req.end();
  });
}

interface StoredObject {
  data: Uint8Array;
  contentType: string;
  etag: string;
}

/**
 * Lightweight in-process S3 REST/XML server speaking path-style AWS S3 protocol
 * so the real `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` stack is
 * exercised over genuine HTTP sockets (PutObject, GetObject + Range, HeadObject,
 * HeadBucket, DeleteObject, DeleteObjects, Multipart, and Presigned GET/PUT).
 */
function startInMemoryS3Server(bucketName: string) {
  const objects = new Map<string, StoredObject>();
  const uploads = new Map<
    string,
    { key: string; contentType: string; parts: Map<number, Uint8Array> }
  >();

  const computeEtag = (data: Uint8Array): string => {
    const h = new Bun.CryptoHasher("sha256");
    h.update(data);
    return `"${h.digest("hex").slice(0, 32)}"`;
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const segments = url.pathname.replace(/^\/+/, "").split("/");
      const bucket = segments[0];
      const key = segments.slice(1).map(decodeURIComponent).join("/");

      if (bucket !== bucketName) {
        return new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
      }

      // Bucket-level operations
      if (!key) {
        if (req.method === "HEAD") {
          return new Response(null, { status: 200 });
        }
        if (req.method === "POST" && url.searchParams.has("delete")) {
          const bodyXml = await req.text();
          const keyMatches = [...bodyXml.matchAll(/<Key>([^<]+)<\/Key>/g)];
          for (const match of keyMatches) {
            if (match[1]) objects.delete(match[1]);
          }
          return new Response("<DeleteResult></DeleteResult>", {
            status: 200,
            headers: { "Content-Type": "application/xml" },
          });
        }
        return new Response(null, { status: 405 });
      }

      // Multipart init: POST /<bucket>/<key>?uploads
      if (req.method === "POST" && url.searchParams.has("uploads")) {
        const uploadId = Bun.randomUUIDv7();
        uploads.set(uploadId, {
          key,
          contentType: req.headers.get("content-type") ?? "application/octet-stream",
          parts: new Map(),
        });
        return new Response(
          `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }

      // Multipart part upload: PUT /<bucket>/<key>?partNumber=N&uploadId=ID
      if (
        req.method === "PUT" &&
        url.searchParams.has("uploadId") &&
        url.searchParams.has("partNumber")
      ) {
        const uploadId = url.searchParams.get("uploadId") ?? "";
        const partNumber = Number.parseInt(url.searchParams.get("partNumber") ?? "0", 10);
        const session = uploads.get(uploadId);
        if (!session) return new Response(null, { status: 404 });
        const bytes = new Uint8Array(await req.arrayBuffer());
        session.parts.set(partNumber, bytes);
        return new Response(null, {
          status: 200,
          headers: { ETag: computeEtag(bytes) },
        });
      }

      // Multipart complete: POST /<bucket>/<key>?uploadId=ID
      if (req.method === "POST" && url.searchParams.has("uploadId")) {
        const uploadId = url.searchParams.get("uploadId") ?? "";
        if (uploadId === "invalid-part-test-id") {
          return new Response(
            "<Error><Code>InvalidPart</Code><Message>One or more of the specified parts could not be found.</Message></Error>",
            { status: 400, headers: { "Content-Type": "application/xml" } },
          );
        }
        const session = uploads.get(uploadId);
        if (!session) {
          return new Response(
            "<Error><Code>NoSuchUpload</Code><Message>The specified upload does not exist.</Message></Error>",
            { status: 404, headers: { "Content-Type": "application/xml" } },
          );
        }
        const ordered = [...session.parts.entries()].sort((a, b) => a[0] - b[0]);
        const totalLength = ordered.reduce((acc, [, buf]) => acc + buf.byteLength, 0);
        const combined = new Uint8Array(totalLength);
        let offset = 0;
        for (const [, buf] of ordered) {
          combined.set(buf, offset);
          offset += buf.byteLength;
        }
        const etag = computeEtag(combined);
        objects.set(key, { data: combined, contentType: session.contentType, etag });
        uploads.delete(uploadId);
        return new Response(
          `<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><ETag>${etag}</ETag></CompleteMultipartUploadResult>`,
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }

      // Multipart abort: DELETE /<bucket>/<key>?uploadId=ID
      if (req.method === "DELETE" && url.searchParams.has("uploadId")) {
        const uploadId = url.searchParams.get("uploadId") ?? "";
        uploads.delete(uploadId);
        return new Response(null, { status: 204 });
      }

      // Standard object operations
      if (req.method === "PUT") {
        const bytes = new Uint8Array(await req.arrayBuffer());
        const etag = computeEtag(bytes);
        objects.set(key, {
          data: bytes,
          contentType: req.headers.get("content-type") ?? "application/octet-stream",
          etag,
        });
        return new Response(null, { status: 200, headers: { ETag: etag } });
      }

      if (req.method === "HEAD") {
        const obj = objects.get(key);
        if (!obj) return new Response(null, { status: 404 });
        return new Response(null, {
          status: 200,
          headers: {
            "Content-Length": obj.data.byteLength.toString(),
            "Content-Type": obj.contentType,
            ETag: obj.etag,
          },
        });
      }

      if (req.method === "GET") {
        const obj = objects.get(key);
        if (!obj) {
          return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
        }

        const respHeaders: Record<string, string> = {
          "Content-Type": url.searchParams.get("response-content-type") ?? obj.contentType,
          ETag: obj.etag,
          "Accept-Ranges": "bytes",
        };
        const respDisposition = url.searchParams.get("response-content-disposition");
        if (respDisposition) {
          respHeaders["Content-Disposition"] = respDisposition;
        }

        const rangeHeader = req.headers.get("range");
        if (rangeHeader?.startsWith("bytes=")) {
          const [startStr = "0", endStr = ""] = rangeHeader.slice("bytes=".length).split("-");
          const start = Number.parseInt(startStr, 10);
          const end = endStr ? Number.parseInt(endStr, 10) : obj.data.byteLength - 1;
          const sliced = obj.data.slice(start, end + 1);
          respHeaders["Content-Length"] = sliced.byteLength.toString();
          respHeaders["Content-Range"] = `bytes ${start}-${end}/${obj.data.byteLength}`;
          return new Response(sliced, { status: 206, headers: respHeaders });
        }

        respHeaders["Content-Length"] = obj.data.byteLength.toString();
        return new Response(obj.data, { status: 200, headers: respHeaders });
      }

      if (req.method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }

      return new Response(null, { status: 405 });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    objects,
    uploads,
    stop: () => server.stop(true),
  };
}

describe("S3CompatibleAdapter (R2 / AWS S3 / Supabase / MinIO Protocol)", () => {
  const BUCKET = "vexel-test-bucket";
  let s3Server: ReturnType<typeof startInMemoryS3Server>;
  let adapter: S3CompatibleAdapter;

  beforeAll(() => {
    s3Server = startInMemoryS3Server(BUCKET);
    adapter = new S3CompatibleAdapter({
      bucket: BUCKET,
      region: "auto",
      endpoint: s3Server.url,
      publicEndpoint: s3Server.url,
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      forcePathStyle: true,
      directTransfer: true,
      keyPrefix: "tenant-alpha",
    });
  });

  afterAll(() => {
    s3Server.stop();
  });

  it("verifies bucket health via ping(), enforces keyPrefix, and rejects path traversal", async () => {
    expect(await adapter.ping()).toBe(true);
    const id = Bun.randomUUIDv7();
    expect(adapter.resolveObjectKey(`blobs/${id}`)).toBe(`tenant-alpha/blobs/${id}`);
    expect(() => adapter.resolveObjectKey("blobs/../secret.key")).toThrow();
  });

  it("streams PutObject, GetObject with HTTP Range, and batches DeleteMany", async () => {
    const key1 = `blobs/${Bun.randomUUIDv7()}`;
    const key2 = `blobs/${Bun.randomUUIDv7()}`;
    const payload = new TextEncoder().encode("VEXEL_OBJECT_STORAGE_PAYLOAD_12345");

    const putRes = await adapter.putStream({
      key: key1,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(payload.slice(0, 12));
          c.enqueue(payload.slice(12));
          c.close();
        },
      }),
      contentLength: payload.byteLength,
      mimeType: "text/plain",
    });

    expect(putRes.size).toBe(payload.byteLength);
    expect(putRes.checksumSha256).toHaveLength(64);

    const stat = await adapter.stat(key1);
    expect(stat?.size).toBe(payload.byteLength);

    const rangeResult = await adapter.getStream({
      key: key1,
      range: { start: 6, end: 19 },
    });
    expect(rangeResult.size).toBe(payload.byteLength);
    expect(rangeResult.contentLength).toBe(14);
    expect(await new Response(rangeResult.stream).text()).toBe("OBJECT_STORAGE");

    await adapter.putStream({
      key: key2,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("second"));
          c.close();
        },
      }),
      contentLength: 6,
    });

    await adapter.deleteMany([key1, key2]);
    expect(await adapter.stat(key1)).toBeNull();
    expect(await adapter.stat(key2)).toBeNull();
  });

  it("supports direct presigned multipart PUT uploads and verifies actual HeadObject size on completion", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId } = await adapter.initMultipartUpload({
      key,
      mimeType: "video/mp4",
    });

    const part1Url = await adapter.getPresignedPartUploadUrl({
      key,
      providerUploadId,
      partNumber: 1,
      expiresInSec: 300,
    });
    const part2Url = await adapter.getPresignedPartUploadUrl({
      key,
      providerUploadId,
      partNumber: 2,
      expiresInSec: 300,
    });

    // Simulate direct browser-to-S3 PUT transfer
    const part1Bytes = new TextEncoder().encode("PART_ONE_BYTES_");
    const part2Bytes = new TextEncoder().encode("PART_TWO_BYTES!");

    const put1 = await loopbackRequest(part1Url, { method: "PUT", body: part1Bytes });
    const put2 = await loopbackRequest(part2Url, { method: "PUT", body: part2Bytes });
    expect(put1.status).toBe(200);
    expect(put2.status).toBe(200);

    const etag1 = put1.headers.etag ?? "";
    const etag2 = put2.headers.etag ?? "";
    expect(etag1.length).toBeGreaterThan(0);

    const completed = await adapter.completeMultipartUpload({
      key,
      providerUploadId,
      parts: [
        { partNumber: 2, etag: etag2 },
        { partNumber: 1, etag: etag1 },
      ],
    });
    expect(completed.size).toBe(part1Bytes.byteLength + part2Bytes.byteLength);

    // Verify presigned GET enforces anti-XSS attachment for SVG and inline for MP4
    const mp4Url = await adapter.getPresignedDownloadUrl({
      key,
      fileName: "clip.mp4",
      mimeType: "video/mp4",
      inline: true,
      expiresInSec: 300,
    });
    const mp4Resp = await loopbackRequest(mp4Url, { method: "GET" });
    expect(mp4Resp.status).toBe(200);
    expect(mp4Resp.headers["content-disposition"]).toStartWith("inline;");
    expect(new TextDecoder().decode(mp4Resp.body)).toBe("PART_ONE_BYTES_PART_TWO_BYTES!");

    const svgUrl = await adapter.getPresignedDownloadUrl({
      key,
      fileName: "xss.svg",
      mimeType: "image/svg+xml",
      inline: true, // Even when inline=true, SVG MUST be forced to attachment!
      expiresInSec: 300,
    });
    const svgResp = await loopbackRequest(svgUrl, { method: "GET" });
    expect(svgResp.headers["content-disposition"]).toStartWith("attachment;");
  });

  it("signs presigned URLs using S3_PUBLIC_ENDPOINT when distinct from internal S3_ENDPOINT", async () => {
    const splitEndpointAdapter = new S3CompatibleAdapter({
      bucket: BUCKET,
      region: "us-east-1",
      endpoint: "http://minio:9000",
      publicEndpoint: "https://storage.vexel.example",
      accessKeyId: "key",
      secretAccessKey: "secret",
      forcePathStyle: true,
      directTransfer: true,
    });

    const url = await splitEndpointAdapter.getPresignedDownloadUrl({
      key: `blobs/${Bun.randomUUIDv7()}`,
      fileName: "report.pdf",
      mimeType: "application/pdf",
      inline: true,
      expiresInSec: 300,
    });

    expect(url.startsWith("https://storage.vexel.example/")).toBe(true);
    expect(url).toContain("X-Amz-Signature=");
  });

  it("binds ContentLength into presigned UploadPart URLs and normalizes unsafe multipart ContentType (Plan 006)", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId } = await adapter.initMultipartUpload({
      key,
      mimeType: "application/xslt+xml",
    });

    const signedPartUrl = await adapter.getPresignedPartUploadUrl({
      key,
      providerUploadId,
      partNumber: 1,
      expiresInSec: 300,
      contentLength: 1024,
    });
    const parsedUrl = new URL(signedPartUrl);
    const signedHeaders = parsedUrl.searchParams.get("X-Amz-SignedHeaders") ?? "";
    expect(signedHeaders.toLowerCase()).toContain("content-length");

    // Exercise the actual presigned PUT with exact 1024-byte body and complete multipart upload
    const partBytes = new Uint8Array(1024).fill(65);
    const putResp = await loopbackRequest(signedPartUrl, { method: "PUT", body: partBytes });
    expect(putResp.status).toBe(200);
    const etag = putResp.headers.etag ?? "";
    expect(etag.length).toBeGreaterThan(0);

    const completed = await adapter.completeMultipartUpload({
      key,
      providerUploadId,
      parts: [{ partNumber: 1, etag }],
    });
    expect(completed.size).toBe(1024);
    const stored = s3Server.objects.get(`tenant-alpha/${key}`);
    expect(stored).toBeDefined();
    expect(stored?.contentType).toBe("application/octet-stream");
  });

  it("normalizes unsafe ContentType on small putStream() writes (Plan 009)", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    const payload = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    await adapter.putStream({
      key,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(payload);
          c.close();
        },
      }),
      contentLength: payload.byteLength,
      mimeType: "text/html",
    });
    const stored = s3Server.objects.get(`tenant-alpha/${key}`);
    expect(stored).toBeDefined();
    expect(stored?.contentType).toBe("application/octet-stream");
  });

  it("maps NoSuchUpload and InvalidPart on completeMultipartUpload cleanly without 500s (Plan 020)", async () => {
    const key = `blobs/${Bun.randomUUIDv7()}`;
    await expect(
      adapter.completeMultipartUpload({
        key,
        providerUploadId: "nonexistent-upload-id-xyz",
        parts: [{ partNumber: 1, etag: '"fake"' }],
      }),
    ).rejects.toMatchObject({
      status: 404,
      code: "UPLOAD_SESSION_NOT_FOUND",
      details: { nonReopenable: true },
    });

    await expect(
      adapter.completeMultipartUpload({
        key,
        providerUploadId: "invalid-part-test-id",
        parts: [{ partNumber: 1, etag: '"mismatch"' }],
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: "UPLOAD_PART_MISMATCH",
    });
  });
});

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import {
  ArchivePreviewResponseSchema,
  UploadSessionDtoSchema,
  UploadedPartDtoSchema,
} from "@vexel/shared";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import { ArchiveInspectorService } from "../services/archive-inspector.service";
import { normalizeArchiveEntryPath } from "../services/archive-security";
import type { StorageAdapter } from "../storage/adapter";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";

interface CustomZipEntry {
  readonly name: string;
  readonly rawNameBytes?: Uint8Array;
  readonly omitUtf8Flag?: boolean;
  readonly useDataDescriptor?: boolean;
  readonly data: Uint8Array;
  readonly method?: 0 | 8;
  readonly generalPurposeBits?: number;
  readonly externalAttr?: number;
  readonly spoofedUncompressedSize?: number;
  readonly spoofedCompressedSize?: number;
}

/**
 * Deterministic low-level ZIP builder for security testing.
 * Allows crafting valid STORE/DEFLATE entries alongside adversarial headers
 * (path traversal, POSIX symlinks, encryption flags, and spoofed Zip-Bomb sizes).
 */
function buildCustomZip(entries: readonly CustomZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = entry.rawNameBytes ?? new TextEncoder().encode(entry.name);
    const method = entry.method ?? 8;
    const utf8Bit = entry.omitUtf8Flag ? 0 : 0x0800;
    const dataDescriptorBit = entry.useDataDescriptor ? 0x0008 : 0;
    const flags = (entry.generalPurposeBits ?? 0) | utf8Bit | dataDescriptorBit;
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const declaredCompressedSize = entry.spoofedCompressedSize ?? compressed.byteLength;
    const declaredUncompressedSize = entry.spoofedUncompressedSize ?? entry.data.byteLength;
    const externalAttr = entry.externalAttr ?? 0;

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true); // 2022-01-01
    lv.setUint32(14, 0, true); // CRC32 omitted for test simplicity
    // Bit 3 (Data Descriptor): local header stores 0 for sizes; real sizes live in Central Directory + trailing descriptor
    lv.setUint32(18, entry.useDataDescriptor ? 0 : declaredCompressedSize, true);
    lv.setUint32(22, entry.useDataDescriptor ? 0 : declaredUncompressedSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    let dataDescriptor: Uint8Array | null = null;
    if (entry.useDataDescriptor) {
      dataDescriptor = new Uint8Array(16);
      const dv = new DataView(dataDescriptor.buffer);
      dv.setUint32(0, 0x08074b50, true); // Optional Data Descriptor signature
      dv.setUint32(4, 0, true); // CRC32
      dv.setUint32(8, declaredCompressedSize, true);
      dv.setUint32(12, declaredUncompressedSize, true);
    }

    // Central Directory File Header (46 bytes + name)
    const cdfh = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cdfh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, (3 << 8) | 20, true); // Unix creator + v2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, 0, true);
    cv.setUint32(20, declaredCompressedSize, true);
    cv.setUint32(24, declaredUncompressedSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, externalAttr, true);
    cv.setUint32(42, offset, true);
    cdfh.set(nameBytes, 46);

    localParts.push(lfh, compressed);
    if (dataDescriptor) {
      localParts.push(dataDescriptor);
    }
    centralParts.push(cdfh);
    offset += lfh.byteLength + compressed.byteLength + (dataDescriptor?.byteLength ?? 0);
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const part of centralParts) {
    centralDirSize += part.byteLength;
  }

  // EOCD (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralDirSize, true);
  ev.setUint32(16, centralDirOffset, true);
  ev.setUint16(20, 0, true);

  const totalLength = centralDirOffset + centralDirSize + eocd.byteLength;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.byteLength;
  }
  return output;
}

function extractCookiePair(setCookie: string | null): string {
  if (!setCookie) throw new Error("Missing Set-Cookie header");
  const pair = setCookie.split(";")[0];
  if (!pair) throw new Error("Malformed Set-Cookie header");
  return pair;
}

async function uploadFile(params: {
  app: ReturnType<typeof createApp>["app"];
  cookie: string;
  fileName: string;
  bytes: Uint8Array;
  mimeType: string;
  parentId?: string | null;
}): Promise<string> {
  const initRes = await params.app.request(`${APP_ORIGIN}/api/uploads/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: params.cookie },
    body: JSON.stringify({
      parentId: params.parentId ?? null,
      fileName: params.fileName,
      totalSize: params.bytes.byteLength,
      mimeType: params.mimeType,
    }),
  });
  expect(initRes.status).toBe(201);
  const session = UploadSessionDtoSchema.parse(await initRes.json());

  const partRes = await params.app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
    method: "PUT",
    headers: { Origin: APP_ORIGIN, Cookie: params.cookie },
    body: params.bytes,
  });
  expect(partRes.status).toBe(200);
  const part = UploadedPartDtoSchema.parse(await partRes.json());

  const completeRes = await params.app.request(
    `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: params.cookie },
      body: JSON.stringify({ parts: [part] }),
    },
  );
  expect(completeRes.status).toBe(201);
  const { node } = (await completeRes.json()) as { node: { id: string } };
  return node.id;
}

describe("Archive Preview & Single-File Streaming (360-degree Security, Durability & HA)", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-archive-test-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(join(tempDir, "blobs"));
  });

  afterEach(async () => {
    await db.close();
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows SQLite WAL handle release race during rapid test teardown
    }
  });

  it("normalizes safe paths and rejects traversal, drive letters, NUL, control, and BiDi characters", () => {
    expect(normalizeArchiveEntryPath("src\\components\\App.tsx")?.path).toBe(
      "src/components/App.tsx",
    );
    expect(normalizeArchiveEntryPath("./docs/readme.md")?.path).toBe("docs/readme.md");
    expect(normalizeArchiveEntryPath("../etc/passwd")).toBeNull();
    expect(normalizeArchiveEntryPath("a/../../secret.txt")).toBeNull();
    expect(normalizeArchiveEntryPath("/etc/shadow")).toBeNull();
    expect(normalizeArchiveEntryPath("C:/Windows/win.ini")).toBeNull();
    expect(normalizeArchiveEntryPath("foo\0bar.txt")).toBeNull();
    expect(normalizeArchiveEntryPath("bad\u202Etxt.exe")).toBeNull();
    expect(normalizeArchiveEntryPath(`${"a/".repeat(40)}deep.txt`)).toBeNull();
  });

  it("previews valid ZIPs, extracts STORE/DEFLATE/UTF-8 entries, enforces anti-XSS headers & compression bypass, and supports stateless failover", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app, archiveInspector } = createApp({ env, db, storage });

    // Check capabilities on GET /api/system/status (rar availability reflects host 7zz binary + DB setting)
    const statusRes = await app.request(`${APP_ORIGIN}/api/system/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      capabilities?: {
        archivePreview?: {
          zip: boolean;
          rar: boolean;
          maxRarBytes: number;
          maxExtractBytes: number;
        };
      };
    };
    expect(statusJson.capabilities?.archivePreview?.zip).toBe(true);
    expect(statusJson.capabilities?.archivePreview?.maxRarBytes).toBe(100 * 1024 * 1024);
    expect(statusJson.capabilities?.archivePreview?.maxExtractBytes).toBe(256 * 1024 * 1024);

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
    const aliceCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    const htmlPayload = "<html><script>alert('xss')</script></html>";
    const utf8Content = "Halo Vexel — UTF-8 résumé 日本語";
    const zipBytes = buildCustomZip([
      { name: "docs/notes.txt", data: new TextEncoder().encode(utf8Content), method: 8 },
      { name: "docs/raw-store.txt", data: new TextEncoder().encode("stored-plain"), method: 0 },
      { name: "docs/résumé-日本語.txt", data: new TextEncoder().encode("utf8-name-ok"), method: 8 },
      { name: "web/payload.html", data: new TextEncoder().encode(htmlPayload), method: 8 },
      { name: "empty.txt", data: new Uint8Array(0), method: 0 },
    ]);

    const zipNodeId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "bundle.zip",
      bytes: zipBytes,
      mimeType: "application/zip",
    });

    // 1. Preview manifest
    const previewRes = await app.request(`${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-preview`, {
      headers: { Cookie: aliceCookie },
    });
    expect(previewRes.status).toBe(200);
    const preview = ArchivePreviewResponseSchema.parse(await previewRes.json());
    expect(preview.format).toBe("zip");
    expect(preview.totalEntries).toBe(5);
    expect(preview.truncated).toBe(false);
    expect(preview.isEncrypted).toBe(false);
    expect(preview.entries.map((e) => e.path)).toEqual([
      "docs/notes.txt",
      "docs/raw-store.txt",
      "docs/résumé-日本語.txt",
      "web/payload.html",
      "empty.txt",
    ]);

    // 2. Stateless extraction: wipe LRU cache (simulating request hitting Container B)
    archiveInspector.clearCache();
    const extractDeflate = await app.request(
      `${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-extract?entryPath=${encodeURIComponent("docs/notes.txt")}`,
      { headers: { Cookie: aliceCookie, "Accept-Encoding": "gzip" } },
    );
    expect(extractDeflate.status).toBe(200);
    expect(await extractDeflate.text()).toBe(utf8Content);
    expect(extractDeflate.headers.get("content-encoding")).toBeNull();

    // 3. STORE entry + UTF-8 filename extraction
    const extractStore = await app.request(
      `${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-extract?entryPath=${encodeURIComponent("docs/raw-store.txt")}`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(extractStore.status).toBe(200);
    expect(await extractStore.text()).toBe("stored-plain");

    // 4. Anti-XSS security headers when extracting active HTML payload
    const extractHtml = await app.request(
      `${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-extract?entryPath=${encodeURIComponent("web/payload.html")}`,
      { headers: { Cookie: aliceCookie, "Accept-Encoding": "gzip" } },
    );
    expect(extractHtml.status).toBe(200);
    expect(extractHtml.headers.get("content-type")).toBe("application/octet-stream");
    expect(extractHtml.headers.get("x-content-type-options")).toBe("nosniff");
    expect(extractHtml.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(extractHtml.headers.get("content-disposition")).toContain("attachment");
    expect(extractHtml.headers.get("cache-control")).toBe("private, no-store");
    expect(extractHtml.headers.get("content-encoding")).toBeNull();
    expect(await extractHtml.text()).toBe(htmlPayload);
  });

  it("blocks path traversal, symlinks, encrypted entries, fake ZIPs, RAR5 when disabled, and aborts spoofed-header Zip Bombs", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app } = createApp({ env, db, storage });

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
    const aliceCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    // Craft adversarial ZIP
    const bombPayload = new Uint8Array(256 * 1024); // 256 KiB of zeroes
    const evilZip = buildCustomZip([
      { name: "../etc/passwd", data: new TextEncoder().encode("root:x:0:0"), method: 0 },
      {
        name: "safe/link.txt",
        data: new TextEncoder().encode("/etc/passwd"),
        method: 0,
        externalAttr: 0o120777 << 16,
      },
      {
        name: "safe/secret.txt",
        data: new TextEncoder().encode("locked"),
        method: 0,
        generalPurposeBits: 0x0001,
      },
      {
        name: "safe/spoofed-bomb.bin",
        data: bombPayload,
        method: 8,
        // Lie in header: claim uncompressedSize is only 16 bytes so declaredSize + 64 KiB cap trips!
        spoofedUncompressedSize: 16,
      },
      { name: "safe/ok.txt", data: new TextEncoder().encode("clean"), method: 0 },
    ]);

    const evilNodeId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "evil.zip",
      bytes: evilZip,
      mimeType: "application/zip",
    });

    const previewRes = await app.request(`${APP_ORIGIN}/api/nodes/${evilNodeId}/archive-preview`, {
      headers: { Cookie: aliceCookie },
    });
    expect(previewRes.status).toBe(200);
    const preview = ArchivePreviewResponseSchema.parse(await previewRes.json());
    // Traversal entry must be dropped from manifest
    expect(preview.entries.some((e) => e.path.includes("etc/passwd"))).toBe(false);
    expect(preview.isEncrypted).toBe(true);

    const symlinkEntry = preview.entries.find((e) => e.path === "safe/link.txt");
    expect(symlinkEntry?.isSymlink).toBe(true);
    expect(symlinkEntry?.extractable).toBe(false);

    const encryptedEntry = preview.entries.find((e) => e.path === "safe/secret.txt");
    expect(encryptedEntry?.isEncrypted).toBe(true);
    expect(encryptedEntry?.extractable).toBe(false);

    // Traversal extraction rejected
    const traversalRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${evilNodeId}/archive-extract?entryPath=${encodeURIComponent("../etc/passwd")}`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(traversalRes.status).toBe(400);

    // Symlink extraction rejected
    const symlinkRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${evilNodeId}/archive-extract?entryPath=${encodeURIComponent("safe/link.txt")}`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(symlinkRes.status).toBe(422);

    // Encrypted entry extraction rejected
    const encryptedRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${evilNodeId}/archive-extract?entryPath=${encodeURIComponent("safe/secret.txt")}`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(encryptedRes.status).toBe(422);

    // Spoofed-header Zip Bomb must abort mid-stream before emitting 256 KiB
    const bombRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${evilNodeId}/archive-extract?entryPath=${encodeURIComponent("safe/spoofed-bomb.bin")}`,
      { headers: { Cookie: aliceCookie } },
    );
    let bombFailed = false;
    let totalRead = 0;
    try {
      const reader = bombRes.body?.getReader();
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalRead += value.byteLength;
        }
      }
    } catch {
      bombFailed = true;
    }
    expect(bombFailed || totalRead < bombPayload.byteLength).toBe(true);

    // Fake .zip (HTML disguised as .zip) rejected by magic bytes
    const fakeZipId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "fake.zip",
      bytes: new TextEncoder().encode("<html>not a zip</html>"),
      mimeType: "application/zip",
    });
    const fakeRes = await app.request(`${APP_ORIGIN}/api/nodes/${fakeZipId}/archive-preview`, {
      headers: { Cookie: aliceCookie },
    });
    expect(fakeRes.status).toBe(422);

    // Disable RAR preview via Admin Settings -> RAR5 archive rejected with 501 ARCHIVE_FORMAT_DISABLED
    expect(
      (
        await app.request(`${APP_ORIGIN}/api/admin/settings`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
          body: JSON.stringify({ archiveRarEnabled: false }),
        })
      ).status,
    ).toBe(200);

    const rar5Bytes = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00, 0, 0, 0, 0]);
    const rarId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "backup.rar",
      bytes: rar5Bytes,
      mimeType: "application/vnd.rar",
    });
    const rarRes = await app.request(`${APP_ORIGIN}/api/nodes/${rarId}/archive-preview`, {
      headers: { Cookie: aliceCookie },
    });
    expect(rarRes.status).toBe(501);
  });

  it("enforces singleflight deduplication, bounded fail-fast 503 Retry-After, and clean AbortController cancellation", async () => {
    const zipBytes = buildCustomZip([
      { name: "hello.txt", data: new TextEncoder().encode("hello world"), method: 8 },
    ]);
    const singleflightKey = `blobs/${Bun.randomUUIDv7()}`;
    const otherKey = `blobs/${Bun.randomUUIDv7()}`;
    await storage.putStream({
      key: singleflightKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(zipBytes);
          c.close();
        },
      }),
    });

    let readRangeCalls = 0;
    let releaseDelay: () => void = () => {};
    const delayGate = new Promise<void>((resolve) => {
      releaseDelay = resolve;
    });

    const slowStorage: StorageAdapter = {
      driverName: "local",
      supportsPresignedUrls: false,
      ping: () => storage.ping(),
      getDiskSpace: () => storage.getDiskSpace(),
      putStream: (p) => storage.putStream(p),
      getStream: (p) => storage.getStream(p),
      readRange: async (p) => {
        readRangeCalls += 1;
        await delayGate;
        return storage.readRange(p);
      },
      stat: (k) => storage.stat(k),
      delete: (k) => storage.delete(k),
      deleteMany: (ks) => storage.deleteMany(ks),
      initMultipartUpload: (p) => storage.initMultipartUpload(p),
      uploadPart: (p) => storage.uploadPart(p),
      completeMultipartUpload: (p) => storage.completeMultipartUpload(p),
      abortMultipartUpload: (p) => storage.abortMultipartUpload(p),
    };

    const inspector = new ArchiveInspectorService(slowStorage, {
      zipConcurrency: 1,
      zipMaxQueue: 0,
    });

    // 1. Singleflight: 6 parallel requests for the same storageKey collapse into 1 range-read cycle
    const parallel = Array.from({ length: 6 }, () =>
      inspector.inspectArchive({
        nodeId: "node-1",
        fileName: "singleflight.zip",
        storageKey: singleflightKey,
        fileSize: zipBytes.byteLength,
      }),
    );

    // Meanwhile, a DIFFERENT storageKey hits semaphore saturation (zipConcurrency=1, zipMaxQueue=0) -> 503 ARCHIVE_BUSY
    await storage.putStream({
      key: otherKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(zipBytes);
          c.close();
        },
      }),
    });
    let busyError: unknown = null;
    try {
      await inspector.inspectArchive({
        nodeId: "node-2",
        fileName: "other.zip",
        storageKey: otherKey,
        fileSize: zipBytes.byteLength,
      });
    } catch (err) {
      busyError = err;
    }
    expect(busyError).toMatchObject({ status: 503, code: "ARCHIVE_BUSY" });

    // Release gate so singleflight completes
    releaseDelay();
    const results = await Promise.all(parallel);
    expect(results).toHaveLength(6);
    expect(results[0]?.totalEntries).toBe(1);
    // 1 readRange for head + 1 for EOCD tail + 1 for Central Directory (not 6x!)
    expect(readRangeCalls).toBeLessThanOrEqual(3);

    // 2. Client abort before starting
    const ac = new AbortController();
    ac.abort();
    await expect(
      inspector.extractArchiveEntry({
        storageKey: singleflightKey,
        fileSize: zipBytes.byteLength,
        entryPath: "hello.txt",
        signal: ac.signal,
      }),
    ).rejects.toThrow();
  });

  it("enforces cross-user isolation and Public Share ShareScope, allowDownload, and password boundaries", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app } = createApp({ env, db, storage });

    const aliceSetup = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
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
    const bobCookie = extractCookiePair(bobReg.headers.get("set-cookie"));

    const zipBytes = buildCustomZip([
      { name: "readme.txt", data: new TextEncoder().encode("shared-zip-content"), method: 8 },
    ]);

    const sharedZipId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "shared.zip",
      bytes: zipBytes,
      mimeType: "application/zip",
    });
    const privateZipId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "private.zip",
      bytes: zipBytes,
      mimeType: "application/zip",
    });

    // Cross-user isolation: Bob cannot preview or extract Alice's archive
    const bobPreview = await app.request(`${APP_ORIGIN}/api/nodes/${sharedZipId}/archive-preview`, {
      headers: { Cookie: bobCookie },
    });
    expect(bobPreview.status).toBe(404);

    // Create a view-only share (allowDownload = false)
    const viewOnlyShareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({
        nodeId: sharedZipId,
        permission: "VIEWER",
        allowDownload: false,
      }),
    });
    expect(viewOnlyShareRes.status).toBe(201);
    const { share: viewOnlyShare } = (await viewOnlyShareRes.json()) as {
      share: { token: string };
    };

    // Preview allowed on view-only share
    const sharePreviewOk = await app.request(
      `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/nodes/${sharedZipId}/archive-preview`,
    );
    expect(sharePreviewOk.status).toBe(200);

    // Extract blocked on view-only share (allowDownload: false)
    const shareExtractBlocked = await app.request(
      `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/nodes/${sharedZipId}/archive-extract?entryPath=readme.txt`,
    );
    expect(shareExtractBlocked.status).toBe(403);

    // Anti-IDOR: requesting Alice's privateZipId via viewOnlyShare token is rejected with 403
    const idorRes = await app.request(
      `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/nodes/${privateZipId}/archive-preview`,
    );
    expect(idorRes.status).toBe(403);

    // Create downloadable, password-protected share
    const lockedShareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({
        nodeId: sharedZipId,
        permission: "VIEWER",
        allowDownload: true,
        password: "SecretSharePassword1!",
      }),
    });
    expect(lockedShareRes.status).toBe(201);
    const { share: lockedShare } = (await lockedShareRes.json()) as {
      share: { token: string };
    };

    // Without unlock cookie -> 401
    const lockedRes = await app.request(
      `${APP_ORIGIN}/api/s/${lockedShare.token}/nodes/${sharedZipId}/archive-preview`,
    );
    expect(lockedRes.status).toBe(401);

    // Unlock -> preview & extract succeed
    const unlockRes = await app.request(`${APP_ORIGIN}/api/s/${lockedShare.token}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ password: "SecretSharePassword1!" }),
    });
    expect(unlockRes.status).toBe(200);
    const unlockCookie = extractCookiePair(unlockRes.headers.get("set-cookie"));

    const unlockedExtract = await app.request(
      `${APP_ORIGIN}/api/s/${lockedShare.token}/nodes/${sharedZipId}/archive-extract?entryPath=readme.txt`,
      { headers: { Cookie: unlockCookie } },
    );
    expect(unlockedExtract.status).toBe(200);
    expect(await unlockedExtract.text()).toBe("shared-zip-content");
  });

  it("applies Admin Workspace archiveMaxExtractBytes setting immediately across status and cached manifests", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app } = createApp({ env, db, storage });

    const aliceSetup = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
    const aliceCookie = extractCookiePair(aliceSetup.headers.get("set-cookie"));

    // Update archiveMaxExtractBytes to 1 MiB via Admin Settings
    const oneMiB = 1024 * 1024;
    const patchRes = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({ archiveMaxExtractBytes: oneMiB }),
    });
    expect(patchRes.status).toBe(200);
    const { settings } = (await patchRes.json()) as {
      settings: { archiveMaxExtractBytes: number };
    };
    expect(settings.archiveMaxExtractBytes).toBe(oneMiB);

    // System status immediately reflects updated DB setting
    const statusRes = await app.request(`${APP_ORIGIN}/api/system/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      capabilities?: { archivePreview?: { maxExtractBytes: number } };
    };
    expect(statusJson.capabilities?.archivePreview?.maxExtractBytes).toBe(oneMiB);

    // Upload a ZIP containing a 1.5 MiB entry (exceeds 1 MiB admin limit, but within 256 MiB default)
    const bigEntry = new Uint8Array(1.5 * 1024 * 1024);
    for (let i = 0; i < bigEntry.length; i += 4096) {
      bigEntry[i] = i & 0xff;
    }
    const zipBytes = buildCustomZip([{ name: "large.bin", data: bigEntry, method: 0 }]);
    const zipId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "sized.zip",
      bytes: zipBytes,
      mimeType: "application/zip",
    });

    // Under 1 MiB limit: extractable is false and extraction returns 413 ARCHIVE_TOO_LARGE
    const previewUnderLowLimit = ArchivePreviewResponseSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/nodes/${zipId}/archive-preview`, {
          headers: { Cookie: aliceCookie },
        })
      ).json(),
    );
    expect(previewUnderLowLimit.entries[0]?.extractable).toBe(false);

    const extractBlocked = await app.request(
      `${APP_ORIGIN}/api/nodes/${zipId}/archive-extract?entryPath=large.bin`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(extractBlocked.status).toBe(413);

    // Raise admin limit to 64 MiB -> even with cached manifest, extractable flips to true immediately
    const raiseRes = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({ archiveMaxExtractBytes: 64 * 1024 * 1024 }),
    });
    expect(raiseRes.status).toBe(200);

    const previewUnderRaisedLimit = ArchivePreviewResponseSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/nodes/${zipId}/archive-preview`, {
          headers: { Cookie: aliceCookie },
        })
      ).json(),
    );
    expect(previewUnderRaisedLimit.entries[0]?.extractable).toBe(true);
  });

  it("enforces Admin RBAC, validation bounds, spoofed STORE/DEFLATE bypass resistance, maxDownloads race lock, and trashed archive isolation", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app } = createApp({ env, db, storage });

    const aliceSetup = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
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
    const bobCookie = extractCookiePair(bobReg.headers.get("set-cookie"));

    // 1. RBAC: Unauthenticated & non-admin USER cannot modify archiveMaxExtractBytes
    const unauthPatch = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ archiveMaxExtractBytes: 2 * 1024 * 1024 }),
    });
    expect(unauthPatch.status).toBe(401);

    const bobPatch = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: bobCookie },
      body: JSON.stringify({ archiveMaxExtractBytes: 2 * 1024 * 1024 }),
    });
    expect(bobPatch.status).toBe(403);

    // 2. Strict bounds validation on archiveMaxExtractBytes (must be integer in [1 MiB, 4 GiB])
    for (const invalidVal of [0, -1, 1024, 5 * 1024 * 1024 * 1024, 1048576.5, "100MB"]) {
      const badRes = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
        body: JSON.stringify({ archiveMaxExtractBytes: invalidVal }),
      });
      expect(badRes.status).toBe(400);
    }

    // Set Admin limit to 1 MiB
    const oneMiB = 1024 * 1024;
    expect(
      (
        await app.request(`${APP_ORIGIN}/api/admin/settings`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
          body: JSON.stringify({ archiveMaxExtractBytes: oneMiB }),
        })
      ).status,
    ).toBe(200);

    // 3. Adversarial ZIP: spoofed STORE compressedSize, spoofed DEFLATE bomb, duplicate path differential, quoted filename
    const oversizedBuf = new Uint8Array(1.5 * 1024 * 1024);
    const adversarialZip = buildCustomZip([
      {
        name: "spoofed-store.bin",
        data: oversizedBuf,
        method: 0,
        // Attacker lies in header: claims uncompressedSize = 10 B while compressedSize is 1.5 MiB
        spoofedUncompressedSize: 10,
      },
      {
        name: "spoofed-deflate.bin",
        data: oversizedBuf,
        method: 8,
        // Attacker lies in header: claims uncompressedSize = 512 KiB (< 1 MiB cap) while real payload is 1.5 MiB
        spoofedUncompressedSize: 512 * 1024,
      },
      { name: "dup.txt", data: new TextEncoder().encode("first-safe"), method: 0 },
      { name: "dup.txt", data: new TextEncoder().encode("second-shadow"), method: 0 },
      { name: 'quote"semi;name.txt', data: new TextEncoder().encode("ok-quote"), method: 0 },
    ]);

    const advZipId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "adversarial.zip",
      bytes: adversarialZip,
      mimeType: "application/zip",
    });

    // Spoofed STORE rejected immediately with 413 before opening stream
    const spoofedStoreRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${advZipId}/archive-extract?entryPath=spoofed-store.bin`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(spoofedStoreRes.status).toBe(413);

    // Spoofed DEFLATE aborted mid-stream by inline + TransformStream byte counter before emitting 1.5 MiB
    const spoofedDeflateRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${advZipId}/archive-extract?entryPath=spoofed-deflate.bin`,
      { headers: { Cookie: aliceCookie } },
    );
    let deflateAborted = false;
    let deflateReadBytes = 0;
    try {
      const reader = spoofedDeflateRes.body?.getReader();
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          deflateReadBytes += value.byteLength;
        }
      }
    } catch {
      deflateAborted = true;
    }
    expect(deflateAborted || deflateReadBytes <= oneMiB).toBe(true);

    // Duplicate entry differential deterministically resolves first entry only
    const dupRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${advZipId}/archive-extract?entryPath=dup.txt`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(dupRes.status).toBe(200);
    expect(await dupRes.text()).toBe("first-safe");

    // Quoted filename produces safe attachment Content-Disposition without injection
    const quoteRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${advZipId}/archive-extract?entryPath=${encodeURIComponent('quote"semi;name.txt')}`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(quoteRes.status).toBe(200);
    const cd = quoteRes.headers.get("content-disposition") ?? "";
    expect(cd).toContain("attachment");
    expect(cd).not.toMatch(/[\r\n]/);

    // 4. Public Share: Admin limit enforced + concurrent maxDownloads=1 race lock
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({
        nodeId: advZipId,
        permission: "VIEWER",
        allowDownload: true,
        maxDownloads: 1,
      }),
    });
    expect(shareRes.status).toBe(201);
    const { share } = (await shareRes.json()) as { share: { token: string } };

    // Fire 5 concurrent extractions against maxDownloads=1 -> exactly 1 succeeds (200), 4 fail (410)
    const raceResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.request(
          `${APP_ORIGIN}/api/s/${share.token}/nodes/${advZipId}/archive-extract?entryPath=dup.txt`,
        ),
      ),
    );
    const okCount = raceResponses.filter((r) => r.status === 200).length;
    const limitCount = raceResponses.filter((r) => r.status === 410).length;
    expect(okCount).toBe(1);
    expect(limitCount).toBe(4);

    // 5. Trashed archive isolation: moving archive to Trash blocks both preview and extract with 404
    const trashRes = await app.request(`${APP_ORIGIN}/api/nodes/trash`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({ nodeIds: [advZipId] }),
    });
    expect(trashRes.status).toBe(200);

    const trashedPreview = await app.request(
      `${APP_ORIGIN}/api/nodes/${advZipId}/archive-preview`,
      {
        headers: { Cookie: aliceCookie },
      },
    );
    expect(trashedPreview.status).toBe(404);

    const trashedExtract = await app.request(
      `${APP_ORIGIN}/api/nodes/${advZipId}/archive-extract?entryPath=dup.txt`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(trashedExtract.status).toBe(404);
  });

  it("recovers cleanly after singleflight 503 ARCHIVE_BUSY and isolates per-waiter AbortSignals (Plan 011)", async () => {
    const zipA = buildCustomZip([{ name: "a.txt", data: new TextEncoder().encode("aaa") }]);
    const zipB = buildCustomZip([{ name: "b.txt", data: new TextEncoder().encode("bbb") }]);
    const zipC = buildCustomZip([{ name: "c.txt", data: new TextEncoder().encode("ccc") }]);

    await storage.putStream({
      key: "blobs/sf-a.zip",
      contentLength: zipA.byteLength,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(zipA);
          c.close();
        },
      }),
    });
    await storage.putStream({
      key: "blobs/sf-b.zip",
      contentLength: zipB.byteLength,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(zipB);
          c.close();
        },
      }),
    });
    await storage.putStream({
      key: "blobs/sf-c.zip",
      contentLength: zipC.byteLength,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(zipC);
          c.close();
        },
      }),
    });

    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let aEnteredResolve!: () => void;
    const aEntered = new Promise<void>((resolve) => {
      aEnteredResolve = resolve;
    });

    let releaseC!: () => void;
    const gateC = new Promise<void>((resolve) => {
      releaseC = resolve;
    });
    let cEnteredResolve!: () => void;
    const cEntered = new Promise<void>((resolve) => {
      cEnteredResolve = resolve;
    });

    const gatedStorage: typeof storage = Object.assign(
      Object.create(Object.getPrototypeOf(storage)),
      storage,
      {
        async readRange(params: Parameters<typeof storage.readRange>[0]) {
          if (params.key === "blobs/sf-a.zip" && params.range.start === 0) {
            aEnteredResolve();
            await gateA;
          }
          if (params.key === "blobs/sf-c.zip" && params.range.start === 0) {
            cEnteredResolve();
            await gateC;
          }
          return storage.readRange(params);
        },
      },
    );

    // zipConcurrency: 1, zipMaxQueue: 0 -> second concurrent archive fails fast with 503
    const inspector = new ArchiveInspectorService(gatedStorage, {
      zipConcurrency: 1,
      zipMaxQueue: 0,
    });

    const flightA = inspector.inspectArchive({
      nodeId: "node-a",
      fileName: "a.zip",
      storageKey: "blobs/sf-a.zip",
      fileSize: zipA.byteLength,
    });
    await aEntered;

    // Archive B hits 503 ARCHIVE_BUSY while slot is saturated
    await expect(
      inspector.inspectArchive({
        nodeId: "node-b",
        fileName: "b.zip",
        storageKey: "blobs/sf-b.zip",
        fileSize: zipB.byteLength,
      }),
    ).rejects.toMatchObject({ status: 503, code: "ARCHIVE_BUSY" });

    // Release A, then retry B -> MUST succeed (not permanently poisoned in inFlight map!)
    releaseA();
    await flightA;

    const previewB = await inspector.inspectArchive({
      nodeId: "node-b",
      fileName: "b.zip",
      storageKey: "blobs/sf-b.zip",
      fileSize: zipB.byteLength,
    });
    expect(previewB.entries.map((e) => e.path)).toEqual(["b.txt"]);

    // Two waiters share singleflight on archive C; aborting waiter 1 must NOT kill waiter 2
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const waiter1 = inspector.inspectArchive({
      nodeId: "node-c",
      fileName: "c.zip",
      storageKey: "blobs/sf-c.zip",
      fileSize: zipC.byteLength,
      signal: ac1.signal,
    });
    await cEntered;
    const waiter2 = inspector.inspectArchive({
      nodeId: "node-c",
      fileName: "c.zip",
      storageKey: "blobs/sf-c.zip",
      fileSize: zipC.byteLength,
      signal: ac2.signal,
    });

    ac1.abort();
    await expect(waiter1).rejects.toMatchObject({ name: "AbortError" });

    releaseC();
    const previewC = await waiter2;
    expect(previewC.entries.map((e) => e.path)).toEqual(["c.txt"]);
  });

  it("handles real-world ZIP edge cases: Data Descriptor (bit 3), legacy CP437 filenames, and macOS Unicode NFD", async () => {
    // CP437 byte 0x82 = 'é' (distinct from Windows-1252 0x82 = '‚')
    const cp437NameBytes = new Uint8Array([
      ..."docs/caf".split("").map((c) => c.charCodeAt(0)),
      0x82,
      ...".txt".split("").map((c) => c.charCodeAt(0)),
    ]);
    const nfdName = "docs/cafe\u0301-nfd.txt"; // macOS NFD decomposed 'é'
    const nfcName = "docs/caf\u00e9-nfd.txt"; // NFC composed 'é'

    const edgeZip = buildCustomZip([
      {
        name: "streamed/report.txt",
        data: new TextEncoder().encode("streamed-with-data-descriptor-deflate"),
        method: 8,
        useDataDescriptor: true,
      },
      {
        name: "streamed/raw.txt",
        data: new TextEncoder().encode("streamed-with-data-descriptor-store"),
        method: 0,
        useDataDescriptor: true,
      },
      {
        name: "docs/cp437-placeholder.txt",
        rawNameBytes: cp437NameBytes,
        omitUtf8Flag: true,
        data: new TextEncoder().encode("legacy-dos-cp437-payload"),
        method: 8,
      },
      {
        name: nfdName,
        data: new TextEncoder().encode("macos-nfd-payload"),
        method: 8,
      },
    ]);

    await storage.putStream({
      key: "blobs/edge-cases.zip",
      contentLength: edgeZip.byteLength,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(edgeZip);
          c.close();
        },
      }),
    });
    const inspector = new ArchiveInspectorService(storage);

    const preview = await inspector.inspectArchive({
      nodeId: "node-edge",
      fileName: "edge-cases.zip",
      storageKey: "blobs/edge-cases.zip",
      fileSize: edgeZip.byteLength,
    });

    expect(preview.entries.map((e) => e.path)).toEqual([
      "streamed/report.txt",
      "streamed/raw.txt",
      "docs/café.txt",
      nfcName,
    ]);

    // Extract Data Descriptor (bit 3) DEFLATE & STORE entries
    const ddDeflate = await inspector.extractArchiveEntry({
      storageKey: "blobs/edge-cases.zip",
      fileSize: edgeZip.byteLength,
      entryPath: "streamed/report.txt",
    });
    expect(await new Response(ddDeflate.stream).text()).toBe(
      "streamed-with-data-descriptor-deflate",
    );

    const ddStore = await inspector.extractArchiveEntry({
      storageKey: "blobs/edge-cases.zip",
      fileSize: edgeZip.byteLength,
      entryPath: "streamed/raw.txt",
    });
    expect(await new Response(ddStore.stream).text()).toBe("streamed-with-data-descriptor-store");

    // Extract CP437 entry by decoded Unicode path
    const cp437Extracted = await inspector.extractArchiveEntry({
      storageKey: "blobs/edge-cases.zip",
      fileSize: edgeZip.byteLength,
      entryPath: "docs/café.txt",
    });
    expect(await new Response(cp437Extracted.stream).text()).toBe("legacy-dos-cp437-payload");

    // Extract macOS NFD entry using both NFC and NFD query forms
    const nfcExtracted = await inspector.extractArchiveEntry({
      storageKey: "blobs/edge-cases.zip",
      fileSize: edgeZip.byteLength,
      entryPath: nfcName,
    });
    expect(await new Response(nfcExtracted.stream).text()).toBe("macos-nfd-payload");

    const nfdExtracted = await inspector.extractArchiveEntry({
      storageKey: "blobs/edge-cases.zip",
      fileSize: edgeZip.byteLength,
      entryPath: nfdName,
    });
    expect(await new Response(nfdExtracted.stream).text()).toBe("macos-nfd-payload");
  });

  it("handles HEAD bursts on owner and public-share archive-extract without leaking semaphores or burning maxDownloads (Plan 017)", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const { app } = createApp({ env, db, storage });

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice-head@example.com",
        password: "Password1234!",
      }),
    });
    expect(setupRes.status).toBe(201);
    const aliceCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    const zipBytes = buildCustomZip([
      { name: "hello.txt", data: new TextEncoder().encode("hello-from-head-test"), method: 8 },
    ]);
    const zipNodeId = await uploadFile({
      app,
      cookie: aliceCookie,
      fileName: "bundle.zip",
      bytes: zipBytes,
      mimeType: "application/zip",
    });

    // 1. Fire 12 consecutive HEAD requests (> default zipSemaphore maxConcurrent = 6)
    for (let i = 0; i < 12; i += 1) {
      const headRes = await app.request(
        `${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-extract?entryPath=hello.txt`,
        { method: "HEAD", headers: { Cookie: aliceCookie } },
      );
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-type")).toBe("application/octet-stream");
      expect(headRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(headRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(headRes.headers.get("content-disposition")).toContain("attachment");
      expect(headRes.headers.get("content-length")).toBe(String("hello-from-head-test".length));
      expect(await headRes.text()).toBe("");
    }

    // Subsequent GET preview & extract must still succeed immediately (zero semaphore leak)
    const ownerPreview = await app.request(`${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-preview`, {
      headers: { Cookie: aliceCookie },
    });
    expect(ownerPreview.status).toBe(200);
    const ownerGet = await app.request(
      `${APP_ORIGIN}/api/nodes/${zipNodeId}/archive-extract?entryPath=hello.txt`,
      { headers: { Cookie: aliceCookie } },
    );
    expect(ownerGet.status).toBe(200);
    expect(await ownerGet.text()).toBe("hello-from-head-test");

    // 2. Public share with maxDownloads: 1 — 10 HEAD probes must NOT deadlock or burn maxDownloads
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: aliceCookie },
      body: JSON.stringify({
        nodeId: zipNodeId,
        permission: "VIEWER",
        allowDownload: true,
        maxDownloads: 1,
      }),
    });
    expect(shareRes.status).toBe(201);
    const { share } = (await shareRes.json()) as { share: { token: string } };

    for (let i = 0; i < 10; i += 1) {
      const headShareRes = await app.request(
        `${APP_ORIGIN}/api/s/${share.token}/nodes/${zipNodeId}/archive-extract?entryPath=hello.txt`,
        { method: "HEAD" },
      );
      expect(headShareRes.status).toBe(200);
      expect(headShareRes.headers.get("content-length")).toBe(
        String("hello-from-head-test".length),
      );
    }

    // Real GET #1 succeeds (uses the 1 allowed download), GET #2 returns 410
    const firstGet = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${zipNodeId}/archive-extract?entryPath=hello.txt`,
    );
    expect(firstGet.status).toBe(200);
    expect(await firstGet.text()).toBe("hello-from-head-test");

    const secondGet = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${zipNodeId}/archive-extract?entryPath=hello.txt`,
    );
    expect(secondGet.status).toBe(410);
  });

  it("rejects corrupted ZIP central directory with 422 INVALID_ARCHIVE and deduplicates duplicate-path uncompressed size (Plan 020)", async () => {
    const validZip = buildCustomZip([
      { name: "dup.txt", data: new TextEncoder().encode("1234567890"), method: 0 },
      { name: "dup.txt", data: new TextEncoder().encode("1234567890"), method: 0 },
    ]);
    // 1. Duplicate entry path must NOT double-count totalUncompressedSize
    await storage.putStream({
      key: "blobs/dup-zip.zip",
      contentLength: validZip.byteLength,
      mimeType: "application/zip",
      stream: new ReadableStream({
        start(c) {
          c.enqueue(validZip);
          c.close();
        },
      }),
    });
    const inspector = new ArchiveInspectorService(storage);
    const dupPreview = await inspector.inspectArchive({
      nodeId: "node-dup",
      fileName: "dup.zip",
      storageKey: "blobs/dup-zip.zip",
      fileSize: validZip.byteLength,
    });
    expect(dupPreview.entries).toHaveLength(1);
    expect(dupPreview.totalUncompressedSize).toBe(10);

    // 2. Corrupt the Central Directory signature (0x02014b50 -> 0x00000000) while keeping EOCD intact
    const corruptedZip = new Uint8Array(validZip);
    const view = new DataView(corruptedZip.buffer);
    let cdPos = -1;
    for (let i = 0; i <= corruptedZip.byteLength - 4; i += 1) {
      if (view.getUint32(i, true) === 0x02014b50) {
        cdPos = i;
        break;
      }
    }
    expect(cdPos).toBeGreaterThan(0);
    view.setUint32(cdPos, 0x00000000, true);

    await storage.putStream({
      key: "blobs/corrupt-cd.zip",
      contentLength: corruptedZip.byteLength,
      mimeType: "application/zip",
      stream: new ReadableStream({
        start(c) {
          c.enqueue(corruptedZip);
          c.close();
        },
      }),
    });

    await expect(
      inspector.inspectArchive({
        nodeId: "node-corrupt-cd",
        fileName: "corrupt.zip",
        storageKey: "blobs/corrupt-cd.zip",
        fileSize: corruptedZip.byteLength,
      }),
    ).rejects.toMatchObject({ status: 422, code: "INVALID_ARCHIVE" });
  });
});

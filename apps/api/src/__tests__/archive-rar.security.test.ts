import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArchiveInspectorService } from "../services/archive-inspector.service";
import {
  ARCHIVE_TEMP_FILE_PREFIX,
  ARCHIVE_TEMP_FILE_SUFFIX,
  TempDiskQuotaManager,
  buildSanitizedSubprocessEnv,
  isSafe7zEntryArg,
  parse7zSltOutput,
  sweepOrphanArchiveTempFiles,
} from "../services/archive-rar-reader";
import { DEFAULT_ARCHIVE_SECURITY_LIMITS } from "../services/archive-security";
import type { StorageAdapter } from "../storage/adapter";

function makeFakeS3Storage(blobs: ReadonlyMap<string, Uint8Array>): StorageAdapter {
  return {
    driverName: "s3",
    supportsPresignedUrls: true,
    ping: async () => true,
    getDiskSpace: async () => null,
    putStream: async () => ({ size: 0, etag: '"0"', checksumSha256: "0" }),
    getStream: async ({ key, range }) => {
      const data = blobs.get(key);
      if (!data) throw new Error(`Missing blob: ${key}`);
      const slice = range ? data.subarray(range.start, range.end + 1) : data;
      return {
        size: data.byteLength,
        contentLength: slice.byteLength,
        stream: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(slice);
            c.close();
          },
        }),
      };
    },
    readRange: async ({ key, range }) => {
      const data = blobs.get(key);
      if (!data) throw new Error(`Missing blob: ${key}`);
      return data.subarray(range.start, range.end + 1);
    },
    stat: async (key) => {
      const data = blobs.get(key);
      return data ? { size: data.byteLength } : null;
    },
    delete: async () => undefined,
    deleteMany: async () => undefined,
    initMultipartUpload: async () => ({ providerUploadId: "p1" }),
    uploadPart: async () => ({ partNumber: 1, etag: '"1"', size: 0 }),
    completeMultipartUpload: async () => ({ size: 0 }),
    abortMultipartUpload: async () => undefined,
  };
}

/**
 * Cross-platform Bun-backed mock `7zz` executable for deterministic CI security testing
 * (verifies exact CLI flags `-bd`, `-spd`, `-p`, `--`, encrypted-header stderr, and Zip Bomb kill).
 */
function createMock7zzBinary(dir: string): string {
  const scriptPath = join(dir, "mock-7zz.ts");
  const scriptSource = `
const args = process.argv.slice(2);
if (
  !args.includes("-p") ||
  !args.includes("-bd") ||
  !args.includes("-spd") ||
  !args.includes("--") ||
  (args[0] === "e" && !args.includes("-mmt1"))
) {
  console.error("Missing mandatory security/CPU-pinning flags");
  process.exit(99);
}
if (process.env.APP_SECRET || process.env.DATABASE_URL || process.env.S3_SECRET_ACCESS_KEY) {
  console.error("Secret leaked into 7zz child process environment!");
  process.exit(98);
}
const ddIdx = args.indexOf("--");
const archivePath = args[ddIdx + 1] ?? "";
const entryArg = args[ddIdx + 2] ?? "";
const bytes = await Bun.file(archivePath).bytes();
const marker = new TextDecoder().decode(bytes.subarray(8));

if (args[0] === "l") {
  if (marker.includes("ENCRYPTED_HEADER")) {
    console.error("ERROR: Can not open encrypted archive. Wrong password?");
    process.exit(2);
  }
  console.log([
    "7-Zip (z) 24.09",
    "----------",
    "Path = docs/readme.txt",
    "Size = 18",
    "Packed Size = 18",
    "Modified = 2026-12-13 10:00:00",
    "Attributes = A",
    "Encrypted = -",
    "",
    "Path = bomb.bin",
    "Size = 32",
    "Packed Size = 16",
    "Modified = 2026-12-13 10:00:00",
    "Attributes = A",
    "Encrypted = -",
    "",
    "Path = link.txt",
    "Size = 11",
    "Packed Size = 11",
    "Attributes = lrwxrwxrwx",
    "Symbolic Link = /etc/passwd",
    "Encrypted = -",
    "",
    "Path = @evil-listfile.txt",
    "Size = 10",
    "Packed Size = 10",
    "Attributes = A",
    "Encrypted = -",
    "",
    "Path = corrupt.bin",
    "Size = 100",
    "Packed Size = 50",
    "Attributes = A",
    "Encrypted = -",
    "",
  ].join("\\n"));
  process.exit(0);
}

if (args[0] === "e") {
  if (entryArg === "docs/readme.txt") {
    process.stdout.write("hello-from-rar5-ok");
    process.exit(0);
  }
  if (entryArg === "corrupt.bin") {
    // Emit partial bytes then exit non-zero (must error stream, never silently truncate!)
    process.stdout.write("partial-corrupt-data");
    process.exit(2);
  }
  if (entryArg === "bomb.bin") {
    // Emit 256 KiB despite declared Size = 32 -> must be killed by live byte counter!
    const chunk = new Uint8Array(64 * 1024);
    for (let i = 0; i < 6; i += 1) {
      process.stdout.write(chunk);
    }
    process.exit(0);
  }
  process.exit(2);
}
process.exit(1);
`;
  writeFileSync(scriptPath, scriptSource, "utf8");

  if (process.platform === "win32") {
    const cmdPath = join(dir, "mock-7zz.cmd");
    writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" --no-env-file "${scriptPath}" %*\r\n`,
      "utf8",
    );
    return cmdPath;
  }

  const shPath = join(dir, "mock-7zz.sh");
  writeFileSync(
    shPath,
    `#!/bin/sh\nexec "${process.execPath}" --no-env-file "${scriptPath}" "$@"\n`,
    "utf8",
  );
  chmodSync(shPath, 0o755);
  return shPath;
}

describe("Phase 2 Hardened RAR4/RAR5 Reader & Multi-Container Staging Security", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-rar-test-"));
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows teardown race
    }
  });

  it("blocks 7-Zip option injection (-foo), @listfile injection, and control characters", () => {
    expect(isSafe7zEntryArg("docs/report.pdf")).toBe(true);
    expect(isSafe7zEntryArg("-so")).toBe(false);
    expect(isSafe7zEntryArg("@/etc/passwd")).toBe(false);
    expect(isSafe7zEntryArg("bad\0name.txt")).toBe(false);
    expect(isSafe7zEntryArg("bad\nname.txt")).toBe(false);
  });

  it("parses 7zz -slt output safely while blocking Zip Slip, symlinks, encrypted entries, @listfiles, and ratio bombs", () => {
    const sampleSlt = [
      "Path = sample.rar",
      "Type = Rar5",
      "----------",
      "Path = src/app.ts",
      "Size = 512",
      "Packed Size = 256",
      "Modified = 2026-12-13 12:34:56",
      "Attributes = A",
      "Encrypted = -",
      "",
      "Path = ../etc/passwd",
      "Size = 100",
      "Packed Size = 100",
      "Attributes = A",
      "",
      "Path = symlink.txt",
      "Size = 12",
      "Packed Size = 12",
      "Attributes = lrwxrwxrwx",
      "Symbolic Link = /etc/shadow",
      "",
      "Path = locked.pdf",
      "Size = 4096",
      "Packed Size = 4096",
      "Encrypted = +",
      "",
      "Path = @listfile.txt",
      "Size = 50",
      "Packed Size = 50",
      "Encrypted = -",
      "",
      "Path = ratio-bomb.bin",
      "Size = 500000000",
      "Packed Size = 1000",
      "Encrypted = -",
      "",
    ].join("\n");

    const parsed = parse7zSltOutput(sampleSlt, DEFAULT_ARCHIVE_SECURITY_LIMITS);
    expect(parsed.format).toBe("rar");
    expect(parsed.isEncrypted).toBe(true);
    // Traversal entry dropped completely
    expect(parsed.entries.some((e) => e.dto.path.includes("etc/passwd"))).toBe(false);

    const safe = parsed.entriesByPath.get("src/app.ts");
    expect(safe?.dto.extractable).toBe(true);
    expect(safe?.dto.lastModified).toBe("2026-12-13T12:34:56.000Z");

    expect(parsed.entriesByPath.get("symlink.txt")?.dto.isSymlink).toBe(true);
    expect(parsed.entriesByPath.get("symlink.txt")?.dto.extractable).toBe(false);

    expect(parsed.entriesByPath.get("locked.pdf")?.dto.isEncrypted).toBe(true);
    expect(parsed.entriesByPath.get("locked.pdf")?.dto.extractable).toBe(false);

    expect(parsed.entriesByPath.get("@listfile.txt")?.dto.extractable).toBe(false);
    expect(parsed.entriesByPath.get("ratio-bomb.bin")?.dto.extractable).toBe(false);
  });

  it("enforces atomic TempDiskQuotaManager reservations with fail-fast 503 and mtime-safe orphan sweeping", async () => {
    const quota = new TempDiskQuotaManager(1000);
    const releaseA = quota.reserve(600);
    const releaseB = quota.reserve(400);
    expect(quota.currentUsedBytes).toBe(1000);

    // Exceeds aggregate container temp quota -> fail-fast 503 ARCHIVE_BUSY
    expect(() => quota.reserve(1)).toThrow(/staging space is currently busy/i);

    // Release is idempotent
    releaseA();
    releaseA();
    expect(quota.currentUsedBytes).toBe(400);
    releaseB();
    expect(quota.currentUsedBytes).toBe(0);

    // Orphan sweeper deletes ONLY stale vexel-arch-*.tmp files
    const staleFile = join(
      tempDir,
      `${ARCHIVE_TEMP_FILE_PREFIX}pod1-old${ARCHIVE_TEMP_FILE_SUFFIX}`,
    );
    const freshFile = join(
      tempDir,
      `${ARCHIVE_TEMP_FILE_PREFIX}pod2-live${ARCHIVE_TEMP_FILE_SUFFIX}`,
    );
    const unrelatedFile = join(tempDir, "other-app.tmp");
    writeFileSync(staleFile, "stale");
    writeFileSync(freshFile, "fresh");
    writeFileSync(unrelatedFile, "keep");

    const nowMs = Date.now();
    const oldDate = new Date(nowMs - 30 * 60 * 1000); // 30m old
    utimesSync(staleFile, oldDate, oldDate);

    const swept = await sweepOrphanArchiveTempFiles(tempDir, 15 * 60 * 1000, nowMs);
    expect(swept).toBe(1);
    const remaining = readdirSync(tempDir);
    expect(remaining).not.toContain(
      `${ARCHIVE_TEMP_FILE_PREFIX}pod1-old${ARCHIVE_TEMP_FILE_SUFFIX}`,
    );
    expect(remaining).toContain(`${ARCHIVE_TEMP_FILE_PREFIX}pod2-live${ARCHIVE_TEMP_FILE_SUFFIX}`);
    expect(remaining).toContain("other-app.tmp");
  });

  it("executes hardened RAR5 preview, stateless S3 staging/cleanup, encrypted-header fast fail, and Zip-Bomb SIGKILL", async () => {
    const binDir = join(tempDir, "bin");
    const stageDir = join(tempDir, "stage");
    mkdtempSync(join(tempDir, "probe-"));
    rmSync(binDir, { recursive: true, force: true });
    writeFileSync(join(tempDir, ".keep"), "");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(stageDir, { recursive: true });

    const mockBin = createMock7zzBinary(binDir);
    const rar5Magic = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
    const validRar = new Uint8Array([...rar5Magic, ...new TextEncoder().encode("VALID_RAR5")]);
    const encryptedRar = new Uint8Array([
      ...rar5Magic,
      ...new TextEncoder().encode("ENCRYPTED_HEADER"),
    ]);

    const blobs = new Map<string, Uint8Array>([
      ["blobs/rar-valid", validRar],
      ["blobs/rar-encrypted", encryptedRar],
    ]);
    const s3Storage = makeFakeS3Storage(blobs);

    const inspector = new ArchiveInspectorService(s3Storage, {
      rarEnabled: true,
      maxRarBytes: 1024 * 1024,
      tempTotalMaxBytes: 1024 * 1024,
      tempDir: stageDir,
      rarBinaryPath: mockBin,
      instanceId: "replica-a",
    });

    expect(inspector.getCapabilities().rar).toBe(true);

    // 1. Preview valid RAR5 via S3 staging -> temp file cleaned up immediately after inspect
    const preview = await inspector.inspectArchive({
      nodeId: "rar-1",
      fileName: "bundle.rar",
      storageKey: "blobs/rar-valid",
      fileSize: validRar.byteLength,
    });
    expect(preview.format).toBe("rar");
    expect(preview.entries.find((e) => e.path === "docs/readme.txt")?.extractable).toBe(true);
    expect(preview.entries.find((e) => e.path === "link.txt")?.isSymlink).toBe(true);
    expect(preview.entries.find((e) => e.path === "link.txt")?.extractable).toBe(false);
    expect(preview.entries.find((e) => e.path === "@evil-listfile.txt")?.extractable).toBe(false);
    expect(readdirSync(stageDir)).toHaveLength(0);

    // 2. Stateless single-file extraction (clear cache first to simulate Replica B)
    inspector.clearCache();
    const extracted = await inspector.extractArchiveEntry({
      storageKey: "blobs/rar-valid",
      fileSize: validRar.byteLength,
      entryPath: "docs/readme.txt",
    });
    const text = await new Response(extracted.stream).text();
    expect(text).toBe("hello-from-rar5-ok");

    // 3. Spoofed RAR Zip Bomb (declares 32 B, emits 384 KiB) aborted by live byte counter
    const bomb = await inspector.extractArchiveEntry({
      storageKey: "blobs/rar-valid",
      fileSize: validRar.byteLength,
      entryPath: "bomb.bin",
    });
    let bombAborted = false;
    try {
      await new Response(bomb.stream).arrayBuffer();
    } catch {
      bombAborted = true;
    }
    expect(bombAborted).toBe(true);

    // 4. Encrypted-header RAR fails fast with 422 ARCHIVE_ENCRYPTED_HEADER (zero stdin hang)
    let encErr: unknown = null;
    try {
      await inspector.inspectArchive({
        nodeId: "rar-2",
        fileName: "locked.rar",
        storageKey: "blobs/rar-encrypted",
        fileSize: encryptedRar.byteLength,
      });
    } catch (err) {
      encErr = err;
    }
    expect(encErr).toMatchObject({ status: 422, code: "ARCHIVE_ENCRYPTED_HEADER" });

    // 5. Non-zero 7zz exit after partial stdout must error the stream (never silently return truncated 200)
    const corrupt = await inspector.extractArchiveEntry({
      storageKey: "blobs/rar-valid",
      fileSize: validRar.byteLength,
      entryPath: "corrupt.bin",
    });
    let corruptErrored = false;
    try {
      await new Response(corrupt.stream).arrayBuffer();
    } catch {
      corruptErrored = true;
    }
    expect(corruptErrored).toBe(true);

    // 6. Oversized RAR (> maxRarBytes) rejected immediately with 413 ARCHIVE_TOO_LARGE
    let sizeErr: unknown = null;
    try {
      await inspector.inspectArchive({
        nodeId: "rar-3",
        fileName: "huge.rar",
        storageKey: "blobs/rar-valid",
        fileSize: 5 * 1024 * 1024,
      });
    } catch (err) {
      sizeErr = err;
    }
    expect(sizeErr).toMatchObject({ status: 413, code: "ARCHIVE_TOO_LARGE" });

    // Condition-based poll (no fixed sleep) to confirm zero leftover temp files
    const deadline = Date.now() + 1500;
    while (readdirSync(stageDir).length > 0 && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    expect(readdirSync(stageDir)).toHaveLength(0);
  });

  it("blocks solid-RAR compression ratio bombs when Packed Size is blank while allowing legitimate solid entries (Plan 005)", () => {
    const sltOutput = [
      "7-Zip (z) 26.06",
      "----------",
      "Path = solid-bomb.txt",
      "Size = 200000000",
      "Packed Size = ",
      "Attributes = A",
      "Encrypted = -",
      "",
      "Path = solid-ok.txt",
      "Size = 5000000",
      "Packed Size = ",
      "Attributes = A",
      "Encrypted = -",
      "",
    ].join("\n");

    const bombManifest = parse7zSltOutput(sltOutput, DEFAULT_ARCHIVE_SECURITY_LIMITS, 50_000);
    expect(bombManifest.entriesByPath.get("solid-bomb.txt")?.dto.extractable).toBe(false);

    const okManifest = parse7zSltOutput(sltOutput, DEFAULT_ARCHIVE_SECURITY_LIMITS, 2_500_000);
    expect(okManifest.entriesByPath.get("solid-ok.txt")?.dto.extractable).toBe(true);

    // Aggregate solid-RAR bomb: 1 MiB archive containing 200 × 99 MiB solid entries = 19.8 GiB total (Plan 009)
    const multiSolidBlocks: string[] = ["7-Zip (z) 26.06", "----------"];
    for (let i = 0; i < 200; i += 1) {
      multiSolidBlocks.push(
        `Path = chunk-${i}.bin`,
        `Size = ${99 * 1024 * 1024}`,
        "Packed Size = ",
        "Attributes = A",
        "Encrypted = -",
        "",
      );
    }
    const aggregateBomb = parse7zSltOutput(
      multiSolidBlocks.join("\n"),
      DEFAULT_ARCHIVE_SECURITY_LIMITS,
      1024 * 1024,
    );
    expect(aggregateBomb.entries.length).toBe(200);
    expect(aggregateBomb.entries.every((e) => e.dto.extractable === false)).toBe(true);
  });

  it("rejects new inspectArchive and extractArchiveEntry requests after abortAll() draining latch (Plan 009)", async () => {
    const inspector = new ArchiveInspectorService(makeFakeS3Storage(new Map()), {
      rarEnabled: true,
      instanceId: "replica-drain",
    });
    inspector.abortAll();

    await expect(
      inspector.inspectArchive({
        nodeId: "n1",
        fileName: "a.zip",
        storageKey: "blobs/a",
        fileSize: 100,
      }),
    ).rejects.toMatchObject({ status: 503, code: "ARCHIVE_BUSY" });

    await expect(
      inspector.extractArchiveEntry({
        storageKey: "blobs/a",
        fileSize: 100,
        entryPath: "a.txt",
      }),
    ).rejects.toMatchObject({ status: 503, code: "ARCHIVE_BUSY" });
  });

  it("strips sensitive credentials from subprocess env and cleans up staged temp files if Bun.spawn fails", async () => {
    const prevSecret = process.env.APP_SECRET;
    const prevDbUrl = process.env.DATABASE_URL;
    const prevS3Secret = process.env.S3_SECRET_ACCESS_KEY;
    process.env.APP_SECRET = "super-secret-value-must-never-leak";
    process.env.DATABASE_URL = "postgres://user:pass@host/db";
    process.env.S3_SECRET_ACCESS_KEY = "s3-top-secret-key";

    try {
      const sanitized = buildSanitizedSubprocessEnv(tempDir);
      expect(sanitized.APP_SECRET).toBeUndefined();
      expect(sanitized.DATABASE_URL).toBeUndefined();
      expect(sanitized.S3_SECRET_ACCESS_KEY).toBeUndefined();
      expect(sanitized.TMPDIR).toBe(tempDir);

      // Verify spawn failure leaves zero temp files in stageDir
      const stageDir = join(tempDir, "spawn-fail-stage");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(stageDir, { recursive: true });
      const rar5Magic = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00, 1, 2, 3]);
      const blobs = new Map<string, Uint8Array>([["blobs/rar-spawn-fail", rar5Magic]]);
      const inspector = new ArchiveInspectorService(makeFakeS3Storage(blobs), {
        rarEnabled: true,
        maxRarBytes: 1024 * 1024,
        tempTotalMaxBytes: 1024 * 1024,
        tempDir: stageDir,
        rarBinaryPath: join(tempDir, "nonexistent-7zz-binary"),
        instanceId: "replica-b",
      });

      await expect(
        inspector.inspectArchive({
          nodeId: "rar-fail",
          fileName: "fail.rar",
          storageKey: "blobs/rar-spawn-fail",
          fileSize: rar5Magic.byteLength,
        }),
      ).rejects.toThrow();

      expect(readdirSync(stageDir)).toHaveLength(0);
    } finally {
      if (prevSecret === undefined) Reflect.deleteProperty(process.env, "APP_SECRET");
      else process.env.APP_SECRET = prevSecret;
      if (prevDbUrl === undefined) Reflect.deleteProperty(process.env, "DATABASE_URL");
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevS3Secret === undefined) Reflect.deleteProperty(process.env, "S3_SECRET_ACCESS_KEY");
      else process.env.S3_SECRET_ACCESS_KEY = prevS3Secret;
    }
  });

  it("blocks mixed-attribute RAR symlinks/hardlinks and marks duplicate RAR paths non-extractable (Plan 020)", () => {
    const sltOutput = [
      "----------",
      "Path = mixed-symlink.txt",
      "Folder = -",
      "Size = 12",
      "Packed Size = 12",
      "Attributes = L_ lrwxrwxrwx",
      "",
      "Path = win-reparse.txt",
      "Folder = -",
      "Size = 12",
      "Packed Size = 12",
      "Attributes = LA",
      "",
      "Path = hardlink.txt",
      "Folder = -",
      "Size = 12",
      "Packed Size = 12",
      "Attributes = A",
      "Hard Link = target.txt",
      "",
      "Path = versioned.txt",
      "Folder = -",
      "Size = 100",
      "Packed Size = 80",
      "Attributes = A",
      "",
      "Path = versioned.txt",
      "Folder = -",
      "Size = 200",
      "Packed Size = 150",
      "Attributes = A",
      "",
      "Path = normal.txt",
      "Folder = -",
      "Size = 50",
      "Packed Size = 40",
      "Attributes = _ -rw-r--r--",
      "",
    ].join("\n");

    const parsed = parse7zSltOutput(sltOutput, DEFAULT_ARCHIVE_SECURITY_LIMITS, 4096);
    expect(parsed.entriesByPath.get("mixed-symlink.txt")?.dto.isSymlink).toBe(true);
    expect(parsed.entriesByPath.get("mixed-symlink.txt")?.dto.extractable).toBe(false);
    expect(parsed.entriesByPath.get("win-reparse.txt")?.dto.isSymlink).toBe(true);
    expect(parsed.entriesByPath.get("win-reparse.txt")?.dto.extractable).toBe(false);
    expect(parsed.entriesByPath.get("hardlink.txt")?.dto.isSymlink).toBe(true);
    expect(parsed.entriesByPath.get("hardlink.txt")?.dto.extractable).toBe(false);

    // Duplicate RAR path must be marked non-extractable (prevents 7zz -so concatenation) and size not double-counted
    expect(parsed.entriesByPath.get("versioned.txt")?.dto.extractable).toBe(false);
    expect(parsed.entriesByPath.get("normal.txt")?.dto.isSymlink).toBe(false);
    expect(parsed.entriesByPath.get("normal.txt")?.dto.extractable).toBe(true);
    expect(parsed.totalUncompressedSize).toBe(150); // 100 (versioned v1) + 50 (normal)
  });
});

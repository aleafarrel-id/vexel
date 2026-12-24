import { constants as fsConstants, mkdirSync } from "node:fs";
import {
  access,
  stat as fsStat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  statfs,
  unlink,
} from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { type DiskSpace, StorageKeySchema, UUID_V7_REGEX } from "@vexel/shared";
import { AppError } from "../errors/app-error";
import type {
  CompleteMultipartResult,
  PutStreamResult,
  StaleMultipartUpload,
  StorageAdapter,
  StorageStat,
  StorageStreamResult,
  UploadedPartInfo,
} from "./adapter";

function isSystemErrorWithCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === code
  );
}

/**
 * Sharded local blob storage adapter with same-volume atomic temp renames,
 * incremental SHA-256 verification, and zero-copy Bun.file().slice() HTTP Range streaming.
 */
export class LocalDiskAdapter implements StorageAdapter {
  public readonly driverName = "local" as const;
  public readonly supportsPresignedUrls = false as const;
  private readonly rootDir: string;
  private readonly tmpWritesDir: string;
  private readonly tmpUploadsDir: string;

  constructor(dataDir: string) {
    this.rootDir = resolve(dataDir);
    this.tmpWritesDir = resolve(this.rootDir, "tmp", "writes");
    this.tmpUploadsDir = resolve(this.rootDir, "tmp", "uploads");

    mkdirSync(resolve(this.rootDir, "blobs"), { recursive: true });
    mkdirSync(resolve(this.rootDir, "thumbs"), { recursive: true });
    mkdirSync(this.tmpWritesDir, { recursive: true });
    mkdirSync(this.tmpUploadsDir, { recursive: true });
  }

  public async ping(): Promise<boolean> {
    try {
      await access(this.rootDir, fsConstants.R_OK | fsConstants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  public async getDiskSpace(): Promise<DiskSpace | null> {
    try {
      const stats = await statfs(this.rootDir);
      const blockSize = Number(stats.frsize || stats.bsize);
      if (!Number.isFinite(blockSize) || blockSize <= 0) {
        return null;
      }
      const totalBytes = Math.max(0, Math.round(Number(stats.blocks) * blockSize));
      const freeBytes = Math.max(0, Math.round(Number(stats.bfree) * blockSize));
      const availableBytes = Math.max(0, Math.round(Number(stats.bavail) * blockSize));
      const usedBytes = Math.max(0, totalBytes - availableBytes);
      return { totalBytes, availableBytes, freeBytes, usedBytes };
    } catch {
      return null;
    }
  }

  public resolveShardedPath(key: string): string {
    const validated = StorageKeySchema.safeParse(key);
    if (!validated.success) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid storage key.");
    }

    const slashIndex = key.indexOf("/");
    const namespace = key.slice(0, slashIndex);
    const fileName = key.slice(slashIndex + 1);
    const dotIndex = fileName.indexOf(".");
    const stem = dotIndex === -1 ? fileName : fileName.slice(0, dotIndex);
    const cleanHexOrAlpha = stem.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    const padded = cleanHexOrAlpha.padStart(4, "0");
    const shard1 = padded.slice(-4, -2);
    const shard2 = padded.slice(-2);

    const targetPath = resolve(this.rootDir, namespace, shard1, shard2, fileName);
    if (!targetPath.startsWith(this.rootDir + sep)) {
      throw new AppError("VALIDATION_ERROR", 400, "Storage path escaped data root.");
    }
    return targetPath;
  }

  private resolveUploadTempDir(providerUploadId: string): string {
    if (!UUID_V7_REGEX.test(providerUploadId)) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid upload session identifier.");
    }
    const dir = resolve(this.tmpUploadsDir, providerUploadId);
    if (!dir.startsWith(this.tmpUploadsDir + sep)) {
      throw new AppError("VALIDATION_ERROR", 400, "Upload directory escaped temp root.");
    }
    return dir;
  }

  public async putStream(params: {
    key: string;
    stream: ReadableStream<Uint8Array>;
    contentLength?: number | undefined;
    mimeType?: string | undefined;
  }): Promise<PutStreamResult> {
    const finalPath = this.resolveShardedPath(params.key);
    const tmpPath = resolve(this.tmpWritesDir, `${Bun.randomUUIDv7()}.tmp`);
    const hasher = new Bun.CryptoHasher("sha256");
    let bytesWritten = 0;

    const reader = params.stream.getReader();
    const handle = await open(tmpPath, "w", 0o640);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await handle.write(value);
          hasher.update(value);
          bytesWritten += value.byteLength;
        }
      }
      await handle.sync();
    } catch (err) {
      await handle.close().catch(() => undefined);
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    } finally {
      reader.releaseLock();
    }

    await handle.close();
    await mkdir(dirname(finalPath), { recursive: true });
    await rename(tmpPath, finalPath);

    return {
      size: bytesWritten,
      checksumSha256: hasher.digest("hex"),
    };
  }

  public async getStream(params: {
    key: string;
    range?: { readonly start: number; readonly end: number } | undefined;
    knownSize?: number | undefined;
  }): Promise<StorageStreamResult> {
    const finalPath = this.resolveShardedPath(params.key);
    let size: number;
    if (
      params.knownSize !== undefined &&
      Number.isFinite(params.knownSize) &&
      params.knownSize >= 0
    ) {
      size = params.knownSize;
    } else {
      const stats = await this.stat(params.key);
      if (!stats) {
        throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
      }
      size = stats.size;
    }

    const bunFile = Bun.file(finalPath);
    if (!(await bunFile.exists())) {
      throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
    }
    if (!params.range) {
      return {
        stream: bunFile.stream(),
        size,
        contentLength: size,
      };
    }

    const { start, end } = params.range;
    if (start < 0 || end < start || end >= size) {
      throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Requested byte range is out of bounds.");
    }

    const contentLength = end - start + 1;
    const sliced = bunFile.slice(start, end + 1);
    return {
      stream: sliced.stream(),
      size,
      contentLength,
    };
  }

  public async readRange(params: {
    key: string;
    range: { readonly start: number; readonly end: number };
    knownSize?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<Uint8Array> {
    if (params.signal?.aborted) {
      throw new DOMException("Storage range read aborted.", "AbortError");
    }

    const finalPath = this.resolveShardedPath(params.key);
    let size: number;
    if (
      params.knownSize !== undefined &&
      Number.isFinite(params.knownSize) &&
      params.knownSize >= 0
    ) {
      size = params.knownSize;
    } else {
      const stats = await this.stat(params.key);
      if (!stats) {
        throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
      }
      size = stats.size;
    }

    const { start, end } = params.range;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end >= size
    ) {
      throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Requested byte range is out of bounds.");
    }

    const bunFile = Bun.file(finalPath);
    if (!(await bunFile.exists())) {
      throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
    }

    const bytes = await bunFile.slice(start, end + 1).bytes();
    if (params.signal?.aborted) {
      throw new DOMException("Storage range read aborted.", "AbortError");
    }
    return bytes;
  }

  public async stat(key: string): Promise<StorageStat | null> {
    const finalPath = this.resolveShardedPath(key);
    try {
      const s = await fsStat(finalPath);
      if (!s.isFile()) return null;
      return {
        size: s.size,
        etag: `"${s.size.toString(16)}-${Math.trunc(s.mtimeMs).toString(16)}"`,
      };
    } catch (err) {
      if (isSystemErrorWithCode(err, "ENOENT")) {
        return null;
      }
      throw err;
    }
  }

  public async delete(key: string): Promise<void> {
    const finalPath = this.resolveShardedPath(key);
    try {
      await unlink(finalPath);
    } catch (err) {
      if (!isSystemErrorWithCode(err, "ENOENT")) {
        throw err;
      }
    }
  }

  public async deleteMany(keys: readonly string[]): Promise<void> {
    const BATCH_SIZE = 64;
    for (let i = 0; i < keys.length; i += BATCH_SIZE) {
      const batch = keys.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((key) => this.delete(key)));
    }
  }

  public async initMultipartUpload(_params: {
    key: string;
    mimeType: string;
  }): Promise<{ providerUploadId: string }> {
    const providerUploadId = Bun.randomUUIDv7();
    const dir = this.resolveUploadTempDir(providerUploadId);
    await mkdir(dir, { recursive: true });
    return { providerUploadId };
  }

  public async uploadPart(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    data: Uint8Array;
  }): Promise<UploadedPartInfo> {
    this.resolveShardedPath(params.key);
    if (
      !Number.isInteger(params.partNumber) ||
      params.partNumber < 1 ||
      params.partNumber > 10000
    ) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid upload part number.");
    }

    const dir = this.resolveUploadTempDir(params.providerUploadId);
    try {
      await fsStat(dir);
    } catch (err) {
      if (isSystemErrorWithCode(err, "ENOENT")) {
        throw new AppError(
          "UPLOAD_SESSION_NOT_FOUND",
          404,
          "Upload session has been aborted or expired.",
        );
      }
      throw err;
    }
    const partName = `part_${params.partNumber.toString().padStart(5, "0")}`;
    const partPath = resolve(dir, partName);

    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(params.data);
    const etag = `"${hasher.digest("hex")}"`;

    // Write via unique temp file inside `dir` with `open("wx")` + atomic `rename()` so:
    // 1. Concurrent abort/complete deleting `dir` fails with ENOENT instead of resurrecting `dir`.
    // 2. Concurrent retries of the same part number never cause torn partial reads.
    const tmpPartPath = resolve(dir, `.${partName}.${Bun.randomUUIDv7()}.tmp`);
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(tmpPartPath, "wx", 0o640);
      await handle.write(params.data);
      await handle.close();
      handle = null;
      await rename(tmpPartPath, partPath);
    } catch (err) {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      await unlink(tmpPartPath).catch(() => undefined);
      if (isSystemErrorWithCode(err, "ENOENT")) {
        throw new AppError(
          "UPLOAD_SESSION_NOT_FOUND",
          404,
          "Upload session has been aborted or expired.",
        );
      }
      throw err;
    }

    return {
      partNumber: params.partNumber,
      etag,
      size: params.data.byteLength,
    };
  }

  public async completeMultipartUpload(params: {
    key: string;
    providerUploadId: string;
    parts: readonly UploadedPartInfo[];
  }): Promise<CompleteMultipartResult> {
    const finalPath = this.resolveShardedPath(params.key);
    const dir = this.resolveUploadTempDir(params.providerUploadId);
    const assembledTmpPath = resolve(dir, "assembled.tmp");

    const sortedParts = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);
    const hasher = new Bun.CryptoHasher("sha256");
    let totalBytes = 0;

    let outHandle: Awaited<ReturnType<typeof open>>;
    try {
      outHandle = await open(assembledTmpPath, "w", 0o640);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") {
        throw new AppError(
          "UPLOAD_SESSION_NOT_FOUND",
          404,
          "Upload session has expired or was cancelled.",
          { nonReopenable: true },
        );
      }
      throw err;
    }
    try {
      for (const part of sortedParts) {
        const partName = `part_${part.partNumber.toString().padStart(5, "0")}`;
        const partPath = resolve(dir, partName);
        const partFile = Bun.file(partPath);
        if (!(await partFile.exists())) {
          throw new AppError(
            "UPLOAD_PART_MISMATCH",
            400,
            `Missing uploaded part ${part.partNumber}.`,
          );
        }

        const partHasher = new Bun.CryptoHasher("sha256");
        const reader = partFile.stream().getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              await outHandle.write(value);
              partHasher.update(value);
              hasher.update(value);
              totalBytes += value.byteLength;
            }
          }
        } finally {
          reader.releaseLock();
        }

        const expectedEtag = `"${partHasher.digest("hex")}"`;
        const providedEtag = part.etag.trim();
        const normalizedProvided =
          providedEtag.startsWith('"') && providedEtag.endsWith('"')
            ? providedEtag
            : `"${providedEtag}"`;
        if (normalizedProvided !== expectedEtag) {
          throw new AppError(
            "UPLOAD_PART_MISMATCH",
            400,
            `Integrity mismatch for uploaded part ${part.partNumber}.`,
          );
        }
      }
      await outHandle.sync();
    } catch (err) {
      await outHandle.close().catch(() => undefined);
      await unlink(assembledTmpPath).catch(() => undefined);
      throw err;
    }

    await outHandle.close();
    await mkdir(dirname(finalPath), { recursive: true });
    await rename(assembledTmpPath, finalPath);
    await rm(dir, { recursive: true, force: true });

    return {
      size: totalBytes,
      checksumSha256: hasher.digest("hex"),
    };
  }

  public async abortMultipartUpload(params: {
    key: string;
    providerUploadId: string;
  }): Promise<void> {
    this.resolveShardedPath(params.key);
    const dir = this.resolveUploadTempDir(params.providerUploadId);
    await rm(dir, { recursive: true, force: true });
  }

  public async listStaleMultipartUploads(cutoffMs: number): Promise<StaleMultipartUpload[]> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(this.tmpUploadsDir, { withFileTypes: true });
    } catch (err) {
      if (isSystemErrorWithCode(err, "ENOENT")) return [];
      throw err;
    }

    const stale: StaleMultipartUpload[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !UUID_V7_REGEX.test(entry.name)) continue;
      const dirPath = resolve(this.tmpUploadsDir, entry.name);
      try {
        const info = await fsStat(dirPath);
        if (info.mtimeMs < cutoffMs) {
          stale.push({
            key: `blobs/${entry.name}`,
            providerUploadId: entry.name,
          });
        }
      } catch (err) {
        if (isSystemErrorWithCode(err, "ENOENT")) continue;
        throw err;
      }
    }
    return stale;
  }
}

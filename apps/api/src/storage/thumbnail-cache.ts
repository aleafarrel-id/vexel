import { mkdir, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { HttpStreamOutcome } from "../routes/stream-response";
import type { StorageAdapter } from "./adapter";

const DEFAULT_MAX_CACHE_BYTES = 128 * 1024 * 1024; // 128 MiB bounded disk cache
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SINGLE_THUMB_BYTES = 512 * 1024; // 512 KiB safety cap

/**
 * Computes a deterministic strong HTTP ETag from immutable storage metadata.
 */
export function computeStrongEtag(parts: readonly (string | number)[]): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const part of parts) {
    hasher.update(String(part));
    hasher.update("\0");
  }
  return `"v1-${hasher.digest("hex").slice(0, 24)}"`;
}

/**
 * Evaluates an HTTP `If-None-Match` header against a strong ETag per RFC 9110.
 */
export function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const normalizedTarget = etag.replace(/^W\//, "").trim();
  for (const rawCandidate of headerValue.split(",")) {
    const candidate = rawCandidate.trim();
    if (candidate === "*") return true;
    if (candidate.replace(/^W\//, "") === normalizedTarget) {
      return true;
    }
  }
  return false;
}

async function readStreamToUint8Array(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Bounded, atomic local-disk cache for WebP thumbnails backed by S3/R2 storage.
 * Prevents repeated Class B `GetObject` calls to R2 when browsing or reloading folders.
 */
export class ThumbnailCache {
  private readonly cacheDir: string;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private writesSincePrune = 0;
  private pruneInFlight: Promise<void> | null = null;

  public constructor(options: {
    readonly cacheDir: string;
    readonly maxBytes?: number;
    readonly ttlMs?: number;
  }) {
    this.cacheDir = options.cacheDir;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  private resolveCachePath(key: string): { readonly dir: string; readonly filePath: string } {
    const digest = new Bun.CryptoHasher("sha256").update(key).digest("hex");
    const shard = digest.slice(0, 2);
    const dir = join(this.cacheDir, shard);
    return { dir, filePath: join(dir, `${digest}.webp`) };
  }

  public async get(
    key: string,
  ): Promise<{ readonly stream: ReadableStream<Uint8Array>; readonly size: number } | null> {
    const { filePath } = this.resolveCachePath(key);
    try {
      const fileStat = await stat(filePath);
      if (!fileStat.isFile()) return null;
      if (Date.now() - fileStat.mtimeMs > this.ttlMs) {
        await unlink(filePath).catch(() => undefined);
        return null;
      }
      return {
        stream: Bun.file(filePath).stream(),
        size: fileStat.size,
      };
    } catch {
      return null;
    }
  }

  public async put(key: string, bytes: Uint8Array): Promise<void> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_SINGLE_THUMB_BYTES) {
      return;
    }
    const { dir, filePath } = this.resolveCachePath(key);
    const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    await mkdir(dir, { recursive: true });
    await Bun.write(tmpPath, bytes);
    await rename(tmpPath, filePath).catch(async (err) => {
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    });

    this.writesSincePrune += 1;
    if (this.writesSincePrune >= 64) {
      this.writesSincePrune = 0;
      this.schedulePrune();
    }
  }

  public async delete(key: string): Promise<void> {
    const { filePath } = this.resolveCachePath(key);
    await unlink(filePath).catch(() => undefined);
  }

  private schedulePrune(): void {
    if (this.pruneInFlight) return;
    this.pruneInFlight = this.pruneOverflow()
      .catch(() => undefined)
      .finally(() => {
        this.pruneInFlight = null;
      });
  }

  private async pruneOverflow(): Promise<void> {
    const entries: Array<{ path: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;
    const now = Date.now();

    let shards: string[];
    try {
      shards = await readdir(this.cacheDir);
    } catch {
      return;
    }

    for (const shard of shards) {
      const shardDir = join(this.cacheDir, shard);
      let files: string[];
      try {
        files = await readdir(shardDir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith(".webp")) continue;
        const fullPath = join(shardDir, file);
        try {
          const s = await stat(fullPath);
          if (!s.isFile()) continue;
          if (now - s.mtimeMs > this.ttlMs) {
            await unlink(fullPath).catch(() => undefined);
            continue;
          }
          totalBytes += s.size;
          entries.push({ path: fullPath, size: s.size, mtimeMs: s.mtimeMs });
        } catch {
          // Ignore concurrent unlink
        }
      }
    }

    if (totalBytes <= this.maxBytes) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (totalBytes <= this.maxBytes * 0.85) break;
      await unlink(entry.path).catch(() => undefined);
      totalBytes -= entry.size;
    }
  }
}

/**
 * Resolves a thumbnail HTTP response using ETag `304 Not Modified`, the local
 * `ThumbnailCache` (for S3/R2), and single-read fallback to `StorageAdapter`.
 */
export async function resolveThumbnailOutcome(params: {
  readonly storage: StorageAdapter;
  readonly cache?: ThumbnailCache | undefined;
  readonly thumbnailKey: string;
  readonly updatedAt: string | number;
  readonly ifNoneMatch?: string | undefined;
}): Promise<HttpStreamOutcome | null> {
  const etag = computeStrongEtag(["thumb", params.thumbnailKey, params.updatedAt]);
  const baseHeaders: Record<string, string> = {
    ETag: etag,
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  };

  if (matchesIfNoneMatch(params.ifNoneMatch, etag)) {
    return { kind: "not-modified", headers: baseHeaders };
  }

  // S3/R2 path: serve via bounded local disk cache to avoid repeated R2 Class B reads.
  if (params.storage.supportsPresignedUrls && params.cache) {
    const cached = await params.cache.get(params.thumbnailKey);
    if (cached) {
      return {
        kind: "stream",
        status: 200,
        stream: cached.stream,
        headers: {
          "Content-Type": "image/webp",
          "Content-Length": cached.size.toString(),
          ...baseHeaders,
        },
      };
    }

    const remote = await params.storage.getStream({ key: params.thumbnailKey }).catch(() => null);
    if (!remote) return null;

    const bytes = await readStreamToUint8Array(remote.stream);
    void params.cache.put(params.thumbnailKey, bytes).catch(() => undefined);

    return {
      kind: "stream",
      status: 200,
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": bytes.byteLength.toString(),
        ...baseHeaders,
      },
    };
  }

  // LocalDisk path (or S3 without cache): stream directly with ETag + max-age.
  const storageStat = await params.storage.stat(params.thumbnailKey);
  if (!storageStat) return null;

  const streamResult = await params.storage.getStream({
    key: params.thumbnailKey,
    knownSize: storageStat.size,
  });
  return {
    kind: "stream",
    status: 200,
    stream: streamResult.stream,
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": streamResult.contentLength.toString(),
      ...baseHeaders,
    },
  };
}

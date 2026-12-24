import type { HttpStreamOutcome } from "../routes/stream-response";
import type { StorageAdapter } from "./adapter";

const DEFAULT_MAX_CACHE_BYTES = 48 * 1024 * 1024; // 48 MiB bounded in-memory LRU cache (SBC/RPi safe)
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
 * Derives a stable short version token from `thumbnailKey` alone (never `updatedAt`),
 * so renaming, moving, or starring a file never invalidates browser thumbnail caches.
 */
export function computeThumbnailVersion(thumbnailKey: string | null | undefined): string | null {
  if (!thumbnailKey) return null;
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update("thumb-ver\0");
  hasher.update(thumbnailKey);
  return hasher.digest("hex").slice(0, 12);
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

interface ThumbnailCacheEntry {
  readonly bytes: Uint8Array;
  readonly expiresAt: number;
}

/**
 * Strictly bounded in-memory LRU cache for WebP thumbnails backed by S3/R2 storage.
 * Compatible with stateless `read_only: true` containers and low-RAM SBCs while avoiding
 * repeated R2 Class B `GetObject` calls without touching PostgreSQL or Redis.
 */
export class ThumbnailCache {
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, ThumbnailCacheEntry>();
  private totalBytes = 0;

  public constructor(options?: {
    /** Ignored legacy disk option kept optional for backwards compatibility. */
    readonly cacheDir?: string | undefined;
    readonly maxBytes?: number | undefined;
    readonly ttlMs?: number | undefined;
  }) {
    this.maxBytes = Math.max(1024, options?.maxBytes ?? DEFAULT_MAX_CACHE_BYTES);
    this.ttlMs = Math.max(1000, options?.ttlMs ?? DEFAULT_TTL_MS);
  }

  public get sizeBytes(): number {
    return this.totalBytes;
  }

  public get entryCount(): number {
    return this.entries.size;
  }

  public async get(
    key: string,
  ): Promise<{ readonly stream: ReadableStream<Uint8Array>; readonly size: number } | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes.byteLength);
      return null;
    }

    // Refresh LRU order (Map preserves insertion order; newest at tail)
    this.entries.delete(key);
    this.entries.set(key, entry);

    const bytes = entry.bytes;
    return {
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      size: bytes.byteLength,
    };
  }

  public async put(key: string, bytes: Uint8Array): Promise<void> {
    if (
      bytes.byteLength === 0 ||
      bytes.byteLength > MAX_SINGLE_THUMB_BYTES ||
      bytes.byteLength > this.maxBytes
    ) {
      return;
    }

    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - existing.bytes.byteLength);
    }

    // Evict expired or least-recently-used entries until byte budget is respected
    const now = Date.now();
    for (const [k, v] of this.entries) {
      if (this.totalBytes + bytes.byteLength <= this.maxBytes && now <= v.expiresAt) {
        break;
      }
      this.entries.delete(k);
      this.totalBytes = Math.max(0, this.totalBytes - v.bytes.byteLength);
    }

    const copy = new Uint8Array(bytes);
    this.entries.set(key, { bytes: copy, expiresAt: now + this.ttlMs });
    this.totalBytes += copy.byteLength;
  }

  public async delete(key: string): Promise<void> {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.bytes.byteLength);
  }

  public clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

/**
 * Resolves a thumbnail HTTP response using ETag `304 Not Modified`, strict `private`
 * immutable caching when `?v=` matches the active stable `thumbnailVersion`, the in-memory
 * `ThumbnailCache` (for S3/R2), and single-read fallback to `StorageAdapter`.
 */
export async function resolveThumbnailOutcome(params: {
  readonly storage: StorageAdapter;
  readonly cache?: ThumbnailCache | undefined;
  readonly thumbnailKey: string;
  readonly thumbnailVersion?: string | null | undefined;
  readonly requestedVersion?: string | undefined;
  /** Legacy fallback if thumbnailVersion is omitted. */
  readonly updatedAt?: string | number | undefined;
  readonly ifNoneMatch?: string | undefined;
  readonly headOnly?: boolean | undefined;
}): Promise<HttpStreamOutcome | null> {
  const activeVersion = params.thumbnailVersion ?? computeThumbnailVersion(params.thumbnailKey);
  const etag = computeStrongEtag([
    "thumb",
    params.thumbnailKey,
    activeVersion ?? params.updatedAt ?? "0",
  ]);
  const isImmutableMatch = Boolean(
    activeVersion && params.requestedVersion && params.requestedVersion === activeVersion,
  );
  const baseHeaders: Record<string, string> = {
    ETag: etag,
    "Cache-Control": isImmutableMatch
      ? "private, max-age=31536000, immutable"
      : "private, no-cache",
    "X-Content-Type-Options": "nosniff",
  };

  if (matchesIfNoneMatch(params.ifNoneMatch, etag)) {
    return { kind: "not-modified", headers: baseHeaders };
  }

  // HEAD requests must never download full S3 objects or open local file streams.
  if (params.headOnly) {
    if (params.storage.supportsPresignedUrls && params.cache) {
      const cached = await params.cache.get(params.thumbnailKey);
      if (cached) {
        void cached.stream.cancel().catch(() => undefined);
        return {
          kind: "head",
          status: 200,
          headers: {
            "Content-Type": "image/webp",
            "Content-Length": cached.size.toString(),
            ...baseHeaders,
          },
        };
      }
    }
    const stat = await params.storage.stat(params.thumbnailKey);
    if (!stat) return null;
    return {
      kind: "head",
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": stat.size.toString(),
        ...baseHeaders,
      },
    };
  }

  // S3/R2 path: serve via bounded in-memory LRU cache to avoid repeated R2 Class B reads.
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

  // LocalDisk path (or S3 without cache): stream directly with ETag + Cache-Control.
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

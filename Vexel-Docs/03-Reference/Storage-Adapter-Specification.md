---
title: Storage Adapter Specification
description: Stream-based StorageAdapter interface, LocalDisk 2-level sharding, HTTP Range slicing, and S3/R2 Presigned Multipart specification.
type: reference
quadrant: reference
status: active
updated: 2026-12-03
tags:
  - vexel/reference
  - vexel/storage
aliases:
  - Storage Adapter
  - LocalDiskAdapter
  - S3CompatibleAdapter
related:
  - "[[00-Home]]"
  - "[[ADR-0002-Managed-Blob-Storage-and-Materialized-Path]]"
  - "[[Deploy-Cloud-Postgres-S3]]"
---

# Storage Adapter Specification

> [!danger] Stream-Only Rule (Zero Full-File Buffering)
> Never call `await file.arrayBuffer()`, `Buffer.concat(wholeFile)`, or buffer entire blobs in memory during upload, assembly, archive generation, or download. Every transfer path must operate on `ReadableStream<Uint8Array>` or bounded chunks (`<= UPLOAD_CHUNK_SIZE_BYTES`).

---

## 1. `StorageAdapter` Interface (`apps/api/src/storage/adapter.ts`)

```typescript
export interface ByteRange {
  readonly start: number;
  readonly end: number; // inclusive byte index
}

export interface StorageStat {
  readonly size: number;
  readonly etag?: string;
}

export interface UploadedPartInfo {
  readonly partNumber: number;
  readonly etag: string;
  readonly size?: number;
}

export interface StorageStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly size: number; // total object size (not slice length)
  readonly contentLength: number; // bytes in returned stream
}

export interface CompleteMultipartResult {
  readonly size: number;
  readonly checksumSha256?: string;
}

export interface PutStreamResult {
  readonly size: number;
  readonly checksumSha256: string;
}

export interface DiskSpace {
  readonly totalBytes: number;
  readonly availableBytes: number;
  readonly freeBytes: number;
  readonly usedBytes: number;
}

export interface StorageAdapter {
  readonly driverName: "local" | "s3";
  readonly supportsPresignedUrls: boolean;

  ping(): Promise<boolean>;
  getDiskSpace(): Promise<DiskSpace | null>;

  putStream(params: {
    key: string;
    stream: ReadableStream<Uint8Array>;
    contentLength?: number;
    mimeType?: string;
  }): Promise<PutStreamResult>;

  getStream(params: {
    key: string;
    range?: ByteRange;
    knownSize?: number;
  }): Promise<StorageStreamResult>;

  /** Reads a bounded inclusive byte range into memory (used for zero-download archive inspection). */
  readRange(params: {
    key: string;
    range: ByteRange;
    knownSize?: number;
    signal?: AbortSignal;
  }): Promise<Uint8Array>;

  stat(key: string): Promise<StorageStat | null>;
  delete(key: string): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<void>;

  initMultipartUpload(params: {
    key: string;
    mimeType: string;
  }): Promise<{ providerUploadId: string }>;

  uploadPart(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    data: Uint8Array;
  }): Promise<UploadedPartInfo>;

  completeMultipartUpload(params: {
    key: string;
    providerUploadId: string;
    parts: readonly UploadedPartInfo[];
  }): Promise<CompleteMultipartResult>;

  abortMultipartUpload(params: {
    key: string;
    providerUploadId: string;
  }): Promise<void>;

  getPresignedDownloadUrl?(params: {
    key: string;
    fileName: string;
    mimeType: string;
    inline: boolean;
    expiresInSec: number;
  }): Promise<string>;

  getPresignedPartUploadUrl?(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    expiresInSec: number;
  }): Promise<string>;
}
```

---

## 2. `LocalDiskAdapter` Implementation Rules

1. **Strict Key Allowlist Validation:**
   - Reject any `key` containing `..`, `\`, null bytes, or anything outside `^(blobs|thumbs)/[a-zA-Z0-9._-]+$`.
   - Resolve absolute path and verify `resolvedPath.startsWith(resolvedDataDir + path.sep)` as defense-in-depth against path traversal.
2. **Two-Level Sharded Blob Layout:**
   - For `blobs/<id>`, extract `<id>` (e.g., `01937a8c-...` or hex hash), strip non-alphanumeric characters for shard calculation, lowercase and left-pad the result to four characters, then use its final four characters:
     `<DATA_DIR>/blobs/<id[-4..-2]>/<id[-2..]>/<id>`
     *(UUIDv7's trailing characters contain random bits, avoiding concentration in the same shard for IDs generated close together.)*
   - For `thumbs/<id>.webp`, shard similarly under `<DATA_DIR>/thumbs/<id.slice(-4, -2)>/<id.slice(-2)>/<id>.webp`.
3. **Atomic Multipart Assembly:**
   - Store incoming parts at `<DATA_DIR>/tmp/uploads/<providerUploadId>/part_<00001>`.
   - On `completeMultipartUpload`, stream parts sequentially in ascending `partNumber` order into `<DATA_DIR>/tmp/uploads/<providerUploadId>/assembled.tmp` while updating an incremental `Bun.CryptoHasher("sha256")` and counting actual bytes written.
   - Atomically `fs.rename` `assembled.tmp` to the final sharded destination on the same `<DATA_DIR>` volume, remove `<DATA_DIR>/tmp/uploads/<providerUploadId>`, and return `{ size, checksumSha256 }`.
4. **Zero-Copy HTTP `Range` Slicing:**
   - Use `Bun.file(physicalPath).slice(range.start, range.end + 1).stream()` to serve `206 Partial Content` video/audio streams with `Accept-Ranges: bytes` and `Content-Range: bytes <start>-<end>/<totalSize>`.

---

## 3. `S3CompatibleAdapter` Implementation Rules

1. **Universal Provider Matrix:**
   | Provider | `S3_ENDPOINT` | `S3_REGION` | `S3_FORCE_PATH_STYLE` |
   | :--- | :--- | :--- | :--- |
   | **Cloudflare R2** | `https://<account_id>.r2.cloudflarestorage.com` | `auto` | `false` |
   | **AWS S3** | *(empty - SDK default)* | e.g. `ap-southeast-1` | `false` |
   | **Supabase Storage** | `https://<project_ref>.supabase.co/storage/v1/s3` | `<project_region>` | `true` |
   | **MinIO** | `http://minio:9000` | `us-east-1` | `true` |

2. **Minimum S3 Part Size Constraint:**
   - S3/R2 Multipart Upload requires every part except the final part to be **at least `5 MiB` (`5,242,880` bytes)**. Enforce `UPLOAD_CHUNK_SIZE_BYTES >= 5242880`.

3. **Post-Completion Actual Size Verification (Anti-Quota-Bypass):**
   - When `S3_DIRECT_TRANSFER=true`, clients upload directly to presigned part URLs without streaming bytes through Hono.
   - Immediately after `CompleteMultipartUploadCommand`, `S3CompatibleAdapter.completeMultipartUpload` **must** execute `HeadObjectCommand` (`stat(key)`) and return the **actual S3 `ContentLength`** as `size`.
   - `UploadService` uses actual `size` for the configured maximum-file-size check and the atomic quota update. If either check fails, it deletes the completed S3 object and rejects with `FILE_TOO_LARGE` or `QUOTA_EXCEEDED`.
   - `totalSize` is a client declaration used for init-time checks and multipart part-count calculation. Completion does **not** currently require the measured size to equal `totalSize`; if initialization passes and the actual size is within the configured maximum and remaining quota, a different actual size may be accepted and is the size recorded.
   - The init-time quota check is only a preflight; it does not reserve quota for active sessions. The conditional quota update at completion is authoritative, so concurrent sessions cannot over-commit the user's recorded quota, but a direct upload may consume provider storage and transfer before being rejected.
   - Direct presigned `UploadPart` URLs do not currently include a signed `ContentLength`. Do not rely on signing a part length as a provider-independent control: verify signature and mismatch-rejection behavior against each configured provider before depending on it. `HeadObject` plus the completion-time size and quota checks remain authoritative.
   - S3-compatible APIs do not expose a portable bucket-capacity or free-space measurement. A global `used + pending <= capacity` gate is only possible when an explicit operator/provider capacity limit is configured; do not infer one from generic S3 health checks.
   - Abandoned multipart parts may remain until the expired session is handled by hourly housekeeping (the default session lifetime is 24 hours). Provider lifecycle rules for incomplete multipart uploads can provide additional cleanup where supported.

4. **Safe Content-Disposition on Presigned Downloads:**
   - When generating presigned GET URLs (`GetObjectCommand`), explicitly set `ResponseContentDisposition` (`inline; filename="..."` ONLY if `mimeType` is in `SAFE_INLINE_MIME_TYPES`, otherwise force `attachment; filename="..."`) and `ResponseContentType` so even direct bucket downloads cannot trigger stored XSS.
   - When `S3_DIRECT_TRANSFER=true`, `GET /api/nodes/:id/content` returns `302 Found` with `Cache-Control: private, no-store` pointing to the short-lived (`300s`) presigned URL.

5. **Split Internal vs. Public Endpoints, Key Prefix & Checksum Interoperability:**
   - **`S3_PUBLIC_ENDPOINT`:** Optional browser-reachable endpoint used strictly by a dedicated SigV4 signing client (e.g., `S3_ENDPOINT=http://minio:9000` inside Docker networks while `S3_PUBLIC_ENDPOINT=https://s3.example.com` signs URLs for browsers).
   - **`S3_KEY_PREFIX`:** Optional prefix prepended to all validated logical keys (`blobs/...`, `thumbs/...`) to safely share one bucket across environments or tenants.
   - **`requestChecksumCalculation: "WHEN_REQUIRED"` & `responseChecksumValidation: "WHEN_REQUIRED"`:** Prevents AWS SDK v3 default CRC32 checksum headers from breaking Cloudflare R2, MinIO, Supabase Storage, and Backblaze B2 presigned uploads.
   - **Health Readiness (`ping()`):** `LocalDiskAdapter.ping()` verifies read/write access on `DATA_DIR`; `S3CompatibleAdapter.ping()` runs `HeadBucketCommand` and surfaces connectivity status on `GET /api/health`.

6. **Thumbnail Processing, Bounded LRU Caching & Browser Immutability:**
   - Direct transfer bypasses the API only for the browser's upload bytes. `ThumbnailService` atomically claims eligible `PENDING` nodes in the database (`claimThumbnailJob`, max 3 attempts, 2-minute lease) before reading source images via `StorageAdapter.getStream()`, ensuring multi-container replicas never duplicate R2/S3 downloads for the same file.
   - Thumbnail generation is bounded by the 50 MiB source limit, 100-megapixel input limit, and configured worker concurrency (`MAX_THUMBNAIL_CONCURRENCY`, default `2`). Stuck `PENDING` (>10 minutes) or expired `PROCESSING` jobs are automatically recovered by `HousekeepingJob`.
   - For S3/R2 storage, `ThumbnailCache` maintains a strictly bounded **in-memory LRU cache** per container (`THUMBNAIL_CACHE_MAX_MB`, default `48` MiB; 512 KiB max entry size) so `read_only: true` cloud containers and low-RAM SBCs avoid repeated R2 Class B `GetObject` reads without writing to disk, PostgreSQL, or Redis.
   - `NodeDto` exposes a stable `thumbnailVersion` derived solely from `thumbnailKey` (never `updatedAt`). When clients request `/api/nodes/:id/thumbnail?v=<thumbnailVersion>` (or the public share equivalent) with a matching version, the API responds with `Cache-Control: private, max-age=31536000, immutable` (never `public`), keeping browser caches intact across renames, moves, and stars. Unversioned or mismatched requests return `Cache-Control: private, no-cache` with strong `ETag` (`304 Not Modified`) validation.

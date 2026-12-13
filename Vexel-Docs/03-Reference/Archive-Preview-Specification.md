---
title: Archive Preview & Single-File Streaming Specification
description: Stateless, range-based ZIP archive inspection, single-file streaming extraction, security hardening, and multi-container HA guardrails for Vexel.
type: reference
quadrant: reference
status: active
updated: 2026-12-13
tags:
  - vexel/reference
  - vexel/archive
  - vexel/security
aliases:
  - Archive Preview
  - Archive Inspection
related:
  - "[[00-Home]]"
  - "[[Storage-Adapter-Specification]]"
  - "[[REST-API-and-RPC-Contract]]"
  - "[[Security-and-Access-Control]]"
  - "[[ADR-0006-Stateless-Archive-Preview-and-Streaming-Extraction]]"
---

# Archive Preview & Single-File Streaming Specification

> [!abstract] Delivery Status
> - **Phase 1 — Pure-TypeScript `.zip` (ZIP & ZIP64 Range-Read):** **Implemented & Verified** (zero external binaries, zero `/tmp` writes, zero DB migrations).
> - **Phase 2 — Hardened `.rar` (RAR4 & RAR5 via `7zz`):** **Implemented & Verified (Enabled by Default)** — official standalone `7zz` (`amd64` + `arm64`) is bundled in `docker/Dockerfile` and enabled by default in `system_settings` (`archive_rar_enabled = true`, `archive_rar_max_bytes = 100 MiB`). Administrators can toggle RAR preview and adjust size limits live from **Settings → Administration → Workspace → Archive preview** with zero container restarts or `.env` configuration. If `7zz`/`7z` is absent on a bare-metal host, RAR gracefully degrades to `501 ARCHIVE_FORMAT_DISABLED`.

---

## 1. Architecture & Multi-Container HA Guarantees

Vexel runs multiple stateless container replicas on the same host without Redis or sticky sessions. Archive inspection enforces three invariants:

1. **Zero Sticky-Session Assumption:** `GET .../archive-preview` may hit Replica A while `GET .../archive-extract` hits Replica B. On a cold cache, `ArchiveInspectorService.extractArchiveEntry()` transparently rebuilds the manifest via `StorageAdapter.readRange()`.
2. **Zero Database Bloat:** Manifests are never persisted to SQLite or PostgreSQL. Each replica holds a bounded in-memory LRU cache keyed by `${storageKey}:${fileSize}` (`ARCHIVE_CACHE_MAX_MB`, default `16 MiB`, max `200` items, `15m` TTL) plus **in-flight singleflight deduplication** (`Map<string, Promise<ParsedZipManifest>>`).
3. **Noisy-Neighbor Isolation:** A local `BoundedSemaphore` (`ARCHIVE_ZIP_CONCURRENCY=6`, `ARCHIVE_ZIP_MAX_QUEUE=12`) rejects overflow immediately with `503 ARCHIVE_BUSY` and `Retry-After: 3` so load balancers can route retries to an idle replica.

---

## 2. Backend Modules

| Module | Responsibility |
| :--- | :--- |
| `apps/api/src/storage/adapter.ts` (`local.adapter.ts`, `s3.adapter.ts`) | Bounded inclusive `readRange({ key, range, knownSize, signal })` (`Bun.file().slice()` / S3 `GetObjectCommand` `Range` header). |
| `apps/api/src/services/archive-security.ts` | Path normalization (anti-Zip-Slip, drive letters, NUL/control/BiDi rejection), magic-byte detection (`ZIP`, `RAR4`, `RAR5`), POSIX symlink bit check, Zip-Bomb ratio guard, and live `createByteLimitTransformStream`. |
| `apps/api/src/services/archive-zip-reader.ts` | Pure-TS EOCD + ZIP64 EOCD Locator/Record + Central Directory parser over `readRange`, UTF-8 flag bit 11 + `windows-1252` fallback, PKWARE/AES `0x9901` encryption detection, and streaming `STORE (0)` / `DEFLATE (8)` extractor (`node:zlib` `createInflateRaw` + abort/backpressure safety). |
| `apps/api/src/services/archive-rar-reader.ts` | Hardened Phase 2 `7zz`/`7z` adapter (`Bun.spawn` zero-shell, sanitized credential-free `env`, `-mmt=1` CPU pinning, `-p -bd -spd --`, anti-`@listfile` guard, 64 KiB stderr cap, `TempDiskQuotaManager`, zero-copy local disk fast path, mtime-safe orphan sweeper, live Zip-Bomb `SIGKILL`). |
| `apps/api/src/services/archive-inspector.service.ts` | Orchestrator owning the bounded LRU cache, singleflight map, isolated ZIP & RAR fail-fast semaphores, and graceful shutdown `abortAll()`. |
| `apps/api/src/routes/stream-response.ts` | `createArchiveExtractResponse()` enforcing sandboxed attachment headers. |

---

## 3. Non-Negotiable Security Controls

- **Magic-Byte Verification:** Rejects spoofed `.zip` extensions (e.g., HTML renamed `.zip`) with `422 INVALID_ARCHIVE`.
- **Anti-Zip-Slip & Symlink Block:** Entry paths are normalized to POSIX; traversal (`..`), leading `/`, Windows drive letters, NUL/control characters, BiDi overrides (`U+202A–202E`, `U+2066–2069`), depth `> 32`, and length `> 1024` are dropped from manifests and rejected with `400` on extraction. POSIX symlinks (`0o120000`) and encrypted entries are flagged `extractable: false` and blocked with `422`.
- **Anti-Zip-Bomb Live Byte Counter:** Header `uncompressedSize` is untrusted. Every extraction stream pipes through `createByteLimitTransformStream(Math.min(declaredSize + 65536, ARCHIVE_MAX_EXTRACT_BYTES))`, aborting immediately if actual decompressed output exceeds the cap. Entries `> 1 MiB` with compression ratio `> ARCHIVE_MAX_COMPRESSION_RATIO` (`100`) are marked `extractable: false`.
- **Sandboxed Anti-XSS Download Headers:** Every `archive-extract` response forces:
  - `Content-Type: application/octet-stream`
  - `X-Content-Type-Options: nosniff`
  - `Content-Security-Policy: default-src 'none'; sandbox`
  - `Content-Disposition: attachment; filename="..."; filename*=UTF-8''...`
  - `Cache-Control: private, no-store`
  - HTTP compression middleware (`compress.middleware.ts`) is bypassed on `/archive-extract`.
- **Access Control & ShareScope Parity:** Private routes enforce `ownerId = user.id`; public share routes (`/api/s/:token/nodes/:nodeId/archive-*`) enforce `ShareScope` ancestry, password unlock, `allowDownload` (preview allowed, extract blocked when `false`), and `atomicIncrementDownload` on extraction.

---

## 4. Configuration (Admin Settings & Environment Variables)

### Runtime Admin Settings (`system_settings` table)
Administrators manage archive preview policies live from **Settings → Administration → Workspace → Archive preview** (`PATCH /api/admin/settings`, persisted in `system_settings` across SQLite & PostgreSQL with zero restarts across all stateless replicas):

| Setting Key (`system_settings`) | Default | Range | Description |
| :--- | :--- | :--- | :--- |
| `archive_rar_enabled` | `true` | `boolean` | Enables/disables RAR4 & RAR5 archive preview across Drive and Public Shares. |
| `archive_rar_max_bytes` | `104857600` (100 MiB) | `1 MiB – 200 MiB` | Maximum RAR archive size allowed for server-side preview (bounded under `256m` container `tmpfs`). |
| `archive_max_extract_bytes` | `268435456` (256 MiB) | `1 MiB – 4 GiB` | Maximum decompressed bytes streamed for any single-file extraction (ZIP & RAR). |

### Optional Container Safety Overrides (Not Required in `.env`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `ARCHIVE_MAX_CENTRAL_DIR_BYTES` | `8388608` (8 MiB) | Maximum ZIP Central Directory size parsed into memory. |
| `ARCHIVE_MAX_ENTRIES` | `5000` | Maximum manifest entries returned before `truncated: true`. |
| `ARCHIVE_MAX_EXTRACT_BYTES` | `268435456` (256 MiB) | Default fallback decompressed byte cap per single-file extraction stream (overridden at runtime by Admin setting `archive_max_extract_bytes`). |
| `ARCHIVE_MAX_COMPRESSION_RATIO` | `100` | Anti-Zip-Bomb ratio cap for entries `> 1 MiB`. |
| `ARCHIVE_ZIP_CONCURRENCY` | `6` | Maximum concurrent ZIP inspection/extraction operations per container. |
| `ARCHIVE_ZIP_MAX_QUEUE` | `12` | Maximum queued requests before fail-fast `503 ARCHIVE_BUSY`. |
| `ARCHIVE_CACHE_MAX_MB` | `16` | Bounded in-memory LRU manifest cache per container (MiB). |
| `ARCHIVE_RAR_ENABLED` | `false` | Opt-in toggle for Phase 2 RAR4/RAR5 preview via hardened `7zz`. |
| `ARCHIVE_RAR_MAX_BYTES` | `104857600` (100 MiB) | Maximum `.rar` archive size when `ARCHIVE_RAR_ENABLED=true`. |
| `ARCHIVE_RAR_CONCURRENCY` | `2` | Maximum concurrent RAR operations per container (isolated from ZIP semaphore). |
| `ARCHIVE_RAR_MAX_QUEUE` | `4` | Maximum queued RAR requests before fail-fast `503 ARCHIVE_BUSY`. |
| `ARCHIVE_TEMP_TOTAL_MAX_BYTES` | `209715200` (200 MiB) | Aggregate per-container `/tmp` staging quota for S3/R2 RAR inspection/extraction (sized under `256m` tmpfs). |
| `ARCHIVE_RAR_BIN` | auto (`7zz` → `7z`) | Optional explicit path to `7zz`/`7z` binary. |

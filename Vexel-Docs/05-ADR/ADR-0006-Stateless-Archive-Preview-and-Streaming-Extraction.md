---
title: "ADR-0006: Stateless Archive Preview and Streaming Extraction"
description: Architectural decision to inspect ZIP archives via pure-TypeScript byte-range reads with bounded in-memory LRU caching and zero database tables.
type: adr
quadrant: explanation
status: accepted
updated: 2026-12-13
tags:
  - vexel/adr
  - vexel/archive
  - vexel/security
related:
  - "[[00-Home]]"
  - "[[Archive-Preview-Specification]]"
  - "[[ADR-0002-Managed-Blob-Storage-and-Materialized-Path]]"
---

# ADR-0006: Stateless Archive Preview & Single-File Streaming Extraction

## Status
Accepted (Phase 1 Pure-TS `.zip` & Phase 2 Opt-In Hardened `.rar` via `7zz` Implemented & Verified)

## Context
Users need to inspect archive contents (`.zip`) and download individual files from inside an archive without downloading a multi-gigabyte archive first, across both Private Drive and Public Share links. Vexel deployments frequently run multiple stateless replicas on a single host backed by SQLite or PostgreSQL (Supabase free tier) and S3/R2 object storage without Redis or sticky sessions.

Naively downloading entire archives to `/tmp`, spawning legacy `p7zip-full` subprocesses by default, or persisting raw archive file trees in the database would cause:
- Database storage bloat and write amplification on Supabase free tier / SQLite WAL.
- Cross-replica cache misses and `/tmp` disk exhaustion on shared hosts.
- High-severity decompression DoS (Zip Bombs), Zip-Slip path traversal, and stored-XSS risks if extracted HTML/SVG files are served inline.

## Decision
1. **Pure-TypeScript Zero-Download ZIP Reader (Phase 1):** Extend `StorageAdapter` with bounded inclusive `readRange()` and parse EOCD, ZIP64 EOCD, and Central Directory records directly over byte-range reads (`Bun.file().slice()` locally; `GetObjectCommand` `Range` on S3/R2). Stream single-file extractions (`STORE`/`DEFLATE`) directly to HTTP responses through a live byte-counting `TransformStream` with zero `/tmp` writes.
2. **Zero Database Tables:** Store parsed manifests exclusively in a bounded per-container in-memory LRU cache (`ARCHIVE_CACHE_MAX_MB=16`) keyed by `${storageKey}:${fileSize}`, paired with singleflight deduplication and a fail-fast `BoundedSemaphore` (`503 ARCHIVE_BUSY` + `Retry-After`). Cold-cache extraction on any replica transparently rebuilds the manifest via `readRange()`.
3. **Strict Sandboxed Extraction Headers:** Serve all extracted entries with `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: attachment`, and `Cache-Control: private, no-store`, bypassing HTTP compression middleware.
4. **Admin-Managed Hardened RAR (Phase 2):** Bundle standalone official `7zz` (`amd64` + `arm64`) in the Docker image, enable RAR4/RAR5 preview by default via DB-backed `system_settings` (`archive_rar_enabled = true`, `archive_rar_max_bytes = 100 MiB`), and allow administrators to toggle or tune limits live in Workspace Settings without editing `.env` files or restarting replicas.

## Consequences
- **Positive:** Sub-second ZIP inspection even on multi-GB S3/R2 objects; zero DB schema migrations; full multi-container statelessness; defense-in-depth against Zip Bombs, Zip-Slip, symlinks, and XSS.
- **Trade-offs:** RAR4/RAR5 archives require Phase 2 opt-in enablement (and show a friendly fallback to download the full archive when disabled); encrypted or exotic-compression ZIP entries cannot be streamed individually and direct the user to download the full archive.

---
title: Deploy on Cloud SaaS with PostgreSQL & S3/R2
description: How-to guide for stateless cloud deployments using Supabase/Neon PostgreSQL and Cloudflare R2, AWS S3, or Supabase Storage.
type: how-to
quadrant: how-to
status: active
updated: 2026-12-24
tags:
  - vexel/howto
  - vexel/deployment
  - vexel/cloud
aliases:
  - Cloud Deployment
  - R2 Setup
  - Supabase Setup
related:
  - "[[00-Home]]"
  - "[[Storage-Adapter-Specification]]"
  - "[[Database-Schema-and-Repositories]]"
---

# How to Deploy on Cloud SaaS with PostgreSQL & S3/R2

> [!info] Stateless Cloud Architecture
> On platforms with ephemeral container filesystems (Coolify, Dokploy, Railway, Fly.io, Render), configure `DB_DRIVER=postgres`, `STORAGE_DRIVER=s3`, `S3_DIRECT_TRANSFER=true`, and an explicit `APP_SECRET`.

---

## 1. Required Cloud Environment Variables

```ini
NODE_ENV=production
PORT=8080
APP_URL=https://cloud.yourdomain.com
APP_SECRET=<64-char-hex-random-secret>
COOKIE_SECURE=true
TRUST_PROXY=true
TRUST_CLOUDFLARE=false              # Set true ONLY when traffic passes exclusively through Cloudflare

DB_DRIVER=postgres
DATABASE_URL=postgresql://user:password@pooler-host:6543/vexel?sslmode=require
DIRECT_DATABASE_URL=postgresql://user:password@direct-host:5432/vexel?sslmode=require
DB_POOL_MAX=10
DB_SSL=auto                         # auto | verify-full | require | disable
DB_SSL_CA_PATH=                     # Optional custom CA PEM path for strict verify-full TLS

STORAGE_DRIVER=s3
S3_BUCKET=vexel-prod
S3_REGION=auto
S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
S3_PUBLIC_ENDPOINT=                 # Optional: browser-facing URL when S3_ENDPOINT is private (e.g. Docker RustFS / MinIO)
S3_ACCESS_KEY_ID=<key_id>
S3_SECRET_ACCESS_KEY=<secret_key>
S3_FORCE_PATH_STYLE=false
S3_DIRECT_TRANSFER=true
S3_KEY_PREFIX=                      # Optional: namespace prefix to safely share one bucket
```

> [!warning] Supabase PostgreSQL & Storage Best Practices
> - **Dual Connection URLs (IPv4 + IPv6 Safe):** Set `DATABASE_URL` to Supabase **Transaction Pooler** (`aws-0-<region>.pooler.supabase.com:6543`, `prepare: false` is configured automatically) and `DIRECT_DATABASE_URL` to Supabase **Session Pooler** (`aws-0-<region>.pooler.supabase.com:5432`) for startup migrations and `pg_advisory_lock`. Using the Session Pooler avoids IPv6-only issues on standard IPv4 networks while still supporting session-level migration locks.
> - **Auto-TLS (`DB_SSL=auto` / `verify-full`):** Vexel automatically enables verified TLS for Supabase, Neon, Railway, Render, and Aiven hosts even when `?sslmode=require` is omitted from the copied URL. Set `DB_SSL=verify-full` (optionally with `DB_SSL_CA_PATH=/path/to/ca.pem`) to enforce strict certificate verification on any custom PostgreSQL host.
> - **PostgREST Lockdown (RLS Enabled by Default):** PostgreSQL migrations enable Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) with zero `anon`/`authenticated` policies on all 9 `public` tables (including `job_locks` and `rate_limit_buckets`) so Supabase PostgREST cannot expose Vexel tables directly, while the backend `postgres` role operates normally.
> - **Supabase Storage (S3 Protocol):** Create a **private** bucket (`Public = OFF`), generate S3 Access Keys in *Project Settings -> Storage -> S3 Access Keys*, and set `S3_ENDPOINT=https://<project_ref>.storage.supabase.co/storage/v1/s3`, `S3_REGION=<project_region>`, and `S3_FORCE_PATH_STYLE=true`.
> - For self-hosted cloud testing with PostgreSQL 17 + **RustFS 1.0.7** (Apache-2.0 S3-compatible storage), use `docker compose -f docker/compose.cloud.yaml up` (or `docker compose -f docker/compose.dev-infra.yaml up -d` when running the API and web dev servers separately with `bun run dev:api` and `bun run dev:web`). In `compose.cloud.yaml`, `TRUST_PROXY` defaults to `false` for safety when port `8080` is directly exposed - set `TRUST_PROXY=true` only behind a trusted reverse proxy that overwrites `X-Forwarded-*` headers.

---

## 2. Bucket CORS Configuration (Mandatory for `S3_DIRECT_TRANSFER=true`)

When `S3_DIRECT_TRANSFER=true`, browsers upload 5 MiB parts directly to your bucket via Presigned PUT URLs and must read the `ETag` response header to complete multipart assembly.

Configure this exact CORS policy on Cloudflare R2 / AWS S3:

```json
[
  {
    "AllowedOrigins": ["https://cloud.yourdomain.com"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-Length", "Range"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

> [!danger] Missing `ExposeHeaders: ["ETag"]` Breaks Direct Uploads
> Without `ETag` in `ExposeHeaders`, the browser's Fetch API blocks JavaScript from reading the uploaded part's ETag, causing `POST /api/uploads/:uploadId/complete` to fail. On **Supabase Storage (S3 Protocol)**, `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers: etag` are already configured out of the box (verified live against presigned multipart `PUT`s), so `S3_DIRECT_TRANSFER=true` works without manual CORS edits.

---

## 3. Lifecycle Rule for Aborted Multipart Uploads

In addition to Vexel's hourly `housekeeping.job.ts`, configure a bucket lifecycle rule to **Abort Incomplete Multipart Uploads after 2 days** as a cloud-level billing safeguard against crashed client sessions.

---

## 4. Multi-Container & Auto-Scale Deployment (2+ Replicas, Zero Redis)

Vexel can scale horizontally across multiple stateless containers sharing one PostgreSQL database (including Supabase Free Tier Transaction Pooler) and one S3/R2 bucket **without Redis**:

- **Cross-Container Job Leases (`job_locks`):** `HousekeepingJob` acquires a short-lived row lease (`tryAcquireLease('housekeeping', instanceId, ttlMs)`) compatible with PostgreSQL Transaction Pooling (no session-level advisory locks during runtime).
- **Single-Read Thumbnail Claims & Stuck Recovery:** Workers atomically claim `PENDING` nodes (`claimThumbnailJob`, max 3 attempts) before downloading source blobs from R2/S3. `HousekeepingJob` recovers stuck `PENDING` / expired `PROCESSING` jobs automatically.
- **Bounded In-Memory Thumbnail Cache & Immutable Browser Caching:** Each container holds a bounded LRU cache (`THUMBNAIL_CACHE_MAX_MB`, default `48` MiB, compatible with `read_only: true` containers), and serves versioned thumbnail URLs (`?v=<thumbnailVersion>`) with `Cache-Control: private, max-age=31536000, immutable` so renames/moves/stars never invalidate browser caches.
- **Zero-Downtime Draining:** On `SIGTERM`/`SIGINT`, `GET /api/health/ready` immediately switches to `503 Service Unavailable`, stops new work, drains active HTTP requests and in-flight thumbnails within `SHUTDOWN_TIMEOUT_MS` (default `15000`), releases held leases, and closes the database cleanly.
- **Lightweight Observability:** Every API response carries a validated `X-Request-Id` header. Default `ACCESS_LOG_MODE=errors-and-slow` logs only `>= 400` responses and slow requests (`>= 1000ms`) with `/api/s/:token` redacted so normal traffic emits zero stdout spam (`all` or `off` also supported). `GET /api/metrics` exposes constant-memory Prometheus text metrics (`vexel_http_requests_total`, `vexel_http_request_duration_ms`, RSS memory, thumbnail LRU cache) gated behind an authenticated `ADMIN` session or optional `METRICS_TOKEN` bearer token.

### Shared `.env` Checklist (Required on Every Replica)

```ini
APP_URL=https://cloud.yourdomain.com
APP_SECRET=<same-64-char-hex-secret-on-every-replica>
COOKIE_SECURE=auto                  # Resolves secure cookies from X-Forwarded-Proto / APP_URL
TRUST_PROXY=true                    # Extracts real client IP from CF-Connecting-IP / X-Forwarded-For / X-Real-IP
DB_DRIVER=postgres
DATABASE_URL=postgresql://...       # Supabase Transaction Pooler (:6543)
DIRECT_DATABASE_URL=postgresql://...# Supabase Session Pooler (:5432) for startup migrations
STORAGE_DRIVER=s3
S3_DIRECT_TRANSFER=true
ENABLE_WORKERS=true                 # Set false on API-only replicas if you want dedicated worker replicas
THUMBNAIL_CACHE_MAX_MB=48
SHUTDOWN_TIMEOUT_MS=15000
```

### Option A: 2 Hosts Behind Cloudflare Tunnel Replicas (`cloudflared`)

Run one `vexel` + `cloudflared` pair on each host using the **same Cloudflare Tunnel token** (Cloudflare automatically load-balances across active `cloudflared` connectors):

```yaml
services:
  vexel:
    image: ghcr.io/aleafarrel-id/vexel:1
    restart: unless-stopped
    stop_grace_period: 20s
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    pids_limit: 256
    tmpfs:
      - /tmp:size=256m,noexec,nosuid,nodev
    # Optional noisy-neighbor limits when running multiple replicas on one host:
    # mem_limit: 512m
    # cpus: "1.0"
    env_file: .env
    healthcheck:
      test: ["CMD", "bun", "-e", "fetch('http://127.0.0.1:8080/api/health/ready').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 15s
      timeout: 5s
      retries: 3

  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run --token ${CLOUDFLARE_TUNNEL_TOKEN}
    depends_on:
      vexel:
        condition: service_healthy
```

> [!TIP]
> **Multi-Replica Log Correlation & Graceful Draining:** Every Vexel replica automatically stamps all structured JSON logs (startup, HTTP access, audit, error, and background jobs) with its unique `instanceId` (UUIDv7) and ISO-8601 UTC `time`. Keep `stop_grace_period: 20s` (above `SHUTDOWN_TIMEOUT_MS=15000`) so rolling restarts release PostgreSQL `job_locks` cleanly before Docker sends `SIGKILL`. Pass `LOG_LEVEL`, `ACCESS_LOG_MODE`, and `METRICS_TOKEN` via `.env`.

### Option B: 2 Containers Behind Caddy on One Host

Point Caddy's active health checks at `/api/health/ready` so rolling restarts drain cleanly without dropped requests:

```caddyfile
cloud.yourdomain.com {
  reverse_proxy vexel-1:8080 vexel-2:8080 {
    lb_policy least_conn
    health_uri /api/health/ready
    health_interval 5s
    health_timeout 3s
  }
}
```

---

## 5. Backups & Disaster Recovery (Cloud & Multi-Replica)

Stateless cloud replicas do not run local SQLite backups (`Admin -> Overview -> Backups` reports **Managed externally**). Back up your PostgreSQL database centrally (Supabase/Neon PITR or a single scheduled `pg_dump -Fc` job), protect object storage against permanent deletions (AWS S3/B2/MinIO Bucket Versioning, or off-site additive `rclone`/`restic` sync for Cloudflare R2), and store `APP_SECRET` in your secret manager.

See [[Backup-and-Restore|How to Back Up and Restore Vexel]] for complete `pg_dump` / `pg_restore` commands and a pre-production restore drill.

---
title: Deploy on Cloud SaaS with PostgreSQL & S3/R2
description: How-to guide for stateless cloud deployments using Supabase/Neon PostgreSQL and Cloudflare R2, AWS S3, or Supabase Storage.
type: how-to
quadrant: how-to
status: active
updated: 2026-12-04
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

DB_DRIVER=postgres
DATABASE_URL=postgresql://user:password@pooler-host:6543/vexel?sslmode=require
DIRECT_DATABASE_URL=postgresql://user:password@direct-host:5432/vexel?sslmode=require
DB_POOL_MAX=10
DB_SSL=auto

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
> - **Auto-TLS (`DB_SSL=auto`):** Vexel automatically enables TLS (`ssl: "require"`) for Supabase, Neon, Railway, Render, and Aiven hosts even when `?sslmode=require` is omitted from the copied URL.
> - **PostgREST Lockdown (RLS Enabled by Default):** PostgreSQL migrations enable Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) with zero `anon`/`authenticated` policies on all 7 `public` tables so Supabase PostgREST cannot expose Vexel tables directly, while the backend `postgres` role operates normally.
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

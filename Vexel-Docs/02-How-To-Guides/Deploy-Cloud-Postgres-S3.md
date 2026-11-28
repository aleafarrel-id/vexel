---
title: Deploy on Cloud SaaS with PostgreSQL & S3/R2
description: How-to guide for stateless cloud deployments using Supabase/Neon PostgreSQL and Cloudflare R2, AWS S3, or Supabase Storage.
type: how-to
quadrant: how-to
status: active
updated: 2026-11-28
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
DATABASE_URL=postgresql://user:password@host:5432/vexel?sslmode=require

STORAGE_DRIVER=s3
S3_BUCKET=vexel-prod
S3_REGION=auto
S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=<key_id>
S3_SECRET_ACCESS_KEY=<secret_key>
S3_FORCE_PATH_STYLE=false
S3_DIRECT_TRANSFER=true
```

> [!warning] Supabase Connection Pooler Note
> When connecting to Supabase PostgreSQL over Transaction Pooler (Supavisor port `6543`), ensure `prepare: false` is configured in `postgres.js` options (`apps/api/src/db/index.ts`), or use Session mode (port `5432`) for startup migrations.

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
> Without `ETag` in `ExposeHeaders`, the browser's Fetch API blocks JavaScript from reading the uploaded part's ETag, causing `POST /api/uploads/:uploadId/complete` to fail.

---

## 3. Lifecycle Rule for Aborted Multipart Uploads

In addition to Vexel's hourly `housekeeping.job.ts`, configure a bucket lifecycle rule to **Abort Incomplete Multipart Uploads after 2 days** as a cloud-level billing safeguard against crashed client sessions.

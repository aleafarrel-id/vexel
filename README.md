<div align="center">

<img src="apps/web/public/vexel-logo.svg" alt="Vexel Logo" width="88" height="88" />

# Vexel

**Self-hosted & cloud-ready file workspace combining zero-config homelab simplicity with stateless multi-container scalability and an Astryx desktop/mobile interface.**

<p>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-%E2%89%A51.2.0-f9f1e1?style=for-the-badge&logo=bun&logoColor=14151a" alt="Bun >= 1.2.0" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.8-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript 5.8" /></a>
  <a href="https://hono.dev/"><img src="https://img.shields.io/badge/Hono-RPC-e36002?style=for-the-badge&logo=hono&logoColor=white" alt="Hono RPC" /></a>
  <a href="https://orm.drizzle.team/"><img src="https://img.shields.io/badge/Drizzle-ORM-c5f74f?style=for-the-badge&logo=drizzle&logoColor=14151a" alt="Drizzle ORM" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-20232a?style=for-the-badge&logo=react&logoColor=61dafb" alt="React 19" /></a>
  <a href="https://hub.docker.com/r/aleafarrel/vexel"><img src="https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ed?style=for-the-badge&logo=docker&logoColor=white" alt="Docker Multi-Arch" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3b82f6?style=for-the-badge" alt="MIT License" /></a>
</p>

<p>
  <a href="#features">Features</a> •
  <a href="#quickstart-docker">Quickstart</a> •
  <a href="#cloud-deployment-supabase--cloudflare-r2">Cloud (Supabase & R2)</a> •
  <a href="#multi-container--auto-scale">Multi-Container</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#documentation">Documentation</a>
</p>

</div>

---

## Overview

**Vexel** is a self-hosted and cloud-ready file workspace built for both single-container homelabs (CasaOS, ZimaOS, Raspberry Pi, VPS) and horizontally scaled stateless cloud deployments. Under the hood, it enforces atomic SQL storage quotas, dual-dialect persistence (**SQLite WAL + Local Disk** or **PostgreSQL + S3/R2 Direct Transfer**), resumable chunked transfers, and strict anti-IDOR/anti-XSS boundaries — wrapped in a calm, responsive interface built on the **Astryx Design System** (`@astryxdesign/core`).

---

## Features

| Area | Capabilities |
| :--- | :--- |
| **Drive Workspace** | List & Tiles views with cursor pagination, virtualized 5,000+ node scrolling, **Optimistic UI** with automatic rollback, internal drag-and-drop (`@dnd-kit`), marquee & `Shift + Click/Arrow` range selection, and keyboard shortcuts (`Ctrl/Cmd + C`, `Ctrl/Cmd + X`, `Ctrl/Cmd + Alt + D` smart download, `F2`, `Delete`, `S`, `/`, `Shift + N`). |
| **Mobile & Portrait UX** | Responsive bottom navigation, slide-over drawer, 2-column portrait tiles, compact 2-line phone rows, `100dvh` safe-area layout, `1.5×` mobile canvas DPR cap for Office/PDF viewers, and touch-safe scrolling without accidental drag/marquee. |
| **In-App Previews** | Fullscreen viewer for **Images** (gesture swipe with edge notch), **PDFs** (`pdfjs-dist` with selectable text), **Video & Audio** (HTTP `206` Range seeking + browser-extracted WebP video posters), **Code / Markdown / Mermaid** (XSS-safe + one-click Copy), client-side read-only **Office** documents (`.docx`, `.xlsx`, `.pptx` via `@silurus/ooxml` Web Workers), and **Archive Preview** (`.zip`/ZIP64 zero-download Range inspection & hardened `.rar` preview with single-file streaming). |
| **Resumable Uploads & Live ZIP Progress** | `5 MiB` chunked uploads (`Blob.slice`) with pause/resume/cancel, exponential backoff retries, recursive folder drop, and streaming ZIP archive downloads with live byte/speed progress and cancellation. |
| **Sharing & Guest Collaboration** | Owner link controls (`Can view` / `Can edit`, password protection, expiry presets, download caps), public `/s/:token` workspace with collapsed `Root > … > Current` breadcrumbs, and strict `ShareScope` anti-IDOR enforcement. |
| **Dual-Dialect Storage & Caching** | Zero-config **SQLite WAL** (with automated daily online `VACUUM INTO` backups) + Sharded Local Disk, or **PostgreSQL + S3/R2/Supabase Storage** with `S3_DIRECT_TRANSFER=true`, `HeadObject` actual-size verification, bounded in-memory LRU thumbnail cache, and `private, immutable` `?v=` browser caching. |
| **Multi-Container & Auto-Scale** | Horizontal scaling across 2+ stateless replicas **without Redis**: PostgreSQL Transaction-Pooler-safe `job_locks` leases, atomic single-read thumbnail claims + stuck-job recovery, `/api/health/ready` readiness draining, and graceful `SIGTERM`/`SIGINT` shutdown. |
| **Security, Settings & Admin** | Argon2id password hashing, `HttpOnly` sessions, LAN-safe `COOKIE_SECURE=auto`, CSRF `Origin` checks, unified `WorkspaceSettingsDialog` (Profile, Security, self-service Account Deletion, Theme `System`/`Light`/`Dark`), and role-gated **Administration** (`Overview`, `Workspace`, `Users`, `Invites`). |

---

## Quickstart (Docker)

Prebuilt multi-architecture images (`linux/amd64` & `linux/arm64`) are published to both registries:

- **Docker Hub:** `aleafarrel/vexel:1` *(or `aleafarrel/vexel:latest`)*
- **GitHub Container Registry:** `ghcr.io/aleafarrel-id/vexel:1`

### 1. Docker Compose (Homelab / VPS — Zero Config)

Uses [`compose.yaml`](compose.yaml) with embedded SQLite WAL (automated daily backups in `/data/backups`) and local sharded storage:

```bash
docker compose up -d
```

Open **`http://localhost:8080`** to complete the first-run setup wizard and create your admin account.

### 2. Docker CLI (Single Command)

```bash
docker run -d \
  --name vexel \
  -p 8080:8080 \
  -v vexel_data:/data \
  --restart unless-stopped \
  aleafarrel/vexel:1
```

### 3. Docker Desktop GUI ("Run a new container")

Pull `aleafarrel/vexel:1` in **Docker Desktop**, click **Run**, expand **Optional settings**, and configure:

| Field | Value | Notes |
| :--- | :--- | :--- |
| **Container name** | `vexel` | Optional |
| **Host port** | `8080` *(or `80`)* | Maps to container port `:8080/tcp` |
| **Host path / Volume** | Local folder (e.g. `D:\vexel-data`) or `vexel_data` | Persists database, blobs, thumbnails, secret key, and backups |
| **Container path** | **`/data`** | **Required** to persist data across container updates |
| **Environment variables** | *(Leave empty)* | Zero-config SQLite + Local Disk defaults work over `localhost` or LAN IP |

### 4. CasaOS / ZimaOS

Open **App Store → Custom Install → Import** and paste [`compose.yaml`](compose.yaml), or configure Image `aleafarrel/vexel:1`, WebUI Port `8080`, and Volume `/DATA/AppData/vexel` → `/data`.

---

## Cloud Deployment (Supabase & Cloudflare R2)

Run Vexel as a stateless, `read_only: true` container backed by **Supabase PostgreSQL** and **Cloudflare R2** (or any S3-compatible provider).

### 1. Environment Variables (`.env`)

```ini
NODE_ENV=production
PORT=8080
APP_URL=https://cloud.yourdomain.com
APP_SECRET=<64-char-hex-random-secret>   # Generate with: openssl rand -hex 32
COOKIE_SECURE=auto                       # Automatically sets Secure behind HTTPS proxies
TRUST_PROXY=true                         # Required behind Cloudflare / Caddy / Nginx / PaaS
TRUST_CLOUDFLARE=false                   # Set true ONLY when traffic passes exclusively through Cloudflare

# Supabase PostgreSQL (Transaction Pooler for runtime + Session Pooler for migrations)
DB_DRIVER=postgres
DATABASE_URL=postgresql://postgres.<ref>:<pass>@aws-0-<region>.pooler.supabase.com:6543/postgres
DIRECT_DATABASE_URL=postgresql://postgres.<ref>:<pass>@aws-0-<region>.pooler.supabase.com:5432/postgres
DB_POOL_MAX=10
DB_SSL=auto                              # auto | verify-full | require | disable (optional DB_SSL_CA_PATH)

# Cloudflare R2 (Keep bucket PRIVATE / Public Access OFF)
STORAGE_DRIVER=s3
S3_BUCKET=vexel-prod
S3_REGION=auto
S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=<r2_access_key_id>
S3_SECRET_ACCESS_KEY=<r2_secret_access_key>
S3_FORCE_PATH_STYLE=false
S3_DIRECT_TRANSFER=true
```

### 2. Cloudflare R2 / AWS S3 CORS Policy (Required for `S3_DIRECT_TRANSFER=true`)

When `S3_DIRECT_TRANSFER=true`, browsers upload `5 MiB` parts directly to your bucket via Presigned PUT URLs and must read the `ETag` response header to complete multipart uploads. Add this CORS policy to your R2 / S3 bucket:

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

Recommended bucket lifecycle rule: **Abort Incomplete Multipart Uploads after 2 days** as a cloud-level safeguard for abandoned client sessions.

### 3. Alternative S3-Compatible Providers

| Provider | `S3_ENDPOINT` | `S3_REGION` | `S3_FORCE_PATH_STYLE` | CORS Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Cloudflare R2** | `https://<account_id>.r2.cloudflarestorage.com` | `auto` | `false` | Apply JSON CORS policy above |
| **Supabase Storage (S3)** | `https://<project_ref>.storage.supabase.co/storage/v1/s3` | `<project_region>` | `true` | Private bucket; `ETag` CORS pre-configured |
| **AWS S3** | *(leave empty)* | e.g. `ap-southeast-1` | `false` | Apply JSON CORS policy above |
| **MinIO / RustFS** | `http://rustfs:9000` *(+ `S3_PUBLIC_ENDPOINT`)* | `us-east-1` | `true` | Included in [`docker/compose.cloud.yaml`](docker/compose.cloud.yaml) |

For a self-hosted PostgreSQL 17 + RustFS S3 stack, run:

```bash
docker compose -f docker/compose.cloud.yaml up -d
```

---

## Multi-Container & Auto-Scale

Vexel scales horizontally across **2+ stateless containers** sharing one PostgreSQL database and one S3/R2 bucket **with zero Redis required**:

- **Shared `APP_SECRET`:** Set the exact same `APP_SECRET` (`>= 32` chars) on every replica.
- **Exclusive Job Leases (`job_locks`):** `HousekeepingJob` coordinates via short-lived database row leases compatible with Supabase Supavisor / Neon Transaction Pooling (`:6543`).
- **Single-Read Thumbnails:** Workers atomically claim `PENDING` nodes before reading R2/S3 (max 3 attempts), with automatic stuck-job recovery and a per-container bounded in-memory LRU cache (`THUMBNAIL_CACHE_MAX_MB=48`).
- **Optional API-Only Replicas:** Set `ENABLE_WORKERS=false` on replicas that should only serve HTTP traffic.
- **Zero-Downtime Draining:** Point load-balancer health checks at **`GET /api/health/ready`** (returns `503` immediately on `SIGTERM` while active requests drain within `SHUTDOWN_TIMEOUT_MS=15000`).

Example Caddy load balancer across 2 replicas:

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

See [`Vexel-Docs/02-How-To-Guides/Deploy-Cloud-Postgres-S3.md`](Vexel-Docs/02-How-To-Guides/Deploy-Cloud-Postgres-S3.md) for Cloudflare Tunnel Replicas (`cloudflared`) across multiple hosts.

---

## Architecture

```text
vexel/
├── apps/
│   ├── api/            # Bun + Hono RPC API, Drizzle repositories, StorageAdapters & Sharp thumbnails
│   └── web/            # React 19 + Vite 6 + TanStack Router/Query + Astryx Design System
├── packages/
│   └── shared/         # Shared Zod contracts, branded IDs, MIME disposition & error codes
├── docker/             # Multi-stage Dockerfile (oven/bun:1-slim) & cloud Compose stack
└── Vexel-Docs/         # Obsidian Knowledge Vault (Diátaxis Single Source of Truth)
```

---

## Local Development & Verification

```bash
cp .env.example .env
bun install

# Start API (:8080) and Web (:5173) in development
bun run dev:api
bun run dev:web
```

Run the full workspace verification suite from the repository root:

```bash
bun run lint
bun run typecheck
bun test
bun run build
bunx --cwd apps/web astryx doctor --built .
```

---

## Documentation

- **Vault Home:** [`Vexel-Docs/00-Home.md`](Vexel-Docs/00-Home.md)
- **Architecture Blueprint:** [`Vexel-Docs/ARCHITECTURE.md`](Vexel-Docs/ARCHITECTURE.md)
- **Cloud & Multi-Container Guide:** [`Vexel-Docs/02-How-To-Guides/Deploy-Cloud-Postgres-S3.md`](Vexel-Docs/02-How-To-Guides/Deploy-Cloud-Postgres-S3.md)
- **Homelab / CasaOS / ZimaOS Guide:** [`Vexel-Docs/02-How-To-Guides/Deploy-Homelab-CasaOS-ZimaOS.md`](Vexel-Docs/02-How-To-Guides/Deploy-Homelab-CasaOS-ZimaOS.md)
- **Implementation Roadmap:** [`Vexel-Docs/04-Explanation/Implementation-Roadmap.md`](Vexel-Docs/04-Explanation/Implementation-Roadmap.md)

## License

Released under the [MIT License](LICENSE).

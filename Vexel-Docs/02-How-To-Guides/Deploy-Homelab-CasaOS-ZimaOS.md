---
title: Deploy on CasaOS, ZimaOS & Homelab LAN
description: How-to guide for single-container deployment on homelab NAS appliances over HTTP LAN or reverse proxy.
type: how-to
quadrant: how-to
status: active
updated: 2026-12-14
tags:
  - vexel/howto
  - vexel/deployment
  - vexel/homelab
aliases:
  - CasaOS Deployment
  - ZimaOS Deployment
  - Homelab Guide
related:
  - "[[00-Home]]"
  - "[[ADR-0003-Single-Container-Bun-Hono-RPC]]"
  - "[[ADR-0004-Capability-Share-Links-and-Session-Auth]]"
---

# How to Deploy on CasaOS, ZimaOS & Homelab LAN

> [!tip] Target Hardware & Verified Footprint
> Designed for `linux/amd64` (Intel N100, x86 NAS, VPS) and `linux/arm64` (Raspberry Pi 4/5, ZimaBoard/ZimaBlade) with `< 250 MB` idle RAM target.
>
> **Verified locally on Docker Engine (`linux/amd64`, hardened `read_only: true` + `cap_drop: ALL`):**
> - **Runtime Image Size:** `452 MB` (`oven/bun:1.4.5-slim` + Sharp/libvips + prebuilt Astryx SPA)
> - **Post-Workload RAM:** `~45.5 MiB` (after setup, multipart upload, Sharp WebP thumbnailing, Range seeks, and online SQLite backup)
> - **HTTP Compression:** Selective `gzip` cuts large JS bundle transfers by **~67%** (measured at `1,153.7 KB -> 381.5 KB` prior to subsequent Astryx component chunk splitting) and paginated `/api/nodes` JSON by **88.8%** while bypassing `/content`, `/thumbnail`, `/archive`, and `Range` streams.
>
> *(Note: `linux/arm64` hardware execution and registry multi-arch publishing remain deployment targets until verified on ARM64 hardware.)*

---

## 1. Quick Deployment Options

### Option A: Docker Desktop GUI ("Run a new container")

When running `aleafarrel/vexel:1` (or `ghcr.io/aleafarrel-id/vexel:1`) directly from Docker Desktop's **Run a new container** dialog:

1. Expand **Optional settings**.
2. Fill in the fields as follows:

| Field | Recommended Value | Notes |
| :--- | :--- | :--- |
| **Container name** | `vexel` | Any name you prefer. |
| **Ports → Host port** | `8080` *(or `80`)* | Maps to container port `:8080/tcp`. Access Vexel at `http://localhost:8080` (or `http://localhost` for port `80`). |
| **Volumes → Host path** | Local folder (e.g. `D:\vexel-data` or `~/vexel-data`) or volume `vexel_data` | Persistent storage for your database, blobs, thumbnails, `secret.key`, and backups. |
| **Volumes → Container path** | **`/data`** | **Mandatory.** Never leave Container path blank, or data will not persist across container updates. |
| **Environment variables** | *(Leave empty for local mode)* | Default `SQLite WAL + Local Disk` works immediately with zero extra variables. |

3. Click **Run** and open `http://localhost:8080` (or `http://localhost` if you chose Host port `80`).

### Option B: Docker CLI (`docker run`)

```bash
docker run -d \
  --name vexel \
  --restart unless-stopped \
  -p 8080:8080 \
  -v vexel_data:/data \
  aleafarrel/vexel:1
```

### Option C: CasaOS / ZimaOS Custom App Install

- **Via Compose Import (Recommended):** Open **App Store → Custom Install → Import**, paste [`compose.yaml`](../../compose.yaml), and click **Submit**.
- **Via Manual Form:**
  - **Docker Image:** `aleafarrel/vexel:1` (or `ghcr.io/aleafarrel-id/vexel:1`)
  - **Web UI Port:** `8080` (HTTP)
  - **Volume:** Host `/DATA/AppData/vexel` → Container **`/data`**
  - **Environment Variables:** None required for local homelab mode.

### Option D: Hardened Docker Compose (`compose.yaml`)

Import or run the canonical `compose.yaml` at the repository root directly in CasaOS, ZimaOS, Dockge, or Portainer (`docker compose up -d`):

```yaml
name: vexel

services:
  vexel:
    image: ghcr.io/aleafarrel-id/vexel:1
    restart: unless-stopped
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    pids_limit: 256
    tmpfs:
      - /tmp:size=256m,noexec,nosuid,nodev
    ports:
      - "${PORT:-8080}:8080"
    environment:
      NODE_ENV: production
      PORT: "8080"
      APP_URL: ${APP_URL:-http://localhost:8080}
      APP_SECRET: ${APP_SECRET:-}
      COOKIE_SECURE: ${COOKIE_SECURE:-auto}
      TRUST_PROXY: ${TRUST_PROXY:-false}
      TRUST_CLOUDFLARE: ${TRUST_CLOUDFLARE:-false}
      DB_DRIVER: ${DB_DRIVER:-sqlite}
      SQLITE_PATH: /data/db/vexel.sqlite
      SQLITE_BACKUP_ENABLED: ${SQLITE_BACKUP_ENABLED:-true}
      SQLITE_BACKUP_RETENTION_COUNT: ${SQLITE_BACKUP_RETENTION_COUNT:-7}
      SQLITE_BACKUP_INTERVAL_HOURS: ${SQLITE_BACKUP_INTERVAL_HOURS:-24}
      DATABASE_URL: ${DATABASE_URL:-}
      DIRECT_DATABASE_URL: ${DIRECT_DATABASE_URL:-}
      DB_SSL: ${DB_SSL:-auto}
      DB_SSL_CA_PATH: ${DB_SSL_CA_PATH:-}
      STORAGE_DRIVER: ${STORAGE_DRIVER:-local}
      DATA_DIR: /data
      S3_BUCKET: ${S3_BUCKET:-}
      S3_REGION: ${S3_REGION:-auto}
      S3_ENDPOINT: ${S3_ENDPOINT:-}
      S3_ACCESS_KEY_ID: ${S3_ACCESS_KEY_ID:-}
      S3_SECRET_ACCESS_KEY: ${S3_SECRET_ACCESS_KEY:-}
      S3_FORCE_PATH_STYLE: ${S3_FORCE_PATH_STYLE:-false}
      S3_DIRECT_TRANSFER: ${S3_DIRECT_TRANSFER:-true}
      MAX_THUMBNAIL_CONCURRENCY: ${MAX_THUMBNAIL_CONCURRENCY:-2}
    volumes:
      - vexel_data:/data
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "5"
    healthcheck:
      test: ["CMD", "bun", "-e", "fetch('http://127.0.0.1:8080/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      start_period: 15s
      retries: 3
    x-casaos:
      architectures:
        - amd64
        - arm64
      main: vexel
      title:
        en_us: Vexel
      tagline:
        en_us: Fast, modern self-hosted cloud workspace powered by Astryx UI
      port_map: "8080"
      scheme: http

volumes:
  vexel_data:
```

### Hybrid Homelab + Cloud Mode (Small Local Disk: Supabase + Cloudflare R2)

The exact same `compose.yaml` can run on a small-disk CasaOS/ZimaOS mini-PC or VPS while offloading both metadata and files to external managed services - simply override environment variables without editing the YAML:

```ini
APP_SECRET=<generate-64-char-random-secret>
DB_DRIVER=postgres
DATABASE_URL=postgresql://postgres.<ref>:<pass>@aws-0-<region>.pooler.supabase.com:6543/postgres
DIRECT_DATABASE_URL=postgresql://postgres.<ref>:<pass>@aws-0-<region>.pooler.supabase.com:5432/postgres
STORAGE_DRIVER=s3
S3_BUCKET=vexel-files
S3_REGION=auto
S3_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=<r2_key>
S3_SECRET_ACCESS_KEY=<r2_secret>
S3_FORCE_PATH_STYLE=false
S3_DIRECT_TRANSFER=true
```

See [[Deploy-Cloud-Postgres-S3]] for detailed Supabase pooler, Cloudflare R2 CORS, and TLS guidance.

---

## 2. Accessing Over Plain HTTP LAN (`http://192.168.x.x:8080`)

Because `COOKIE_SECURE=auto` and same-origin `Host` CSRF resolution are active by default:
- Accessing Vexel over `http://192.168.1.50:8080` works **zero-config on first boot** even before customizing `APP_URL` - browsers store the `HttpOnly` `vexel_session` cookie without login loops, while cross-site requests (`Origin !== Host` or `Sec-Fetch-Site: cross-site`) remain strictly blocked (`403 CSRF_ORIGIN_MISMATCH`).
- For public domains or custom reverse proxies, set `APP_URL=https://drive.yourdomain.com` (and optionally `ALLOWED_ORIGINS` if multiple hostnames route to the same instance).

---

## 3. Exposing Publicly via Cloudflare Tunnel or Caddy / Nginx

When placing Vexel behind an HTTPS reverse proxy or Cloudflare Tunnel:
1. Update `APP_URL=https://drive.yourdomain.com`.
2. Set `TRUST_PROXY=true` (and `TRUST_CLOUDFLARE=true` only if traffic enters exclusively via Cloudflare) **and block direct public access to port `8080`** (bind `127.0.0.1:8080:8080` or keep Vexel on an internal Docker network with no published host port). Never enable `TRUST_PROXY=true` on an internet-exposed `:8080` port, as attackers could forge `X-Forwarded-For` headers.
3. Keep `COOKIE_SECURE=auto` (or `true`) - Vexel automatically upgrades all session and share cookies to `Secure; HttpOnly; SameSite=Lax`.

---

## 4. Automated Online Backups & Restore Procedure

Because SQLite runs in WAL mode inside `/data/db/vexel.sqlite` alongside `/data/blobs/` and `/data/config/secret.key`:

1. **Automatic Built-In SQLite Snapshots (Zero-Config):** By default (`SQLITE_BACKUP_ENABLED=true`), Vexel's housekeeping worker automatically executes an online, non-blocking `VACUUM INTO` snapshot every `24` hours (`SQLITE_BACKUP_INTERVAL_HOURS`), verifies the new snapshot with `PRAGMA quick_check` before pruning older snapshots, saves it into `/data/backups/vexel-YYYYMMDD-HHMMSS-SSS.sqlite` (atomically renamed, `0600` permissions), and retains the newest `7` rolling snapshots (`SQLITE_BACKUP_RETENTION_COUNT`). Monitor snapshot health in **Workspace Settings -> Overview -> Backups** or `/api/metrics`, and sync `/data/backups/`, `/data/blobs/`, and `/data/config/secret.key` off-box with encrypted `restic` or `rclone crypt` - never copy live `-wal`/`-shm` files directly while the container is running.
2. **Cold Snapshot Alternative:** Stop the container briefly (`docker compose stop vexel` triggers `PRAGMA wal_checkpoint(TRUNCATE)` cleanly) and archive the entire `/data` volume.
3. **Restoring from a Snapshot:** Stop the container, verify `sqlite3 <snapshot> "PRAGMA integrity_check;"` returns `ok`, remove stale `/data/db/vexel.sqlite-wal` and `-shm` files, copy the snapshot to `/data/db/vexel.sqlite`, set `chown 1001:1001` & `chmod 0600`, and start the container (`docker compose up -d`). On boot, `ThumbnailService.recoverPendingJobs()` automatically resumes any thumbnail jobs that were interrupted during a crash. See [[Backup-and-Restore|How to Back Up and Restore Vexel]] for full `restic` recipes and a restore-drill checklist.

> [!warning] Keep `/data/tmp` and `/data/blobs` on the Same Volume
> Never mount `/data/tmp` on a separate filesystem (`tmpfs`) from `/data/blobs`. `LocalDiskAdapter` relies on same-filesystem atomic `fs.rename` from `/data/tmp` into `/data/blobs`.

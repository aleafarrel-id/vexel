---
title: Deploy on CasaOS, ZimaOS & Homelab LAN
description: How-to guide for single-container deployment on homelab NAS appliances over HTTP LAN or reverse proxy.
type: how-to
quadrant: how-to
status: active
updated: 2026-11-28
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

> [!tip] Target Hardware
> Optimized for `linux/amd64` (Intel N100, x86 NAS) and `linux/arm64` (Raspberry Pi 4/5, ZimaBoard/ZimaBlade) with `< 250 MB` idle RAM consumption.

---

## 1. Docker Compose Manifest (`docker/docker-compose.yml`)

Import or run the following Compose configuration directly in CasaOS, ZimaOS, Dockge, or Portainer:

```yaml
name: vexel
services:
  vexel:
    image: ghcr.io/vexel-storage/vexel:latest
    container_name: vexel
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      - NODE_ENV=production
      - PORT=8080
      - APP_URL=http://localhost:8080
      - COOKIE_SECURE=auto
      - TRUST_PROXY=false
      - DB_DRIVER=sqlite
      - STORAGE_DRIVER=local
      - DATA_DIR=/data
      - MAX_THUMBNAIL_CONCURRENCY=2
    volumes:
      - /DATA/AppData/vexel:/data
    healthcheck:
      test: ["CMD", "bun", "-e", "fetch('http://localhost:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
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
```

---

## 2. Accessing Over Plain HTTP LAN (`http://192.168.x.x:8080`)

Because `COOKIE_SECURE=auto` is set by default:
- Accessing Vexel over `http://192.168.1.50:8080` omits the `Secure` cookie flag so browsers store the `HttpOnly` `vexel_session` cookie without login loops.
- Ensure `APP_URL` matches the origin you open in the browser (e.g., `APP_URL=http://192.168.1.50:8080`) so strict `Origin` CSRF validation recognizes your LAN IP.

---

## 3. Exposing Publicly via Cloudflare Tunnel or Caddy / Nginx

When placing Vexel behind an HTTPS reverse proxy or Cloudflare Tunnel:
1. Update `APP_URL=https://drive.yourdomain.com`.
2. Set `TRUST_PROXY=true`.
3. Keep `COOKIE_SECURE=auto` (or `true`) — Vexel automatically upgrades all session and share cookies to `Secure; HttpOnly; SameSite=Lax`.

---

## 4. Backup & Restore Procedure

Because SQLite runs in WAL mode inside `/data/db/vexel.sqlite` alongside `/data/blobs/` and `/data/config/secret.key`:
1. Either stop the container briefly (`docker compose stop vexel` triggers `PRAGMA wal_checkpoint(TRUNCATE)` cleanly) and snapshot `/DATA/AppData/vexel`, **or**
2. Run an online SQLite backup (`sqlite3 /data/db/vexel.sqlite ".backup '/data/db/backup.sqlite'"`) before syncing `/data/blobs/` with `rsync` or `restic`.

> [!warning] Keep `/data/tmp` and `/data/blobs` on the Same Volume
> Never mount `/data/tmp` on a separate filesystem (`tmpfs`) from `/data/blobs`. `LocalDiskAdapter` relies on same-filesystem atomic `fs.rename` from `/data/tmp` into `/data/blobs`.

---
title: Vision & Architecture Overview
description: Understanding why Vexel exists, its six core engineering principles, target deployment matrix, and deep module design.
type: explanation
quadrant: explanation
status: active
updated: 2026-12-01
tags:
  - vexel/explanation
  - vexel/architecture
aliases:
  - Product Vision
  - Architecture Overview
related:
  - "[[00-Home]]"
  - "[[ARCHITECTURE]]"
  - "[[GLOSSARY]]"
  - "[[Implementation-Roadmap]]"
---

# Vision & Architecture Overview

> [!note] Product Target
> This document describes the intended product and deployment characteristics. It is not a checklist of features already delivered. The backend is ahead of the frontend; consult [[Implementation-Roadmap]] for current implementation and verification status.

## 1. The Problem Space

Today's self-hosted file storage ecosystem suffers from a stark dichotomy:

1. **Bloated Monoliths** *(e.g., Nextcloud, OwnCloud)* - High memory footprint, slow PHP/legacy request lifecycles, complex multi-container setups, and sprawling groupware features most users never asked for.
2. **Lightweight Utility Panels** *(e.g., FileBrowser, Alist)* - Fast and low-memory, but visually dated; they feel like sysadmin directory listings rather than a modern, fluid personal or team cloud workspace.

**Vexel** is designed to bridge this gap:
- Runs effortlessly on a **\$150 Intel N100 Mini PC or Raspberry Pi 5** (CasaOS / ZimaOS) in under **250 MB idle RAM** with zero external containers.
- Scales horizontally into a **Cloud SaaS deployment** backed by **PostgreSQL (Supabase/Neon)** and **S3-Compatible Object Storage (Cloudflare R2 / AWS S3 / Supabase Storage / MinIO)** with direct browser-to-bucket presigned transfers - **without changing a single line of source code**.
- Targets a flagship **Microsoft OneDrive / Google Drive-caliber UX** built on the **Astryx Design System**, featuring virtualized grids, marquee selection, drag-and-drop folder trees, resumable chunked uploads, HTTP `Range` media streaming, and capability-based folder sharing.

---

## 2. Six Non-Negotiable Engineering Principles

1. **Zero-Config Homelab Default:** Running `docker compose up` with zero manual configuration boots immediately with **SQLite (WAL mode)** + **Local Sharded Blob Disk**, auto-generates persistent secrets, runs schema migrations on startup, and launches an **n8n-style First-Run Setup Wizard**.
2. **Pluggable Deep Seams (Database & Storage):** Business services never know whether metadata lives in SQLite or PostgreSQL, nor whether blobs live on local NVMe or Cloudflare R2. Both seams have **two real production implementations**, making them genuine high-leverage interfaces rather than speculative abstractions.
3. **Single-Container Deployment:** The React + Vite SPA compiles into static assets served directly by the Bun + Hono server on the same port (`8080`), eliminating CORS friction and optionalizing Nginx in homelab setups.
4. **End-to-End Type Safety:** One language (**TypeScript strict mode**) across the entire monorepo, validated at every boundary with **Zod** and wired from backend to frontend through **Hono RPC (`hc<AppType>`)**.
5. **Security-by-Default:** Strict per-user data isolation, ancestry-verified public share scopes (anti-IDOR), strict `Origin` verification on cookie mutations, safe MIME disposition rules (anti-XSS), S3 post-upload actual size verification, and atomic SQL quota enforcement.
6. **Advanced Engineering Under the Hood, Effortless Simplicity for the User:** Every complex mechanism (UUIDv7 sharding, resumable 5 MiB chunk slicing, presigned S3 negotiation, optimistic cache rollback, Materialized Path rewrites) stays 100% invisible to end users. The client UI feels calm, intuitive, and consumer-simple - zero sysadmin jargon, progressive disclosure, and one obvious primary action per view.

---

## 3. Target Environment Matrix

| Environment Tier | Representative Platforms | CPU Architectures | Recommended Stack | Key Operational Constraints |
| :--- | :--- | :--- | :--- | :--- |
| **Homelab / NAS Appliance** | CasaOS, ZimaOS, Umbrel, TrueNAS Scale | `linux/amd64`, `linux/arm64` | **SQLite (WAL)** + **Local Disk** | 150–300 MB idle RAM budget; plain HTTP LAN access (`http://192.168.x.x:8080`); no SMTP server available. |
| **VPS / Bare Metal** | Hetzner, DigitalOcean, Ubuntu/Debian | `linux/amd64`, `linux/arm64` | **SQLite** or **PostgreSQL** + **Local Disk** or **R2/S3** | Reverse proxy termination (`X-Forwarded-Proto: https` via Caddy/Nginx/Cloudflare Tunnel); exposed to public brute-force traffic. |
| **Cloud / Managed PaaS** | Coolify, Dokploy, Railway, Fly.io, Render | `linux/amd64` | **PostgreSQL (Supabase/Neon)** + **R2 / S3 / Supabase Storage** | Ephemeral container filesystem; requires `S3_DIRECT_TRANSFER=true` (Presigned PUT/GET) to bypass API server bandwidth limits. |

---

## 4. High-Level System Topology

```mermaid
flowchart LR
    subgraph Browser["Web Client (React 19 + Astryx UI)"]
        UI["Drive Workspace & Public Share UI"]
        Engine["Chunked Upload Engine"]
    end

    subgraph Container["Single Container (oven/bun:1-slim :8080)"]
        Hono["Hono API + Static Asset Server"]
        Svc["Domain Services (Auth, Node, Upload, Share)"]
        Worker["Bounded Thumbnail & Housekeeping Workers"]
        Repo["Repository Seam"]
        Store["StorageAdapter Seam"]
    end

    subgraph Persistence["Pluggable Persistence"]
        SQLite[("SQLite WAL (/data/db)")]
        PG[("PostgreSQL (Supabase / Neon)")]
        Local[("Local Sharded Blobs (/data/blobs)")]
        S3[("S3 / Cloudflare R2 / MinIO")]
    end

    UI <-->|"Hono RPC (HttpOnly Cookie)"| Hono
    Engine <-->|"Chunks (Local) or Metadata (S3)"| Hono
    Engine -.->|"Presigned PUT / GET (Cloud Mode)"| S3

    Hono --> Svc
    Svc --> Worker
    Svc --> Repo
    Svc --> Store

    Repo --> SQLite
    Repo --> PG
    Store --> Local
    Store --> S3
```

---

## 5. Critical Edge-Case Mitigations Built Into the Design

- **HTTP LAN Cookie Loop Prevention:** Dynamic `Secure` cookie resolution (`COOKIE_SECURE=auto`) inspects `APP_URL` and trusted `X-Forwarded-Proto` so `http://192.168.x.x:8080` works out of the box on CasaOS while HTTPS deployments remain hardened (see [[ADR-0004-Capability-Share-Links-and-Session-Auth]]).
- **SQLite Lock Elimination:** Mandatory `WAL`, `busy_timeout = 5000`, `synchronous = NORMAL`, `foreign_keys = ON`, and `temp_store = MEMORY` pragmas on startup, paired with `PRAGMA wal_checkpoint(TRUNCATE)` during graceful `SIGTERM`/`SIGINT` shutdown.
- **Zero-Corruption File Writes:** `LocalDiskAdapter` streams chunks into `<DATA_DIR>/tmp/uploads/<id>/` on the **same mount** as `<DATA_DIR>/blobs/` and commits via atomic `fs.rename` (preventing partial blobs and `EXDEV` cross-device errors).
- **ARM64 Native Binary Reliability:** Standardized on Debian-based `oven/bun:1-slim` (glibc) rather than Alpine (musl) so `sharp` (`libvips`) and `bun:sqlite` run reliably across both `amd64` and `arm64`.

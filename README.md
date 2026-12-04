<div align="center">

<img src="apps/web/public/vexel-logo.svg" alt="Vexel Logo" width="88" height="88" />

# Vexel

**Self-hosted & cloud-ready file workspace combining homelab simplicity with cloud scalability and a desktop-class Astryx interface.**

<p>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-%E2%89%A51.2.0-f9f1e1?style=for-the-badge&logo=bun&logoColor=14151a" alt="Bun >= 1.2.0" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.8-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript 5.8" /></a>
  <a href="https://hono.dev/"><img src="https://img.shields.io/badge/Hono-RPC-e36002?style=for-the-badge&logo=hono&logoColor=white" alt="Hono RPC" /></a>
  <a href="https://orm.drizzle.team/"><img src="https://img.shields.io/badge/Drizzle-ORM-c5f74f?style=for-the-badge&logo=drizzle&logoColor=14151a" alt="Drizzle ORM" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-20232a?style=for-the-badge&logo=react&logoColor=61dafb" alt="React 19" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3b82f6?style=for-the-badge" alt="MIT License" /></a>
</p>

<p>
  <a href="#features">Features</a> •
  <a href="#monorepo-architecture">Architecture</a> •
  <a href="#quickstart">Quickstart</a> •
  <a href="#verification">Verification</a> •
  <a href="#documentation">Documentation</a>
</p>

</div>

---

## Overview

**Vexel** pairs rigorous backend engineering - atomic SQL storage quotas, dual-dialect persistence (**SQLite WAL + Sharded Local Disk** or **PostgreSQL + S3/R2 Direct Transfer**), resumable chunked uploads, and strict security boundaries - with a calm, consumer-simple client built on the **Astryx Design System** (`@astryxdesign/core@0.7.17`).

> [!NOTE]
> **Delivery Status:** Core Phases 1–4, Phase 4.5, full-stack security hardening, automated SQLite online backups, selective HTTP gzip compression, and live Docker container verification (`linux/amd64` Homelab + Cloud PostgreSQL/RustFS) are implemented and covered by `125` passing automated tests (`1,014` assertions). Browser-level E2E suites and physical ARM64 verification remain tracked in [`Vexel-Docs/04-Explanation/Implementation-Roadmap.md`](Vexel-Docs/04-Explanation/Implementation-Roadmap.md).

---

## Features

| Area | Implemented Capabilities |
| :--- | :--- |
| **Drive Workspace** | List & Tiles views with cursor pagination, hysteresis-buffered table windowing & virtualized tile grid, **Optimistic UI** with automatic snapshot rollback, internal drag-and-drop (`@dnd-kit`), and browser-safe keyboard shortcuts (`Ctrl/Cmd + C`, `Ctrl/Cmd + X`, `F2`, `Delete`, `S`, `/`, `Shift + N`). |
| **In-App Previews** | Fullscreen modal viewer for **Images**, **PDFs** (`pdfjs-dist` with selectable text layer), **Video & Audio** (HTTP `Range` `206` streaming + browser-extracted WebP video poster thumbnails), **Plain Text / Code** (XSS-safe `<pre><code>`), and client-side read-only **Office** documents (`.docx`, `.xlsx`, `.pptx` via `@silurus/ooxml` Web Workers). |
| **Resumable Uploads** | `5 MiB` chunked uploads (`Blob.slice`) with bounded concurrency (`2` files × `3` chunks), exponential backoff retries, pause/cancel controls, and recursive folder drop (`webkitGetAsEntry`). |
| **Sharing & Guest Access** | Owner link management (`Can view` / `Can edit`, expiry presets, password protection, download caps), public `/s/:token` guest browsing & uploads, and strict `ShareScope` anti-IDOR ancestry enforcement. |
| **Dual-Dialect Storage** | Zero-config **SQLite WAL + Sharded Local Disk** for homelabs/CasaOS/ZimaOS, or **PostgreSQL + S3/R2** with presigned `S3_DIRECT_TRANSFER` and post-completion `HeadObject` size verification. |
| **Settings & Admin** | Unified `WorkspaceSettingsDialog` with Profile, Security (session-revoking password rotation), Theme (`System` / `Light` / `Dark`), Shortcuts, and role-gated **Administration** (`Overview` upload activity chart, `Workspace` caps, `Users`, `Invites`). |

---

## Monorepo Architecture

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

## Quickstart

### Local Development (SQLite WAL + Local Disk)

```bash
# 1. Copy environment defaults
cp .env.example .env

# 2. Install workspace dependencies
bun install

# 3. Start API (:8080) and Web (:5173) in development
bun run dev:api
bun run dev:web
```

### Docker Compose (Verified on Docker Engine)

- **Homelab / CasaOS / ZimaOS (`SQLite WAL + Local Disk`, optional Supabase + R2 override):** [`compose.yaml`](compose.yaml)
- **Self-Hosted Cloud Stack (`PostgreSQL 17 + RustFS S3`):** [`docker/compose.cloud.yaml`](docker/compose.cloud.yaml)
- **Prebuilt Image (GHCR):** `ghcr.io/aleafarrel-id/vexel:1`

```bash
docker compose up -d
```

---

## Verification

Run the full workspace quality gates from the repository root:

```bash
bun run lint
bun run typecheck
bun test
bun run build
bunx --cwd apps/web astryx doctor --built .
```

---

## Documentation

- **Obsidian Vault Entry:** [`Vexel-Docs/00-Home.md`](Vexel-Docs/00-Home.md)
- **Architecture Blueprint:** [`Vexel-Docs/ARCHITECTURE.md`](Vexel-Docs/ARCHITECTURE.md)
- **Implementation Roadmap:** [`Vexel-Docs/04-Explanation/Implementation-Roadmap.md`](Vexel-Docs/04-Explanation/Implementation-Roadmap.md)
- **AI Agent Specification:** [`AGENTS.md`](AGENTS.md)

## License

Released under the [MIT License](LICENSE).

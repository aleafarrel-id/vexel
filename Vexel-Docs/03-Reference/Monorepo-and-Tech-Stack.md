---
title: Monorepo Structure, Tech Stack & Environment Variables
description: Authoritative directory layout, dependency matrix, workspace scripts, and environment configuration reference for Vexel.
type: reference
quadrant: reference
status: active
updated: 2026-11-28
tags:
  - vexel/reference
  - vexel/architecture
aliases:
  - Tech Stack
  - Monorepo Structure
  - Environment Variables
related:
  - "[[00-Home]]"
  - "[[ARCHITECTURE]]"
  - "[[ADR-0003-Single-Container-Bun-Hono-RPC]]"
  - "[[ADR-0005-Astryx-Design-System-and-Fluid-UI]]"
---

# Monorepo Structure, Tech Stack & Environment Variables

## 1. Monorepo Directory Layout

```text
vexel/
├── AGENTS.md                                   # AI Coding Agent instructions, guardrails & skill triggers
├── CLAUDE.md                                   # Pointer to AGENTS.md & Vexel-Docs/00-Home.md
├── README.md                                   # Project overview & quickstart
├── apps/
│   ├── api/                                    # Bun + Hono backend & single-container static host
│   │   ├── src/
│   │   │   ├── config/
│   │   │   │   └── env.ts                      # Strict Zod validation for environment variables
│   │   │   ├── db/
│   │   │   │   ├── index.ts                    # DB factory (SQLite WAL vs Postgres) + auto-migrate
│   │   │   │   ├── schema/
│   │   │   │   │   ├── sqlite.ts               # Drizzle SQLite table definitions
│   │   │   │   │   ├── pg.ts                   # Drizzle PostgreSQL table definitions
│   │   │   │   │   └── types.ts                # Dialect-agnostic domain persistence types
│   │   │   │   ├── migrations/
│   │   │   │   │   ├── sqlite/                 # Auto-applied SQLite migrations
│   │   │   │   │   └── pg/                     # Auto-applied PostgreSQL migrations
│   │   │   │   └── repositories/               # Dialect-isolated query builders (no db.query.*)
│   │   │   │       ├── user.repo.ts
│   │   │   │       ├── session.repo.ts
│   │   │   │       ├── node.repo.ts
│   │   │   │       ├── share.repo.ts
│   │   │   │       ├── upload.repo.ts
│   │   │   │       ├── invite.repo.ts
│   │   │   │       └── settings.repo.ts
│   │   │   ├── storage/
│   │   │   │   ├── adapter.ts                  # StorageAdapter interface contract
│   │   │   │   ├── factory.ts                  # Adapter resolver from STORAGE_DRIVER
│   │   │   │   ├── local.adapter.ts            # Sharded local blobs + atomic rename + Range slice
│   │   │   │   └── s3.adapter.ts               # R2 / AWS S3 / Supabase Storage / MinIO + Presigned URLs
│   │   │   ├── middleware/
│   │   │   │   ├── auth.middleware.ts          # requireAuth, requireAdmin
│   │   │   │   ├── csrf.middleware.ts          # Strict Origin verification on state-mutating methods
│   │   │   │   ├── share.middleware.ts         # requireShareAccess (VIEWER / EDITOR + ShareScope check)
│   │   │   │   ├── rate-limit.middleware.ts    # In-memory sliding window rate limiter
│   │   │   │   └── error.middleware.ts         # Standardized JSON error envelope
│   │   │   ├── services/
│   │   │   │   ├── auth.service.ts             # First-run setup, Argon2id auth, sessions, password reset
│   │   │   │   ├── node.service.ts             # Node CRUD, Materialized Path move, Trash, atomic quota
│   │   │   │   ├── upload.service.ts           # Resumable chunked & presigned multipart coordinator
│   │   │   │   ├── share.service.ts            # Capability share links & HMAC unlock cookies
│   │   │   │   └── thumbnail.service.ts        # Bounded concurrency sharp WebP thumbnail queue
│   │   │   ├── jobs/
│   │   │   │   └── housekeeping.job.ts         # Hourly cleanup (expired sessions, stale uploads, >30d trash)
│   │   │   ├── routes/
│   │   │   │   ├── system.route.ts             # /api/health, /api/system/status, /api/setup
│   │   │   │   ├── auth.route.ts               # /api/auth/*
│   │   │   │   ├── nodes.route.ts              # /api/nodes/*
│   │   │   │   ├── uploads.route.ts            # /api/uploads/*
│   │   │   │   ├── shares.route.ts             # /api/shares/*
│   │   │   │   ├── public-share.route.ts       # /api/s/:token/*
│   │   │   │   └── admin.route.ts              # /api/admin/*
│   │   │   ├── app.ts                          # Chained Hono app + AppType export for Hono RPC
│   │   │   └── index.ts                        # Server bootstrap, SPA static serving, SIGTERM/SIGINT
│   │   ├── drizzle.sqlite.config.ts
│   │   ├── drizzle.pg.config.ts
│   │   └── package.json
│   │
│   └── web/                                    # React 19 + Vite 6 + Astryx Design System SPA
│       ├── src/
│       │   ├── features/
│       │   │   ├── auth/                       # SetupWizard, Login, Register, AuthGuard
│       │   │   ├── drive/                      # DriveLayout, Sidebar, BreadcrumbBar, FileCanvas,
│       │   │   │                               # ContextMenu, MarqueeSelect, Folder/Rename Modals
│       │   │   ├── uploader/                   # ChunkedUploadEngine, DropzoneOverlay, FloatingUploadQueue
│       │   │   ├── previewer/                  # PreviewModal (Image, Range Video/Audio, PDF, Code)
│       │   │   ├── sharing/                    # ShareSettingsModal, PublicSharePage (/s/:token)
│       │   │   └── admin/                      # AdminConsole (/admin - Overview, Users, Invites, Settings)
│       │   ├── stores/                         # Zustand UI state (selection, viewPreferences, uploadQueue)
│       │   ├── lib/
│       │   │   ├── api-client.ts               # Type-safe Hono RPC client (hc<AppType>)
│       │   │   └── query-client.ts             # TanStack Query client & optimistic helpers
│       │   ├── routes/                         # TanStack Router file/code routes
│       │   └── main.tsx
│       ├── vite.config.ts
│       └── package.json
│
├── packages/
│   └── shared/                                 # Zod schemas, branded IDs, MIME rules, error codes, utils
│       ├── src/
│       │   ├── constants.ts
│       │   ├── errors.ts
│       │   ├── ids.ts
│       │   ├── mime.ts
│       │   ├── sanitize.ts
│       │   ├── schemas/
│       │   └── index.ts
│       └── package.json
│
├── Vexel-Docs/                                 # Obsidian Knowledge Vault (Diátaxis SSOT)
├── compose.yaml                                # Canonical zero-config Homelab / CasaOS / VPS Compose v2
├── .dockerignore                               # Minimal hardened build context exclusions
├── docker/
│   ├── Dockerfile                              # 4-stage oven/bun:1.4.5-slim (prod-deps only, amd64 & arm64)
│   ├── compose.cloud.yaml                      # Full self-hosted Cloud stack (Vexel + Postgres 17 + MinIO)
│   └── compose.dev-infra.yaml                  # Standalone Postgres 17 + MinIO for local cloud-mode dev
├── .env.example
├── biome.json
├── tsconfig.base.json
└── package.json
```

---

## 2. Dependency Matrix

### 2.1 Workspace Root Tooling
- **Runtime & Package Manager:** `Bun >= 1.2` (`bun@1.4.x` workspaces)
- **Compiler:** `TypeScript ^5.8` (`strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`)
- **Formatter & Linter:** `@biomejs/biome`
- **Testing:** `bun:test` (unit & integration) + `@playwright/test` (Phase 4 E2E)

### 2.2 Backend (`apps/api`)
| Package | Responsibility |
| :--- | :--- |
| `hono`, `@hono/zod-validator` | Web-standard HTTP router, streaming responses, static SPA serving, and typed RPC validation |
| `drizzle-orm`, `drizzle-kit` | Type-safe SQL query builder and migration generator for SQLite & PostgreSQL |
| `postgres` | High-throughput `postgres.js` client for Supabase / Neon / Cloud PostgreSQL |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | S3-compatible object operations and Presigned GET/PUT URL signing |
| `sharp` | Low-memory `libvips` image decoding & WebP thumbnail generation |
| `fflate` | Zero-native-dependency streaming ZIP archive generation for multi-file downloads |
| `pino` | Low-overhead structured JSON telemetry (`console.log` is prohibited in shipped code) |
| *Bun Built-ins* | `bun:sqlite`, `Bun.password` (Argon2id), `Bun.randomUUIDv7()`, `Bun.CryptoHasher`, `Bun.file().slice()` |

### 2.3 Frontend (`apps/web`)
| Package | Responsibility |
| :--- | :--- |
| `@astryxdesign/core`, `@astryxdesign/cli` | Official Astryx Design System components, tokens, templates, and CLI (`0.7.17` exact pin) |
| `react`, `react-dom` (`^19.0`) | Core declarative UI runtime |
| `vite`, `@vitejs/plugin-react` | Dev server & production static bundler |
| `@tanstack/react-router` | Type-safe URL routing, search-param state sync, and route guards |
| `@tanstack/react-query` | Server cache, request deduplication, and `<16ms` optimistic mutations |
| `@tanstack/react-virtual` | 60 FPS DOM virtualization for large file/photo folders in Grid & List modes |
| `zustand` | Ephemeral client UI stores (multi-selection, layout preferences, upload queue) |
| `@dnd-kit/core`, `@dnd-kit/utilities` | Accessible pointer + keyboard drag-and-drop onto folders and breadcrumbs |
| `hono` (`hc` client) | Zero-codegen type-safe RPC client bound to `AppType` |
| `lucide-react` | Crisp SVG iconography supplementing Astryx icons (never emoji) |

---

## 3. Root Scripts Contract

| Command | Action |
| :--- | :--- |
| `bun run dev` | Runs `apps/api` (watch mode on `:8080`) and `apps/web` (Vite dev server with `/api` proxy on `:5173`) concurrently |
| `bun run build` | Builds `packages/shared`, `apps/web` static bundle, and verifies `apps/api` |
| `bun run typecheck` | Runs `tsc --noEmit` across all workspaces |
| `bun run lint` | Runs `biome check .` across all workspaces |
| `bun run format` | Runs `biome format --write .` |
| `bun test` | Executes all unit and integration suites via `bun:test` |

---

## 4. Environment Variables Reference (`.env.example`)

```ini
# === GENERAL ===
NODE_ENV=development                # development | production | test
PORT=8080
HOST=0.0.0.0
APP_URL=http://localhost:8080
FRONTEND_URL=http://localhost:5173  # Optional: dev-only CORS origin when Vite runs separately
APP_SECRET=                         # Optional in homelab (auto-generated into <DATA_DIR>/config/secret.key if blank; >=32 chars required in stateless cloud)
COOKIE_SECURE=auto                  # auto | true | false
TRUST_PROXY=false                   # Set true behind Caddy, Nginx, Traefik, or Cloudflare Tunnel

# === DATABASE ===
DB_DRIVER=sqlite                    # sqlite | postgres
SQLITE_PATH=./data/db/vexel.sqlite  # Used when DB_DRIVER=sqlite (/data/db/vexel.sqlite in Docker)
DATABASE_URL=                       # Required when DB_DRIVER=postgres (e.g. postgresql://...)

# === STORAGE ===
STORAGE_DRIVER=local                # local | s3
DATA_DIR=./data                     # Root directory for local blobs, tmp uploads, db, and secret.key (/data in Docker)

# === S3 / R2 / SUPABASE / MINIO (Required when STORAGE_DRIVER=s3) ===
S3_BUCKET=
S3_REGION=auto                      # 'auto' for Cloudflare R2
S3_ENDPOINT=                        # e.g. https://<account_id>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_FORCE_PATH_STYLE=false           # true for MinIO & Supabase Storage; false for R2 & AWS S3
S3_DIRECT_TRANSFER=true             # true enables browser <-> bucket Presigned PUT/GET URLs

# === LIMITS & WORKERS ===
UPLOAD_CHUNK_SIZE_BYTES=5242880     # 5 MB default chunk size (min 5 MB for S3 Multipart compatibility)
MAX_THUMBNAIL_CONCURRENCY=2         # Bounded sharp concurrency for low-power CPUs
TRASH_RETENTION_DAYS=30             # Days before trashed nodes are permanently purged
```

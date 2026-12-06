---
title: Monorepo Structure, Tech Stack & Environment Variables
description: Authoritative directory layout, dependency matrix, workspace scripts, and environment configuration reference for Vexel.
type: reference
quadrant: reference
status: active
updated: 2026-12-01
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

> [!note] Current Source Layout
> The tree below describes files currently present in the repository. Planned frontend capabilities are tracked in [[Implementation-Roadmap]] and are not represented as implemented modules here.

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
│   │   │   ├── errors/
│   │   │   │   └── app-error.ts                # Typed application errors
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
│   │   │   │       ├── upload-session.repo.ts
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
│   │   │   │   ├── validate.ts                 # Shared request validation hook
│   │   │   │   ├── rate-limit.middleware.ts    # In-memory sliding window rate limiter
│   │   │   │   └── error.middleware.ts         # Standardized JSON error envelope
│   │   │   ├── services/
│   │   │   │   ├── admin.service.ts            # Admin operations and instance settings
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
│   │   │   │   ├── shares.route.ts             # Owner /api/shares/* and public /api/s/:token/*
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
│       │   │   ├── auth/                       # Setup, login, register, reset password, shared shell
│       │   │   └── drive/                      # Authenticated workspace shell; drive data/actions pending
│       │   ├── components/                     # Shared brand, route feedback, theme, and link components
│       │   ├── stores/                         # Current authentication and theme state
│       │   ├── lib/
│       │   │   ├── api-client.ts               # Type-safe Hono RPC client (hc<AppType>)
│       │   │   ├── query-client.ts              # TanStack Query client
│       │   │   └── queries/                    # Current auth and system queries
│       │   ├── router.tsx                      # Setup/auth and authenticated drive routes
│       │   ├── App.tsx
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
│   ├── Dockerfile                              # Multi-stage Bun slim image and non-root runtime
│   ├── compose.cloud.yaml                      # Full self-hosted Cloud stack (Vexel + Postgres 17 + RustFS S3)
│   └── compose.dev-infra.yaml                  # Standalone Postgres 17 + RustFS S3 for local cloud-mode dev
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
- **Testing:** `bun:test` (shared tests in `packages/shared/src/__tests__`, API unit/integration tests in `apps/api/src/__tests__` + repository/storage sibling `__tests__`, and all web unit tests consolidated under `apps/web/src/__tests__` with zero test files inside `components/` or `features/`). Browser-level E2E tooling is not configured yet.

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
| `vite`, `@vitejs/plugin-react` | Dev server & production static bundler with route/feature code-splitting (`vendor-react`, `vendor-tanstack`, `vendor-stylex-theme`, zero-Zod `@vexel/shared/core` frontend subpath, and on-demand feature/previewer/desktop-only chunks) |
| `@tanstack/react-router` | Type-safe routing, search-param state, and route guards |
| `@tanstack/react-query` | Server cache, infinite cursor pagination, request deduplication, and optimistic mutations |
| `@tanstack/react-virtual` | Lazy-loaded Grid tile row virtualization (`DriveTileGrid.tsx`) |
| `zustand` | Client state for auth, theme, layout/column preferences, and resumable upload queue |
| `@dnd-kit/core`, `@dnd-kit/utilities` | Desktop-only lazy-loaded drag-and-drop runtime (`DriveDndRuntime.tsx` via `drive-dnd-loader.ts`); never downloaded or parsed on touch/compact viewports or public shares |
| `hono` (`hc` client) | Zero-codegen type-safe RPC client bound to `AppType` |
| `react-icons` | SVG icon components used alongside Astryx icons (never emoji) |

---

## 3. Root Scripts Contract

| Command | Action |
| :--- | :--- |
| `bun run dev:api` | Runs the API in Bun watch mode (default port `:8080`) |
| `bun run dev:web` | Runs the Vite dev server (default port `:5173`) |
| `bun run preview:web` | Previews the built web bundle |
| `bun run build` | Typechecks `packages/shared`, then typechecks and builds the `apps/web` static bundle; it does not run a separate API typecheck |
| `bun run typecheck` | Runs `tsc --noEmit` across all workspaces |
| `bun run lint` | Runs `biome check apps packages` |
| `bun run lint:fix` | Runs Biome checks and applies fixes to `apps` and `packages` |
| `bun run format` | Formats files under `apps` and `packages` |
| `bun run test` | Runs tests under `packages/shared`, `apps/api`, and `apps/web` |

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
DATABASE_URL=                       # Required when DB_DRIVER=postgres (e.g. Supabase Transaction Pooler port 6543)
DIRECT_DATABASE_URL=                # Optional Session-mode URL for migrations (e.g. Supabase Session Pooler port 5432)
DB_POOL_MAX=10                      # Max Postgres pool connections (default 10)
DB_SSL=auto                         # auto | require | disable (auto enables TLS for Supabase, Neon, Railway, Render)

# === STORAGE ===
STORAGE_DRIVER=local                # local | s3
DATA_DIR=./data                     # Root directory for local blobs, tmp uploads, db, backups, and secret.key (/data in Docker)

# === S3 / R2 / SUPABASE / RUSTFS / MINIO (Required when STORAGE_DRIVER=s3) ===
S3_BUCKET=
S3_REGION=auto                      # 'auto' for Cloudflare R2
S3_ENDPOINT=                        # e.g. https://<account_id>.r2.cloudflarestorage.com
S3_PUBLIC_ENDPOINT=                 # Optional browser-facing endpoint for Presigned GET/PUT URLs
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_FORCE_PATH_STYLE=false           # true for RustFS, MinIO & Supabase Storage; false for R2 & AWS S3
S3_DIRECT_TRANSFER=true             # true enables browser <-> bucket Presigned PUT/GET URLs
S3_KEY_PREFIX=                      # Optional key prefix (e.g. vexel-prod) to share one bucket cleanly

# === LIMITS & WORKERS ===
UPLOAD_CHUNK_SIZE_BYTES=5242880     # 5 MiB default chunk size (min 5 MiB for S3 Multipart compatibility)
MAX_THUMBNAIL_CONCURRENCY=2         # Bounded sharp concurrency for low-power CPUs
TRASH_RETENTION_DAYS=30             # Days before trashed nodes are permanently purged
SQLITE_BACKUP_ENABLED=true          # Automatic online SQLite VACUUM INTO backups in <DATA_DIR>/backups
SQLITE_BACKUP_RETENTION_COUNT=7     # Rolling SQLite snapshot count (1-90)
SQLITE_BACKUP_INTERVAL_HOURS=24     # Minimum hours between automatic SQLite snapshots (1-168)
```

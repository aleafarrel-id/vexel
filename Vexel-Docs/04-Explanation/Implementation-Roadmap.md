---
title: Implementation Roadmap
description: Strict sequential phase execution plan and acceptance criteria for Vexel development.
type: explanation
quadrant: explanation
status: active
updated: 2026-11-28
tags:
  - vexel/explanation
  - vexel/roadmap
aliases:
  - Roadmap
  - Phases
related:
  - "[[00-Home]]"
  - "[[ARCHITECTURE]]"
  - "[[Security-Audit-and-Verification]]"
---

# Phased Implementation Roadmap

> [!warning] Strict Sequential Execution Rule
> Work through these phases **strictly in order**. Never jump to the next phase until every **Acceptance Gate** in the active phase passes automated verification (`bun run typecheck`, `bun run lint`, `bun test`).

```mermaid
flowchart LR
    P0["Phase 0: Monorepo & Tooling"] --> P1["Phase 1: Core Backend & Local Storage"]
    P1 --> P2["Phase 2: Chunked Uploads & Drive UI"]
    P2 --> P3["Phase 3: Public Sharing & Cloud S3"]
    P3 --> P4["Phase 4: Admin Console & Docker/CasaOS"]
```

---

## Phase 0: Monorepo Foundation, Toolchain & Astryx Setup

### Scope
- Initialize Bun Workspaces (`apps/api`, `apps/web`, `packages/shared`).
- Configure strict TypeScript (`tsconfig.base.json`), Biome (`biome.json`), `.env.example`, and root scripts.
- Implement `packages/shared` foundational Zod schemas, branded IDs, error codes, safe MIME constants, and filename sanitization utilities.
- Initialize `apps/api` skeleton (env parser with Zod, `/api/health` endpoint, Hono `AppType` export).
- Initialize `apps/web` skeleton with React 19, Vite 6, and official `@astryxdesign/core` + `@astryxdesign/cli` (`astryx init`).
- Establish Obsidian Diátaxis documentation vault (`Vexel-Docs/`) and `AGENTS.md`.

### Acceptance Gate
- [x] `bun install` resolves cleanly across all workspaces.
- [x] `bun run typecheck` passes with zero errors across `packages/shared`, `apps/api`, and `apps/web`.
- [x] `bun run lint` (`biome check`) passes cleanly.
- [x] `bun test` executes shared & API smoke tests cleanly.

---

## Phase 1: Core Backend (Dual-Dialect DB, Auth, Local Storage, Node CRUD)

### Scope
- Implement Drizzle schemas (`sqlite.ts` and `pg.ts`) + Repository seam (`user`, `session`, `node`, `settings`, `invite`) using explicit `db.select()` builders (no `db.query.*`).
- Implement startup auto-migration, SQLite WAL pragmas, persistent `APP_SECRET` generation, and default `system_settings` seeding.
- Implement `LocalDiskAdapter` (2-level sharded blobs, same-volume atomic temp rename, HTTP `Range` `206 Partial Content` streaming).
- Implement First-Run Setup (`GET /api/system/status`, `POST /api/setup` locked after first user), Argon2id local auth, `HttpOnly` session cookies with dynamic `COOKIE_SECURE`, CSRF `Origin` check, `requireAuth`, and sliding-window rate limiter.
- Implement `/api/nodes/*` CRUD: cursor-paginated folder listing + breadcrumbs, search, create folder, rename, move (with anti-circular Materialized Path check and atomic prefix rewrite), star, soft-delete to Trash, restore (with orphaned-parent root fallback), permanent delete (recursive blob cleanup + quota decrement), single-file download/inline stream (anti-XSS headers), and streaming multi-node ZIP archive (`fflate`).

### Acceptance Gate
- [x] Unit & integration tests (`bun test`) cover 100% of Auth setup lock, cross-user isolation (`403`/`404`), circular folder move rejection, atomic quota enforcement, HTTP Range slicing, and safe MIME headers.

---

## Phase 2: Resumable Uploads & Flagship File Workspace UI (Astryx)

### Scope
- Implement `/api/uploads/*` (`init`, `part`, `complete`, `DELETE` abort) + `upload.repo.ts` + hourly `housekeeping.job.ts` (expired sessions, stale active uploads, 30-day trash retention).
- Build `apps/web` routes using `@tanstack/react-router`, `@tanstack/react-query` (optimistic mutations for rename/star/move/trash), `zustand` (`selection`, `view`, `uploadQueue`), and `hc<AppType>` RPC client.
- Build pages strictly following the **Astryx workflow** (`astryx build` -> `astryx template` -> `astryx component`):
  - `/setup` (First-Run Admin Wizard), `/login`, `/register`.
  - `/drive` (`DriveLayout`, `Sidebar` with quota meter, `BreadcrumbBar`, virtualized `FileCanvas` Grid & List views via `@tanstack/react-virtual`, `@dnd-kit` drag-and-drop + OS folder drop, marquee selection, context menu, keyboard shortcuts).
  - `FloatingUploadQueue` (5 MB chunk slicing, 3 parallel chunks/file, 2 parallel files, exponential backoff retry, pause/resume/cancel).
  - `PreviewModal` (Image zoom/pan/next-prev, HTML5 Range video/audio player, PDF viewer, syntax-highlighted code/markdown preview).

### Acceptance Gate
- [ ] Uploading a >500 MB file chunks reliably without exceeding server RAM limits and supports pause/resume.
- [ ] Rendering 5,000+ nodes in Grid and List views maintains smooth 60 FPS scrolling.
- [ ] MP4 video seeking works instantaneously via `206 Partial Content`.
- [ ] Zero raw unstyled `<div>`/`<span>` or hardcoded hex/px values in Astryx UI views; passes `web-design-guidelines` accessibility audit.

---

## Phase 3: Capability Public Sharing & Cloud S3/R2 Adapters

### Scope
- Implement `/api/shares/*` (owner CRUD) and `/api/s/:token/*` (unauthenticated capability endpoints) with `requireShareAccess('VIEWER' | 'EDITOR')`.
- Enforce strict `ShareScope` ancestry check (`targetNode.path.startsWith(rootSharedNode.path)`), HMAC-signed password-unlock cookie, root-node delete/rename protection for `EDITOR` guests, and owner-attributed upload quota.
- Normalize guest upload `parentId === null` to `rootSharedNode.id` so guest uploads can never escape into the owner's private root drive.
- Build `/s/:token` frontend page reusing `FileCanvas`, `BreadcrumbBar`, `FloatingUploadQueue` (when `EDITOR`), and `PreviewModal`.
- Implement `S3CompatibleAdapter` (Cloudflare R2, AWS S3, Supabase Storage, MinIO) including Presigned GET/PUT Direct Transfer (`S3_DIRECT_TRANSFER=true`) and mandatory `HeadObject` actual-size verification on completion.
- Implement bounded in-process `ThumbnailService` (`sharp` -> `400x400` WebP at quality 78, concurrency default `2`).

### Acceptance Gate
- [x] Automated IDOR penetration suite against `/api/s/:token/*` (sibling node IDs, parent node IDs, root delete by `EDITOR`, forged share cookies, password rotation invalidation, oversized S3 presigned parts) fails 100% with `401`/`403`/`413`.
- [x] Full backend test suite passes on both **SQLite + LocalDisk** and **PostgreSQL (PGlite) + S3/MinIO/R2** contracts (`bun test`).
- [x] Bounded in-process `ThumbnailService` (`sharp`, 400×400 WebP q78, pixel-bomb & size caps, SVG excluded), hourly `HousekeepingJob` (expired sessions/invites/uploads + 30-day Trash retention), and `/api/admin/*` backend (`requireAdmin`, anti-lockout, session revocation, SMTP-free reset links, invites, settings) implemented and verified.
- [ ] Frontend Astryx UI (`/setup`, `/login`, `/register`, `/drive`, `/s/:token`, `/admin`).

---

## Phase 4: Admin Console & Single-Container Docker / CasaOS Packaging

### Scope
- Implement `/api/admin/*` (`requireAdmin`) and `/admin` UI: instance overview metrics, user management (quota, role, suspend), system settings (`registration_mode`, `default_quota_bytes`, `max_file_size_bytes`), invite token generator, and one-time password reset link generator (no SMTP required).
- Create multi-stage `docker/Dockerfile` (`oven/bun:1-slim`, non-root `vexel:1001`, multi-arch `linux/amd64` + `linux/arm64`, built-in `HEALTHCHECK`).
- Create `docker/docker-compose.yml` (with `x-casaos` app-store metadata) and `docker/docker-compose.cloud.yml`.
- Verify graceful `SIGTERM`/`SIGINT` shutdown (`PRAGMA wal_checkpoint(TRUNCATE)`).

### Acceptance Gate
- [ ] `docker compose up` boots cleanly on port `8080` from an empty `./data` directory into the `/setup` wizard.
- [ ] Container idle RSS memory stays `< 250 MB`.
- [ ] Restarting container under load preserves 100% SQLite WAL integrity.

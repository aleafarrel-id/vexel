---
title: Implementation Roadmap
description: Strict sequential phase execution plan and acceptance criteria for Vexel development.
type: explanation
quadrant: explanation
status: active
updated: 2026-12-06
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
> Work through these phases **strictly in order**. Complete and verify the backend phases before starting frontend implementation. Complete desktop UI/UX (Phase 4), **mobile & portrait UI/UX (Phase 5)**, and **codebase optimization plus full-stack frontend & backend unit/integration testing (Phase 6)** before running production **deployment (Phase 7)**. Do not treat backend completion as frontend completion.

> [!important] Status Definitions
> - **Implemented:** The behavior exists in checked-in source.
> - **Verified:** The phase's documented acceptance criteria have been exercised and passed.
> - A checked acceptance box means evidence exists for that exact criterion. Unit/contract tests do not imply live provider, browser-performance, or deployment validation.

### Current Repository Status

| Phase | Current status |
| :--- | :--- |
| 0 - Foundation | Implemented and verified. |
| 1 - Core backend | Implemented; automated acceptance tests are passing. |
| 2 - Upload backend | Implemented; automated upload and quota tests are passing. |
| 3 - Sharing, cloud, and admin backend | Implemented; automated security, repository, adapter, thumbnail, and admin tests are passing. S3 adapter tests use an in-memory S3-compatible server, not a live cloud provider. |
| 4 - Frontend UI/UX (Desktop & Core) | Implemented and verified in live Chrome E2E (`1440×900`): CRUD, shortcuts, DnD, previews, Settings RBAC/Theme, public shares, >500 MB (`520 MiB`) pause/resume soak (`74.5 -> 120.5 -> 84.6 MB` API RSS, HTTP `206` Range), and Chrome DevTools Performance Trace on `5,100` nodes (List: `24–36` DOM rows, INP `85 ms`; Grid: `40–65` DOM tiles, INP `185 ms`, CLS `0.00`). |
| 5 - Mobile & Portrait Touch UX | Implemented and verified in live Chrome mobile/touch emulation (`390×844` Phone Portrait and `768×1024` Tablet Portrait): zero horizontal overflow across `/login`, `/drive` (List & Tiles), `/drive?tab=shared`, `WorkspaceSettingsDialog`, `/s/:token`, and all `FilePreviewModal` previewers (`PNG`, `PDF`, `WAV`, `DOCX`, `MP4` `206`). Physical Android/iOS device checks remain in the Pre-Launch section. |
| 6 - Codebase optimization & full-stack testing | Implemented and verified. Deep-module & seam cleanup, Vite code-splitting, multi-container readiness (`job_locks`, atomic thumbnail claims, `/api/health/ready`, bounded in-memory LRU `ThumbnailCache`), security & dialect-isolation audit, Astryx purity check (`28 pass, fail: 0`), and full-stack frontend + backend `bun test` (`159 pass, 0 fail`) pass. |
| 7 - Production deployment & operations | Implemented and verified (`linux/amd64` Docker Engine `29.9.2`, image `461 MB`, non-root `uid=1001`, `read_only: true`). Single-container SQLite (`compose.yaml`): boots from empty volume serving `/setup`, idle memory `45.02 MiB` (`VmRSS 90.4 MiB`), graceful `SIGTERM` restart under load (`1.53s`) with `PRAGMA integrity_check = ok` and 10/10 files intact. Cloud stack (`docker/compose.cloud.yaml` with PostgreSQL 17 + RustFS 1.0.7): `S3_DIRECT_TRANSFER=true` presigned PUT/GET, `HeadObject` size verification, in-memory LRU WebP thumbnail (`private, max-age=31536000, immutable`), and `59.59 MiB` container memory all verified end-to-end. |

```mermaid
flowchart LR
    P0["Phase 0: Monorepo & Tooling"] --> P1["Phase 1: Core Backend & Local Storage"]
    P1 --> P2["Phase 2: Upload Backend"]
    P2 --> P3["Phase 3: Sharing, Cloud & Admin Backend"]
    P3 --> P4["Phase 4: Frontend UI/UX"]
    P4 --> P5["Phase 5: Mobile & Portrait Touch UX"]
    P5 --> P6["Phase 6: Optimization & Full-Stack Testing"]
    P6 --> P7["Phase 7: Production Deployment & Operations"]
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
- [x] Unit & integration tests (`bun test`) cover the setup lock, cross-user isolation (`403`/`404`), circular folder move rejection, atomic quota enforcement, HTTP Range slicing, and safe MIME headers.

---

## Phase 2: Resumable Upload Backend

### Scope
- Implement `/api/uploads/*` (`init`, `part`, `complete`, `DELETE` abort), persistent upload-session repositories, and hourly cleanup for expired sessions, stale uploads, and retained Trash.
- Validate the declared size during initialization, then measure the completed object and enforce the configured maximum size and quota using the actual size before creating the final file node. Exact equality between declared and actual size is not currently required.
- Stabilize and test the API contract before beginning its frontend consumer in Phase 4.

### Acceptance Gate
- [x] Automated tests cover multi-part owner and guest uploads, actual-size validation, quota race protection, and orphan cleanup.
- [x] Typecheck, lint, and the shared/API test suite pass for this repository snapshot.

---

## Phase 3: Sharing, Cloud Storage & Admin Backend

### Scope
- Implement `/api/shares/*` (owner CRUD) and `/api/s/:token/*` (unauthenticated capability endpoints) with `requireShareAccess('VIEWER' | 'EDITOR')`.
- Enforce strict `ShareScope` ancestry check (`targetNode.path.startsWith(rootSharedNode.path)`), HMAC-signed password-unlock cookie, root-node delete/rename protection for `EDITOR` guests, and owner-attributed upload quota.
- Normalize guest upload `parentId === null` to `rootSharedNode.id` so guest uploads can never escape into the owner's private root drive.
- Implement `S3CompatibleAdapter` (Cloudflare R2, AWS S3, Supabase Storage, MinIO) including Presigned GET/PUT Direct Transfer (`S3_DIRECT_TRANSFER=true`) and mandatory `HeadObject` actual-size verification on completion.
- Implement bounded in-process `ThumbnailService` (`sharp` -> `400x400` WebP at quality 78, concurrency default `2`).
- Implement `/api/admin/*` with admin authorization, anti-lockout protections, user/session administration, settings, invites, and password reset links.
- Stabilize and test these backend contracts before implementing share and admin pages in Phase 4.

### Acceptance Gate
- [x] Automated IDOR tests assert that sibling/parent escapes, root mutation, forged share cookies, password rotation, and oversized presigned parts are rejected with the expected `401`/`403`/`413` responses.
- [x] Repository contract tests pass on **SQLite** and **PostgreSQL (PGlite)**; S3 adapter tests exercise presigning and multipart behavior against an in-memory S3-compatible HTTP server (`bun test`).
- [x] Bounded in-process `ThumbnailService` (`sharp`, 400×400 WebP q78, pixel-bomb & size caps, SVG excluded), hourly `HousekeepingJob` (expired sessions/invites/uploads + 30-day Trash retention), and `/api/admin/*` backend (`requireAdmin`, anti-lockout, session revocation, SMTP-free reset links, invites, settings) implemented and verified.

---

## Phase 4: Frontend UI/UX (Astryx)

### Scope
- Build the frontend only after Phases 1–3 backend contracts and their acceptance gates are stable.
- Complete `/setup`, `/login`, `/register`, and `/reset-password` flows and connect the authenticated `/drive` UI to the existing API.
- Build file and folder browsing, search, breadcrumbs, selection, **Optimistic UI with automatic rollback** (`rename`, batch `star`, `move`, `trash`, `restore`, `delete`, share/guest/settings mutations), **keyboard shortcuts** (`Enter`, `Space`, `F2`, `Ctrl/Cmd + C`, `Ctrl/Cmd + X`, `Delete`/`Backspace`, `Ctrl/Cmd + A`, `Escape`, `/`, `S`, `Shift + N`), **internal drag-and-drop** onto folders and breadcrumbs, and Grid/List views.
- Build the resumable upload queue, public share pages and owner share controls, previews (including selectable PDF text, custom audio player, custom video player with browser-extracted poster thumbnails, and read-only Office `.docx`/`.xlsx`/`.pptx` previews via client-side `@silurus/ooxml` WASM/Canvas with worker `ImageBitmap` thumbnails and auto-activated initial worksheet), and admin console using the Astryx workflow described in [[UI-UX-and-Astryx-Design-System]].
- Build one shared Settings dialog (`WorkspaceSettingsDialog`) for all authenticated users, including admins, with searchable settings navigation and a content pane. Put the theme preference under Appearance and keep it out of the Drive toolbar; an unset preference defaults to System.
- Consolidate all Admin management (`Overview` with time-series activity chart, `Workspace` settings including S3/R2 storage plan capacity, `Users`, and `Invites`) inside the role-gated **Administration** section of `WorkspaceSettingsDialog` without hiding shared user settings from admins. A separate full-page `/admin` route is **not** required; all `/api/admin/*` endpoints remain strictly protected by `requireAuth` + `requireAdmin`.

### Acceptance Gate
- [x] Users can browse and manage drive files through the UI (including keyboard shortcuts and internal drag-and-drop onto folders/breadcrumbs); errors, loading, empty, and populated states are handled.
- [x] Uploading a >500 MB file chunks reliably and supports pause/resume without buffering the full file in the API. *(Verified live: 520 MiB / 104×5 MiB pause at 260 MiB & resume in 5.93s; API RSS 74.5 → 120.5 peak → 84.6 MB.)*
- [x] Rendering 5,000+ nodes in Grid and List views meets the smooth-scrolling target in a measured browser test. *(Verified live in Chrome DevTools Performance Trace on 5,100 nodes: List virtualized to 24–36 DOM rows with INP 85 ms; Grid virtualized to 40–65 DOM tiles with INP 185 ms and CLS 0.00.)*
- [x] MP4 seeking uses the existing HTTP `Range` behavior.
- [x] The shared Settings dialog is available to regular users and admins; only admins see its **Administration** section (`Overview`, `Workspace`, `Users`, `Invites`), and non-admin access to `/api/admin/*` is rejected with `403 FORBIDDEN`.
- [x] Theme preference is available under Settings → Appearance and follows the system theme when no explicit preference is saved.
- [x] UI passes the Astryx built-output and accessibility checks; public-share and admin flows are covered by browser-level tests.

---

## Phase 5: Mobile & Portrait Touch UX Optimization

### Scope
- Complete responsive mobile and portrait tablet UI/UX **before** final codebase optimization and production deployment.
- Implement the responsive breakpoints, safe-area (`100dvh`, `env(safe-area-inset-*)`) rules, and touch-first ergonomics defined in [[Mobile-and-Portrait-UI-UX]].
- Adapt `DriveWorkspaceShell`, `DriveSidebar`, `DriveSelectionBar`, and `UploadQueueCard` for Phone Portrait (`< 640px` bottom navigation + slide-over account/storage drawer + expandable search) and Portrait Tablet (`640px - 1023px` slide-over drawer).
- Refactor `DriveFileList` and `DriveTileGrid` for portrait viewports (compact 2-line file rows on `< 640px`, 2-column portrait tile grid, `>= 44×44px` coarse-pointer hit targets, tap-to-open vs. checkbox/long-press multi-select, and disabling marquee/DnD drag on touch pointers).
- Adapt `ShareDialog`, `FolderPickerDialog`, `WorkspaceSettingsDialog` (collapsible top tab switcher on `< 768px`), `/s/:token` public share pages, and `FilePreviewModal` (pinch-to-zoom, swipe navigation, `playsInline` video, and collapsed-by-default PDF/Office thumbnail rails on `< 768px`).

### Acceptance Gate
- [x] Zero horizontal page overflow (`scrollWidth <= innerWidth`) across `/login`, `/drive` (List & Tiles), `/drive?tab=shared`, `/s/:token`, and `WorkspaceSettingsDialog` at `390×844` (Phone Portrait) and `768×1024` (Tablet Portrait) in a live browser E2E run.
- [x] All interactive touch controls satisfy `>= 44×44px` hit areas under `@media (pointer: coarse)` without breaking desktop hover/keyboard selection.
- [x] Touch vertical scrolling at `390×844` never triggers accidental drag-and-drop or marquee selection.
- [x] `FilePreviewModal` renders images, PDFs, range-streamed video/audio, and Office previews cleanly at `390×844`.
- [x] All workspace gates (`bun run lint`, `bun run typecheck`, `bun test`, `bun run build`, and `bunx --cwd apps/web astryx doctor --built .`) pass with zero errors.

---

## Phase 6: Codebase Optimization & Full-Stack Testing (Frontend + Backend)

### Scope
- Perform whole-codebase optimization and comprehensive frontend + backend unit/integration testing **before** any production deployment.
- **Deep-Module & Seam Cleanup:** Audit `apps/api`, `apps/web`, and `packages/shared` for duplicated logic, oversized components/services, and leaky module boundaries; extract focused helpers and enforce narrow, well-typed interfaces without speculative over-engineering.
- **Frontend Bundle & Render Performance:** Optimize Vite code-splitting/chunk sizes, eliminate unnecessary React re-renders (including native CSS Grid for `<= 120` tile items and `memo(DriveTileCard)`), verify TanStack Query cache keys and invalidation scopes, and confirm 60 FPS virtualization under large node sets.
- **Backend & Database Efficiency:** Review SQL query plans and composite index usage across SQLite WAL and PostgreSQL, ensure stream-first I/O with zero full-file buffering, and keep telemetry clean (`pino` structured logs only).
- **Full-Stack Unit & Integration Testing (Frontend + Backend):** Execute and verify the entire `bun test` suite covering shared contracts (`packages/shared`), backend API/security/repository dual-dialect suites (`apps/api`), and frontend component/helper/layout suites (`apps/web`).
- **Security & Design System Hardening:** Re-audit trust boundaries (`owner_id`, `ShareScope`, `Origin` CSRF checks, safe MIME disposition, atomic quota SQL) and resolve Astryx purity/accessibility warnings where practical.

### Acceptance Gate
- [x] Full-stack frontend and backend unit/integration test suites (`bun test`) pass with zero failures across `packages/shared`, `apps/api`, and `apps/web`.
- [x] All modules across `apps/api`, `apps/web`, and `packages/shared` pass `bun run lint`, `bun run typecheck`, and `bun run build` with zero errors.
- [x] `bunx --cwd apps/web astryx doctor --built .` reports zero failures (`fail: 0`) and clean component/token usage.
- [x] Security audit checks (`[[Security-Audit-and-Verification]]`) and frontend chunk/render budgets are verified after optimization refactors.

---

## Pre-Launch Mobile, Performance & Real-Device Review

> [!note] Audit Baseline (2026-12-05)
> The items below capture the pre-launch mobile UX, bundle/render performance, and real-device testing checklist, reconciled against the current repository state.

### 1. Mobile Interaction, Viewport & WASM Memory
- [x] **Disable desktop-only interactions on touch devices:** `use-marquee-selection.ts` ignores `pointerType === "touch"`, `@media (hover: none), (pointer: coarse)` adapts touch targets and disables hover-only affordances in `drive-browser.css`, desktop `@dnd-kit/core` (`DriveDndRuntime.tsx`) and global keyboard shortcuts (`DriveDesktopKeyboardShortcuts.tsx`) are lazy-loaded exclusively on fine-pointer desktop viewports (zero bytes downloaded on touch/compact devices), and mobile overlays (`DriveMobileNavDrawer`, `DriveDetailsOverlay`, `WorkspaceSettingsDialog`, `ShareDialog`, `FolderPickerDialog`) use lazy `Drawer` / `BottomSheet` containers instead of clipped floating modals.
- [x] **Use `100dvh` and safe-area insets:** `drive-browser.css`, `auth.css`, `settings-dialog.css`, `file-preview.css`, `upload-queue.css`, and `feedback.css` use `100dvh` and `env(safe-area-inset-bottom, 0px)` for the bottom navigation bar, toast viewport, and floating upload tray.
- [x] **Lazy-load Office WASM & clean up on modal close:** `FilePreviewModal.tsx` lazy-loads all previewers (`ImagePreview`, `TextPreview`, `PdfPreview`, `DocxPreview`, `XlsxPreview`, `PptxPreview`, `VideoPreview`, and `AudioPreview`) via `React.lazy()` + `Suspense`; `TextPreview` lazy-loads `prismjs`, `react-markdown`, and `mermaid` on demand; Office/PDF viewers invoke `.destroy()` on unmount.
- [x] **Verify portrait `/s/:token` Public Share ergonomics:** Audited `PublicShareWorkspace.tsx` at `360×800` and `390×844` (3× DPR touch emulation) across password gate, unlocked single-file card (fixed `width={440}` overflow -> `max-width: min(440px, 100%)`), 3-level long-name `EDITOR` breadcrumbs, guest folder creation, `.HEIC` fallback, and previewers with zero horizontal overflow and zero console errors/warnings; also enforced the `1.5×` mobile canvas DPR cap in `DocxPreview`, `PptxPreview`, and `PdfPageSlot` and verified 5 consecutive WASM DOCX open/close cycles.

### 2. Pre-Launch Code Optimization Priorities
- [x] **Feature, vendor & CSS code-splitting in Vite:** `apps/web/vite.config.ts` splits core runtime chunks (`vendor-react`, `vendor-tanstack`, `vendor-stylex-theme`), while `packages/shared` exposes a zero-Zod `@vexel/shared/core` subpath so `zod` only loads on the 4 lazy auth form routes (`LoginPage`, `RegisterPage`, `ResetPasswordPage`, `SetupPage`). Initial boot (`index.js` + preloads) excludes `zod`, `upload-engine`, `video-thumbnail`, and `RouteFeedback` error shells; desktop-only capabilities (`DriveDndRuntime`, `DriveDesktopKeyboardShortcuts`), mobile drawer/sidebar (`DriveMobileNavDrawer`, `DriveSidebar` via `drive-sidebar-loader.ts`), CRUD dialogs (`DriveDialogs`), heavy previewers (`ImagePreview`, `TextPreview`, `PdfPreview`, Office WASM viewers, `VideoPreview`, `AudioPreview`, `MarkdownRenderedPane`, `MermaidDiagramBlock`), secondary views/modals (`DriveTileGrid`, `DriveDetailsPane`, `UploadQueueCard`, `WorkspaceSettingsDialog` + all 8 settings panels including `AdminOverviewPanel`/`StorageActivityChart`, `ShareDialog`, `SharedLinksView`, `FolderPickerDialog`), and feature/modal stylesheets (`auth.css`, `drive-details.css`, `folder-picker.css`, `share-workspace.css`, `file-preview.css`, `settings-dialog.css`, `upload-queue.css`) are code-split on demand.
- [x] **Parallel route bootstrap & zero-CLS desktop shell:** `router.tsx` runs `systemStatusOptions` and `meQueryOptions` in parallel (`Promise.all`) inside `beforeLoad`, prefetches the active `/api/nodes` list and `/api/system/storage` in `driveRoute.loader` alongside lazy shell downloads, and caches `DriveSidebar` synchronously via `drive-sidebar-loader.ts` before desktop mount so `#astryx-app-shell-main` never shifts on initial paint.
- [x] **Lazy decoding & bounded LRU cache for media grid thumbnails:** `memo(NodePreview)` sets `loading="lazy"` and `decoding="async"` on thumbnail `<img>` elements inside fixed-aspect containers, shares a single module-level `IntersectionObserver` across all un-thumbnailed videos, dynamically imports `video-thumbnail.ts` only on viewport intersection (with a bounded `64`-entry LRU object-URL cache that revokes evicted blobs), and skips background video poster extraction when `navigator.connection.saveData` is enabled.
- [x] **Isolate high-frequency re-renders & mobile GPU/DPR load:** `DriveSearchInput.tsx` isolates per-keystroke search state and 220 ms debounce locally so typing never re-renders `DriveWorkspaceShell.tsx`; `use-drive-selection.ts` stores `anchorId` and `items` in refs so selection callbacks stay referentially stable across clicks (preserving `memo(DriveTileCard)`, `memo(DriveTileGrid)`, and `DriveFileList` table plugin identity); `DriveTileGrid.tsx` and `DriveFileList.tsx` use `hasSelectionRef` to prevent 0-to-1 selection fan-out, apply phone virtualization thresholds (`LIST_PHONE_VIRTUALIZE_THRESHOLD = 28`, `TILE_PHONE_VIRTUALIZE_THRESHOLD = 24`) with scroll containment (`overscroll-behavior: contain`, `overflow-anchor: none`, `contain: layout style`), hoist default empty arrays, and never load `@dnd-kit/core` on touch/compact devices. `MobileCreateFab` disables its full-screen `backdrop-filter` GPU layer while closed; `useToggleStarNodes` bounds batch PATCH concurrency to `6`; `DriveWorkspaceShell.tsx` and `PublicShareWorkspace.tsx` subscribe narrowly to `useUploadStore((s) => s.tasks.length > 0)` and `useDownloadStore((s) => s.tasks.length > 0)` before mounting the unified floating transfer tray (`LazyUploadQueueCard`), which streams ZIP archive downloads via `download-engine.ts` with throttled (`120 ms`) live byte/speed progress and `AbortController` cancellation, sticky-mount lazy dialogs/drawers only on first open, and mobile previewers (`DocxPreview`, `PptxPreview`, `PdfPageSlot`, `PdfPreview`) cap canvas `dpr` at `1.5`, `overscan: 1`, and reduced `rootMargin` below `640px`.
- [x] **Post-v1.0 codebase maintainability splitting:** Decomposed oversized backend and frontend modules while preserving all public seams, CSS cascade order, and lazy chunk boundaries: `node.repo.ts` (`node.repo.types.ts` + `node.sqlite.repo.ts` + `node.pg.repo.ts`), `user.repo.ts` (`user.repo.types.ts` + `user.sqlite.repo.ts` + `user.pg.repo.ts`), `node.service.ts` (`archive-zip.ts` + `node-copy.ts`), `DriveWorkspaceShell.tsx` (`use-drive-actions.ts` + `DriveToolbarHeader.tsx` + `DriveWorkspaceOverlays.tsx`), `DriveFileList.tsx` (`DriveFileListSkeleton.tsx` + `use-drive-file-columns.tsx`), and `drive-browser.css` (`drive-browser.css` + `share-workspace.css` + `folder-picker.css` + `drive-details.css` + `drive-mobile.css`).

### 3. Real-Device Acceptance Scenarios (Chrome Android & Safari iOS)
Before public announcement, verify these four scenarios on physical **Chrome Android** and **Safari iOS** devices (in addition to DevTools emulation):
- [ ] Multi-photo upload from the device gallery (including high-resolution photos and iOS `.HEIC` assets).
- [ ] MP4 video duration seeking via HTTP `206 Partial Content`.
- [ ] Repeatedly opening and closing larger (`> 5–10 MB`) WASM Office documents on Safari iOS without tab memory reloads.
- [ ] File downloads and password-protected `/s/:token` public share links inside mobile in-app browsers (WhatsApp / Instagram).

---

## Phase 7: Production Deployment & Operations

### Scope
- Proceed to production deployment **only after** Phases 5 and 6 acceptance gates are green.
- Maintain and verify the existing multi-stage `docker/Dockerfile`, root `compose.yaml`, and `docker/compose.cloud.yaml`; do not recreate files that already exist.
- Verify the single-container SQLite/local deployment and the PostgreSQL/MinIO Compose stack from clean, explicitly prepared test data.
- Verify graceful `SIGTERM`/`SIGINT` shutdown and SQLite WAL checkpoint behavior.
- Confirm supported image architectures and measure resource targets before documenting them as achieved.

### Acceptance Gate
- [x] `docker compose up` boots cleanly on port `8080` from an empty test data volume and serves the `/setup` wizard. *(Verified on `compose.yaml` with isolated empty volume: `needsSetup: true`, `/setup` `200 OK`, `/api/health` & `/api/health/ready` `200 OK`, non-root `uid=1001(vexel)`.)*
- [x] Container idle RSS memory is measured and stays below the documented target. *(Measured `45.02 MiB` Docker MemUsage / `90.4 MiB` `VmRSS` on single-container SQLite; `59.59 MiB` on Cloud PostgreSQL + RustFS.)*
- [x] Restarting the container under load preserves SQLite integrity and completes the WAL checkpoint. *(Verified `SIGTERM` restart during 10 concurrent uploads: `1.53s` restart, graceful drain logged, `PRAGMA integrity_check = ok`, 10/10 files verified byte-for-byte.)*
- [x] The cloud Compose stack passes an end-to-end upload/download smoke test against its PostgreSQL and MinIO services. *(Verified `docker/compose.cloud.yaml` against PostgreSQL 17 + RustFS 1.0.7 S3: direct presigned PUT upload, `HeadObject` actual-size check, `302` presigned GET download, and `READY` WebP thumbnail with `private, max-age=31536000, immutable` on `read_only: true` container.)*

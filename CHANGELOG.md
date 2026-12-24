# Changelog

All notable changes to Vexel are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.5.0] - 2026-12-24

### Added
- Database-backed persistent rate limiting (`rate_limit_buckets`, SQLite & PostgreSQL with RLS + hourly housekeeping purge) shared across multi-container replicas without Redis for auth, setup, password reset, account deletion, and share unlock routes.
- Lightweight observability: `X-Request-Id` response correlation, low-overhead `ACCESS_LOG_MODE=errors-and-slow` structured logging (redacting `/api/s/:token`), and O(1)-memory `GET /api/metrics` Prometheus endpoint gated by `ADMIN` session or `METRICS_TOKEN`.
- Real infrastructure CI integration suite (`real-infra.integration.test.ts` + GitHub Actions `postgres:17.4-alpine` & `rustfs:1.0.7` service job) testing live PostgreSQL migrations, S3 Range/Multipart/Presigned transfers, Archive Preview, natural sort, and multi-replica rate limits.

### Fixed
- Eliminated login account-lockout DoS by replacing the hard global per-email 429 bucket with a failure-tracked `(IP + email)` cap (reset on clean login) plus bounded progressive backoff for distributed multi-IP credential stuffing.

### Changed
- Moved `@astryxdesign/cli` from `dependencies` to `devDependencies` in `@vexel/web`, eliminating transitive dev-tool audit findings from the production dependency tree.
- Aligned workspace `package.json` versions with release tags and recompiled `vexel-blue` theme outputs in sync.
- Added `SECURITY.md`, `CHANGELOG.md`, `.github/dependabot.yml`, production `bun audit --prod --audit-level=high` CI gating, and explicit Node heap headroom for web builds.

## [1.4.4] - 2026-12-23

### Fixed
- Implemented natural numeric sorting (`Tugas 2` before `Tugas 10`) across SQLite, PostgreSQL (`WITH ORDINALITY`), cursor pagination, search, owner Shares view, and Public Share folders without requiring database migrations.

## [1.4.3] - 2026-12-14

### Fixed
- Added IBM CP437 legacy ZIP filename decoding, macOS Unicode `NFD` normalization, Data Descriptor (bit 3) test coverage, and `__MACOSX/` metadata hiding in Archive Preview.
- Fixed Public Share **Download all** button to download the active subfolder instead of always downloading the shared root folder.
- Fixed List View icon column alignment and width when selection is disabled (`Can view` shares without download permission).

### Changed
- Extracted `ArchiveEntryRow`, `ArchivePreviewErrorCard`, and `GuestSelectionBar` into dedicated modules.
- Updated `.env.example`, `compose.yaml`, `docker/compose.cloud.yaml`, `README.md`, and `Vexel-Docs/` references for PostgreSQL TLS (`DB_SSL=verify-full`, `DB_SSL_CA_PATH`), `TRUST_CLOUDFLARE`, and archive security controls.

## [1.4.2] - 2026-12-14

### Added
- Public Share keyboard navigation, marquee selection gated by `allowDownload`, and smart `Ctrl/Cmd + Alt + D` download shortcut.
- UTC timestamped filenames for multi-item ZIP archive downloads.

### Fixed
- Tightened media preview download guards when `allowDownload` is disabled.
- Polished breadcrumb focus rings, overflow folder icons, skip-link accessibility, and selection toolbar states.

## [1.4.1] - 2026-12-14

### Added
- One-click Copy button in text/code previews with HTTP LAN clipboard fallback.

### Fixed
- Prevented native browser context menu leakage in Drive/Share canvases while preserving text selection inside document/PDF previews.

## [1.4.0] - 2026-12-14

### Added
- Stateless **Archive Preview & Single-File Streaming** for `.zip`/ZIP64 (zero-download Range reads) and hardened `.rar` (RAR4/RAR5 via checksum-verified `7zz`) with Admin Settings controls.
- GitHub Actions PR/push CI gate with SHA-pinned actions.

### Fixed
- Completed Wave 1 & Wave 2 full-codebase security, concurrency, database, and frontend audits (`001`–`016`), including PostgreSQL TLS verification, atomic delete/quota/admin locks, pending upload quota caps, local orphan sweeps, Unicode cursor pagination, and frontend preview/session hygiene.

## [1.3.0] - 2026-12-06

### Added
- Multi-container HA readiness without Redis (`job_locks` leases, atomic single-read thumbnail claims, `/api/health/ready` draining, graceful `SIGTERM`/`SIGINT` shutdown).
- Live streaming ZIP download progress card and mobile Public Share UX.
- Subsequent `1.3.1`–`1.3.4` patches delivered mobile Astryx settings, 120 FPS marquee selection, mobile create FAB, WCAG 2.1 AA polish, and security remediations.

## [1.2.0] - 2026-12-06

### Added
- In-app Office (`.docx`, `.xlsx`, `.pptx`), PDF, video/audio Range streaming, and browser-extracted WebP video poster previews.

## [1.1.0] - 2026-12-05

### Added
- Sharing UI, unified Settings & Administration console, storage plans, internal drag-and-drop, and desktop keyboard shortcuts.

## [1.0.0] - 2026-12-04

### Added
- Initial release of Vexel: dual-dialect Drizzle ORM (SQLite WAL + PostgreSQL), pluggable storage (Sharded Local Disk + S3/R2 Direct Transfer), resumable chunked uploads, Sharp WebP thumbnails, and Astryx UI.

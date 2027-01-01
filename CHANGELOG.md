# Changelog

All notable changes to Vexel are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.7.1] - 2027-01-01

### Security
- Re-verified share existence, `EDITOR` permission, and expiry inside `UploadService.completeUpload` immediately before committing guest files (closing a mid-assembly revocation/downgrade race) and enforced `NODE_OUT_OF_SHARE_SCOPE` when `deleteGuestNode` finds `trashedCount === 0`.

### Fixed
- Fixed `HEAD /api/admin/backups/:name` permanently leaking `activeDownloads` refcounts and file stream readers by adding `statDownload()` (returning headers without opening a stream or incrementing `activeDownloads`).
- Deferred `pre-restore` snapshot pruning in `SqliteBackupManager.scheduleRestore` until after staging `copyFileSync` so restoring the oldest `pre-restore` snapshot never deletes the target file before it is copied; included `-wal` file size in backup disk headroom checks.
- Hardened `UploadService.completeUpload` post-commit thumbnail enqueue outside the orphan-blob cleanup catch and aborted provider multipart parts when `!canReopen`.
- Fixed `DriveTileCard` `onDoubleClick` ignoring interactive targets (`CheckboxInput`) and coarse-pointer multi-select taps, made `MiddleTruncateName` code-point-safe for 4-byte emoji/CJK characters and long dotted filenames, and replaced raw `window.history.replaceState` calls in `RegisterPage` and `ResetPasswordPage` with TanStack `navigate({ replace: true })` so router history indices stay intact.

### Improved
- Upgraded mobile navigation and touch feel to behave natively across Private Drive and Public Share:
  - Fixed file preview Back-reopen loop using TanStack Router native `HistoryState` (`vexelPreviewPushed` + `flush()` + double-tap guard) with safe `replace: true` fallback for cold-loaded `?preview=` links, plus a `24px` edge-swipe margin in `FilePreviewModal` so image swiping never conflicts with OS back gestures.
  - Adopted Home-Rooted Single-Top Secondary Tabs (`My Files` as Home; `Starred`/`Shared`/`Trash` replace each other so one Back press returns directly to `My Files`) and added a custom in-app Astryx **Leave Vexel?** confirmation dialog (`role="alertdialog"`, `useMobileExitGuard` gated on `isCoarsePointer` and `!canGoBack()`, `Stay` primary auto-focused using `router.history.forward()`, transfer-aware warning with `beforeunload` suppression, non-modal toast fallback for fresh tabs / standalone PWAs, and BFCache `pageshow` sync).
  - Added Flutter `RefreshIndicator`-style mobile **Pull-to-Refresh** (`PullToRefreshSurface`) dropping a `44x44px` circular floating indicator from the top of the screen (`env(safe-area-inset-top)`, single clockwise `RotateRightIcon` -> Astryx `<Spinner size="md" aria-label="Refreshing" />` with zero visible text, multi-touch reset, unmount cleanup, and `overscroll-behavior-y: contain`; desktop unchanged).
  - Suppressed separate text-button tap/press/underline feedback on `(pointer: coarse)` touch devices while keeping Desktop (`pointer: fine`) 100% identical, added scroll-safe whole-row/whole-tile Astryx `usePressFeedback()` tints, fixed touch multi-select filename taps so they toggle selection instead of opening items, added `-webkit-touch-callout: none` on touch rows/tiles/thumbnails, and added `VisuallyHidden` full-name announcement in `MiddleTruncateName`.

## [1.7.0] - 2027-01-01

### Added
- Dedicated **Administration -> Backups** settings page (`AdminBackupsPanel` + `RestoreBackupDialog`) and `SqliteBackupManager` deep module supporting manual `Back up now`, snapshot listing/download/deletion, streamed `.sqlite` upload validation (`PRAGMA trusted_schema = OFF`, `PRAGMA integrity_check(10)`, migration downgrade guard, active-admin anti-lockout), and password-confirmed **Staged Atomic Restore-on-Restart** (with automatic `pre-restore` safety snapshots, drain-window write protection, boot-time crash recovery, and `admin.backup.*` audit events), plus `Managed externally` PostgreSQL copyable `pg_dump`/`pg_restore` guidance.
- SQLite online backup integrity verification (`PRAGMA quick_check` before atomic publish and retention pruning), Prometheus backup gauges (`vexel_sqlite_backup_last_timestamp_seconds`, `vexel_sqlite_backup_last_ok`), and comprehensive `Vexel-Docs/02-How-To-Guides/Backup-and-Restore.md` guide covering Homelab, Cloud/Multi-Replica, S3 vs R2 tradeoffs, and restore drills.

### Security
- Closed a cross-user IDOR in `ShareService.revokeShare`: ownership is now verified before claiming active guest `EDITOR` upload sessions, and `claimActiveByShareId` is explicitly scoped by `ownerId`.
- Hardened `consumePasswordReset` on both SQLite and PostgreSQL to atomically require `users.is_active = true`, preventing suspended accounts from resetting passwords or burning reset tokens.
- Stripped internal `{ nonReopenable: true }` metadata from serialized API error `details` responses in `createErrorHandler`.

### Fixed
- Added `stop_grace_period: 20s` to `compose.yaml` and `docker/compose.cloud.yaml` so graceful shutdown (`SHUTDOWN_TIMEOUT_MS=15000`), `job_locks` release, WAL checkpointing, and staged SQLite restores finish cleanly before Docker sends `SIGKILL`.
- Fenced `ThumbnailService.runJob` updates with `onlyFromStatuses: ["PROCESSING"]` and `expectedAttempts` so stalled replicas cannot overwrite a newer replica's completion or client-uploaded poster frame.
- Hardened `s3-init` in `docker/compose.cloud.yaml` with retries, `404`-only bucket creation, `BucketAlreadyOwnedByYou` (`409`) tolerance, `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`.
- Fixed multi-replica observability & clock consistency: bound `instanceId` and ISO-8601 UTC `time` (`pino.stdTimeFunctions.isoTime`) on all API/audit/access/job logs, wired `logger` into `NodeService`, used PostgreSQL `clock_timestamp()` in `job_locks` leases, guarded `HousekeepingJob` against lost lease renewals, emitted UTC `mtime` on streamed ZIP DOS headers, set `TZ=UTC` for `7zz` RAR inspection, and prevented backward clock jumps / future snapshot timestamps from stalling SQLite auto-backups.
- Preserved live DB rows on failed `copyNodesSubtree` rollbacks (never deleting `writtenStorageKeys` if DB rollback fails) and added `NoSuchUpload` recognition to `S3CompatibleAdapter`.
- Fixed frontend state & keyboard edge cases: synchronous upload/download store cleanup + session epoch guard on logout/login, `Boolean(currentUser)` query gating in `DriveWorkspaceShell` (eliminating stray post-logout `401 GET /api/nodes`), modifier-key guard in `FilePreviewModal` (`Shift+Arrow` text selection & `Alt/Cmd+Arrow` navigation), immediate shortcut detach during `AudioPreview`/`VideoPreview` close fade, `AdminOverviewPanel` error banner + >50 member count indicators, `DriveSearchInput` desktop/mobile breakpoint sync, and hoisted `Intl.DateTimeFormat` in `share-form.ts`.

### Changed
- Added bounded Docker `json-file` log rotation (`max-size: "10m"`, `max-file: "5"`) and observability env passthrough (`LOG_LEVEL`, `ACCESS_LOG_MODE`, `METRICS_TOKEN`, `SHUTDOWN_TIMEOUT_MS`) to `compose.yaml` and `docker/compose.cloud.yaml`.

## [1.6.1] - 2027-01-01

### Fixed
- Attributed `auth.password_reset` audit log events with `targetId` (the affected account's UUIDv7, correlating 1:1 with `admin.password_reset_issued`) while preserving zero secret/token leakage.
- Clarified Public Share UI copy and reference docs so `Allow downloads` (OFF) accurately notes that supported files remain previewable in the browser and `View & download limit` accurately explains that previews and downloads both count toward the limit.
- Added explicit direct-exposure `TRUST_PROXY` warnings in `.env.example`, `compose.yaml`, and homelab deployment docs, logged `trustProxy`/`trustCloudflare` in startup telemetry, and corrected stale forwarded-header precedence notes in `Security-and-Access-Control.md`.

## [1.6.0] - 2026-12-25

> **Upgrade Note (Backup Recommended):** Migration `0007_active_sibling_uniqueness` enforces database-level case-insensitive active sibling uniqueness (`name_lower` + partial unique indexes) on both SQLite and PostgreSQL. Any pre-existing active duplicate filenames within the same folder (including case-only collisions such as `Report.pdf` and `report.pdf`) are automatically renamed with a unique suffix during migration. Back up your database before upgrading.

### Added
- Lightweight structured `pino` security & mutation audit logging (`audit: true`) covering authentication, admin actions, share lifecycle, destructive node operations (trash, restore, permanent delete, empty trash), and guest `EDITOR` mutations - zero database overhead and zero secret/token leakage.
- Global OS file-drop navigation guard preventing accidental browser `file://` navigation outside active upload dropzones, plus full OS drag-and-drop folder/file upload parity for Public Share `EDITOR` links.
- Empty dropped folder creation, OS metadata junk filtering (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`), bounded traversal caps, and priority-ordered upload queue rendering.

### Security
- Prevented `HEAD` requests on `/content`, `/thumbnail`, and `/archive-extract` from opening storage streams, leaking extraction semaphores, minting S3 presigned `GetObject` URLs (closing a `maxDownloads` bypass on S3 direct-transfer), or burning share download limits.
- Isolated guest `EDITOR` pending upload reservations and concurrency caps from owner/workspace uploads, and automatically aborted active uploads on `EDITOR -> VIEWER` downgrade, share revocation, folder trash, and guest deletion.
- Hardened `sanitizeNodeName()` across backend and frontend dialogs to reject unpaired UTF-16 surrogates, Unicode BiDi overrides, C1 controls, trailing dots, and Windows-illegal/reserved device names (`CON`, `NUL`, `COM1`, etc.).
- Hardened `HousekeepingJob` expired-trash purges with atomic `requireTrashed` + `deletedBeforeMs` guards so concurrently restored active folders can never be purged.

### Fixed
- Aligned Trash visibility and permanent deletion with enterprise independent-deletion semantics (`trash_parent.deleted_at <= nodes.deleted_at`): items trashed prior to their parent folder remain independently visible and restorable to Root (`My Files`) in Trash, and permanently deleting the parent detaches rather than silently destroying earlier-trashed descendants.
- Enforced unified per-owner transactional tree serialization (`createFolderAtomic`, `insertFileNodeWithQuota`, `renameNodeAtomic`, `moveSubtrees`, `trashSubtrees`, `restoreSubtrees`, `permanentlyDeleteSubtrees`), SQLite Unicode `name_lower` startup sync, and same-millisecond restore descendant disambiguation.
- Added atomic copy limits, concurrency caps, and best-effort mid-copy partial rollback; hardened batch ZIP empty-folder preservation, case-insensitive archive name disambiguation, RAR symlink/duplicate blocking, and `LocalDiskAdapter`/`S3CompatibleAdapter` missing-upload `404` mapping.
- Fixed `FolderPickerDialog` self/descendant destination guards, disabled selected rows, error states, and `409` recovery; added inline `sanitizeNodeName` validation, generation-guarded optimistic rollbacks, honest paginated `Ctrl+A` labels, Starred `Delete` shortcut blocking, virtualized `Home`/`End` scrolling, `<a download>` single-file downloads (preventing `beforeunload` prompts during paused uploads), and orphaned `?preview` URL cleanup.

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

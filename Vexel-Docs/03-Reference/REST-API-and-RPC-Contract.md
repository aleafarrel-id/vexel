---
title: REST API & Hono RPC Contract
description: Complete endpoint specification, request/response contracts, error codes, and pagination rules for Vexel API.
type: reference
quadrant: reference
status: active
updated: 2026-12-03
tags:
  - vexel/reference
  - vexel/api
aliases:
  - API Specification
  - REST API
  - Hono RPC
related:
  - "[[00-Home]]"
  - "[[ADR-0003-Single-Container-Bun-Hono-RPC]]"
  - "[[Security-and-Access-Control]]"
---

# REST API & Hono RPC Contract

## 1. Standard Response & Error Envelope

All error responses return an appropriate HTTP status (`400`, `401`, `403`, `404`, `409`, `410`, `413`, `429`, `500`) with a deterministic machine-readable `code`:

```json
{
  "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Storage quota exceeded. Free up space or contact your administrator.",
    "details": {}
  }
}
```

### Canonical Error Codes (`packages/shared/src/errors.ts`)
- **System / Setup:** `SETUP_ALREADY_COMPLETED` (`403`), `SETUP_REQUIRED` (`403`), `VALIDATION_ERROR` (`400`), `RATE_LIMITED` (`429`), `INTERNAL_ERROR` (`500`)
- **Auth:** `INVALID_CREDENTIALS` (`401`), `UNAUTHORIZED` (`401`), `ACCOUNT_SUSPENDED` (`403`), `FORBIDDEN` (`403`), `CSRF_ORIGIN_MISMATCH` (`403`), `REGISTRATION_CLOSED` (`403`), `INVALID_INVITE_TOKEN` (`400`)
- **Nodes & Quota:** `NODE_NOT_FOUND` (`404`), `NAME_CONFLICT` (`409`), `INVALID_NODE_MOVE` (`400`), `QUOTA_EXCEEDED` (`413`), `FILE_TOO_LARGE` (`413`), `RANGE_NOT_SATISFIABLE` (`416`)
- **Sharing:** `SHARE_NOT_FOUND` (`404`), `SHARE_EXPIRED` (`410`), `SHARE_DOWNLOAD_LIMIT_REACHED` (`410`), `SHARE_PASSWORD_REQUIRED` (`401`), `SHARE_INVALID_PASSWORD` (`401`), `NODE_OUT_OF_SHARE_SCOPE` (`403`), `SHARE_ROOT_IMMUTABLE` (`403`)
- **Uploads:** `UPLOAD_SESSION_NOT_FOUND` (`404`), `UPLOAD_SESSION_EXPIRED` (`410`), `UPLOAD_PART_MISMATCH` (`400`)
- **Archive Preview:** `ARCHIVE_TOO_LARGE` (`413`), `INVALID_ARCHIVE` (`422`), `ARCHIVE_ENCRYPTED_HEADER` (`422`), `UNSUPPORTED_ARCHIVE_ENTRY` (`422`), `ARCHIVE_FORMAT_DISABLED` (`501`), `ARCHIVE_BUSY` (`503`, includes `Retry-After`)

---

## 2. System & Onboarding (`/api`)

| Method & Path | Auth | Description |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Container liveness check: `{ status: "ok", db: "ok", storage: "local" \| "s3" }` |
| `GET /api/system/status` | Public | Boot metadata: `{ needsSetup, instanceName, registrationMode, maxUploadSizeBytes, capabilities: { archivePreview: { zip, rar, maxRarBytes, maxExtractBytes } } }` |
| `GET /api/system/storage` | `requireAuth` | Storage driver, auto-detected local volume capacity, and optional workspace storage cap: `{ driver: "local" \| "s3", disk: { totalBytes, availableBytes, freeBytes, usedBytes } \| null, planCapacityBytes: number \| null, workspaceStorageUsed: number \| null }`. `disk` is populated automatically via `statfs` on local storage, and `planCapacityBytes`/`workspaceStorageUsed` are populated on **both** local disk and S3/R2 whenever an admin configures `storage_plan_bytes > 0`, exclusively for `ADMIN` or unlimited-quota (`storageQuota = -1`) accounts; otherwise `null`. |
| `POST /api/setup` | Public (Once) | Creates the initial `ADMIN` account (`storageQuota = -1`), sets `setup_completed = true`, and issues session cookie in a single DB transaction. Permanently returns `403 SETUP_ALREADY_COMPLETED` once `COUNT(users) > 0`. |

---

## 3. Authentication (`/api/auth`)

| Method & Path | Auth | Rate Limit | Description |
| :--- | :--- | :--- | :--- |
| `POST /api/auth/register` | Public | 10 / 5m / IP | Creates `USER` account according to `registrationMode` (`OPEN`, `INVITE_ONLY`, `CLOSED`). |
| `POST /api/auth/login` | Public | 10 / 5m / IP | Verifies Argon2id hash, creates `sessions` row, sets `HttpOnly` `vexel_session` cookie. |
| `POST /api/auth/logout` | `requireAuth` | - | Deletes active `sessions` row and clears `vexel_session` cookie. |
| `GET /api/auth/me` | `requireAuth` | - | Returns `{ user: { id, email, name, role, storageQuota, storageUsed, createdAt } }`. |
| `PATCH /api/auth/profile` | `requireAuth` | - | Updates authenticated user's display `{ name }` (`{ user }`). |
| `POST /api/auth/change-password` | `requireAuth` | 5 / 5m / IP+User | Verifies `{ currentPassword }`, hashes `{ newPassword }`, and revokes all other active device sessions while preserving the caller's session. |
| `POST /api/auth/reset-password` | Public | 5 / 5m / IP | Consumes one-time admin-issued `PASSWORD_RESET` token, updates `password_hash`, and revokes all prior sessions for that user. |
| `DELETE /api/auth/me` | `requireAuth` | 5 / 15m / IP+User | Permanently deletes the caller's own account after verifying `{ currentPassword, confirmEmail }`, enforcing atomic last-active-admin anti-lockout, cascading DB records, aborting active uploads, purging storage blobs/thumbnails, and clearing `vexel_session`. |

---

## 4. Drive Nodes (`/api/nodes` - `requireAuth`)

| Method & Path | Description |
| :--- | :--- |
| `GET /api/nodes` | Lists nodes scoped to `owner_id = user.id`. Query: `parentId?`, `sortBy` (`name`\|`size`\|`updatedAt`), `sortDir` (`asc`\|`desc`), `starred?`, `trashed?`, `cursor?`, `limit` (default `100`, max `250`). Folders sort before files. With `trashed=true` only **trash roots** are returned (trashed nodes whose parent is absent or still active); descendants of a trashed folder remain nested inside it and are restored or purged together with it. Each `NodeDto` includes `isShared` (resolved via a single batched query across active direct and inherited folder shares; always `false` in Trash). Returns `{ items, breadcrumbs, nextCursor }`. |
| `GET /api/nodes/search` | Searches active (non-trashed) nodes owned by user. Query: `q`, `type?` (`FILE`\|`FOLDER`), `limit`. Each `NodeDto` includes `isShared`. |
| `POST /api/nodes/folder` | Creates folder `{ parentId: string \| null, name: string }`. |
| `PATCH /api/nodes/:id/rename` | Renames file or folder `{ name: string }`. |
| `PATCH /api/nodes/move` | Moves one or more nodes `{ nodeIds: string[], targetParentId: string \| null }` with circular-ancestry protection and transactional `path` rewrite. |
| `POST /api/nodes/copy` | Copies one or more files or folders `{ nodeIds: string[], targetParentId: string \| null }` recursively with stream-first blob duplication, automatic copy-name disambiguation, circular-ancestry protection, and atomic SQL quota enforcement (`201`, `{ copiedCount, nodes }`). |
| `PATCH /api/nodes/:id/star` | Toggles favorite status `{ isStarred: boolean }`. |
| `POST /api/nodes/trash` | Soft-deletes `{ nodeIds: string[] }` (`deleted_at = Date.now()`). |
| `POST /api/nodes/restore` | Restores `{ nodeIds: string[] }` from Trash. A restored folder brings its entire subtree back in place; nodes are processed shallowest-first so descendants selected together with an ancestor are never detached. Falls back to root only when the parent was purged or is still trashed. |
| `DELETE /api/nodes/permanent` | Permanently deletes `{ nodeIds: string[] }` + all descendant blobs & thumbnails, atomically decrementing `storage_used`. |
| `DELETE /api/nodes/trash/empty` | Permanently deletes all trashed nodes owned by the caller + descendant blobs & thumbnails, atomically decrementing `storage_used` and returning `{ deletedCount, freedBytes }`. |
| `GET /api/nodes/:id/content` | Streams file (`200` or `206 Partial Content` on `Range`) or `302` redirects to Presigned GET URL (`S3_DIRECT_TRANSFER=true`). Supports `?download=1` to force `attachment` and `?proxy=1` to stream via the API when browser `fetch()` previewers (PDF/text) require same-origin access. |
| `GET /api/nodes/:id/thumbnail` | Serves `thumbs/<id>.webp` with `Cache-Control: private, max-age=86400`. |
| `PUT /api/nodes/:id/thumbnail` | Accepts a bounded (`<= 512 KiB`) client-extracted raster image for an active video or supported document node (`PDF`, `DOCX`, `PPTX`, `XLSX`) owned by the caller, always re-encodes/sanitizes it through `sharp` as a `400×400` WebP thumbnail stored at `thumbs/<id>-<hash>.webp`, and marks `thumbnailStatus = "READY"` (`200`, `{ thumbnailStatus: "READY", thumbnailVersion }`). |
| `POST /api/nodes/:id/thumbnail/unavailable` | Marks an active video or supported document node owned by the caller as `thumbnailStatus = "FAILED"` when deterministic client thumbnail extraction fails (never downgrading `READY` or active server jobs), returning `{ thumbnailStatus }`. |
| `GET /api/nodes/:id/archive-preview` | Rate-limited (`60 / 5m`). Inspects a `.zip` file owned by the caller via zero-download `StorageAdapter.readRange()` and returns `ArchivePreviewResponse`. See [[Archive-Preview-Specification]]. |
| `GET /api/nodes/:id/archive-extract` | Rate-limited (`40 / 5m`). Query: `?entryPath=<normalized-path>`. Streams a single entry directly with sandboxed attachment headers (`application/octet-stream`, `nosniff`, `CSP: default-src 'none'; sandbox`), live Zip-Bomb byte counting, and compression bypass. Public share parity is exposed at `GET /api/s/:token/nodes/:nodeId/archive-preview` and `GET /api/s/:token/nodes/:nodeId/archive-extract`. |
| `POST /api/nodes/archive` | Streams on-the-fly ZIP archive (`fflate`) of `{ nodeIds: string[] }` preserving relative folder hierarchy; emits `X-Archive-Estimated-Bytes` and `X-Archive-File-Count` headers so clients can render live download progress and speed. |

---

## 5. Resumable & Multipart Uploads (`/api/uploads`) - *Implemented*

Accessible via either `requireAuth` (`vexel_session` cookie) OR `requireShareAccess('EDITOR')` when `shareToken` is supplied (in JSON body for `/init`, or `?shareToken=...` / `X-Share-Token` header for part/complete/abort endpoints).

| Method & Path | Description |
| :--- | :--- |
| `POST /api/uploads/init` | Input: `{ parentId, fileName, mimeType, totalSize, shareToken? }`. Validates quota & `maxFileSizeBytes` (against `owner_id`), rejects uploads to single-file shares, coerces `parentId: null` to `rootSharedNode.id` for guest uploads (verifying `ShareScope` when `parentId` is specified), initializes adapter multipart upload, and returns `{ uploadId, chunkSize, totalParts, directUpload }`. |
| `GET /api/uploads/:uploadId/part-url/:partNumber` | Returns `{ url, expiresInSec }` Presigned PUT URL (`directUpload === true`). Rejects with `400 VALIDATION_ERROR` when direct transfer is disabled. |
| `PUT /api/uploads/:uploadId/part/:partNumber` | Streams bounded binary chunk (`<= chunkSize`, rejecting oversized parts with `413 FILE_TOO_LARGE`), stores part, records part metadata in `uploaded_parts_json`, and returns `{ partNumber, etag }`. |
| `POST /api/uploads/:uploadId/complete` | Input: `{ parts: [{ partNumber, etag }] }`. Validates exact, duplicate-free `1..totalParts` coverage, completes multipart upload, verifies actual blob size (`LocalDiskAdapter` stream counter / S3 `HeadObject`) against `maxFileSizeBytes`, then uses that actual size in the atomic quota increment and file-node insert (deleting the blob on failure). Completion does not require actual size to equal the client-declared `totalSize`; the measured size is authoritative. Marks the session `COMPLETED` and returns `{ node }` (`201`). |
| `DELETE /api/uploads/:uploadId` | Aborts multipart upload, cleans up temporary part files / S3 multipart state, and marks session `ABORTED`. |

> [!note] Session Lifecycle & Anti-IDOR Scoping
> Upload sessions are strictly scoped by `(id, owner_id, share_id)` so authenticated owner routes (`share_id IS NULL`) and guest share routes (`share_id = <share.id>`) cannot cross-access each other's sessions. Missing/completed/aborted sessions return `404 UPLOAD_SESSION_NOT_FOUND`; active sessions past `expires_at` return `410 UPLOAD_SESSION_EXPIRED`.

---

## 6. Share Management (`/api/shares` - `requireAuth`) & Public Access (`/api/s/:token`) - *Implemented*

### Owner Endpoints (`/api/shares`)
- `GET /api/shares` - Lists shares created by current user (`{ shares }`), each enriched with a target `node` summary (`id`, `parentId`, `name`, `type`, `size`, `mimeType`, `thumbnailStatus`, `deletedAt`) resolved via a single batched query (zero N+1 queries). Supports optional `?nodeId=<uuid>` filter to retrieve links targeting a specific file or folder.
- `POST /api/shares` - Creates share `{ nodeId, permission, password?, expiresAt?, allowDownload?, maxDownloads? }` (`{ share }`, `201`, including target `node` summary). Rejects `EDITOR` permission on single `FILE` nodes and past `expiresAt <= Date.now()` timestamps (`400 VALIDATION_ERROR`).
- `PATCH /api/shares/:id` - Updates share permissions, password (immediately invalidating prior unlock cookies), expiry, or download cap (`{ share }`, including target `node` summary). Enforces active target node check, folder-only `EDITOR` guard, and future `expiresAt` validation (`400 VALIDATION_ERROR`).
- `DELETE /api/shares/:id` - Immediately revokes share link (`{ success: true }`).

### Public Capability Endpoints (`/api/s/:token`)
- `GET /api/s/:token/info` - Public metadata `{ info: { id, name, type, permission, requiresPassword, isUnlocked, allowDownload, expiresAt } }`.
- `POST /api/s/:token/unlock` - Rate-limited (`5 / 5m / IP+token`, honoring `TRUST_PROXY` with `Retry-After`); verifies Argon2id password and sets HMAC-signed `HttpOnly` cookie `vexel_share_<shareId>` with `Path=/api` (enabling both `/api/s/:token/*` and guest `/api/uploads/*`).
- `GET /api/s/:token/nodes` - Lists active children within `ShareScope` (`?parentId=...`, folders first, sorted case-insensitively by name) plus scoped `{ breadcrumbs }` starting at `rootSharedNode` (never exposing ancestor folders above the share root). Single-file shares return the shared file node.
- `GET /api/s/:token/nodes/:nodeId/content` - Streams (`200`/`206`) or presign-redirects (`302`, `Cache-Control: private, no-store`) file within `ShareScope` (supports `?proxy=1` for same-origin API streaming). Enforces `allowDownload` (blocking `?download=1` and non-inline attachments when `allowDownload=false`, while still streaming safe-inline MIME types for in-browser preview - a convenience restriction, not DRM) and atomic `max_downloads` increment on every initial content fetch (both inline previews and downloads, preventing trivial `?download=1`-omission bypass; `HEAD` and HMAC-signed mid-stream `Range` seeks with `start > 0` do not consume additional quota).
- `GET /api/s/:token/nodes/:nodeId/thumbnail` - Serves `thumbs/<id>.webp` (`Cache-Control: private, max-age=86400`) or presigned redirect within `ShareScope`.
- `POST /api/s/:token/archive` - Streams an on-the-fly ZIP archive (`{ nodeIds?: string[] }`, defaults to full shared root when omitted/empty) enforced by `allowDownload === true`, `ShareScope`, and atomic `max_downloads` increment; emits `X-Archive-Estimated-Bytes` and `X-Archive-File-Count` headers for live client download progress.
- `POST /api/s/:token/folder` - Creates subfolder `{ name, parentId? }` within `ShareScope` (`EDITOR` only; forbidden on single-file shares).
- `PATCH /api/s/:token/nodes/:nodeId/rename` - Renames descendant item (`EDITOR` only; **forbidden on `rootSharedNode`** -> `403 SHARE_ROOT_IMMUTABLE`).
- `DELETE /api/s/:token/nodes/:nodeId` - Soft-deletes descendant item to owner's Trash (`EDITOR` only; **forbidden on `rootSharedNode`** -> `403 SHARE_ROOT_IMMUTABLE`).

---

## 7. Admin Console (`/api/admin` - `requireAuth` + `requireAdmin`) - *Implemented*

- `GET /api/admin/overview` - Instance metrics (`totalUsers`, `activeUsers`, `totalFiles`, `totalFolders`, `totalStorageUsed`, `storagePlanBytes`, `dbDriver`, `storageDriver`, `thumbnailQueueDepth`, read-only `backup` health summary `{ mode: "sqlite", enabled, intervalHours, retentionCount, snapshotCount, latestSnapshotAt, latestSnapshotBytes, overdue, lastRunOk }` or `{ mode: "external" }`, plus a continuous 30-day UTC `activity: [{ date, filesAdded, bytesAdded }]` upload/write time-series).
- `GET /api/admin/users` - Paginated & searchable user list (`?q=&limit=&offset=`, returning `{ users, total }`, never exposing `passwordHash`).
- `PATCH /api/admin/users/:id` - Manage user `role`, `storageQuota` (`-1` = unlimited), and `isActive`. Blocks self-demotion/self-suspension and last-active-admin lockout (`400 VALIDATION_ERROR`); suspending a user atomically revokes all active sessions.
- `DELETE /api/admin/users/:id` - Permanently deletes another user account after verifying `{ confirmEmail }` matches the target user's email, enforcing atomic last-active-admin anti-lockout, cascading DB records, aborting active uploads, and purging storage blobs/thumbnails. Self-deletion via this endpoint is rejected (`400 VALIDATION_ERROR`; use `DELETE /api/auth/me` with password verification).
- `POST /api/admin/users/:id/reset-link` - Generates one-time password reset URL (`<baseUrl>/reset-password?token=...`, valid 1 hour, SHA-256 hashed in `invites`).
- `GET /api/admin/settings` & `PATCH /api/admin/settings` - Read/configure `instanceName`, `registrationMode`, `defaultQuotaBytes`, `maxFileSizeBytes`, and `storagePlanBytes` (`-1` = Auto full host disk on local / Unlimited on S3; when `> 0`, overrides the sidebar/overview capacity bar and is enforced with `413 QUOTA_EXCEEDED` on uploads & copies), along with read-only `storageDriver` (`"local" | "s3"`). (`setupCompleted` is immutable via this route).
- `GET /api/admin/invites`, `POST /api/admin/invites`, `DELETE /api/admin/invites/:id` - List active registration invites (never returning `tokenHash`), mint CSPRNG invite URLs (`<baseUrl>/register?invite=...`), and revoke invites.
- `GET /api/admin/backups`, `POST /api/admin/backups`, `POST /api/admin/backups/upload`, `GET /api/admin/backups/:name`, `HEAD /api/admin/backups/:name`, `DELETE /api/admin/backups/:name`, `POST /api/admin/backups/:name/restore` - Manage local SQLite snapshots (`{ mode: "sqlite", status, snapshots }` or `{ mode: "external" }` on PostgreSQL). `HEAD /api/admin/backups/:name` validates snapshot metadata via `statDownload()` without opening a file stream or incrementing `activeDownloads`. `POST /upload` streams raw `.sqlite` bytes straight to `/data/backups/` (never `/tmp`), validates magic header, `PRAGMA trusted_schema = OFF`, `PRAGMA integrity_check(10)`, Vexel schema/migration compatibility (blocking downgrades from newer versions), and `>= 1` active `ADMIN`. `POST /:name/restore` is DB rate-limited (`5 / 15m`), requires `currentPassword` (Argon2id), saves an automatic `pre-restore` safety snapshot, stages `.restore-pending` beside the live DB, enters draining mode (`503 Retry-After: 5` on mutations), returns `202 Accepted`, and swaps atomically after `db.close()` before exiting for supervisor restart.

---
title: "Plan 014: Unicode Pagination, Archive ZIP/ZIP64 Edge Cases, Share maxDownloads & Depth/Auth Hardening"
description: Fix SQLite Unicode LOWER() cursor pagination, defer share maxDownloads increment until stream opens, guard client thumbnail status race, align PG upload_sessions.parent_id delete semantics, harden archive-zip and archive-zip-reader, enforce folder depth limits, rate-limit guest mutations, rotate session on password change, add CSP form-action, and preflight node-copy quota/cleanup.
type: plan
status: todo
priority: P1
effort: M
risk: LOW
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/security
  - vexel/correctness
  - vexel/wave-2
---

# Plan 014: Unicode Pagination, Archive ZIP/ZIP64 Edge Cases, Share maxDownloads & Depth/Auth Hardening

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `014` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/api/src/db/repositories/node.repo.types.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.pg.repo.ts apps/api/src/services/share.service.ts apps/api/src/services/node.service.ts apps/api/src/services/node-copy.ts apps/api/src/services/archive-zip.ts apps/api/src/services/archive-zip-reader.ts apps/api/src/services/auth.service.ts apps/api/src/routes/auth.route.ts apps/api/src/routes/shares.route.ts apps/api/src/middleware/error.middleware.ts apps/api/src/db/schema/pg.ts`
> If any in-scope file changed since `42594ff`, compare "Current state" excerpts against live code before proceeding; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: [[009-close-plan-001-to-006-residual-gaps|Plan 009]], [[010-fix-sqlite-thumbnail-index-hijack-and-drizzle-snapshots|Plan 010]], [[011-harden-client-thumbnail-oom-and-singleflight-poisoning|Plan 011]]
- **Category**: security, bug, correctness
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

This plan closes two clusters of medium-surface backend correctness and defense-in-depth gaps:
1. **Correctness & Dialect Parity**:
   - **Unicode pagination skip/duplicate on SQLite**: `buildNextCursor()` (`node.repo.types.ts:307-308`) stores JS `lastRow.name.toLowerCase()`, while SQLite's `LOWER(name)` is ASCII-only (`node.sqlite.repo.ts:100-117`). Non-ASCII filenames (e.g., `Über`, `Éclair`, Cyrillic/Greek) cause keyset pagination to skip or repeat rows.
   - **Share `maxDownloads` burned on failed requests**: `createShareArchiveZipStream()` (`share.service.ts:572-590`) and `extractShareArchiveEntry()` (`share.service.ts:643-661`) call `atomicIncrementDownload()` *before* validating `entryPath`, `MAX_ARCHIVE_FILES`, or opening the stream.
   - **`markClientThumbnailUnavailable` race**: `node.service.ts:670-697` unconditionally overwrites `thumbnailStatus` to `UNAVAILABLE` without checking `WHERE thumbnail_status = 'NONE'`, so a slow client can clobber an already `READY` thumbnail.
   - **PG vs SQLite `upload_sessions.parent_id` parity**: `pg.ts:192` uses `ON DELETE SET NULL`, silently redirecting owner uploads into root when the target folder is deleted mid-upload, whereas SQLite (`sqlite.ts:170`) preserves `parent_id` and fails with `404`.
2. **Archive & Security Hardening**:
   - **`archive-zip.ts` (`lines 90-245`)**: `fflate.Zip` error callbacks can leave `resumePull` deadlocked and `activeReader` uncancelled; no download concurrency semaphore or max estimated size cap.
   - **`archive-zip-reader.ts` (`lines 22, 180-236, 466-479, 536-676`)**: `MAX_EOCD_SEARCH_WINDOW` (`65_557`) is 20 bytes short of `65_577` (max 65,535 comment + 22 EOCD + 20 ZIP64 locator); missing checks for `needsZip64` with absent locator, ZIP64 disk fields, `zip64Record.byteLength >= 56`, `localHeader.byteLength >= 30`, and `onAbort` listener leaks in DEFLATE `cleanup()` / STORE `catch`.
   - **Depth bomb & guest mutation DoS**: No `MAX_FOLDER_DEPTH` (`50`) guard on folder creation/move/copy/upload; guest `POST /api/s/:token/folder`, `PATCH /api/s/:token/nodes/:nodeId/rename`, and `DELETE /api/s/:token/nodes/:nodeId` (`shares.route.ts:357-404`) lack rate limiting.
   - **Session rotation & CSP `form-action`**: `POST /api/auth/change-password` (`auth.service.ts:353-372`, `auth.route.ts:138-154`) keeps the current session token instead of rotating it; `buildSpaCspHeader()` (`error.middleware.ts:38-54`) omits `form-action 'self'`.
   - **`node-copy.ts` (`lines 31-35, 86-192, 289-332`)**: Copies blobs to storage before preflighting `owner.storageQuota`, lacks `catch` cleanup for `newBlobKey`/`newThumbKey` if DB insert throws, and `buildCopyName()` (`node.repo.types.ts:118-129`) can exceed 255 characters on long extensions.

## Current state

- `apps/api/src/db/repositories/node.repo.types.ts:118-129, 307-308` — `buildNextCursor` lowercases in JS; `buildCopyName` does not clamp extreme extensions to `<= 255`.
- `apps/api/src/db/repositories/node.sqlite.repo.ts:100-117, 623-644` & `node.pg.repo.ts:100-117, 623-644` — cursor comparison uses raw `cursor.v` instead of `LOWER(${cursor.v})`; `updateThumbnailState` has no `onlyFromStatuses` guard.
- `apps/api/src/services/share.service.ts:572-590, 643-661` — increments download count before archive validation/stream open.
- `apps/api/src/services/node.service.ts:670-697` — `markClientThumbnailUnavailable` does not restrict transition to `["NONE"]`.
- `apps/api/src/db/schema/pg.ts:192` — `upload_sessions.parent_id` has `onDelete: "set null"` (diverges from `sqlite.ts:170`).
- `apps/api/src/services/archive-zip.ts:90-245` & `archive-zip-reader.ts:22, 180-236, 466-479, 536-676` — missing error teardown, concurrency cap, 65,577 EOCD window, ZIP64 bounds, and `onAbort` cleanup.
- `apps/api/src/routes/shares.route.ts:357-404`, `auth.service.ts:353-372`, `auth.route.ts:138-154`, `error.middleware.ts:38-54`, `node-copy.ts:31-35, 86-192, 289-332`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Archive, security, repo & auth tests | `bun test apps/api/src/__tests__/archive-preview.test.ts apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` | all pass |
| Drizzle PG migration check (if PG schema touched) | `bun --cwd apps/api run db:generate:pg` | generates clean migration + snapshot |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `drizzle`, `supabase-postgres-best-practices`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/db/repositories/node.repo.types.ts`
- `apps/api/src/db/repositories/node.repo.ts`
- `apps/api/src/db/repositories/node.sqlite.repo.ts`
- `apps/api/src/db/repositories/node.pg.repo.ts`
- `apps/api/src/db/schema/pg.ts` (+ generated PG migration via `db:generate:pg` and `apps/api/src/db/migrations/pg/meta/`)
- `apps/api/src/services/share.service.ts`
- `apps/api/src/services/node.service.ts`
- `apps/api/src/services/node-copy.ts`
- `apps/api/src/services/upload.service.ts` (depth check in `initUpload`)
- `apps/api/src/services/archive-zip.ts`
- `apps/api/src/services/archive-zip-reader.ts`
- `apps/api/src/services/auth.service.ts`
- `apps/api/src/routes/auth.route.ts`
- `apps/api/src/routes/shares.route.ts`
- `apps/api/src/middleware/error.middleware.ts`
- `apps/api/src/app.ts` (if adding guest mutation rate limiter)
- `packages/shared/src/constants.ts` (if exporting `MAX_FOLDER_DEPTH = 50`)
- Tests in `apps/api/src/__tests__/archive-preview.test.ts`, `security-remediations.test.ts`, `backend-hardening.test.ts`, `repositories.repo.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Frontend changes (handled in [[015-frontend-session-hygiene-folder-upload-and-public-share|Plan 015]] and [[016-frontend-preview-a11y-keyboard-and-bounded-polling|Plan 016]]).

## Git workflow

Run from `main` (or branch `fix/014-unicode-archive-depth-hardening`). Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Fix SQLite/PG Unicode pagination, share `maxDownloads` order, thumbnail status guard, and PG `upload_sessions.parent_id`
- In `node.repo.types.ts:307-308`: store raw `lastRow.name` in `cursor.v` (do not call `.toLowerCase()` in JS). In `node.sqlite.repo.ts:100-117` and `node.pg.repo.ts:100-117`, compare `LOWER(nodes.name)` against `LOWER(${cursor.v})` so SQLite and JS never disagree on Unicode casing.
- In `share.service.ts:572-590` (`createShareArchiveZipStream`) and `:643-661` (`extractShareArchiveEntry`): perform all validation (`entryPath`, `MAX_ARCHIVE_FILES`, archive manifest lookup) and open the stream *first*; then call `atomicIncrementDownload()`. If `atomicIncrementDownload()` returns `false`, cancel the opened stream and throw `410`/`403` (matching existing error).
- In `node.repo.ts`, `node.sqlite.repo.ts:623-644`, `node.pg.repo.ts:623-644`: add optional `onlyFromStatuses?: readonly ThumbnailStatus[]` to `updateThumbnailState` (`WHERE ... AND thumbnail_status IN (...)`). In `node.service.ts:670-697` (`markClientThumbnailUnavailable`), pass `onlyFromStatuses: ["NONE"]`; if 0 rows are updated, re-read the node and return its authoritative `thumbnailStatus`.
- In `apps/api/src/db/schema/pg.ts:192`: remove `.references(() => nodes.id, { onDelete: "set null" })` from `upload_sessions.parent_id` so it matches `sqlite.ts:170` (preserving `parentId` for `404` checks when the parent folder is deleted mid-upload), and generate the PG migration via `bun --cwd apps/api run db:generate:pg`.
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/__tests__/backend-hardening.test.ts`

### Step 2: Harden `archive-zip.ts` and `archive-zip-reader.ts`
- In `apps/api/src/services/archive-zip.ts` (`lines 90-245`):
  - Add a `stopProducer(err?)` helper that sets a `closed` flag, wakes any pending `resumePull`, cancels `activeReader`, and guards `controller.enqueue`/`controller.close`/`controller.error` against post-cancel calls.
  - Add a bounded download-zip concurrency semaphore (e.g. max 4 concurrent folder-ZIP streams per container, failing fast with `503`) and an estimated total size cap to prevent memory/bandwidth exhaustion.
- In `apps/api/src/services/archive-zip-reader.ts`:
  - Expand `MAX_EOCD_SEARCH_WINDOW` (`line 22`) from `65_557` to `65_577`.
  - When `needsZip64` is true (`lines 180-236`), reject with `422 INVALID_ARCHIVE` if the ZIP64 EOCD locator is missing, if multi-disk fields are non-zero, or if `zip64Record.byteLength < 56`.
  - Validate `localHeader.byteLength >= 30` (`lines 466-479`).
  - Remove `onAbort` event listeners in `cleanup()` for DEFLATE (`lines 536-620`) and in the `catch` block for STORE (`lines 625-676`).
- **Verify**: `bun test apps/api/src/__tests__/archive-preview.test.ts`

### Step 3: Enforce folder depth cap, guest mutation rate limits, session rotation, CSP `form-action`, and `node-copy` preflight/cleanup
- Define `MAX_FOLDER_DEPTH = 50` in `packages/shared/src/constants.ts` (and helper `getPathDepth(path)`). Enforce it in `NodeService.createFolder`, `ShareService.createGuestFolder`, `NodeService.moveNodes`, `NodeService.copyNodes`, and `UploadService.initUpload`, returning `400 VALIDATION_ERROR` when exceeded.
- In `apps/api/src/routes/shares.route.ts:357-404` (and `app.ts` if using a dedicated bucket): apply per-IP rate limiting to `POST /api/s/:token/folder`, `PATCH /api/s/:token/nodes/:nodeId/rename`, and `DELETE /api/s/:token/nodes/:nodeId`.
- In `apps/api/src/services/auth.service.ts:353-372` and `apps/api/src/routes/auth.route.ts:138-154`: on `POST /api/auth/change-password`, create a fresh session token, delete the old session (alongside other sessions), and set the rotated HttpOnly session cookie on the response.
- In `apps/api/src/middleware/error.middleware.ts:38-54`: add `"form-action 'self'"` to `buildSpaCspHeader`.
- In `apps/api/src/services/node-copy.ts:31-35, 86-192, 289-332`:
  - Preflight `owner.storageQuota` against the total copy byte size *before* copying any blobs.
  - Wrap DB insertion after blob/thumbnail copy in `try/catch` to delete `newBlobKey` and `newThumbKey` on failure.
  - In `node.repo.types.ts:118-129` (`buildCopyName`), clamp both base name and extension so the resulting filename is always `<= 255` characters.
- **Verify**: `bun test apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/backend-hardening.test.ts`

### Step 4: Add targeted tests and run full verification
- Add regression tests for:
  1. SQLite keyset pagination across Unicode filenames (`Über.txt`, `Éclair.txt`, `alpha.txt`).
  2. Share `maxDownloads` not decremented when `extractShareArchiveEntry` fails validation.
  3. `markClientThumbnailUnavailable` does not clobber `READY`.
  4. `archive-zip-reader` rejects truncated ZIP64 records and cleans up abort listeners.
  5. Folder depth > 50 rejected; guest folder/rename/delete rate-limited; `change-password` rotates session cookie; SPA CSP includes `form-action 'self'`; `node-copy` preflights quota and clamps copy names `<= 255`.
- Update Plan `014` status to `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Test plan

- `bun test apps/api/src/__tests__/archive-preview.test.ts`
- `bun test apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/backend-hardening.test.ts`
- `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`
- `bun run verify`

## Done criteria

- [ ] SQLite & PG keyset pagination handles Unicode filenames without skips or duplicates.
- [ ] Share `maxDownloads` only increments after archive validation and stream opening succeed.
- [ ] `markClientThumbnailUnavailable` only transitions from `NONE`.
- [ ] PG `upload_sessions.parent_id` no longer uses `ON DELETE SET NULL` and has a clean Drizzle migration.
- [ ] `archive-zip.ts` and `archive-zip-reader.ts` hardening items are in place with tests.
- [ ] `MAX_FOLDER_DEPTH = 50`, guest mutation rate limits, session rotation on password change, `form-action 'self'`, and `node-copy` quota preflight/cleanup/clamp are implemented and tested.
- [ ] `bun run verify` exits 0 and `README.md` marks Plan `014` as `DONE`.

## STOP conditions

- If `db:generate:pg` fails because Drizzle snapshots are out of sync, verify [[010-fix-sqlite-thumbnail-index-hijack-and-drizzle-snapshots|Plan 010]] is completed first and stop to report.
- If `bun run verify` fails after two targeted fix attempts, stop and report the failing test and diff.

## Maintenance notes

- Keep `MAX_FOLDER_DEPTH` in `@vexel/shared` so frontend folder-upload validation (if added later) shares the exact same constant.

---
title: "Plan 017: Fix HEAD Semaphore Deadlock, Guest Pending-Quota Lockout DoS & Trashed Share Unlock"
description: Prevent HTTP HEAD requests from leaking ArchiveInspector semaphores or burning share maxDownloads, isolate guest EDITOR pending-byte quota reservations with atomic initUpload accounting, abort active guest sessions on downgrade/trash/permanent delete, and block unlockShare on trashed shares or suspended owners.
type: plan
status: done
priority: P0
effort: M
risk: MED
planned_at: 7037d48
updated: 2026-12-24
tags:
  - vexel/plans
  - vexel/security
  - vexel/wave-3
---

# Plan 017: Fix HEAD Semaphore Deadlock, Guest Pending-Quota Lockout DoS & Trashed Share Unlock

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. After closing each defect, execute **both** the closure tests (proving the exploit/bug is closed) and the **Related-Feature Regression Matrix** (proving adjacent functionality did not regress). If anything in "STOP conditions" occurs, stop and report. When done, update Plan `017` status to `DONE` in [[06-Improvement-Plans/README|README]].
>
> **Drift check (run first)**: `git diff --stat 7037d48..HEAD -- apps/api/src/services/archive-inspector.service.ts apps/api/src/services/share.service.ts apps/api/src/services/upload.service.ts apps/api/src/services/node.service.ts apps/api/src/routes/nodes.route.ts apps/api/src/routes/shares.route.ts apps/api/src/db/repositories/upload-session.repo.ts`
> If any in-scope file changed since `7037d48`, compare "Current state" excerpts against live code before proceeding.

## Status

- **Priority**: P0
- **Effort**: M
- **Risk**: MED
- **Depends on**: —
- **Category**: security, availability, file-manager
- **Planned at**: commit `7037d48` (`v1.5.0`), 2026-12-24

## Why this matters

Three high-impact availability and security edge cases can be triggered remotely (including unauthenticated via public shares):

1. **Permanent server-wide Archive Preview/Extract deadlock & `maxDownloads` burn via `HEAD` requests**:
   - Hono serves `HEAD` on `.get()` routes by running the full `GET` handler and discarding `response.body` *without* reading or cancelling the `ReadableStream`.
   - In `ArchiveInspectorService.extractArchiveEntry()` (`archive-inspector.service.ts:560-601`), semaphore release (`cleanup()`) only runs in `managedStream`'s `pull()` (at EOF/error) or `cancel()`. Sending **6** `HEAD` requests to `/archive-extract` permanently leaks all 6 `zipSemaphore` slots (or **2** `HEAD` requests for `rarSemaphore`), forcing every subsequent archive preview/extraction on the server to fail with `503 ARCHIVE_BUSY` until restart.
   - In `ShareService.streamShareFile()` (`share.service.ts:747, 790`) and `extractShareArchiveEntry()` (`share.service.ts:672`), `HEAD` also executes `atomicIncrementDownload()`, burning `maxDownloads: 1` before the real `GET` download starts and leaking uncancelled storage streams.
2. **24-hour Owner & Workspace Upload Lockout DoS via Guest `EDITOR` Share + non-atomic `initUpload` + leaked pending reservations**:
   - `upload.service.ts:25` isolates guest *session count* (`8` vs owner `32`), but `totalPendingBytes` (`upload.service.ts:116-127`, `upload-session.repo.ts:127`) is shared with the owner and globally summed in `assertWithinWorkspacePlan()` (`upload.service.ts:46-59`). Two unauthenticated `POST /api/uploads/init` calls with `totalSize: 5 GiB` (0 bytes uploaded) lock out the owner and potentially the entire workspace for 24 hours (`413 QUOTA_EXCEEDED`).
   - `getActiveUsageForOwner` + `assertWithinWorkspacePlan` + `uploadSessions.create` (`upload.service.ts:116-226`) run outside any transaction/lock, allowing parallel `initUpload` calls to bypass session count and pending-byte limits.
   - Downgrading an `EDITOR` share to `VIEWER` (`share.service.ts:310-361`) or trashing a shared folder (`node.service.ts:403-416`) leaves active guest `upload_sessions` reserving pending quota for 24h.
   - `permanentlyDeleteNodes` (`node.service.ts:436-463`) and `emptyTrash` (`node.service.ts:465-483`) cascade-delete `shares -> upload_sessions` in SQL without calling `storage.abortMultipartUpload()`, leaking temporary multipart parts until housekeeping expires them.
3. **`unlockShare` password verification & cookie minting on trashed shares or suspended owners**:
   - `ShareService.unlockShare()` (`share.service.ts:505-525`) does not check `rootNode.deletedAt` or `owner.isActive` (unlike `getPublicInfo` and `resolveShareAccess`), allowing password oracle/verification and 7-day unlock cookie issuance while a share's target is in Trash or its owner is deactivated.

## Current state

- `apps/api/src/services/archive-inspector.service.ts:560-601` — `extractArchiveEntry` acquires semaphore and returns `managedStream` that only releases on `pull()` EOF/error or `cancel()`.
- `apps/api/src/routes/nodes.route.ts:280-296`, `apps/api/src/routes/shares.route.ts:261-311, 357-380` — `.get()` handlers do not short-circuit `c.req.method === "HEAD"`.
- `apps/api/src/services/share.service.ts:505-525, 672, 747, 790` — `unlockShare` omits rootNode/owner liveness checks; `streamShareFile` & `extractShareArchiveEntry` increment download counts on `HEAD`; `updateShare` (`310-361`) does not abort active guest uploads when downgrading `EDITOR -> VIEWER`.
- `apps/api/src/services/upload.service.ts:25, 46-59, 116-146, 217-226` — guest pending bytes are not isolated/capped separately; `initUpload` quota/session check and insert are non-atomic.
- `apps/api/src/db/repositories/upload-session.repo.ts:118-153, 350-385` — `getActiveUsageForOwner` aggregates pending bytes without distinguishing owner vs guest or locking creation; no helper to list/abort active sessions under trashed/deleted folder subtrees.
- `apps/api/src/services/node.service.ts:403-416, 436-483` — trash and permanent delete do not abort active upload sessions targeting affected folders/shares.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Targeted security & archive tests | `bun test apps/api/src/__tests__/archive-inspector.test.ts apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts apps/api/src/__tests__/backend-hardening.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `drizzle`, `supabase-postgres-best-practices`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/routes/nodes.route.ts`
- `apps/api/src/routes/shares.route.ts`
- `apps/api/src/services/archive-inspector.service.ts`
- `apps/api/src/services/share.service.ts`
- `apps/api/src/services/upload.service.ts`
- `apps/api/src/services/node.service.ts`
- `apps/api/src/db/repositories/upload-session.repo.ts`
- Tests in `apps/api/src/__tests__/archive-inspector.test.ts`, `apps/api/src/__tests__/security-remediations.test.ts`, `apps/api/src/__tests__/enterprise-resilience.test.ts`, `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`
- `Vexel-Docs/03-Reference/Security-and-Access-Control.md` & `Vexel-Docs/06-Improvement-Plans/README.md`

**Out of scope**:
- Database DDL migrations (no new tables or columns required for this plan).
- Materialized path / sibling unique index fixes (handled in [[018-atomic-tree-writes-path-integrity-and-sibling-uniqueness|Plan 018]]).

## Git workflow

Work on `main` or branch `fix/017-head-deadlock-and-guest-quota`. Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Make streaming `GET` routes `HEAD`-safe (no semaphore leaks, no storage stream leaks, no `maxDownloads` burn)
- In `apps/api/src/routes/nodes.route.ts` and `apps/api/src/routes/shares.route.ts`:
  - Detect `const isHead = c.req.method === "HEAD";` on streaming endpoints (`/content`, `/archive-extract`, `/thumbnail`).
  - For `/archive-extract` when `isHead` is true: validate auth/share scope, manifest entry existence, extractability, and security headers (`Content-Type: application/octet-stream`, `Content-Disposition`, `X-Content-Type-Options`, `Content-Security-Policy`, `Cache-Control`, `Content-Length` if known) **without acquiring an extraction semaphore slot, spawning `7zz`, opening a storage stream, or incrementing `share.downloadCount`**, and return an empty `200` response.
  - For `/content` (both owner and share) when `isHead` is true: compute headers (`Content-Length`, `Content-Type`, `Content-Disposition`, `Accept-Ranges`, `ETag`, `Cache-Control`, security headers) and return an empty `200`/`206` response **without opening a storage stream or calling `atomicIncrementDownload()`**.
- In `apps/api/src/services/archive-inspector.service.ts`:
  - Add defense-in-depth in `extractArchiveEntry`: ensure `cleanup()` is strictly idempotent (`let released = false;`) and attach an idle/safety timer or abort handler so an unread stream can never hold a semaphore slot indefinitely even if called from a custom caller.
- **Verify**: `bun test apps/api/src/__tests__/archive-inspector.test.ts apps/api/src/__tests__/security-remediations.test.ts`

### Step 2: Isolate guest pending upload quota & serialize `initUpload` reservation
- In `apps/api/src/db/repositories/upload-session.repo.ts` and `apps/api/src/services/upload.service.ts`:
  - Separate owner vs guest pending-byte accounting in `getActiveUsageForOwner` (return `{ ownerActiveSessions, ownerPendingBytes, guestActiveSessions, guestPendingBytes }`).
  - Enforce a strict bounded guest pending-byte budget per owner (e.g., `guestPendingBytes` never blocks the *owner*'s own uploads; guest uploads still respect remaining owner quota + workspace plan, and cap total concurrent guest pending bytes per share/owner, e.g., `MAX_GUEST_PENDING_BYTES_PER_OWNER` or percentage of remaining quota + shorter guest session TTL such as 2 hours instead of 24 hours).
  - Serialize `initUpload` quota/session check + `uploadSessions.create()` atomically (via `BEGIN IMMEDIATE` transaction on SQLite and `pg_advisory_xact_lock('vexel_upload_init_' || ownerId)` — plus workspace lock when `workspacePlanBytes > 0` — on PostgreSQL) so concurrent `initUpload` bursts cannot bypass session caps or pending-byte ceilings.
- **Verify**: `bun test apps/api/src/__tests__/enterprise-resilience.test.ts apps/api/src/__tests__/security-remediations.test.ts`

### Step 3: Abort active upload sessions on share downgrade, folder trash, and permanent delete
- In `apps/api/src/db/repositories/upload-session.repo.ts`:
  - Add helper(s) to list/claim active sessions by `shareId` or targeting a set of folder `nodeIds` (or descendant paths) so callers can abort their multipart storage state cleanly.
- In `apps/api/src/services/share.service.ts` (`updateShare`):
  - When permission changes from `"EDITOR"` to `"VIEWER"`, claim and abort all `ACTIVE` upload sessions for that `shareId` (including `storage.abortMultipartUpload(...)`).
- In `apps/api/src/services/node.service.ts` (`trashNodes`, `permanentlyDeleteNodes`, `emptyTrash`):
  - Abort active upload sessions (and their underlying storage multipart uploads) targeting any trashed/permanently-deleted folder or share **before** SQL cascade deletes the `upload_sessions` rows, so neither pending quota reservations nor temp multipart parts leak.
- **Verify**: `bun test apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts`

### Step 4: Harden `unlockShare` against trashed targets and inactive owners
- In `apps/api/src/services/share.service.ts` (`unlockShare`, lines `505-525`):
  - Load `rootNode` and `owner` before verifying the password or minting the unlock cookie.
  - Reject with `404 SHARE_NOT_FOUND` (matching `getPublicInfo` / `resolveShareAccess`) when `!rootNode || rootNode.deletedAt !== null || !owner || !owner.isActive`.
- **Verify**: `bun test apps/api/src/__tests__/security-remediations.test.ts`

### Step 5: Closure proofs, related-feature regression checks & docs sync
- Add dedicated automated tests verifying EVERY defect is closed:
  1. Sending 12 consecutive `HEAD` requests to `/api/nodes/:id/archive-extract` and `/api/s/:token/nodes/:nodeId/archive-extract` (ZIP & RAR) returns `200` headers and subsequent `GET` preview + extract still succeed with `200` (zero semaphore leak).
  2. Sending `HEAD /api/s/:token/nodes/:nodeId/content` on a `maxDownloads: 1` share does **not** increment `downloadCount`; the following `GET` succeeds (`200`) and a second `GET` fails (`410`).
  3. Unauthenticated guest `EDITOR` reserving pending bytes via `initUpload` cannot lock out the owner's own uploads; parallel `initUpload` bursts cannot exceed the session cap; downgrading `EDITOR -> VIEWER`, trashing the shared folder, or permanently deleting it immediately aborts active sessions and frees pending bytes + storage multipart temp parts.
  4. `POST /api/s/:token/unlock` returns `404` and sets no cookie when the shared node is trashed or the owner is deactivated.
- Update `Vexel-Docs/03-Reference/Security-and-Access-Control.md` (document `HEAD` stream safety and guest pending-quota isolation) and mark Plan `017` `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Closure Proof & Related-Feature Regression Matrix

Before marking this plan `DONE`, confirm every row passes:

| Check Type | Target Feature / Edge Case | Verification Method |
| :--- | :--- | :--- |
| **Closure Proof** | 12× `HEAD` on ZIP/RAR `/archive-extract` does not deadlock semaphores | New test in `archive-inspector.test.ts` |
| **Closure Proof** | `HEAD` on `/api/s/:token/nodes/:id/content` does not burn `maxDownloads: 1` | New test in `security-remediations.test.ts` |
| **Closure Proof** | Guest `EDITOR` fake `initUpload` reservations cannot block owner uploads; parallel `initUpload` obeys cap | New tests in `enterprise-resilience.test.ts` |
| **Closure Proof** | Share downgrade `EDITOR -> VIEWER`, folder trash, and permanent delete abort active multipart uploads | New tests in `backend-hardening.test.ts` |
| **Closure Proof** | `POST /api/s/:token/unlock` rejects trashed share & inactive owner | New test in `security-remediations.test.ts` |
| **Related Regression** | Normal `GET` file download, HTTP `Range` video/PDF streaming, & `GET` archive extraction | Existing `nodes.route`, `shares.route`, `archive-inspector.test.ts` |
| **Related Regression** | Normal owner + guest `EDITOR` chunked & S3 presigned uploads (`init -> part -> complete`) | Existing upload & `real-infra.integration.test.ts` |
| **Related Regression** | Share password unlock + `maxDownloads` enforcement on valid active shares (`VEX-SEC-016`) | Existing `security-remediations.test.ts` |

## Done criteria

- [x] `HEAD` requests on `/content` and `/archive-extract` never acquire/leak archive semaphores, never leak storage streams, and never burn `share.maxDownloads`.
- [x] Guest `EDITOR` pending upload reservations cannot lock out owner uploads; `initUpload` session/quota accounting is atomic across SQLite and PostgreSQL.
- [x] Share downgrade (`EDITOR -> VIEWER`), folder trash, and permanent delete cleanly abort active upload sessions and their storage multipart uploads.
- [x] `unlockShare` rejects trashed shares and suspended owners without verifying password or setting cookies.
- [x] All closure tests and related-feature regression tests pass; `bun run verify` exits 0; docs & `README.md` updated.

## STOP conditions

- If isolating guest pending quota requires changing the `upload_sessions` SQL schema/DDL, stop and report before adding a migration.
- If `bun run verify` fails after two targeted fix attempts, stop and report the failing test and diff.

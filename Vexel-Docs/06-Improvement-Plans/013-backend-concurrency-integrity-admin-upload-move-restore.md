---
title: "Plan 013: Backend Concurrency & Data Integrity (Admin Lock, Upload Orphan/Abort, Move Cycles, Restore Siblings)"
description: Close last-active-admin TOCTOU with PG advisory lock, prevent post-assembly upload orphan blobs and abort/complete races, check S3 DeleteObjects errors, make moveNodes cycle/path checks atomic, and prevent restoreSubtrees from resurrecting earlier-deleted siblings.
type: plan
status: todo
priority: P1
effort: M
risk: MED
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/correctness
  - vexel/wave-2
---

# Plan 013: Backend Concurrency & Data Integrity (Admin Lock, Upload Orphan/Abort, Move Cycles, Restore Siblings)

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `013` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/api/src/services/admin.service.ts apps/api/src/db/repositories/user.pg.repo.ts apps/api/src/db/repositories/user.sqlite.repo.ts apps/api/src/services/upload.service.ts apps/api/src/storage/s3.adapter.ts apps/api/src/storage/local.adapter.ts apps/api/src/db/repositories/upload-session.repo.ts apps/api/src/services/node.service.ts apps/api/src/services/share.service.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.pg.repo.ts`
> If any in-scope file changed since `42594ff`, compare "Current state" excerpts against live code before proceeding; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: [[009-close-plan-001-to-006-residual-gaps|Plan 009]], [[012-upload-pending-quota-guest-isolation-and-local-orphan-sweep|Plan 012]]
- **Category**: bug, concurrency, data-integrity
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

Four high-impact backend concurrency and crash-recovery defects remain in multi-container and concurrent-client workloads:
1. **Last-active-admin lockout TOCTOU**: `AdminService.updateUser()` (`admin.service.ts:211-230`) checks `countActiveAdmins()` *outside* `updateUserAdmin()`, and `PgUserRepository.deleteUserAccount()` (`user.pg.repo.ts:353-368`) counts active admins under PostgreSQL `READ COMMITTED` without an advisory lock. Two simultaneous demote/disable/delete requests for the last two admins can both read `count === 2` and leave the instance with **zero active admins**.
2. **Upload post-assembly orphan blobs, `abortUpload`/`completeUpload` race, and silent S3 `deleteMany` failures**:
   - In `UploadService.completeUpload()` (`upload.service.ts:436-540`), if `settings.get()`, `findByIdForOwner()`, or `insertFileNodeWithQuota()` throws after `storage.completeMultipartUpload()` succeeds, the newly assembled blob is leaked forever because `cleanupOrphanedBlob()` is not called in a `try/catch`.
   - In `S3CompatibleAdapter.completeMultipartUpload()` (`s3.adapter.ts:606-628`), if `CompleteMultipartUploadCommand` succeeds but the subsequent `this.stat(params.key)` throws, `completeUpload()` calls `reopenClaimed()`, allowing retries on an already-finalized S3 object (which later fails with `NoSuchUpload`) while leaving the finalized S3 blob orphaned.
   - In `UploadService.abortUpload()` (`upload.service.ts:560-581`), `storage.abortMultipartUpload()` runs *before* marking the session `ABORTED`, so a concurrent `uploadPart` (in `LocalDiskAdapter.uploadPart`, `local.adapter.ts:306-308`, which unconditionally runs `mkdir(dir, { recursive: true })`) or `completeUpload` can race with abort and recreate orphaned files.
   - In `S3CompatibleAdapter.deleteMany()` (`s3.adapter.ts:517-533`), `DeleteObjectsCommand` returns per-key failures in `response.Errors` with HTTP 200; ignoring `response.Errors` silently leaks S3/R2 blobs on permanent delete or empty trash.
3. **Concurrent `moveNodes` folder cycles and `path`/`parent_id` desynchronization**: `NodeService.moveNodes()` (`node.service.ts:272-376`) and `ShareService.moveNodes()` (`share.service.ts:843-876`) validate target ancestry and compute `oldPath`/`newPath` *outside* `moveSubtrees()`. Two concurrent requests (`move A into B` and `move B into A`) can both pass pre-transaction checks and commit a cyclic folder graph or mismatched `path` vs `parent_id`.
4. **`restoreSubtrees` resurrecting earlier-deleted siblings**: `node.sqlite.repo.ts:451-481` and `node.pg.repo.ts:451-485` restore every descendant with `isNotNull(nodes.deletedAt)` regardless of *when* it was deleted. If file `doc.txt` was deleted on Monday, replaced with a new `doc.txt`, and the parent folder was deleted on Tuesday and restored on Wednesday, Monday's `doc.txt` is resurrected alongside Tuesday's `doc.txt`, creating duplicate sibling names.

## Current state

- `apps/api/src/services/admin.service.ts:211-230` — calls `countActiveAdmins()` outside the update transaction.
- `apps/api/src/db/repositories/user.pg.repo.ts:353-368` — `deleteUserAccount` counts active admins without `pg_advisory_xact_lock`.
- `apps/api/src/db/repositories/user.sqlite.repo.ts` — `updateUserAdmin` does not enforce the last-active-admin invariant inside its `BEGIN IMMEDIATE` transaction.
- `apps/api/src/services/upload.service.ts:436-581` — post-`completeMultipartUpload` code lacks `try/catch` orphan cleanup; `abortUpload` calls `storage.abortMultipartUpload` before atomically transitioning `ACTIVE -> ABORTED`.
- `apps/api/src/storage/s3.adapter.ts:517-533, 606-628` — `deleteMany` ignores `response.Errors`; `completeMultipartUpload` does not delete the finalized object if `this.stat()` fails.
- `apps/api/src/storage/local.adapter.ts:306-308` — `uploadPart` calls `mkdir(dir, { recursive: true })`, which can recreate an aborted upload directory.
- `apps/api/src/services/node.service.ts:272-376`, `apps/api/src/services/share.service.ts:843-876`, `apps/api/src/db/repositories/node.sqlite.repo.ts:341-364`, `apps/api/src/db/repositories/node.pg.repo.ts:337-364` — `moveSubtrees` trusts precomputed paths from outside the transaction.
- `apps/api/src/db/repositories/node.sqlite.repo.ts:451-481` & `apps/api/src/db/repositories/node.pg.repo.ts:451-485` — `restoreSubtrees` lacks `gte(nodes.deletedAt, node.deletedAt)`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Repository & service & S3 tests | `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/storage/__tests__/local.adapter.test.ts apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `drizzle`, `supabase-postgres-best-practices`, `security-review`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/db/repositories/user.repo.ts` (if interface return type needs discriminated outcome)
- `apps/api/src/db/repositories/user.sqlite.repo.ts`
- `apps/api/src/db/repositories/user.pg.repo.ts`
- `apps/api/src/services/admin.service.ts`
- `apps/api/src/db/repositories/upload-session.repo.ts`
- `apps/api/src/services/upload.service.ts`
- `apps/api/src/storage/s3.adapter.ts`
- `apps/api/src/storage/local.adapter.ts`
- `apps/api/src/db/repositories/node.repo.ts`
- `apps/api/src/db/repositories/node.sqlite.repo.ts`
- `apps/api/src/db/repositories/node.pg.repo.ts`
- `apps/api/src/services/node.service.ts`
- `apps/api/src/services/share.service.ts`
- Tests in `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`, `apps/api/src/storage/__tests__/s3.adapter.test.ts`, `apps/api/src/__tests__/backend-hardening.test.ts`, `apps/api/src/__tests__/enterprise-resilience.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Database schema migrations (zero DDL changes in this plan).
- Unicode pagination and folder depth caps (handled in [[014-unicode-pagination-archive-edge-cases-and-depth-hardening|Plan 014]]).

## Git workflow

Run from `main` (or branch `fix/013-backend-concurrency-integrity`). Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Make last-active-admin enforcement atomic across SQLite and PostgreSQL
- In `user.sqlite.repo.ts` and `user.pg.repo.ts`:
  - Update `updateUserAdmin` so it executes inside a transaction (`BEGIN IMMEDIATE` on SQLite; `db.transaction` + `await tx.execute(sql\`SELECT pg_advisory_xact_lock(hashtext('vexel_admin_roster'))\`)` on PostgreSQL).
  - Inside that transaction, fetch the target user; if the update demotes `role` from `"admin"` or sets `isActive: false` on an active admin, count active admins inside the same transaction and return `{ ok: false, reason: "LAST_ACTIVE_ADMIN" }` (without mutating) when `activeAdmins <= 1`.
  - In `PgUserRepository.deleteUserAccount` (`user.pg.repo.ts:353-368`), also acquire `pg_advisory_xact_lock(hashtext('vexel_admin_roster'))` before counting active admins.
- Update `AdminService.updateUser()` (`admin.service.ts:211-230`) to handle the discriminated outcome from `updateUserAdmin` and throw `AppError(400, "VALIDATION_ERROR", ...)` (matching the existing error code/message) on `LAST_ACTIVE_ADMIN`.
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/__tests__/backend-hardening.test.ts`

### Step 2: Harden upload post-assembly cleanup, `abortUpload` state transition, and S3 `deleteMany`
- In `apps/api/src/storage/s3.adapter.ts`:
  - In `completeMultipartUpload()` (`lines 606-628`), wrap `const stat = await this.stat(params.key)` in `try/catch`; if `stat` fails *after* `CompleteMultipartUploadCommand` succeeded, attempt `await this.delete(params.key).catch(...)` and rethrow an error marked non-reopenable (or handle cleanly in `upload.service.ts`) so `completeUpload()` does **not** call `reopenClaimed()` on an already-completed S3 object.
  - In `deleteMany()` (`lines 517-533`), inspect `response.Errors ?? []`. Filter out benign codes (`NoSuchKey`, `NotFound`). For any remaining errors, retry once with a second `DeleteObjectsCommand` for those failed keys; if errors persist, log and throw `AppError(500, "INTERNAL_ERROR", "Failed to delete one or more storage objects")`.
- In `apps/api/src/db/repositories/upload-session.repo.ts`:
  - Add an atomic `claimForAbort(id: UploadSessionId, ownerId?: UserId)` (or update `markAborted`) that executes `UPDATE upload_sessions SET status = 'ABORTED' WHERE id = ? AND status = 'ACTIVE'` and returns the claimed session (or `null` if already `COMPLETED`/`COMPLETING`/`ABORTED`).
- In `apps/api/src/services/upload.service.ts`:
  - In `abortUpload()` (`lines 560-581`), atomically transition `ACTIVE -> ABORTED` *first*; only if claimed, call `storage.abortMultipartUpload(...)`. If the session is already `COMPLETING`, return `409 CONFLICT` instead of racing with assembly.
  - In `completeUpload()` (`lines 436-540`), wrap every step after `storage.completeMultipartUpload()` (`settings.get`, `findByIdForOwner`, `insertFileNodeWithQuota`, etc.) in a `try/catch` that calls `cleanupOrphanedBlob(blobKey)` and marks the upload session `ABORTED` (or leaves it non-`COMPLETING`) before rethrowing.
- In `apps/api/src/storage/local.adapter.ts` (`lines 306-308`):
  - In `uploadPart()`, verify the multipart upload directory already exists (e.g. `stat(dir)` instead of unconditional `mkdir(dir, { recursive: true })`) so an in-flight `uploadPart` cannot recreate a directory just deleted by `abortMultipartUpload`.
- **Verify**: `bun test apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/storage/__tests__/local.adapter.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts`

### Step 3: Make `moveNodes` ancestry/cycle checks and path rewriting atomic inside `moveSubtrees`
- In `apps/api/src/db/repositories/node.repo.ts`, `node.sqlite.repo.ts` (`lines 341-364`), and `node.pg.repo.ts` (`lines 337-364`):
  - Update `moveSubtrees` to accept `(ownerId, nodeIds, targetParentId, options?: { scopeRootId?: NodeId })` (or resolve `targetParent` and each `node` *inside* the transaction).
  - On PostgreSQL, acquire a per-owner transactional advisory lock at the start of the transaction: `await tx.execute(sql\`SELECT pg_advisory_xact_lock(hashtext('vexel_move_' || ${ownerId}))\`)`. SQLite's `BEGIN IMMEDIATE` already serializes writers.
  - Inside the transaction, re-read `targetParent` (verifying it exists, is a non-deleted folder owned by `ownerId`, and — if `scopeRootId` is set — is within `scopeRoot.path`) and re-read each source node (verifying it is not deleted, not an ancestor of `targetParent` using fresh `path`, and not `scopeRootId`), then compute `oldPath`/`newPath` and execute the subtree path rewrite atomically.
- Update `NodeService.moveNodes()` (`node.service.ts:272-376`) and `ShareService.moveNodes()` (`share.service.ts:843-876`) to delegate the atomic validation + move to `moveSubtrees`.
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/__tests__/backend-hardening.test.ts`

### Step 4: Scope `restoreSubtrees` by `deletedAt >= folder.deletedAt`
- In `apps/api/src/db/repositories/node.sqlite.repo.ts:451-481` and `apps/api/src/db/repositories/node.pg.repo.ts:451-485`:
  - When restoring descendants of a trashed folder `node`, add `gte(nodes.deletedAt, node.deletedAt)` to the `WHERE` predicate alongside `isNotNull(nodes.deletedAt)` so items deleted *earlier* than the folder remain in Trash and cannot resurrect as duplicate siblings.
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`

### Step 5: Add targeted regression tests and run full verification
- Add unit/integration tests covering:
  1. Last active admin cannot be demoted or deactivated even under concurrent calls.
  2. `completeUpload` cleans up the finalized blob if `insertFileNodeWithQuota` or `findByIdForOwner` throws; `S3CompatibleAdapter.deleteMany` retries and throws on persistent `response.Errors`; `LocalDiskAdapter.uploadPart` fails cleanly if upload dir was aborted.
  3. Concurrent or stale-path `moveNodes` rejects folder cycles (`A -> B` while `B -> A`) without corrupting `path` or `parent_id`.
  4. `restoreSubtrees` does not resurrect a file deleted *before* its parent folder was deleted.
- Update Plan `013` status to `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Test plan

- `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`
- `bun test apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/storage/__tests__/local.adapter.test.ts`
- `bun test apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts`
- `bun run verify`

## Done criteria

- [ ] `updateUserAdmin` and `deleteUserAccount` enforce the last-active-admin invariant atomically (with `pg_advisory_xact_lock` on PG).
- [ ] `completeUpload` cleans up orphaned blobs on any post-assembly failure; `abortUpload` claims `ACTIVE -> ABORTED` before storage abort; `LocalDiskAdapter.uploadPart` does not recreate aborted dirs; `S3CompatibleAdapter.deleteMany` checks and retries `response.Errors`.
- [ ] `moveSubtrees` validates target/ancestry/cycles inside the transaction (with per-owner advisory lock on PG).
- [ ] `restoreSubtrees` filters descendants with `gte(nodes.deletedAt, node.deletedAt)` on both SQLite and PG.
- [ ] `bun run verify` exits 0 and `README.md` marks Plan `013` as `DONE`.

## STOP conditions

- If changing `moveSubtrees` signature breaks existing callers outside `node.service.ts` and `share.service.ts` that are not listed in Scope, stop and report the additional callers.
- If `bun run verify` fails after two targeted fix attempts, stop and report the failing test and diff.

## Maintenance notes

- Per-owner `pg_advisory_xact_lock` uses transaction-scoped locks that are automatically released on commit/rollback, so they are safe with PgBouncer transaction pooling.

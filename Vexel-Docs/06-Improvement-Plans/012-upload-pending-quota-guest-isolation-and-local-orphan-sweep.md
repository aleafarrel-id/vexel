---
title: "Plan 012: Bound Pending Upload Quota, Isolate Guest Sessions & Sweep Local Orphan Parts"
description: Include pending active upload bytes in quota/workspace-plan checks, isolate guest EDITOR active session limits from owners, abort active share uploads on revoke, and sweep orphaned local upload temp directories.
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
  - vexel/uploads
  - vexel/wave-2
---

# Plan 012: Bound Pending Upload Quota, Isolate Guest Sessions & Sweep Local Orphan Parts

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `012` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/api/src/db/repositories/upload-session.repo.ts apps/api/src/services/upload.service.ts apps/api/src/services/share.service.ts apps/api/src/storage/local.adapter.ts`
> Compare "Current state" against live files before editing; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: [[009-close-plan-001-to-006-residual-gaps|Plan 009]]
- **Category**: security, bug
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

Three upload-session resource-accounting gaps allow quota amplification, owner lockout, and permanent local disk leaks:
1. **32× Quota Amplification**: `UploadService.initUpload` (`upload.service.ts:103-120`) checks `owner.storageUsed + input.totalSize` against `owner.storageQuota` and `storage_plan_bytes`, ignoring total bytes already reserved across up to 32 unexpired `ACTIVE` upload sessions (24h TTL). A quota-capped user or anonymous `EDITOR` guest can stage up to 32× their quota on disk or S3/R2 without ever calling `/complete`.
2. **Guest-to-Owner Upload Lockout**: `countActiveForOwner(ownerId)` pools private owner uploads and anonymous `EDITOR` share uploads into the same 32-session cap. One guest opening 32 empty upload sessions in <1 second locks the legitimate owner out of uploading to their own drive for 24 hours.
3. **Orphaned Local Upload Temp Parts**: `revokeShare` (`share.service.ts:327-332`) deletes the share row (which `ON DELETE CASCADE`s `upload_sessions`) without aborting active multipart uploads, and `LocalDiskAdapter` does not implement `listStaleMultipartUploads`, leaving `/data/tmp/uploads/<uuid>/` directories permanently orphaned on disk.

## Current state

- `apps/api/src/db/repositories/upload-session.repo.ts`: exposes `countActiveForOwner(ownerId)` (no pending byte sum, no owner-vs-share breakdown, no `listActiveByShareId`).
- `apps/api/src/services/upload.service.ts:20, 103-120`: checks only `owner.storageUsed + input.totalSize` and pooled `countActiveForOwner`.
- `apps/api/src/services/share.service.ts:327-332`: `revokeShare` deletes share without aborting its active uploads.
- `apps/api/src/storage/local.adapter.ts`: does not implement `listStaleMultipartUploads(cutoffMs)` (unlike `S3CompatibleAdapter`).

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Upload & share & local adapter tests | `bun test apps/api/src/db/repositories/__tests__/shares-uploads.repo.test.ts apps/api/src/__tests__/shares-uploads.integration.test.ts apps/api/src/storage/__tests__/local.adapter.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `drizzle`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/db/repositories/upload-session.repo.ts`
- `apps/api/src/services/upload.service.ts`
- `apps/api/src/services/share.service.ts`
- `apps/api/src/storage/local.adapter.ts`
- `apps/api/src/__tests__/shares-uploads.integration.test.ts`
- `apps/api/src/storage/__tests__/local.adapter.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Changing the `upload_sessions` DB schema (all required columns `owner_id`, `share_id`, `total_size`, `status`, `expires_at` already exist).

## Git workflow

- Branch: `fix/plan-012-upload-quota-and-local-orphan-sweep`
- Commit style: `fix(uploads): bound pending active upload bytes, isolate guest session caps, and sweep local orphan parts`
- Do NOT push unless instructed.

## Steps

### Step 1: Add pending-byte & share-scoped queries to `UploadSessionRepository`

In `apps/api/src/db/repositories/upload-session.repo.ts` (both SQLite and PG implementations):
1. Add `getActiveUsageForOwner(ownerId: string, now?: number): Promise<{ ownerCount: number; guestCount: number; totalPendingBytes: number }>` (filtering `status = 'ACTIVE' AND expires_at > now`, counting `share_id IS NULL` vs `share_id IS NOT NULL`, and summing `total_size`).
2. Add `getTotalPendingBytes(now?: number): Promise<number>` (for global `storage_plan_bytes` check).
3. Add `listActiveByShareId(shareId: string): Promise<Array<{ id: string; storageKey: string; providerUploadId: string | null }>>`.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/shares-uploads.repo.test.ts` → all pass.

### Step 2: Enforce pending bytes and isolated guest caps in `UploadService.initUpload`

In `apps/api/src/services/upload.service.ts`:
1. Define `export const MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER = 8;`.
2. In `initUpload`:
   - Fetch `usage = await this.repos.uploadSessions.getActiveUsageForOwner(ownerId)`.
   - Enforce `owner.storageQuota === -1 || owner.storageUsed + usage.totalPendingBytes + input.totalSize <= owner.storageQuota`.
   - Include `await this.repos.uploadSessions.getTotalPendingBytes()` in `assertWithinWorkspacePlan(input.totalSize)`.
   - If `shareCtx`, enforce `usage.guestCount < MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER` (cannot exhaust owner's private pool!).
   - If owner (`!shareCtx`), enforce `usage.ownerCount < MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER`.

**Verify**: `bun test apps/api/src/__tests__/shares-uploads.integration.test.ts` → all pass.

### Step 3: Abort active share uploads on `revokeShare` and implement `LocalDiskAdapter.listStaleMultipartUploads`

1. In `apps/api/src/services/share.service.ts` (`revokeShare`): before deleting the share row, query `listActiveByShareId(shareId)` and best-effort `this.storage.abortMultipartUpload(...)` for each session with a `providerUploadId`.
2. In `apps/api/src/storage/local.adapter.ts`: implement `listStaleMultipartUploads(cutoffMs: number)` by scanning `tmp/uploads/` directories whose `mtimeMs < cutoffMs` and returning `{ key: "blobs/local-orphan", providerUploadId: dirName, initiatedAtMs }` so `HousekeepingJob`'s existing orphan sweep automatically cleans stale local upload temp directories!

**Verify**: `bun test apps/api/src/storage/__tests__/local.adapter.test.ts` → all pass.

## Test plan

1. `shares-uploads.integration.test.ts`:
   - Quota-capped user (`1000` bytes) initializes a `700`-byte upload, then tries a second `500`-byte upload while the first is still `ACTIVE` -> rejected with `413 QUOTA_EXCEEDED`.
   - Guest `EDITOR` opens `MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER` (8) sessions -> 9th guest upload gets `429`, while the **owner's own private upload still succeeds (`201`)**.
   - Revoking a share with an active local upload aborts and removes its `tmp/uploads/<providerUploadId>` directory.
2. `local.adapter.test.ts`: Verify `listStaleMultipartUploads(cutoffMs)` returns stale temp upload dirs and ignores fresh ones.

**Verify**: `bun run verify` → exits 0.

## Done criteria

- [ ] `bun run verify` exits 0
- [ ] All new upload quota, guest isolation, revoke-abort, and local orphan-sweep tests pass
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `012` updated to `DONE`

## STOP conditions

Stop and report back if:
- Any existing test opens >8 concurrent guest uploads per owner and fails on the new guest cap — report before tuning the constant.
- `LocalDiskAdapter.abortMultipartUpload` requires the real `key` (verify it only uses `providerUploadId` to resolve `tmp/uploads/<providerUploadId>`).

## Maintenance notes

- `assertWithinWorkspacePlan` now includes pending active upload bytes; make sure aborted/completed sessions transition cleanly so pending bytes are immediately released.

---
title: "Plan 003: Fix Multi-Container HA Thumbnail Poisoning, Health 500, Shutdown & Leases"
description: Prevent API-only replicas from marking uploaded thumbnails FAILED, catch db/storage ping errors in /api/health, drain HTTP before stopping workers, and fix housekeeping lease overlap/renewal.
type: plan
status: todo
priority: P1
effort: S
risk: LOW
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/correctness
  - vexel/ha
---

# Plan 003: Fix Multi-Container HA Thumbnail Poisoning, Health 500, Shutdown & Leases

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `003` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/api/src/services/upload.service.ts apps/api/src/index.ts apps/api/src/routes/system.route.ts apps/api/src/jobs/housekeeping.job.ts`
> Compare the "Current state" excerpts below against live code before editing; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]]
- **Category**: bug
- **Planned at**: commit `13c3094`, 2026-12-13

## Why this matters

Four correctness bugs undermine Vexel's multi-container High Availability (HA) deployment model:
1. On API-only replicas (`ENABLE_WORKERS=false`), `index.ts:112` calls `thumbnailService.stop()`, causing `thumbnailService.enqueue()` to return `false`. `UploadService.completeUpload` (`upload.service.ts:549-557`) immediately overwrites `thumbnailStatus` from `"PENDING"` to `"FAILED"`, permanently preventing worker replicas from ever generating thumbnails for images uploaded via API-only replicas (and doing the same during transient queue saturation).
2. `GET /api/health` (`system.route.ts:77`) does not `.catch(() => false)` on `deps.db.ping()` or `deps.storage.ping()`, returning HTTP 500 instead of the documented HTTP 503 `{ status: "degraded" }` during a DB/storage outage.
3. `shutdown()` (`index.ts:153-169`) aborts `archiveInspector` and stops `housekeepingJob`/`thumbnailService` *before* `await server.stop()`, causing in-flight HTTP requests arriving during drain to hit already-stopped services.
4. `HousekeepingJob.executeRunOnce` (`housekeeping.job.ts:147-176`) sets `this.running = true` *after* `await tryAcquireLease()`, allowing two concurrent same-instance `runOnce()` calls to pass `if (this.running)` and both acquire the lease (since `job-lock.repo.ts:55,111` allows re-entry for the same `instanceId`), and `renewLease()` is never called during long sweeps.

## Current state

- `apps/api/src/services/upload.service.ts:542-558`:
```ts
    if (shouldGenerateThumb && this.thumbnailService) {
      const enqueued = this.thumbnailService.enqueue({
        nodeId: insertOutcome.node.id,
        ownerId: params.ownerId,
        storageKey: session.storageKey,
        mimeType: session.mimeType,
      });
      if (!enqueued) {
        await this.repos.nodes
          .updateThumbnailState({
            ownerId: params.ownerId,
            nodeId: insertOutcome.node.id,
            thumbnailStatus: "FAILED",
          })
          .catch(() => undefined);
      }
    }
```
- `apps/api/src/routes/system.route.ts:76-89`:
```ts
    .get("/health", async (c) => {
      const [dbOk, storageOk] = await Promise.all([deps.db.ping(), deps.storage.ping()]);
```
- `apps/api/src/index.ts:153-170`: calls `markDraining()`, `archiveInspector.abortAll()`, `Promise.all([housekeepingJob.stop(...), thumbnailService.stop(...)])`, and only then `await server.stop()`.
- `apps/api/src/jobs/housekeeping.job.ts:147-177`: checks `if (this.running)` at line 147, calls `executeRunOnce()`, awaits `tryAcquireLease(...)` at line 166, and sets `this.running = true` at line 176.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Multi-container & resilience tests | `bun test apps/api/src/__tests__/multi-container-readiness.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts apps/api/src/__tests__/admin-thumbnail-housekeeping.integration.test.ts` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck | `bun run typecheck` | exit 0 |
| Lint | `bun run lint` | exit 0 |

## Suggested executor toolkit

- Skills: `ponytail`, `bun-runtime`.

## Scope

**In scope**:
- `apps/api/src/services/upload.service.ts`
- `apps/api/src/routes/system.route.ts`
- `apps/api/src/index.ts`
- `apps/api/src/jobs/housekeeping.job.ts`
- `apps/api/src/__tests__/multi-container-readiness.test.ts` (add regression tests)
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Changing the `job_locks` DB schema or adding Redis.
- Changing client-side thumbnail polling intervals (deferred to frontend performance wave).

## Git workflow

- Branch: `fix/plan-003-multi-container-ha-correctness`
- Commit style: `fix(api): preserve PENDING thumbnails on API-only replicas and harden HA shutdown/health/leases`
- Do NOT push unless instructed.

## Steps

### Step 1: Stop marking thumbnails `FAILED` when `thumbnailService.enqueue()` returns `false`

In `apps/api/src/services/upload.service.ts:542-558`:
- Call `this.thumbnailService.enqueue(...)` as best-effort local dispatch.
- When `enqueue()` returns `false` (API-only replica with `ENABLE_WORKERS=false`, shutting down, or transient queue full), **leave `thumbnailStatus` as `"PENDING"`** so worker replicas and `HousekeepingJob`'s `recoverStuckThumbnails` / `recoverPendingJobs` pick it up cleanly. Do NOT call `updateThumbnailState({ thumbnailStatus: "FAILED" })`.

**Verify**: `bun test apps/api/src/__tests__/admin-thumbnail-housekeeping.integration.test.ts` → all pass.

### Step 2: Catch `db.ping()` and `storage.ping()` errors in `GET /api/health`

In `apps/api/src/routes/system.route.ts:76-89`:
```ts
      const [dbOk, storageOk] = await Promise.all([
        deps.db.ping().catch(() => false),
        deps.storage.ping().catch(() => false),
      ]);
```
This matches `GET /api/health/ready` on line 100 so DB/storage outages reliably return `503 { status: "degraded", db: "error" | "ok", storage: "error" | "ok" }` instead of `500`.

**Verify**: `bun test apps/api/src/__tests__/enterprise-resilience.test.ts` → all pass.

### Step 3: Fix graceful shutdown ordering in `apps/api/src/index.ts`

In `apps/api/src/index.ts:153-176`, reorder shutdown to:
1. `markDraining()` (so `/api/health/ready` immediately returns `503`).
2. `await server.stop()` (stop accepting new connections and wait for active HTTP requests to finish — or abort active long-lived archive streams via `archiveInspector.abortAll()` *if* `server.stop()` is racing against long-running downloads; specifically, call `archiveInspector.abortAll()` right after `markDraining()` ONLY if you want to sever streaming downloads immediately, OR call `server.stop(false)` first with a bounded wait and then `archiveInspector.abortAll()` + stop workers so normal short HTTP requests like `/uploads/:id/complete` finish cleanly before `thumbnailService.stop()`).
   - Recommended exact sequence:
     1. `markDraining()`
     2. `archiveInspector.abortAll()` (releases streaming archive connections that could otherwise block `server.stop()` until `idleTimeout`)
     3. `await server.stop()` (drain all remaining HTTP requests before stopping background services)
     4. `await Promise.all([housekeepingJob.stop(remainingWorkerTimeout), thumbnailService.stop(remainingWorkerTimeout)])`
     5. `await db.repos.jobLocks.releaseAllForInstance(instanceId).catch(...)`
     6. `await db.close()`

**Verify**: `bun run typecheck` → exit 0.

### Step 4: Fix `HousekeepingJob` same-instance concurrency guard and add periodic lease renewal

In `apps/api/src/jobs/housekeeping.job.ts`:
1. Set `this.running = true` synchronously inside `runOnce()` **before** creating `executeRunOnce()` (lines 147–159), and reset `this.running = false` in a `finally` block inside `runOnce()` (so two simultaneous `runOnce()` calls on the same instance can never both enter `tryAcquireLease`).
2. Inside `executeRunOnce()`, start a periodic lease-renewal timer (`setInterval` at `Math.max(10_000, Math.floor(this.leaseTtlMs / 3))` with `.unref?.()`) that calls `void this.repos.jobLocks.renewLease(HOUSEKEEPING_LOCK_NAME, this.instanceId, this.leaseTtlMs).catch(() => undefined)`, and `clearInterval` it in the `finally` block before releasing the lease.

**Verify**: `bun test apps/api/src/__tests__/multi-container-readiness.test.ts` → all pass.

## Test plan

Add tests in `apps/api/src/__tests__/multi-container-readiness.test.ts`:
1. **API-only replica upload preserves `PENDING` thumbnail**: Stop `thumbnailService` (simulating `ENABLE_WORKERS=false`), complete an image upload via `POST /api/uploads/:id/complete`, and assert `node.thumbnailStatus === "PENDING"` (NOT `"FAILED"`).
2. **`GET /api/health` returns `503 degraded` when `db.ping()` or `storage.ping()` rejects**: Mock `db.ping` throwing `new Error("connection refused")` and assert HTTP `503` with `{ status: "degraded", db: "error" }`.
3. **`HousekeepingJob` same-instance overlap guard**: Trigger two concurrent `Promise.all([job.runOnce(), job.runOnce()])` calls on the same instance; assert exactly one runs and the other returns `{ skipped: true }`.

**Verify**: `bun test apps/api/src/__tests__/multi-container-readiness.test.ts` → all pass, including all 3 new tests.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with all 3 new HA regression tests passing
- [ ] `bun run build` exits 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `003` updated to `DONE`

## STOP conditions

Stop and report back if:
- Any existing test explicitly asserts `thumbnailStatus === "FAILED"` when `thumbnailService` is stopped or queue is full — surface it and confirm with the operator before updating that test.
- A step's verification fails twice after a reasonable fix attempt.

## Maintenance notes

- On `ENABLE_WORKERS=false` API-only replicas, uploaded images now stay `"PENDING"` until a worker replica's housekeeping cycle picks them up. If instant thumbnail latency is desired on multi-container deployments in the future, consider a shorter `PENDING` poll interval on the dedicated worker container.

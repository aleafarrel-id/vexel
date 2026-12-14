---
title: "Plan 010: Fix SQLite Thumbnail Index Hijack & Sync Drizzle Snapshots"
description: Align idx_nodes_pending_thumbnails and idx_nodes_processing_thumbnails with recoverStuckThumbnails predicates, split failedRows OR, and generate synchronized Drizzle snapshot files for SQLite and PostgreSQL.
type: plan
status: todo
priority: P0
effort: S
risk: LOW
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/database
  - vexel/wave-2
---

# Plan 010: Fix SQLite Thumbnail Index Hijack & Sync Drizzle Snapshots

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `010` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/api/src/db/schema/sqlite.ts apps/api/src/db/schema/pg.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.pg.repo.ts`
> Compare "Current state" against live files before editing; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P0
- **Effort**: S
- **Risk**: LOW
- **Depends on**: [[008-database-hot-path-and-schema-parity|Plan 008]] (DONE)
- **Category**: perf, migration
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

Plan `008` introduced two subtle SQLite/Drizzle regressions caught during post-remediation verification:
1. **SQLite query-planner index hijack**: Adding `idx_nodes_file_created_at (created_at) WHERE type = 'FILE'` caused SQLite's planner to pick `idx_nodes_file_created_at` (scanning *all* files in the database) for `stuckPendingRows`, `stuckProcessingRows`, and `listPendingThumbnails`, because `idx_nodes_pending_thumbnails` indexes `(updated_at)` instead of `(created_at, id)` and both thumbnail partial indexes omit `type = 'FILE'`. In addition, `failedRows` in `recoverStuckThumbnails` still uses an unindexed `OR`.
2. **Missing Drizzle snapshots**: `pg/meta/0003_snapshot.json` and `sqlite/meta/0004_snapshot.json` were not generated for Plan `008`'s migrations, so the next `drizzle-kit generate` will emit duplicate `CREATE INDEX` statements and `drizzle-kit drop` will fail with `ENOENT`.

## Current state

- `apps/api/src/db/schema/sqlite.ts:118-124` & `pg.ts:131-137`: `idx_nodes_pending_thumbnails` indexes `(updated_at)` without `type = 'FILE'`; `idx_nodes_processing_thumbnails` lacks `type = 'FILE'`.
- `apps/api/src/db/repositories/node.sqlite.repo.ts:721-781` & `node.pg.repo.ts:716-778`: `failedRows` uses `or(eq(thumbnailStatus, "PENDING"), and(eq(thumbnailStatus, "PROCESSING"), ...))`.
- `apps/api/src/db/migrations/pg/meta/` has snapshots up to `0002_snapshot.json` while `_journal.json` has `idx: 3`.
- `apps/api/src/db/migrations/sqlite/meta/` has snapshots up to `0003_snapshot.json` while `_journal.json` has `idx: 4`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Repo contract & EXPLAIN tests | `bun test apps/api/src/db/repositories/__tests__/` | all pass |
| Drizzle check (SQLite & PG) | `bunx --cwd apps/api drizzle-kit check --config drizzle.sqlite.config.ts` and `bunx --cwd apps/api drizzle-kit check --config drizzle.pg.config.ts` | exit 0 |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `drizzle`, `supabase-postgres-best-practices`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/db/schema/sqlite.ts`
- `apps/api/src/db/schema/pg.ts`
- `apps/api/src/db/migrations/sqlite/` (new migration + synced `meta/` snapshots & `_journal.json`)
- `apps/api/src/db/migrations/pg/` (new migration + synced `meta/` snapshots & `_journal.json`)
- `apps/api/src/db/repositories/node.sqlite.repo.ts`
- `apps/api/src/db/repositories/node.pg.repo.ts`
- `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Dropping `idx_nodes_file_created_at` (keep it for `getDailyUploadActivity`, just align the thumbnail partial indexes so SQLite always picks them!).

## Git workflow

- Branch: `fix/plan-010-thumbnail-indexes-and-drizzle-snapshots`
- Commit style: `perf(db): align thumbnail partial indexes for SQLite planner and sync Drizzle snapshots`
- Do NOT push unless instructed.

## Steps

### Step 1: Align `idx_nodes_pending_thumbnails` and `idx_nodes_processing_thumbnails` in schemas & migrations

1. In `apps/api/src/db/schema/sqlite.ts` and `pg.ts`, update:
   - `idx_nodes_pending_thumbnails`: `.on(t.createdAt, t.id).where(sql\`${t.type} = 'FILE' AND ${t.thumbnailStatus} = 'PENDING' AND ${t.deletedAt} IS NULL\`)`
   - `idx_nodes_processing_thumbnails`: `.on(t.thumbnailLockedUntil).where(sql\`${t.type} = 'FILE' AND ${t.thumbnailStatus} = 'PROCESSING' AND ${t.deletedAt} IS NULL\`)`
2. Add an additive SQL migration (`pg/0004_align_thumbnail_partial_indexes.sql` and `sqlite/0005_align_thumbnail_partial_indexes.sql`) that runs `DROP INDEX IF EXISTS` + `CREATE INDEX IF NOT EXISTS` for both thumbnail partial indexes.
3. Generate/sync the missing Drizzle `meta/*_snapshot.json` files (including backfilling `0003`/`0004` or running `drizzle-kit generate` cleanly) so both `drizzle-kit check` configs pass with zero drift!

**Verify**: `bunx --cwd apps/api drizzle-kit check --config drizzle.sqlite.config.ts` and `bunx --cwd apps/api drizzle-kit check --config drizzle.pg.config.ts` → both exit 0.

### Step 2: Split `failedRows` `OR` in `recoverStuckThumbnails` (`node.sqlite.repo.ts` & `node.pg.repo.ts`)

Split the single `failedRows` `UPDATE` (lines 721–744 in SQLite, 716–736 in PG) into two separate targeted `UPDATE` statements:
1. `failedPendingRows`: `type = 'FILE' AND deleted_at IS NULL AND thumbnail_status = 'PENDING' AND thumbnail_attempts >= maxAttempts`
2. `failedProcessingRows`: `type = 'FILE' AND deleted_at IS NULL AND thumbnail_status = 'PROCESSING' AND thumbnail_attempts >= maxAttempts AND (thumbnail_locked_until IS NULL OR thumbnail_locked_until < now)`
Return `failedCount: failedPendingRows.length + failedProcessingRows.length`.

**Verify**: `bun test apps/api/src/__tests__/multi-container-readiness.test.ts` → all pass.

### Step 3: Assert `EXPLAIN QUERY PLAN` uses the thumbnail partial indexes

In `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`, extend the Plan 008 `EXPLAIN QUERY PLAN` test to assert:
- `stuckPendingRows` (`WHERE type = 'FILE' AND deleted_at IS NULL AND thumbnail_status = 'PENDING' AND created_at < ? ORDER BY created_at, id`) uses `idx_nodes_pending_thumbnails` (NOT `idx_nodes_file_created_at`).
- `stuckProcessingRows` (`WHERE type = 'FILE' AND deleted_at IS NULL AND thumbnail_status = 'PROCESSING' AND thumbnail_locked_until < ?`) uses `idx_nodes_processing_thumbnails`.

**Verify**: `bun run verify` → exits 0.

## Test plan

- `repositories.repo.test.ts`: `EXPLAIN QUERY PLAN` assertions for `idx_nodes_pending_thumbnails` and `idx_nodes_processing_thumbnails` (verified both before and after `ANALYZE`).
- `drizzle-kit check` on both SQLite and PG configs exits 0.

## Done criteria

- [ ] `bun run verify` exits 0
- [ ] `drizzle-kit check` passes on both `drizzle.sqlite.config.ts` and `drizzle.pg.config.ts`
- [ ] `EXPLAIN QUERY PLAN` confirms `idx_nodes_pending_thumbnails` and `idx_nodes_processing_thumbnails` are chosen (not `idx_nodes_file_created_at`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `010` updated to `DONE`

## STOP conditions

Stop and report back if:
- `drizzle-kit` reports unexpected table recreations or destructive drops beyond the two recreated thumbnail indexes.
- SQLite `EXPLAIN QUERY PLAN` still picks `idx_nodes_file_created_at` after aligning the partial index predicates — report the exact `EXPLAIN QUERY PLAN` output before adding any `INDEXED BY` hint.

## Maintenance notes

- Always run `drizzle-kit check` for both `sqlite` and `pg` configs whenever adding or modifying indexes in `schema/sqlite.ts` or `schema/pg.ts`.

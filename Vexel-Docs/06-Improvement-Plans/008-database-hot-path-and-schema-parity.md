---
title: "Plan 008: Optimize Materialized-Path Scans, Chunk Write Amplification & Schema Parity"
description: Replace LIKE prefix scans with B-tree range bounds on SQLite/PG, eliminate O(P^2) uploaded_parts write/read amplification on chunked uploads, and reconcile Drizzle schema/index parity.
type: plan
status: todo
priority: P2
effort: M
risk: LOW
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/performance
  - vexel/database
---

# Plan 008: Optimize Materialized-Path Scans, Chunk Write Amplification & Schema Parity

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `008` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/api/src/db/schema/pg.ts apps/api/src/db/schema/sqlite.ts apps/api/src/db/repositories/node.repo.types.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.pg.repo.ts apps/api/src/db/repositories/upload-session.repo.ts apps/api/src/services/upload.service.ts`
> *(Note: Plan `004` modifies `node.pg.repo.ts` first; confirm Plan `004` is `DONE` before starting this plan.)*

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]], [[004-postgres-tls-atomic-delete-and-anti-enumeration|Plan 004]]
- **Category**: perf, migration
- **Planned at**: commit `13c3094`, 2026-12-13

## Why this matters

Three database bottlenecks degrade performance linearly or quadratically as workspaces grow, alongside Drizzle schema/migration drift:
1. **Full user-drive scans on SQLite subtree ops**: `moveSubtrees`, `trashSubtrees`, `restoreSubtrees`, `permanentlyDeleteSubtrees`, and `listActiveSubtreeNodes` filter with `path LIKE '/uuid/%' ESCAPE '\'`. Because SQLite `case_sensitive_like` is disabled, `EXPLAIN QUERY PLAN` confirms SQLite **completely ignores** `idx_nodes_owner_path` and scans every node owned by the user (`O(total_user_nodes)` per moved/trashed item). Replacing `LIKE` with B-tree range bounds (`path >= prefix AND path < nextPrefix`) uses `idx_nodes_owner_path` directly on both SQLite and PostgreSQL.
2. **O(P²) DB write/read amplification on chunked uploads**: `upload.service.ts:367` calls `uploadSessions.appendPart()` on every 5 MiB chunk, rewriting the entire growing `uploaded_parts` JSON/JSONB array on every part, while `findByIdScoped` `SELECT *`s and re-stringifies it on every part — yet **zero** production callers ever read `uploadedPartsJson` (`completeUpload` verifies `params.input.parts` directly against storage). A 10 GB upload (2,000 parts) causes ~200 MB of WAL/TOAST churn for unused data.
3. **Drizzle schema/snapshot drift & missing partial indexes**: `idx_nodes_processing_thumbnails` was created in SQL migrations (`pg/0002_multi_container_leases.sql:18` and `sqlite/0003_multi_container_leases.sql:12`) but omitted from `pg.ts` and `sqlite.ts`, risking accidental `DROP INDEX` on the next `drizzle-kit generate`. Additionally, Trash listing (`owner_id = ? AND deleted_at IS NOT NULL`) and daily upload stats (`type = 'FILE' AND created_at >= ?`) lack targeted partial indexes.

## Current state

- `apps/api/src/db/repositories/node.sqlite.repo.ts:356,369,463,483,504,585` & `node.pg.repo.ts:359,371,461,480,500,580` — all use `sql\`${nodes.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'\``.
- `apps/api/src/services/upload.service.ts:362-368`:
```ts
    const record: UploadedPartRecord = {
      partNumber: info.partNumber,
      etag: info.etag,
      size: info.size ?? data.byteLength,
    };
    await this.repos.uploadSessions.appendPart(session.id, JSON.stringify(record));
```
- `apps/api/src/db/schema/pg.ts:117-137` & `sqlite.ts:106-118`: missing `idx_nodes_processing_thumbnails`.

ADR constraints:
- `ADR-0001`: All Drizzle queries use explicit `db.select()`/`db.update()`/`db.delete()` builders only; both SQLite and PG must stay behaviorally identical.
- `ADR-0002`: Materialized Paths contain strictly `[0-9a-f-/]` and always end with `/` (ASCII 47). Therefore `path >= rootPath AND path < rootPath.slice(0, -1) + "0"` (ASCII 48, immediately following `/` in ASCII) is an exact prefix match under binary/C ordering. *(Note: On PostgreSQL under non-C UTF-8 collation, verify `EXPLAIN` or keep `text_pattern_ops` if needed — check `STOP conditions` below!)*

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Repo tests (SQLite + PGlite) | `bun test apps/api/src/db/repositories/__tests__/` | all pass |
| Upload & integration tests | `bun test apps/api/src/__tests__/shares-uploads.integration.test.ts` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck & Lint | `bun run typecheck && bun run lint` | exit 0 |

## Suggested executor toolkit

- Skills: `drizzle`, `supabase-postgres-best-practices`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/db/repositories/node.repo.types.ts`
- `apps/api/src/db/repositories/node.sqlite.repo.ts`
- `apps/api/src/db/repositories/node.pg.repo.ts`
- `apps/api/src/services/upload.service.ts`
- `apps/api/src/db/repositories/upload-session.repo.ts`
- `apps/api/src/db/schema/pg.ts`
- `apps/api/src/db/schema/sqlite.ts`
- `apps/api/src/db/migrations/pg/` & `apps/api/src/db/migrations/sqlite/` (new additive index migration if adding new indexes)
- `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Dropping the `uploaded_parts` / `uploaded_parts_json` column (avoid destructive migrations; simply stop writing/selecting it on the hot path).
- Dropping `idx_nodes_owner_path_pattern` on PostgreSQL (keep it unless PG collation index usage is explicitly verified on production UTF-8 locales).

## Git workflow

- Branch: `perf/plan-008-db-hot-path-and-schema-parity`
- Commit style: `perf(db): use B-tree path range bounds, eliminate chunk JSON amplification, and sync Drizzle indexes`
- Do NOT push unless instructed.

## Steps

### Step 1: Add `pathPrefixRange(rootPath)` helper and replace `LIKE` predicates in `node.sqlite.repo.ts`

1. In `apps/api/src/db/repositories/node.repo.types.ts`, export:
```ts
/**
 * Computes an exact half-open `[start, end)` B-tree range for a Materialized Path
 * ending with `/` (ASCII 47 -> `0` is ASCII 48). Enables `idx_nodes_owner_path`
 * range seeks in SQLite even when `case_sensitive_like` is disabled.
 */
export function pathPrefixRange(rootPath: string): readonly [start: string, end: string] {
  if (!rootPath.endsWith("/")) {
    throw new Error(`Materialized path must end with '/': ${rootPath}`);
  }
  return [rootPath, `${rootPath.slice(0, -1)}0`];
}
```
2. Replace all 6 `LIKE ... ESCAPE '\\'` path predicates in `apps/api/src/db/repositories/node.sqlite.repo.ts` (`moveSubtrees`, `trashSubtrees`, `restoreSubtrees` x2, `permanentlyDeleteSubtrees`, `listActiveSubtreeNodes`) with `and(gte(nodesSqlite.path, start), lt(nodesSqlite.path, end))`.
3. Keep `node.pg.repo.ts` using `LIKE` if the target Postgres database uses non-C UTF-8 collation (where `idx_nodes_owner_path_pattern` with `text_pattern_ops` accelerates `LIKE`), OR verify with PGlite/Postgres `EXPLAIN` that `>=`/`<` uses `idx_nodes_owner_path` cleanly before changing PG.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` → all pass.

### Step 2: Eliminate O(P²) `uploaded_parts` DB write/read amplification

1. Verify with `git grep -n "uploadedPartsJson" apps/ packages/` that zero production callers read `uploadedPartsJson` (only tests/mappers). If any production caller reads it, STOP and report.
2. In `apps/api/src/services/upload.service.ts:362-368`, remove the per-part `await this.repos.uploadSessions.appendPart(...)` DB write on every chunk (keeping `appendPart` on the repository interface only if existing repo tests invoke it directly, or updating `shares-uploads.repo.test.ts` cleanly).
3. In `apps/api/src/db/repositories/upload-session.repo.ts`, select explicit columns in `findByIdScoped` (omitting `uploadedParts`/`uploadedPartsJson` from the wire transfer and returning `uploadedPartsJson: "[]"` in the mapped row) so chunk uploads never transfer or `JSON.stringify` growing JSON blobs.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/shares-uploads.repo.test.ts apps/api/src/__tests__/shares-uploads.integration.test.ts` → all pass.

### Step 3: Reconcile `idx_nodes_processing_thumbnails` and add targeted partial indexes

1. Declare `idx_nodes_processing_thumbnails` in both `apps/api/src/db/schema/pg.ts` and `apps/api/src/db/schema/sqlite.ts` matching the exact existing SQL migrations (`thumbnail_locked_until` WHERE `thumbnail_status = 'PROCESSING' AND deleted_at IS NULL`).
2. Add two additive partial indexes to `pg.ts` and `sqlite.ts`:
   - `idx_nodes_owner_deleted` on `(owner_id, deleted_at) WHERE deleted_at IS NOT NULL` (accelerates Trash listing & Empty Trash)
   - `idx_nodes_file_created_at` on `(created_at) WHERE type = 'FILE'` (accelerates `getDailyUploadActivity`)
3. Add the corresponding additive SQL migration files (`CREATE INDEX IF NOT EXISTS ...`) for both SQLite and PG and update their `meta/_journal.json` + snapshots so `drizzle-kit check` passes cleanly.
4. In `recoverStuckThumbnails` (`node.sqlite.repo.ts` and `node.pg.repo.ts`), split the `OR` predicate into two targeted queries (`PROCESSING` with expired lock, then stale `PENDING`) so SQLite can use `idx_nodes_processing_thumbnails` and `idx_nodes_pending_thumbnails` instead of a full `SCAN nodes`.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/` → all pass on both SQLite and PGlite.

## Test plan

1. Add a unit test in `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` verifying `pathPrefixRange("/abc/")` matches `"/abc/"` and `"/abc/def/"`, excludes `"/abcd/"` and `"/ab/"`, and verifying SQLite `EXPLAIN QUERY PLAN` for `listActiveSubtreeNodes` uses `idx_nodes_owner_path` (no full owner scan).
2. Verify existing `shares-uploads.integration.test.ts` multi-part upload completion passes without per-part DB JSON appends.
3. Verify both SQLite and PGlite migrations apply cleanly from scratch in `repositories.repo.test.ts`.

**Verify**: `bun test` → all pass.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with SQLite `EXPLAIN QUERY PLAN` index test passing
- [ ] `bun run build` exits 0
- [ ] `idx_nodes_processing_thumbnails`, `idx_nodes_owner_deleted`, and `idx_nodes_file_created_at` exist in both `pg.ts` and `sqlite.ts` schemas and SQL migrations
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `008` updated to `DONE`

## STOP conditions

Stop and report back if:
- `git grep -n "uploadedPartsJson" apps/ packages/` finds any production runtime consumer that relies on server-side persisted part lists.
- `drizzle-kit` migration generation proposes dropping any existing index or recreating a table unexpectedly.
- Any existing test fails twice after a reasonable fix attempt.

## Maintenance notes

- If server-side cross-device resumable upload inspection (`GET /api/uploads/:id/parts`) is ever added in the future, store parts in a normalized `upload_session_parts(session_id, part_number, etag, size)` table instead of appending to a JSON/JSONB array column.

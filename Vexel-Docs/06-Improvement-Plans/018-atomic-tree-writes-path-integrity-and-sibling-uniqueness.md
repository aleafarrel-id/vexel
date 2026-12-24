---
title: "Plan 018: Atomic Tree Writes, Materialized Path Integrity, Active Sibling Uniqueness & Trash/Delete Safety"
description: Unify per-owner tree mutation serialization across create, upload complete, copy, move, rename, trash, restore, and permanent delete; enforce DB-level partial unique indexes on active sibling names with safe pre-migration deduplication; block direct permanent deletion of non-trashed items; and harden post-commit storage deletion.
type: plan
status: done
priority: P0
effort: L
risk: HIGH
planned_at: 7037d48
updated: 2026-12-24
tags:
  - vexel/plans
  - vexel/correctness
  - vexel/migrations
  - vexel/wave-3
---

# Plan 018: Atomic Tree Writes, Materialized Path Integrity, Active Sibling Uniqueness & Trash/Delete Safety

> **Executor instructions**: Follow this plan step by step. This plan introduces a **database migration (`0007_*`)** for both SQLite and PostgreSQL (`ADR-0001`). Read the `drizzle` and `supabase-postgres-best-practices` skills before modifying schemas or writing migration SQL. After closing each defect, execute **both** the closure tests and the **Related-Feature Regression Matrix**. When done, update Plan `018` status to `DONE` in [[06-Improvement-Plans/README|README]].
>
> **Drift check (run first)**: `git diff --stat 7037d48..HEAD -- apps/api/src/db/schema/pg.ts apps/api/src/db/schema/sqlite.ts apps/api/src/db/repositories/node.pg.repo.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.repo.ts apps/api/src/services/node.service.ts apps/api/src/services/upload.service.ts apps/api/src/services/node-copy.ts apps/api/src/services/share.service.ts`
> If any in-scope file changed since `7037d48`, compare against live code before proceeding.

## Status

- **Priority**: P0
- **Effort**: L
- **Risk**: HIGH
- **Depends on**: [[017-head-request-semaphore-deadlock-and-guest-quota-lockout|Plan 017]]
- **Category**: data-integrity, concurrency, migrations, file-manager
- **Planned at**: commit `7037d48` (`v1.5.0`), 2026-12-24

## Why this matters

Four severe file-manager tree integrity defects currently allow concurrent operations to corrupt the folder hierarchy, leak storage blobs & quota permanently, bypass `ShareScope`, or create duplicate sibling filenames:

1. **Cross-operation TOCTOU on materialized `path` & active children inside trashed folders**:
   - `createFolder`, `createGuestFolder`, `completeUpload` (`insertFileNodeWithQuota`), `copyNodes`, `restoreSubtrees`, `trashNodes`, `permanentlyDeleteNodes`, and `renameGuestNode` read parent `path` / `deletedAt` *outside* the write transaction or do not acquire the same per-owner tree lock used by `moveSubtrees` (`vexel_move_<ownerId>`).
   - **Trash race**: Inserting a child into folder `F` while `F` is trashed creates an active node (`deleted_at IS NULL`) under a trashed parent. It leaks in Search/Starred, and when `emptyTrash` runs (`DELETE WHERE deleted_at IS NOT NULL`), FK `ON DELETE CASCADE` silently deletes the child *without* decrementing `users.storage_used` or deleting its blob.
   - **Move race**: Moving `A` into `B` while inserting child `C` into `A` persists `C` with stale `path = /A/C/` while `A.path = /B/A/`. Deleting `B` leaks `C`'s blob and quota; if `/A/` is shared, `C` remains accessible to guests despite living in private folder `B` (`ShareScope` escape).
   - **Guest rename race**: `renameGuestNode` (`share.service.ts:918-949`) checks share scope before updating `WHERE id = nodeId AND owner_id = ...` without locking or re-verifying ancestry inside the transaction.
   - **Sequential depth bypass**: `completeUpload` (`upload.service.ts:520-539`) never re-checks `MAX_FOLDER_DEPTH` if the target parent was moved deeper while uploading.
2. **Missing DB unique constraint on active sibling names & SQLite Unicode case-folding mismatch**:
   - Neither PostgreSQL (`pg.ts:105-140`) nor SQLite (`sqlite.ts:95-118`) has a partial unique index on active sibling names. Concurrent `createFolder`, `rename`, `copy`, `upload/complete`, or `restore` requests with the same name (`Docs` / `docs`) create duplicate active siblings.
   - SQLite's built-in `LOWER()` only folds ASCII `A–Z`, allowing `"Café"` and `"CAFÉ"` as active siblings on SQLite while JS/PG treat them as colliding.
3. **Permanent delete & trash flaws**:
   - `permanentlyDeleteNodes` (`node.service.ts:431-446`) never verifies `node.deletedAt !== null`, allowing callers to permanently delete active non-trashed files and bypass Trash.
   - `trashNodes` and `permanentlyDeleteNodes` pass pre-read `rootPaths` from outside the transaction; a concurrent move causes them to match 0 rows and return misleading `200 { count: 0 }`.
   - Uncaught `storage.deleteMany()` failure after DB commit (`node.service.ts:447-476`) returns `500`, skips remaining batches and `thumbnailCache` cleanup, and leaves permanent orphan blobs.

## Current state

- `apps/api/src/db/schema/pg.ts:105-140`, `apps/api/src/db/schema/sqlite.ts:95-118` — `nodes` table has no `name_normalized` column or partial unique index on active siblings.
- `apps/api/src/db/repositories/node.pg.repo.ts:220-637`, `apps/api/src/db/repositories/node.sqlite.repo.ts:224-639` — only `moveSubtrees` acquires `vexel_move_<ownerId>`; `insertFileNodeWithQuota`, `createFolderNode`, `renameNode`, `trashSubtrees`, `restoreSubtrees`, and `permanentlyDeleteSubtrees` do not unify parent re-verification and path computation inside the lock.
- `apps/api/src/services/node.service.ts:180-247, 404-476` — sibling conflict check outside tx; `permanentlyDeleteNodes` does not enforce `deletedAt !== null`; post-commit `storage.deleteMany()` is unguarded.
- `apps/api/src/services/upload.service.ts:520-564` — `completeUpload` trusts pre-read `parentPath` and does not re-check `MAX_FOLDER_DEPTH`.
- `apps/api/src/services/share.service.ts:873-949` — `createGuestFolder` and `renameGuestNode` perform scope checks outside the DB write transaction.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Generate/check Drizzle migrations | `bun run --cwd apps/api db:generate:sqlite` and `bun run --cwd apps/api db:generate:pg` (or inspect `apps/api/package.json` scripts) | clean migrations + snapshots |
| Dual-dialect repository tests | `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` | all pass (SQLite + PGlite) |
| Hardening & security tests | `bun test apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts` | all pass |
| Real PostgreSQL 17 + RustFS test (if Docker running) | `REAL_INFRA_TEST=1 bun test apps/api/src/__tests__/real-infra.integration.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `drizzle`, `supabase-postgres-best-practices`, `security-review`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/db/schema/sqlite.ts`, `apps/api/src/db/schema/pg.ts`
- New Drizzle migrations `0007_*` + snapshots in `apps/api/src/db/migrations/sqlite/` and `apps/api/src/db/migrations/pg/`
- `apps/api/src/db/repositories/node.repo.ts`, `node.repo.types.ts`, `node.sqlite.repo.ts`, `node.pg.repo.ts`
- `apps/api/src/services/node.service.ts`, `apps/api/src/services/upload.service.ts`, `apps/api/src/services/node-copy.ts`, `apps/api/src/services/share.service.ts`
- Tests in `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`, `apps/api/src/__tests__/backend-hardening.test.ts`, `apps/api/src/__tests__/security-remediations.test.ts`, `apps/api/src/__tests__/real-infra.integration.test.ts`
- `Vexel-Docs/03-Reference/Database-Schema-and-Repositories.md` & `Vexel-Docs/06-Improvement-Plans/README.md`

**Out of scope**:
- Character-level filename sanitization rules (BiDi, surrogates, Windows names) — handled in [[019-filename-sanitization-unicode-surrogates-bidi-and-copy-safety|Plan 019]].
- Copy rollback & S3 `CopyObjectCommand` optimization — handled in [[019-filename-sanitization-unicode-surrogates-bidi-and-copy-safety|Plan 019]].

## Git workflow

Work on `main` or branch `fix/018-atomic-tree-and-sibling-uniqueness`. Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Add DB-enforced active sibling uniqueness with safe pre-migration deduplication (`0007_*`)
- Design a dialect-consistent case-folded key (e.g., `name_lower` / `nameNormalized` column populated via `name.normalize("NFC").toLowerCase()` on every write, OR `LOWER(name)` on PG + `name_lower` on both dialects so SQLite and PostgreSQL have **100% identical Unicode case-folding** for `"Café"` vs `"CAFÉ"`).
- Add two partial unique indexes on `nodes` in both `sqlite.ts` and `pg.ts`:
  1. `uq_nodes_active_sibling`: `UNIQUE (owner_id, parent_id, name_lower) WHERE deleted_at IS NULL AND parent_id IS NOT NULL`
  2. `uq_nodes_active_root_sibling`: `UNIQUE (owner_id, name_lower) WHERE deleted_at IS NULL AND parent_id IS NULL`
- Author migration `0007_*` for both `migrations/sqlite/` and `migrations/pg/`:
  1. Add `name_lower` column and backfill existing rows.
  2. Run a **safe pre-migration deduplication pass** that deterministically renames any pre-existing duplicate active siblings (e.g., keeping the earliest `created_at, id` unchanged and appending ` (2)`, ` (3)` to duplicates, updating `name_lower` accordingly) so upgrading existing production databases never fails on `CREATE UNIQUE INDEX`.
  3. Create both partial unique indexes.
  4. Verify Drizzle snapshots (`meta/_journal.json` and `0007_snapshot.json`) are cleanly synced for both dialects.
- Map SQLite `SQLITE_CONSTRAINT_UNIQUE` and PostgreSQL `23505` on those indexes cleanly to `AppError("NAME_CONFLICT", 409, ...)` (never unhandled `500`), and map FK violations on `parent_id` (`23503` / `SQLITE_CONSTRAINT_FOREIGNKEY`) cleanly to `AppError("NODE_NOT_FOUND", 404, ...)`.
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`

### Step 2: Unify per-owner tree mutation locking & transactional parent/path/scope verification
- Standardize a single per-owner PostgreSQL advisory lock helper (`acquireOwnerTreeLock(tx, ownerId)` using `pg_advisory_xact_lock(hashtext('vexel_tree_' || ownerId))`) and SQLite `BEGIN IMMEDIATE` transactions across **all** tree-mutating repository methods:
  - `createFolderNode` (atomic parent liveness + folder kind + `MAX_FOLDER_DEPTH` + optional `scopeRootId` ancestry check + fresh `path` computation + sibling uniqueness)
  - `insertFileNodeWithQuota` (atomic parent liveness + folder kind + `MAX_FOLDER_DEPTH` + optional `scopeRootId` ancestry check + fresh `path` computation from live parent row + sibling uniqueness + quota update)
  - `renameNode` (atomic active check + optional `scopeRootId` ancestry check + sibling uniqueness)
  - `moveSubtrees` (switch from `'vexel_move_'` to unified `'vexel_tree_'`)
  - `trashSubtrees` (accept `nodeIds` instead of stale pre-read `rootPaths`; re-resolve fresh active `path`s inside the transaction under the tree lock; also support `scopeRootId` for guest trash)
  - `restoreSubtrees` (acquire `'vexel_tree_'` lock before checking parent liveness, computing fresh paths, and resolving restored names)
  - `permanentlyDeleteSubtrees` (accept `nodeIds`, require `deletedAt IS NOT NULL` inside the transaction under `'vexel_tree_'` lock, re-resolve fresh `path`s, and verify no active descendant exists under the trashed root before deleting)
- Update `node.service.ts`, `upload.service.ts`, `node-copy.ts`, and `share.service.ts` to delegate atomic parent/scope/path validation to these repository methods and never pass stale pre-computed `path` values across transaction boundaries.
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/security-remediations.test.ts`

### Step 3: Enforce Trash-only permanent delete & resilient post-commit storage cleanup
- In `NodeService.permanentlyDeleteNodes()` (`node.service.ts:431-455`):
  - Reject or ignore non-trashed nodes (specifically return `400 INVALID_OPERATION` or `404 NODE_NOT_FOUND` if a caller attempts to permanently delete an active node that is not in Trash — match existing API contract and verify frontend Trash flows still work).
- In `permanentlyDeleteNodes()` and `emptyTrash()` (`node.service.ts:447-476`):
  - Wrap each storage cleanup batch (`storage.deleteMany(...)`) and `thumbnailCache.delete(...)` in resilient error handling: continue cleaning all remaining batches and cache entries even if one batch fails, log structured Pino errors with the exact failed `storageKey`s so operators/housekeeping can reconcile them, and never turn an already-committed DB deletion into a misleading `500` that breaks retries.
- **Verify**: `bun test apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts`

### Step 4: Closure proofs, related-feature regression checks & docs sync
- Add comprehensive dual-dialect (SQLite + PGlite, plus real PG when `REAL_INFRA_TEST=1`) tests proving:
  1. Concurrent `createFolder`, `renameNode`, `insertFileNodeWithQuota`, and `restoreSubtrees` with identical names (including Unicode `"Café"` vs `"CAFÉ"` on SQLite!) commit exactly 1 row and reject the loser with `409 NAME_CONFLICT` (zero `500`s, zero duplicates).
  2. Migration `0007_*` cleanly deduplicates pre-existing duplicate active siblings on upgrade before applying the unique index.
  3. Parent moved or trashed between `initUpload` and `completeUpload` (or concurrently during `createFolder` / `createGuestFolder` / `renameGuestNode`): either cleanly fails (`404`/`403`) with zero orphaned blobs, or writes with the **fresh** parent `path` and never inserts an active child under a trashed folder; `completeUpload` rejects depth > `MAX_FOLDER_DEPTH`.
  4. `DELETE /api/nodes/permanent` rejects active (non-trashed) nodes.
  5. Post-commit `storage.deleteMany()` throwing an error still cleans `thumbnailCache`, logs structured errors, and does not return a misleading `500` after DB deletion succeeded.
- Update `Vexel-Docs/03-Reference/Database-Schema-and-Repositories.md` (document `name_lower`, partial unique indexes, and unified `'vexel_tree_'` lock) and mark Plan `018` `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify` (and `REAL_INFRA_TEST=1 bun test apps/api/src/__tests__/real-infra.integration.test.ts` if Docker is available)

## Closure Proof & Related-Feature Regression Matrix

| Check Type | Target Feature / Edge Case | Verification Method |
| :--- | :--- | :--- |
| **Closure Proof** | Parallel same-name create/rename/upload/restore & SQLite Unicode `"Café"`/`"CAFÉ"` collision | New dual-dialect tests in `repositories.repo.test.ts` |
| **Closure Proof** | Existing duplicate rows survive `0007` upgrade migration cleanly | Migration upgrade test on SQLite & PGlite |
| **Closure Proof** | Concurrent move/trash vs `completeUpload`/`createFolder`/`createGuestFolder`/`renameGuestNode` never creates stale `path`, active-in-Trash, or ShareScope escape | New tests in `backend-hardening.test.ts` & `security-remediations.test.ts` |
| **Closure Proof** | `completeUpload` enforces `MAX_FOLDER_DEPTH` after mid-upload parent move | New test in `backend-hardening.test.ts` |
| **Closure Proof** | `DELETE /api/nodes/permanent` blocks active (non-trashed) items | New test in `backend-hardening.test.ts` |
| **Closure Proof** | Post-commit `storage.deleteMany` failure still clears cache & logs cleanly without 500 | New test in `enterprise-resilience.test.ts` |
| **Related Regression** | Case-only rename (`Foo` -> `foo`) still succeeds without self-conflict | Existing & new test in `repositories.repo.test.ts` |
| **Related Regression** | Natural numeric sorting (`Tugas 2` before `Tugas 10`) unaffected by `name_lower` | Existing natural sort tests across SQLite & PG |
| **Related Regression** | Trash -> Restore (with name collision & deleted parent -> root) & Empty Trash quota refund | Existing `repositories.repo.test.ts` & `real-infra.integration.test.ts` |
| **Related Regression** | PG RLS check across all tables & Drizzle migration snapshot parity | Existing RLS test in `repositories.repo.test.ts` |

## Done criteria

- [x] Both SQLite and PostgreSQL enforce unique active sibling names (including root and Unicode case-folding) via `0007_*` migrations with safe pre-migration deduplication.
- [x] All tree mutations use unified per-owner serialization and verify parent liveness, `MAX_FOLDER_DEPTH`, optional `ShareScope`, and fresh `path` atomically inside the write transaction.
- [x] `permanentlyDeleteNodes` rejects active non-trashed nodes, and post-commit storage deletion errors are resiliently logged without aborting cache cleanup or returning `500`.
- [x] All closure tests and related-feature regression tests pass across SQLite + PostgreSQL; `bun run verify` exits 0; docs & `README.md` updated.

## STOP conditions

- If adding `name_lower` breaks PostgreSQL RLS or existing natural-sort SQL queries in an unexpected way, stop and report before altering unrelated query layers.
- If `drizzle-kit` generates destructive drop/recreate statements for unrelated columns in `0007_*`, stop and inspect before applying.

---
title: Database Schema, Cross-DB Rules & Drizzle Patterns
description: Complete 7-table schema specification, index requirements, Materialized Path rules, and Drizzle ORM builder conventions.
type: reference
quadrant: reference
status: active
updated: 2026-11-28
tags:
  - vexel/reference
  - vexel/database
aliases:
  - Database Schema
  - ERD
  - Drizzle Patterns
related:
  - "[[00-Home]]"
  - "[[ADR-0001-Dual-Dialect-Database-Seam]]"
  - "[[ADR-0002-Managed-Blob-Storage-and-Materialized-Path]]"
---

# Database Schema, Cross-DB Rules & Drizzle Patterns

> [!important] Drizzle & Repository Rules (Mandatory)
> 1. **Repository Isolation:** Services never import `sqlite.ts` or `pg.ts`. All SQL lives inside `apps/api/src/db/repositories/*.repo.ts`.
> 2. **Builder API Only:** Always use `db.select()`, `db.insert()`, `db.update()`, and `db.delete()`. **Never use `db.query.*` (`findFirst`, `findMany`, `with:`)**.
> 3. **No Native DB Enums:** Never declare `pgEnum`. Use `text().$type<UnionType>()` backed by shared Zod unions.
> 4. **Surrogate UUIDv7 PKs:** Generate every primary key in application code via `Bun.randomUUIDv7()`. Never use auto-increment sequences or composite primary keys (enforce multi-column uniqueness via `uniqueIndex`).
> 5. **Sibling Tests:** Every repository under `apps/api/src/db/repositories/` must ship with a sibling test in `apps/api/src/db/repositories/__tests__/<name>.repo.test.ts` verifying cross-user isolation and atomic invariants.

---

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ sessions : "has active"
    users ||--o{ nodes : "owns"
    nodes ||--o{ nodes : "parent of"
    nodes ||--o{ shares : "shared via"
    users ||--o{ upload_sessions : "initiates"
    users ||--o{ invites : "issues"
```

---

## 2. Core Tables Specification

### 2.1 `users`
Stores both `ADMIN` and regular `USER` accounts.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `TEXT` | PK (UUIDv7) |
| `email` | `TEXT` | `TEXT` | `NOT NULL`, `uniqueIndex('users_email_unique')` (normalized lowercase & trimmed) |
| `name` | `TEXT` | `TEXT` | `NOT NULL` |
| `password_hash` | `TEXT` | `TEXT` | `NOT NULL` (Argon2id via `Bun.password.hash`) |
| `role` | `TEXT` | `TEXT` | `NOT NULL DEFAULT 'USER'` (`'ADMIN' \| 'USER'`) |
| `is_active` | `INTEGER` (bool) | `BOOLEAN` | `NOT NULL DEFAULT true` (suspended users fail `requireAuth` immediately) |
| `storage_quota` | `INTEGER` | `BIGINT` (number) | `NOT NULL` (bytes; `-1` = unlimited) |
| `storage_used` | `INTEGER` | `BIGINT` (number) | `NOT NULL DEFAULT 0` (updated atomically via conditional SQL increment/decrement) |
| `created_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` (Unix epoch ms) |
| `updated_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` (Unix epoch ms) |

---

### 2.2 `sessions`
Stateful device sessions allowing instant per-device or full-account revocation.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `TEXT` | PK (UUIDv7) |
| `user_id` | `TEXT` | `TEXT` | `NOT NULL`, FK -> `users.id ON DELETE CASCADE`, Indexed |
| `token_hash` | `TEXT` | `TEXT` | `NOT NULL`, `uniqueIndex('sessions_token_hash_unique')` (SHA-256 hex of 32B cookie token) |
| `ip_address` | `TEXT` | `TEXT` | Nullable |
| `user_agent` | `TEXT` | `TEXT` | Nullable |
| `expires_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL`, Indexed |
| `created_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |

---

### 2.3 `nodes`
Unified file and folder hierarchy table.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `TEXT` | PK (UUIDv7) |
| `owner_id` | `TEXT` | `TEXT` | `NOT NULL`, FK -> `users.id ON DELETE CASCADE` |
| `parent_id` | `TEXT` | `TEXT` | Nullable (`NULL` = root drive), FK -> `nodes.id ON DELETE CASCADE` |
| `type` | `TEXT` | `TEXT` | `NOT NULL` (`'FOLDER' \| 'FILE'`) |
| `name` | `TEXT` | `TEXT` | `NOT NULL` (sanitized display name, 1–255 chars) |
| `path` | `TEXT` | `TEXT` | `NOT NULL` (**Materialized Path**: `/<ancestor_id>/<id>/`) |
| `size` | `INTEGER` | `BIGINT` (number) | `NOT NULL DEFAULT 0` (bytes; `0` for `FOLDER`) |
| `mime_type` | `TEXT` | `TEXT` | Nullable (`NULL` for `FOLDER`) |
| `storage_key` | `TEXT` | `TEXT` | Nullable (`NULL` for `FOLDER`; e.g., `blobs/<uuidv7>`) |
| `thumbnail_key` | `TEXT` | `TEXT` | Nullable (e.g., `thumbs/<node_id>.webp`) |
| `thumbnail_status` | `TEXT` | `TEXT` | `NOT NULL DEFAULT 'NONE'` (`'NONE' \| 'PENDING' \| 'READY' \| 'FAILED'`) |
| `checksum_sha256` | `TEXT` | `TEXT` | Nullable (hex SHA-256 of assembled blob) |
| `is_starred` | `INTEGER` (bool) | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `deleted_at` | `INTEGER` | `BIGINT` (number) | Nullable (non-null = soft-deleted in Trash) |
| `created_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |
| `updated_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |

**Required Indexes on `nodes`:**
- `idx_nodes_owner_parent_deleted` on `(owner_id, parent_id, deleted_at)` — Primary folder listing query.
- `idx_nodes_owner_path` on `(owner_id, path)` — Subtree ancestry check, bulk subtree move, and recursive permanent delete.
- `idx_nodes_owner_path_pattern` *(PostgreSQL only)* on `(owner_id, path text_pattern_ops)` — Ensures UTF-8 PostgreSQL databases use B-tree index range scans for `LIKE '/<ancestor>/%'` prefix queries instead of falling back to sequential scans.
- `idx_nodes_owner_name` on `(owner_id, name)` — User-scoped search.
- `idx_nodes_owner_starred` *(Partial index: `WHERE is_starred = true/1 AND deleted_at IS NULL`)* on `(owner_id, updated_at)` — Compact Starred view queries without indexing non-starred rows.
- `idx_nodes_deleted_at` *(Partial index: `WHERE deleted_at IS NOT NULL`)* on `(deleted_at)` — Compact Trash listing and hourly retention purge.

**Partial Index on `upload_sessions`:**
- `idx_upload_sessions_active_expires` *(Partial index: `WHERE status = 'ACTIVE'`)* on `(expires_at)` — Fast stale-upload garbage collection without scanning completed/aborted history.

> [!tip] Materialized Path Invariants
> - Root-level node `R` has `parent_id = NULL` and `path = '/<R.id>/'`.
> - Child `C` inside `R` has `parent_id = R.id` and `path = '/<R.id>/<C.id>/'`.
> - **Move Validation:** Before moving `source` into `targetParent`, verify `targetParent === null || (!targetParent.path.startsWith(source.path) && targetParent.deletedAt === null)`.
> - **Subtree Prefix Rewrite:** Inside a single transaction, replace leading `source.path` with `newSourcePath` for all rows matching `owner_id = userId AND path LIKE `${source.path}%``.
> - **Restore Fallback:** When restoring a trashed node whose `parent_id` no longer exists or is still trashed, set `parent_id = NULL` and rewrite its subtree `path` to root `/<node.id>/...`.

---

### 2.4 `shares`
Capability-based public links for files and folders.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `TEXT` | PK (UUIDv7) |
| `token` | `TEXT` | `TEXT` | `NOT NULL`, `uniqueIndex('shares_token_unique')` ($\ge 21$-char CSPRNG base64url) |
| `node_id` | `TEXT` | `TEXT` | `NOT NULL`, FK -> `nodes.id ON DELETE CASCADE`, Indexed |
| `created_by` | `TEXT` | `TEXT` | `NOT NULL`, FK -> `users.id ON DELETE CASCADE` |
| `permission` | `TEXT` | `TEXT` | `NOT NULL DEFAULT 'VIEWER'` (`'VIEWER' \| 'EDITOR'`) |
| `password_hash` | `TEXT` | `TEXT` | Nullable (Argon2id hash when password-protected) |
| `expires_at` | `INTEGER` | `BIGINT` (number) | Nullable |
| `allow_download` | `INTEGER` (bool) | `BOOLEAN` | `NOT NULL DEFAULT true` |
| `download_count` | `INTEGER` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `max_downloads` | `INTEGER` | `INTEGER` | Nullable |
| `created_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |

---

### 2.5 `upload_sessions`
Tracks active multipart/chunked uploads and enforces quota & cleanup.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `TEXT` | PK (UUIDv7) |
| `owner_id` | `TEXT` | `TEXT` | `NOT NULL`, FK -> `users.id ON DELETE CASCADE` (quota owner) |
| `parent_id` | `TEXT` | `TEXT` | Nullable (target `FOLDER` `nodes.id`; normalized to `rootSharedNode.id` for guest share uploads) |
| `share_id` | `TEXT` | `TEXT` | Nullable, FK -> `shares.id ON DELETE CASCADE` |
| `file_name` | `TEXT` | `TEXT` | `NOT NULL` (sanitized filename) |
| `mime_type` | `TEXT` | `TEXT` | `NOT NULL` |
| `total_size` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |
| `chunk_size` | `INTEGER` | `INTEGER` | `NOT NULL` |
| `total_parts` | `INTEGER` | `INTEGER` | `NOT NULL` |
| `uploaded_parts_json` | `TEXT` | `TEXT` | `NOT NULL DEFAULT '[]'` (JSON serialized `UploadedPartRecord[]`) |
| `storage_key` | `TEXT` | `TEXT` | `NOT NULL` (`blobs/<uuidv7>`) |
| `provider_upload_id` | `TEXT` | `TEXT` | Nullable (S3 Multipart `UploadId` or local upload UUID) |
| `status` | `TEXT` | `TEXT` | `NOT NULL DEFAULT 'ACTIVE'` (`'ACTIVE' \| 'COMPLETED' \| 'ABORTED'`) |
| `expires_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL`, Indexed (default `+24h`) |
| `created_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |

---

### 2.6 `system_settings`
Key-value instance configuration table.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `key` | `TEXT` | `TEXT` | PK (`'setup_completed' \| 'instance_name' \| 'registration_mode' \| 'default_quota_bytes' \| 'max_file_size_bytes'`) |
| `value` | `TEXT` | `TEXT` | `NOT NULL` (JSON-serialized typed setting value) |
| `updated_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |

---

### 2.7 `invites`
Admin-generated invite tokens and SMTP-free one-time password reset tokens.

| Column | SQLite Type | PostgreSQL Type | Constraints & Semantics |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `TEXT` | PK (UUIDv7) |
| `token_hash` | `TEXT` | `TEXT` | `NOT NULL`, `uniqueIndex('invites_token_hash_unique')` (SHA-256 hex) |
| `type` | `TEXT` | `TEXT` | `NOT NULL` (`'REGISTRATION_INVITE' \| 'PASSWORD_RESET'`) |
| `target_user_id` | `TEXT` | `TEXT` | Nullable, FK -> `users.id ON DELETE CASCADE` (required for `PASSWORD_RESET`) |
| `created_by` | `TEXT` | `TEXT` | `NOT NULL`, FK -> `users.id ON DELETE CASCADE` |
| `max_uses` | `INTEGER` | `INTEGER` | `NOT NULL DEFAULT 1` |
| `used_count` | `INTEGER` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `expires_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |
| `created_at` | `INTEGER` | `BIGINT` (number) | `NOT NULL` |

---

## 3. Startup Auto-Migration Sequence & Multi-Replica Safety

On server startup (`apps/api/src/db/index.ts`) **before binding the HTTP listener**:
1. Inspect `env.DB_DRIVER` (`sqlite` vs `postgres`).
2. **SQLite WAL Mode:** Ensure parent directory exists and execute:
   ```sql
   PRAGMA journal_mode = WAL;
   PRAGMA synchronous = NORMAL;
   PRAGMA foreign_keys = ON;
   PRAGMA busy_timeout = 5000;
   PRAGMA temp_store = MEMORY;
   ```
3. **PostgreSQL Production Pooling & Multi-Replica Migrations:**
   - **Startup Retry:** Retry initial database connection up to 5 times with exponential backoff so containerized stacks tolerate cold-starting PostgreSQL containers.
   - **Pooler-Safe Client (`postgres.js`):** Configure `prepare: false` (required for Supavisor / PgBouncer transaction-mode poolers), bounded `max: DB_POOL_MAX` (default `10`), `idle_timeout: 20`, `connect_timeout: 10`, and `ssl` resolved via `DB_SSL` (`auto` | `require` | `disable`).
   - **Direct Migration URL & Advisory Lock:** If `DIRECT_DATABASE_URL` is configured (recommended for Supabase / Neon transaction poolers), run migrations over a dedicated single-connection direct client (`max: 1`); otherwise use the primary pool. Wrap `migrate()` in `pg_advisory_lock(hashtext('vexel_schema_migrations'))` / `pg_advisory_unlock(...)` so concurrent replica boots serialize migrations cleanly without DDL race conditions.
   - **First-Run Setup Race Protection:** Serialize initial admin creation using transaction-scoped `pg_advisory_xact_lock(hashtext('vexel_first_run_setup'))` instead of table-level exclusive locks.
4. Run Drizzle `migrate(db, { migrationsFolder })` for the active dialect (`migrations/sqlite` or `migrations/pg`).
5. Seed default `system_settings` with `onConflictDoNothing`:
   - `instance_name`: `"Vexel"`
   - `registration_mode`: `"INVITE_ONLY"`
   - `default_quota_bytes`: `10737418240` (10 GiB)
   - `max_file_size_bytes`: `5368709120` (5 GiB)
   - `setup_completed`: `false`

> [!tip] In-Process Dual-Dialect Contract Tests
> `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`, `shares-uploads.repo.test.ts`, and `admin-housekeeping.repo.test.ts` run identical repository contract suites (`describe.each(["sqlite", "postgres"])`) against both native `Bun.sqlite` and an in-process PostgreSQL engine (`@electric-sql/pglite`) using our real `migrations/pg/*.sql` files — proving SQL parity (including JSON array append `json_insert` vs `jsonb ||`, atomic `max_downloads` caps, SQL admin aggregates, escaped LIKE search, transactional session revocation on suspend, partial-index expired Trash queries, and transactional `insertFileNodeWithQuota`) on every `bun test` invocation without requiring a running Docker daemon.

---

## 4. Repository Seam Additions (`UserRepository`, `NodeRepository`, `InviteRepository`, `ShareRepository`, `UploadSessionRepository`)

- **`UserRepository` (`user.repo.ts`):**
  - `countActiveAdmins()`, `getAdminStats()` (single SQL aggregate), `listUsers({ search, limit, offset })` (escaped LIKE), and `updateUserAdmin()` (atomic transaction that revokes all user sessions when `isActive: false`).
- **`NodeRepository` (`node.repo.ts`):**
  - `findById(nodeId)` *(unscoped)* — Used exclusively by `ShareService` and guest `UploadService` flows immediately followed by `assertNodeWithinShareScope()`. All private `/api/nodes/*` flows continue using `findByIdForOwner(ownerId, nodeId)`.
  - `listChildrenForShare(ownerId, parentId)` — Returns active (`deleted_at IS NULL`) direct children ordered deterministically (folders first, case-insensitive name, ID tie-break).
  - `insertFileNodeWithQuota(input)` — Used by `UploadService.completeUpload()` to atomically verify sibling conflict, increment `users.storage_used` conditionally against `storage_quota`, and insert the `FILE` node in one transaction.
  - `getAdminNodeStats()`, `updateThumbnailState()` (active-only update for `ThumbnailService`), and `listExpiredTrashedRoots(cutoffMs)` (leveraging partial index `idx_nodes_deleted_at` for hourly `HousekeepingJob`).
- **`InviteRepository` (`invite.repo.ts`):**
  - `listByType(type)` and `deleteById(id)` supporting `/api/admin/invites`.
- **`ShareRepository` (`share.repo.ts`):**
  - `create`, `findByToken`, `findById`, `listByCreatedBy`, `update` (owner-scoped with no-op empty-update guard), `deleteById` (owner-scoped), and `atomicIncrementDownload` (`WHERE id = :id AND (max_downloads IS NULL OR download_count < max_downloads)`).
- **`UploadSessionRepository` (`upload-session.repo.ts`):**
  - `create`, `findActive`, `findActiveForOwner`, `findByIdScoped` (isolates `(id, owner_id, share_id)` while preserving expired rows so callers can emit `410 UPLOAD_SESSION_EXPIRED`), `appendPart` (`json_insert` in SQLite, `jsonb ||` in PostgreSQL), `markCompleted` (conditional `status = 'ACTIVE'`), `markAborted`, and `purgeExpired`.

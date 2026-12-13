---
title: "Plan 004: Enforce PostgreSQL TLS Verification, Atomic Delete Quota & Anti-Enumeration"
description: Fix PostgreSQL TLS certificate verification downgrade, make PG permanent-delete quota subtraction atomic via DELETE RETURNING, and eliminate INVITE_ONLY email enumeration on PG.
type: plan
status: done
priority: P1
effort: S
risk: MED
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/security
  - vexel/postgres
---

# Plan 004: Enforce PostgreSQL TLS Verification, Atomic Delete Quota & Anti-Enumeration

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `004` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/api/src/db/index.ts apps/api/src/config/env.ts apps/api/src/db/repositories/node.pg.repo.ts apps/api/src/db/repositories/user.pg.repo.ts`
> Compare the "Current state" excerpts below against live code before editing; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]]
- **Category**: security, bug
- **Planned at**: commit `13c3094`, 2026-12-13

## Why this matters

Three PostgreSQL-specific security and data-integrity bugs affect cloud deployments:
1. `resolvePostgresSsl` (`apps/api/src/db/index.ts:104-126`) maps `sslmode=verify-full`, `sslmode=verify-ca`, and managed cloud hosts (`.supabase.co`, `.neon.tech`, `.railway.app`, `.render.com`, `.aivencloud.com`) to `postgres.js`'s `ssl: "require"`, which sets `rejectUnauthorized: false` and disables TLS certificate verification (allowing MITM attacks even when an operator explicitly configured `sslmode=verify-full`).
2. `permanentlyDeleteSubtrees` and `permanentlyDeleteAllTrashed` (`apps/api/src/db/repositories/node.pg.repo.ts:503-573`) run `SELECT` -> compute `freedBytes` -> `DELETE` -> subtract `freedBytes`. Under PostgreSQL `READ COMMITTED`, two concurrent delete/Empty-Trash requests read the same rows and both subtract `freedBytes`, double-crediting `users.storage_used`.
3. `registerUserWithSession` (`apps/api/src/db/repositories/user.pg.repo.ts:166-193`) checks `usersPg.email` *before* validating `params.inviteTokenHash`, diverging from `user.sqlite.repo.ts:166-201` and allowing unauthenticated email enumeration (`409` vs `400`) in default `INVITE_ONLY` mode; it also does not catch PostgreSQL unique-violation (`23505`) on concurrent registration.

## Current state

- `apps/api/src/db/index.ts:104-126`:
```ts
export function resolvePostgresSsl(
  sslMode: AppEnv["DB_SSL"],
  url: string,
): "require" | false | undefined {
  if (sslMode === "require") return "require";
  if (sslMode === "disable") return false;
  if (
    url.includes("sslmode=require") ||
    url.includes("sslmode=verify-full") ||
    url.includes("sslmode=verify-ca")
  ) {
    return "require";
  }
```
- `apps/api/src/db/repositories/node.pg.repo.ts:503-573`: `permanentlyDeleteSubtrees` and `permanentlyDeleteAllTrashed` issue a `tx.select(...)` followed by a separate `tx.delete(...)` without `.returning(...)`.
- `apps/api/src/db/repositories/user.pg.repo.ts:166-193`: checks `existingEmail` at lines 166–174 before updating `invitesPg` at lines 176–193. Compare with exemplar `apps/api/src/db/repositories/user.sqlite.repo.ts:166-201` which validates `inviteTokenHash` first and rolls back `usedCount` on `existingEmail`.

ADR constraints:
- `ADR-0001`: Both SQLite and PostgreSQL repositories must maintain identical behavioral contracts and use explicit `db.select()`/`db.delete()` builders only.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Repository tests (SQLite + PGlite) | `bun test apps/api/src/db/repositories/__tests__/` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck | `bun run typecheck` | exit 0 |
| Lint | `bun run lint` | exit 0 |

## Suggested executor toolkit

- Skills: `drizzle`, `supabase-postgres-best-practices`, `security-review`.

## Scope

**In scope**:
- `apps/api/src/config/env.ts` (add `"verify-full"` option to `DB_SSL` enum)
- `apps/api/src/db/index.ts` (`resolvePostgresSsl`)
- `apps/api/src/db/repositories/node.pg.repo.ts` (`permanentlyDeleteSubtrees`, `permanentlyDeleteAllTrashed`)
- `apps/api/src/db/repositories/user.pg.repo.ts` (`registerUserWithSession`)
- `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` (add cross-dialect regression tests)
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Changing SQLite repository delete logic (SQLite serializes writers via single-writer lock).
- Rewriting `LIKE` prefix predicates (handled in [[008-database-hot-path-and-schema-parity|Plan 008]]).

## Git workflow

- Branch: `fix/plan-004-postgres-tls-and-integrity`
- Commit style: `fix(db): enforce PG TLS verification, atomic DELETE RETURNING quota, and invite-first registration`
- Do NOT push unless instructed.

## Steps

### Step 1: Fix `resolvePostgresSsl` TLS verification in `env.ts` and `db/index.ts`

1. In `apps/api/src/config/env.ts`, widen `DB_SSL` from `z.enum(["auto", "require", "disable"])` to `z.enum(["auto", "require", "verify-full", "disable"])`.
2. In `apps/api/src/db/index.ts`, change `resolvePostgresSsl` return type to `"require" | { rejectUnauthorized: true } | false | undefined`:
   - `if (sslMode === "disable") return false;`
   - `if (sslMode === "verify-full") return { rejectUnauthorized: true };`
   - `if (url.includes("sslmode=verify-full") || url.includes("sslmode=verify-ca")) return { rejectUnauthorized: true };`
   - `if (sslMode === "require") return "require";`
   - `if (url.includes("sslmode=require")) return "require";`
   - For `CLOUD_TLS_HOST_SUFFIXES` (`.supabase.co`, `.supabase.com`, `.neon.tech`, `.railway.app`, `.render.com`, `.aivencloud.com`), return `{ rejectUnauthorized: true }` under `DB_SSL=auto` (all use public-CA certificates; operators with self-signed certs can still set `DB_SSL=require`).

**Verify**: `bun run typecheck` → exit 0.

### Step 2: Make `permanentlyDeleteSubtrees` and `permanentlyDeleteAllTrashed` atomic in `node.pg.repo.ts`

In `apps/api/src/db/repositories/node.pg.repo.ts`:
- Replace the `tx.select(...)` + `tx.delete(...)` pair in `permanentlyDeleteSubtrees` (`lines 503-522`) with a single atomic `DELETE ... RETURNING`:
```ts
        const deletedRows = await tx
          .delete(nodesPg)
          .where(and(eq(nodesPg.ownerId, params.ownerId), or(...pathPredicates)))
          .returning({
            id: nodesPg.id,
            type: nodesPg.type,
            size: nodesPg.size,
            storageKey: nodesPg.storageKey,
            thumbnailKey: nodesPg.thumbnailKey,
          });

        if (deletedRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(deletedRows);
```
- Apply the exact same single-statement `tx.delete(nodesPg).where(and(eq(nodesPg.ownerId, ownerId), isNotNull(nodesPg.deletedAt))).returning(...)` pattern to `permanentlyDeleteAllTrashed` (`lines 541-560`).

**Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` → all pass.

### Step 3: Validate `inviteTokenHash` before checking email & catch `23505` in `user.pg.repo.ts`

In `apps/api/src/db/repositories/user.pg.repo.ts:161-215`:
1. Move the `if (params.inviteTokenHash)` atomic `UPDATE invites SET used_count = used_count + 1 ... RETURNING id` block **above** the `existingEmail` check (matching `user.sqlite.repo.ts:166-201`).
2. If `existingEmail` is found and `params.inviteTokenHash` was consumed, decrement `usedCount` (or throw a sentinel/rollback inside the transaction) and return `{ ok: false, reason: "EMAIL_ALREADY_EXISTS" }`.
3. Wrap the `tx.insert(usersPg)` in a `try/catch` that inspects PostgreSQL error code `23505` (checking `err.code === "23505"` or `err.cause?.code === "23505"`); on unique email conflict, roll back cleanly and return `{ ok: false, reason: "EMAIL_ALREADY_EXISTS" }`.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/` → all pass.

## Test plan

Add tests in `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` (running across both SQLite and PGlite):
1. **`resolvePostgresSsl` unit tests**: Verify `sslmode=verify-full`, `DB_SSL=verify-full`, and `.supabase.co` under `auto` return `{ rejectUnauthorized: true }`, while `DB_SSL=require` returns `"require"` and `DB_SSL=disable` returns `false`.
2. **PG `INVITE_ONLY` anti-enumeration parity**: Call `registerUserWithSession` with an *existing* email and an *invalid* `inviteTokenHash`; assert BOTH SQLite and PGlite return `{ ok: false, reason: "INVALID_INVITE_TOKEN" }`.
3. **Permanent delete idempotency**: Call `permanentlyDeleteSubtrees` / `permanentlyDeleteAllTrashed` twice on the same nodes; assert the second call returns `{ deletedCount: 0, freedBytes: 0 }` and `users.storageUsed` is decremented only once.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/` → all pass, including all new tests on both SQLite and PGlite.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with all new cross-dialect tests passing
- [ ] `bun run build` exits 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `004` updated to `DONE`

## STOP conditions

Stop and report back if:
- PGlite in `bun test` rejects `.returning()` syntax on `tx.delete(nodesPg)` (unexpected Drizzle/PGlite mismatch).
- Any existing test in `apps/api/src/__tests__/` asserts `resolvePostgresSsl` returns `"require"` for `.supabase.co` or `sslmode=verify-full` — inspect and report before changing it.

## Maintenance notes

- Notice: Some Supabase direct/pooler connections use Supabase's CA chain; `{ rejectUnauthorized: true }` validates against Node/Bun's trusted CA bundle (which trusts Supabase's DigiCert/Let's Encrypt chains). If an operator ever uses a private self-signed Postgres CA, they can set `DB_SSL=require` until an optional `DB_SSL_CA_PATH` env var is added.
- Plan [[008-database-hot-path-and-schema-parity|008]] will subsequently replace the `LIKE` predicate inside `permanentlyDeleteSubtrees` with B-tree range bounds.

---
title: "ADR-0001: Dual-Dialect Database Seam (SQLite WAL & PostgreSQL)"
description: Isolate SQLite WAL and native PostgreSQL types (uuid, timestamptz, jsonb, CHECK) behind Drizzle repositories using UUIDv7 keys and explicit query builders.
type: adr
status: accepted
date: 2026-11-28
tags:
  - vexel/adr
  - vexel/database
aliases:
  - ADR-0001
related:
  - "[[00-Home]]"
  - "[[Database-Schema-and-Repositories]]"
---

# ADR-0001: Dual-Dialect SQLite WAL & PostgreSQL Behind Repository Seam

## Status
Accepted (Binding)

## Context
Vexel must run with zero external containers on resource-constrained homelabs (CasaOS/ZimaOS on Intel N100 or Raspberry Pi) while also supporting stateless horizontal cloud deployments (Railway, Fly.io, Coolify with Supabase/Neon PostgreSQL). Supporting two SQL dialects directly inside domain services leaks dialect conditionals everywhere, whereas shipping PostgreSQL inside a homelab container wastes 150+ MB RAM.

## Decision
1. **Repository Seam:** Domain services (`apps/api/src/services/*`) are strictly forbidden from importing Drizzle schemas (`sqlite.ts`, `pg.ts`) or database drivers directly. All persistence operations pass through `apps/api/src/db/repositories/*.repo.ts`.
2. **Cross-Dialect Schema & Seam Mapping Rules:**
   - **Primary & Foreign Keys:** Application-generated **UUIDv7** (`Bun.randomUUIDv7()`) stored as `TEXT` in SQLite and native 16-byte binary `uuid` in PostgreSQL. Never use `SERIAL`, `BIGSERIAL`, or composite primary keys.
   - **Enums:** Stored as `TEXT` typed with `$type<DomainUnion>()`, backed by Zod schemas and PostgreSQL `CHECK (...)` constraints. **Never use PostgreSQL `pgEnum`** (expensive and fragile to migrate).
   - **Timestamps:** Exposed uniformly across the repository seam and API DTOs as Unix epoch milliseconds (`number`). Stored as `INTEGER` in SQLite and native timezone-aware `timestamptz` (`timestamp(..., { withTimezone: true, mode: 'date' })`) in PostgreSQL, mapped cleanly in `apps/api/src/db/repositories/pg-mappers.ts`.
   - **Booleans:** `INTEGER` `{ mode: 'boolean' }` in Drizzle SQLite and `BOOLEAN` in Drizzle PostgreSQL, exposed uniformly as TypeScript `boolean`.
   - **JSON Columns:** Strictly typed interfaces (`UploadedPartRecord[]`, `SystemSettingsMap`) stored as serialized `TEXT` in SQLite and native PostgreSQL `jsonb` (`pg-mappers.ts` adapts cleanly at the PG boundary) — never untyped `Record<string, unknown>` blobs.
3. **Explicit Builder Queries Only:** Repositories **must** use Drizzle's `db.select()`, `db.insert()`, `db.update()`, and `db.delete()` builders. **`db.query.*` relational queries (`findFirst`, `findMany`, `with:`) are banned** due to fragile lateral JSON joins.
4. **SQLite Concurrency Pragmas:** Every SQLite connection executes `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`, and `temp_store = MEMORY` on startup, and runs `PRAGMA wal_checkpoint(TRUNCATE)` on graceful shutdown.

## Consequences
- **Positive:** Identical domain behavior across homelab and cloud; chronological index locality from UUIDv7; zero `SQLITE_BUSY` errors under parallel chunk uploads; predictable SQL execution plans.
- **Trade-off:** Maintaining parallel `sqlite.ts` and `pg.ts` table declarations and migration folders (`migrations/sqlite` and `migrations/pg`), mitigated by shared domain row types in `schema/types.ts` and integration tests running against the repository contract.

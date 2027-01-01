---
title: Ubiquitous Language & Domain Glossary
description: Canonical domain vocabulary and deep architectural module seams for Vexel.
type: reference
quadrant: reference
status: active
updated: 2026-12-01
tags:
  - vexel/glossary
  - vexel/ssot
  - vexel/architecture
aliases:
  - Glossary
  - Domain Model
related:
  - "[[00-Home]]"
  - "[[ARCHITECTURE]]"
  - "[[Vision-and-Architecture-Overview]]"
---

# Domain Glossary & Architectural Seams

> [!info] Purpose of This Glossary
> Every identifier in TypeScript schemas, Drizzle repositories, Hono routes, React stores, and documentation **must** use the exact domain terms defined below. Do not invent synonyms (e.g., do not mix `Item`, `Entry`, `Document`, or `Directory` when referring to a `Node`).

---

## 1. Core Domain Entities

| Term | Canonical Type / Table | Definition |
| :--- | :--- | :--- |
| **User** | `User` / `users` | An authenticated account (`ADMIN` or `USER` role) owning a private root drive, storage quota, sessions, and shares. |
| **Session** | `Session` / `sessions` | A stateful, revocable device login session backed by a SHA-256 hashed 32-byte random token stored in an `HttpOnly` cookie (`vexel_session`). |
| **Node** | `Node` / `nodes` | Unified representation of either a `FILE` or a `FOLDER` in a user's drive hierarchy. Root-level items have `parentId = null`. |
| **Materialized Path** | `NodePath` (`nodes.path`) | Slash-delimited ancestry chain of UUIDv7 node IDs with leading and trailing slashes: `/<ancestor_id>/<node_id>/`. Enables $O(1)$ subtree validation and bulk subtree moves without recursive queries. |
| **Managed Blob** | Physical object | Immutable binary payload stored by `StorageKey` rather than original OS filename or folder tree, eliminating OS path-character bugs and race conditions. |
| **Storage Key** | `StorageKey` (`nodes.storage_key`) | Opaque relative identifier (`blobs/<uuidv7>` or `thumbs/<node_id>.webp`) resolved to sharded local paths or S3 object keys solely inside a `StorageAdapter`. |
| **Upload Session** | `UploadSession` / `upload_sessions` | Stateful tracker coordinating resumable chunked uploads (`LocalDiskAdapter`) or presigned S3 multipart uploads (`S3CompatibleAdapter`) prior to creating a final `Node`. |
| **Capability Share** | `Share` / `shares` | Unauthenticated public link (`/s/:token`) granting `VIEWER` or `EDITOR` access strictly to a `rootSharedNode` and its descendants (`ShareScope`). |
| **Share Scope** | Security invariant | The subtree invariant `targetNode.id === rootSharedNode.id \|\| targetNode.path.startsWith(rootSharedNode.path)` with `targetNode.ownerId === rootSharedNode.ownerId` and `deletedAt === null`. |
| **Invite** | `Invite` / `invites` | Single- or multi-use SHA-256 hashed token issued by an `ADMIN` for `REGISTRATION_INVITE` or SMTP-free `PASSWORD_RESET`. |
| **Trash (Soft Delete)** | `nodes.deleted_at` | Non-null Unix millisecond timestamp marking a `Node` as trashed. Retained until restored or purged permanently after `TRASH_RETENTION_DAYS`. |

---

## 2. Deep Module Architecture Vocabulary

Following our codebase architecture principles (`improve-codebase-architecture`), Vexel favors **deep modules** - small, strict interfaces hiding substantial implementation complexity - and avoids shallow pass-through wrappers.

| Concept | Definition in Vexel | Concrete Seam |
| :--- | :--- | :--- |
| **Database Seam** | Dialect-agnostic persistence boundary hiding SQLite (`bun:sqlite` + WAL) vs PostgreSQL (`postgres.js`) differences, boolean/timestamp normalization, and atomic SQL updates. | `apps/api/src/db/repositories/*.repo.ts` (see [[ADR-0001-Dual-Dialect-Database-Seam]]) |
| **Storage Seam** | Stream-first binary I/O boundary hiding local two-level directory sharding, atomic temp-file renames, HTTP `Range` slicing, and S3/R2 multipart + presigned URL orchestration. | `StorageAdapter` in `apps/api/src/storage/adapter.ts` (see [[ADR-0002-Managed-Blob-Storage-and-Materialized-Path]]) |
| **RPC Contract Seam** | Compile-time + runtime boundary sharing Zod request validation and inferred response types between `apps/api` and `apps/web` with zero manual DTO duplication. | `AppType` exported from `apps/api/src/app.ts` consumed via `hc<AppType>` |
| **UI Component Seam** | Pure presentation layer built strictly on `@astryxdesign/core` tokens and components with zero knowledge of Hono RPC, TanStack Query, or Vexel domain services. | Astryx Design System in `apps/web` (see [[ADR-0005-Astryx-Design-System-and-Fluid-UI]]); richer workspace components remain planned. |

---

## 3. Branded Primitives (`packages/shared`)

To prevent accidental ID mix-ups at compile time (see `typescript-best-practices`), domain identifiers are validated at trust boundaries with Zod `.brand()` schemas:

- `UserId` - UUIDv7 identifying a `users.id`
- `NodeId` - UUIDv7 identifying a `nodes.id`
- `ShareId` - UUIDv7 identifying a `shares.id`
- `ShareToken` - URL-safe base64url capability string ($\ge 21$ chars)
- `UploadSessionId` - UUIDv7 identifying an `upload_sessions.id`
- `StorageKey` - Validated internal blob/thumbnail key (never user-supplied)
- `SqliteBackupManager` - Deep module (`apps/api/src/db/sqlite-backup.ts`) encapsulating SQLite `VACUUM INTO` snapshots, hostile-SQLite sandbox validation, symlink-safe downloads, and staged atomic restore-on-restart (`applyStagedSqliteRestore`) behind a narrow interface on `DatabaseContext`

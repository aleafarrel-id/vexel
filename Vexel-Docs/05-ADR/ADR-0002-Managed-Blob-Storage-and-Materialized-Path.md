---
title: "ADR-0002: Managed Sharded Blob Storage & Materialized Path Hierarchy"
description: Decouple logical drive hierarchy from physical storage using UUIDv7 sharded blobs and slash-delimited Materialized Paths.
type: adr
status: accepted
date: 2026-11-28
tags:
  - vexel/adr
  - vexel/storage
aliases:
  - ADR-0002
related:
  - "[[00-Home]]"
  - "[[Storage-Adapter-Specification]]"
  - "[[Database-Schema-and-Repositories]]"
---

# ADR-0002: Managed Sharded Blob Storage & Materialized Path Hierarchy

## Status
Accepted (Binding)

## Context
Mirroring user folder structures directly onto the host OS filesystem introduces severe failure modes:
- Illegal filename characters across Linux, Windows, macOS, and S3 keys (`:`, `\`, trailing dots, Unicode normalization collisions).
- $O(N)$ physical disk I/O (or impossible S3 copy+delete storms) when renaming or moving a top-level folder containing 50,000 files.
- Race conditions between concurrent web uploads, soft-deletes (Trash), and OS filesystem state.

## Decision
1. **Managed Blob Storage:** Physical file bytes are immutable blobs addressed solely by an opaque `storage_key` (`blobs/<uuidv7>`).
   - On `LocalDiskAdapter`, blobs are stored in a two-level shard tree derived from the final four alphanumeric characters of the storage-key identifier: `<DATA_DIR>/blobs/<id[-4..-2]>/<id[-2..]>/<id>`. Using the trailing characters distributes UUIDv7 identifiers by their random bits rather than their timestamp prefix.
   - Temporary upload chunks live on the **same filesystem mount** (`<DATA_DIR>/tmp/uploads/<session_id>/`) so final assembly commits via an atomic POSIX/OS `fs.rename` without `EXDEV` errors.
2. **Materialized Path Hierarchy:** Logical folder trees live exclusively in `nodes`:
   - Every node stores `parent_id` (for fast direct children listing via `(owner_id, parent_id, deleted_at)`) AND `path` formatted strictly as `/<root_ancestor_id>/.../<node_id>/` (always leading and trailing `/`).
   - Moving a folder validates `!targetParent.path.startsWith(sourceNode.path)` (preventing circular loops) and updates the subtree's `path` prefix in a single database transaction - zero physical files move on disk or S3.

## Consequences
- **Positive:** Instantaneous $O(1)$ blob rename/move/trash regardless of folder size; complete immunity to OS path traversal via user filenames; identical semantics between Local Disk and S3/R2.
- **Trade-off:** Host administrators browsing `<DATA_DIR>/blobs` directly in SSH see UUIDv7 blobs rather than human folder names (optional external read/mount indexing is deferred to a post-MVP plugin).

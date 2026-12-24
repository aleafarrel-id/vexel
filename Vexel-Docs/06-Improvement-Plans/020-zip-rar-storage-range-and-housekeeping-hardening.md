---
title: "Plan 020: Batch ZIP, Archive Preview (ZIP/RAR), Storage Adapters, HTTP Range, Thumbnails & Housekeeping Edge Cases"
description: Fix batch ZIP case-insensitive/file-vs-dir collisions, empty folders, and unbounded queries; fix ZIP/RAR corrupted CD, duplicate-entry concatenation, and RAR symlink/hardlink detection; harden LocalDisk/S3 uploadPart & completeMultipartUpload errors; fix RFC 9110 Range, housekeeping trash root filter, thumbnail deterministic retry, and ShareScope guards.
type: plan
status: done
priority: P1
effort: M
risk: MED
planned_at: 7037d48
updated: 2026-12-24
tags:
  - vexel/plans
  - vexel/correctness
  - vexel/storage
  - vexel/wave-3
---

# Plan 020: Batch ZIP, Archive Preview (ZIP/RAR), Storage Adapters, HTTP Range, Thumbnails & Housekeeping Edge Cases

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. After closing each defect, execute **both** the closure tests and the **Related-Feature Regression Matrix**. When done, update Plan `020` status to `DONE` in [[06-Improvement-Plans/README|README]].
>
> **Drift check (run first)**: `git diff --stat 7037d48..HEAD -- apps/api/src/services/archive-zip.ts apps/api/src/services/archive-zip-reader.ts apps/api/src/services/archive-rar-reader.ts apps/api/src/storage/local.adapter.ts apps/api/src/storage/s3.adapter.ts apps/api/src/services/upload.service.ts apps/api/src/services/thumbnail.service.ts apps/api/src/services/share.service.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.pg.repo.ts`
> If any in-scope file changed since `7037d48`, compare against live code before proceeding.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: [[017-head-request-semaphore-deadlock-and-guest-quota-lockout|Plan 017]], [[019-filename-sanitization-unicode-surrogates-bidi-and-copy-safety|Plan 019]]
- **Category**: bug, correctness, storage, archive, file-manager
- **Planned at**: commit `7037d48` (`v1.5.0`), 2026-12-24

## Why this matters

Several backend streaming, archive, storage-adapter, and background-job edge cases cause corrupted downloads, subtle DoS vectors, misleading HTTP `500`s, or stalled cleanup:

1. **Batch ZIP download (`archive-zip.ts:112-137, 238-246`)**:
   - Case-sensitive `usedEntryNames` allows `"Notes.txt"` and `"notes.txt"` at root, overwriting each other on Windows/macOS.
   - File-vs-directory collisions (`"docs"` + `"docs/a.txt"`) break extraction on every OS.
   - Collision prefixing (`${fileNode.id.slice(-6)}_${entryPath}`) prepends a hex prefix onto top-level folder names and does not re-check `usedEntryNames`.
   - Empty folders are silently dropped, and `listActiveSubtreeNodes` lacks a SQL `LIMIT` (a folder with 100k empty folders loads all 100k rows into memory).
2. **Archive Preview & Extract (`archive-zip-reader.ts:307-311, 367-395`, `archive-rar-reader.ts:226-269, 690`)**:
   - Corrupted ZIP Central Directory breaks out of the loop and returns `200 OK` with `entries: []` instead of `422 INVALID_ARCHIVE`.
   - RAR archives containing duplicate/versioned paths cause `7zz e -so` to concatenate every matching entry back-to-back into stdout.
   - RAR symlink/hardlink detection misses Windows+Unix mixed attribute formats (`L_ lrwxrwxrwx`, `LA`, `DL`) and `Hard Link` metadata.
   - Duplicate entry paths inflate `totalUncompressedSize` before dedup, and a directory `foo/` + file `foo` collide on key `"foo"`.
3. **Storage Adapter Upload Edge Cases (`local.adapter.ts:335-352`, `s3.adapter.ts:624-644`, `upload.service.ts:473-482`)**:
   - `LocalDiskAdapter.uploadPart` uses `Bun.write()`, which auto-creates missing parent directories if racing with `abortUpload`/`completeUpload`, and overwrites `part_NNNNN` non-atomically.
   - `S3CompatibleAdapter.completeMultipartUpload` fails to map AWS SDK client errors (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`, `NoSuchUpload`) to `400`, and `upload.service.ts:478` calls `reopenClaimed()` even on `NoSuchUpload` (leaving a dead session `ACTIVE` holding quota for 24h).
4. **HTTP `Range`, Housekeeping, Thumbnails & ShareScope polish**:
   - Multi-range `Range: bytes=0-10, 20-30` returns `416` instead of RFC 9110 `200 OK`, and `bytes=` prefix matching is case-sensitive (`archive-zip.ts:21-33`).
   - `listExpiredTrashedRoots` (`node.sqlite.repo.ts:965-975`, `node.pg.repo.ts:960-970`) omits `TRASH_ROOT_ONLY_SQL`, allowing re-parented older files to stall hourly trash cleanup to 200 files/hour.
   - `ThumbnailService.runJob` (`thumbnail.service.ts:371-394`) leaves deterministic Sharp decode/pixel-bomb errors in `PENDING` for 2–3 hours; concurrent `saveClientThumbnail` (`154-189`) can orphan the losing WebP blob.
   - `assertNodeWithinShareScope` (`share.service.ts:154-160`) lacks a trailing-slash invariant check, and `createShareArchiveZipStream` (`606-620`) opens storage streams before verifying `atomicIncrementDownload()`.

## Current state

- `apps/api/src/services/archive-zip.ts:21-33, 112-137, 224-265` — case-sensitive `Range` & `416` on multi-range; case-sensitive `usedEntryNames`, no dir-vs-file check, broken prefix disambiguation, empty folders omitted, unbounded subtree query.
- `apps/api/src/services/archive-zip-reader.ts:307-311, 367-395` — silent `break` on bad CD signature; `totalUncompressedSize` incremented before dedup; dir/file key collision.
- `apps/api/src/services/archive-rar-reader.ts:226-269, 690` — missing mixed-attr symlink/hardlink checks; `7zz e -so` concatenates duplicate RAR entry paths; pre-dedup size inflation.
- `apps/api/src/storage/local.adapter.ts:335-352` — `Bun.write(partPath, ...)` can recreate aborted upload dir and overwrites non-atomically.
- `apps/api/src/storage/s3.adapter.ts:624-644`, `apps/api/src/services/upload.service.ts:473-482` — unmapped S3 multipart client errors and `reopenClaimed()` on `NoSuchUpload`.
- `apps/api/src/db/repositories/node.sqlite.repo.ts:965-975`, `apps/api/src/db/repositories/node.pg.repo.ts:960-970` — `listExpiredTrashedRoots` missing `TRASH_ROOT_ONLY_SQL`.
- `apps/api/src/services/thumbnail.service.ts:154-189, 371-394` — deterministic Sharp failures stay `PENDING`; concurrent client thumbnail writes can orphan the losing key.
- `apps/api/src/services/share.service.ts:154-160, 606-620` — `assertNodeWithinShareScope` raw `startsWith`; eager `buildArchiveZipStream` before `atomicIncrementDownload()`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Archive, storage & thumbnail tests | `bun test apps/api/src/__tests__/archive-inspector.test.ts apps/api/src/storage/__tests__/local.adapter.test.ts apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `bun-runtime`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/services/archive-zip.ts`
- `apps/api/src/services/archive-zip-reader.ts`
- `apps/api/src/services/archive-rar-reader.ts`
- `apps/api/src/storage/local.adapter.ts`
- `apps/api/src/storage/s3.adapter.ts`
- `apps/api/src/services/upload.service.ts`
- `apps/api/src/services/thumbnail.service.ts`
- `apps/api/src/services/share.service.ts`
- `apps/api/src/db/repositories/node.sqlite.repo.ts`, `apps/api/src/db/repositories/node.pg.repo.ts`
- Corresponding tests across `apps/api/src/**/__tests__/*.test.ts`
- `Vexel-Docs/03-Reference/Archive-Preview-Specification.md` & `Vexel-Docs/06-Improvement-Plans/README.md`

**Out of scope**:
- 0-byte file uploads (requires a separate schema decision on PG `CHECK (total_size > 0)` and frontend empty-file UX — tracked explicitly in "Maintenance notes" below as a deliberate product decision).
- Frontend UI changes (handled in [[021-frontend-dnd-dropzone-upload-queue-and-share-parity|Plan 021]] and [[022-frontend-dialogs-picker-selection-shortcuts-and-preview-hygiene|Plan 022]]).

## Git workflow

Work on `main` or branch `fix/020-archive-storage-range-hardening`. Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Fix batch ZIP collisions, empty folders, bounded subtree query & RFC 9110 `Range`
- In `apps/api/src/services/archive-zip.ts`:
  - Pass a hard SQL `limit` (e.g., `MAX_ARCHIVE_NODES = MAX_ARCHIVE_FILES + 5000`) to `listActiveSubtreeNodes()` so 100k empty folders cannot exhaust RAM.
  - Track both **case-insensitive file paths** (`usedPathsLower`) and **directory prefix paths** (`usedDirPrefixesLower`) so neither `Notes.txt` vs `notes.txt` nor file `docs` vs folder `docs/a.txt` can collide.
  - Disambiguate colliding root selections cleanly by suffixing the colliding top-level item stem (`Notes (2).txt`, `docs (2)/a.txt`) in a bounded loop until unique case-insensitively — never prepending random hex onto parent folder paths without re-checking.
  - Emit empty directory entries (`path + "/"` with 0-byte `fflate` entry) for empty selected folders / empty subfolders so empty folders are preserved in ZIP downloads.
  - In `parseByteRange()`: match `bytes=` case-insensitively (`/^bytes=/i`), and when a multi-range header (contains `,`) is received, return an explicit "ignore range -> serve 200 OK" outcome rather than `416` per RFC 9110 §14.1.2.
- **Verify**: `bun test apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts`

### Step 2: Fix Archive Preview & Extraction edge cases (ZIP & RAR)
- In `apps/api/src/services/archive-zip-reader.ts`:
  - When `cdOffset` does not start with `CENTRAL_DIR_HEADER_SIGNATURE` (or terminates before reading declared entries with corrupted header bytes), throw `AppError("INVALID_ARCHIVE", 422, ...)` instead of silently returning `200 OK` with `entries: []`.
  - Track directory and file keys cleanly (e.g., distinguish directory vs file entries or disallow file/dir overwrite), and only increment `totalUncompressedSize` and scanned counters *after* deduplicating duplicate entry paths.
- In `apps/api/src/services/archive-rar-reader.ts`:
  - Expand symlink/hardlink detection to catch Windows+Unix mixed `Attributes` (`/(?:^|\s)l[rwx-]{9}/`, Windows reparse point/link flags, and `Boolean(block["Hard Link"] || block["Symbolic Link"])`), marking `isSymlink: true` and `extractable: false`.
  - Detect duplicate/versioned entry paths during `parse7zSltOutput`: mark duplicate entries `extractable: false` (because `7zz e -so` concatenates all versions of a duplicate path!) and do not double-count `totalUncompressedSize`.
- **Verify**: `bun test apps/api/src/__tests__/archive-inspector.test.ts`

### Step 3: Harden `LocalDiskAdapter.uploadPart` & `S3CompatibleAdapter.completeMultipartUpload`
- In `apps/api/src/storage/local.adapter.ts`:
  - Write incoming part data to a unique sibling temp file inside `dir` (using `fs.open` with `"wx"` / without creating missing parent directories!) and `rename()` atomically into `part_NNNNN`, verifying `dir` exists without resurrecting an aborted/completed directory.
- In `apps/api/src/storage/s3.adapter.ts` & `apps/api/src/services/upload.service.ts`:
  - Map AWS S3 client errors (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`) to `AppError("UPLOAD_PART_MISMATCH", 400, ...)` and `NoSuchUpload` to `AppError("UPLOAD_SESSION_NOT_FOUND", 404, ...)` (marked non-reopenable).
  - In `upload.service.ts` (`completeUpload`), when `NoSuchUpload` is thrown, mark the session `ABORTED` instead of calling `reopenClaimed()`, freeing its quota reservation immediately.
- **Verify**: `bun test apps/api/src/storage/__tests__/local.adapter.test.ts apps/api/src/storage/__tests__/s3.adapter.test.ts`

### Step 4: Fix Housekeeping `listExpiredTrashedRoots`, Thumbnail failures/orphans & ShareScope polish
- In `node.sqlite.repo.ts` and `node.pg.repo.ts` (`listExpiredTrashedRoots`):
  - Add `TRASH_ROOT_ONLY_SQL` to the `WHERE` predicate so hourly housekeeping always picks true trashed roots rather than stalling on older re-parented child files.
- In `apps/api/src/services/thumbnail.service.ts`:
  - Mark deterministic decode / corrupt-image / `>100 MP` pixel-bomb errors as `FAILED` immediately instead of looping `PENDING` for 2–3 hours.
  - In `saveClientThumbnail()`, handle concurrent updates safely so any overwritten `newThumbKey` that loses the race is deleted from storage rather than orphaned.
- In `apps/api/src/services/share.service.ts`:
  - Switch `assertNodeWithinShareScope()` to use `isWithinMaterializedPath()` (enforcing trailing-slash invariant).
  - In `createShareArchiveZipStream()`, call `atomicIncrementDownload()` *before* instantiating `buildArchiveZipStream()` (and ensure `HEAD` never hits it).
- **Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/__tests__/security-remediations.test.ts`

### Step 5: Closure proofs, related-feature regression checks & docs sync
- Add automated tests proving every item above is closed:
  1. Batch ZIP containing `FolderA/Notes.txt` + `FolderB/notes.txt`, file `docs` + folder `docs/a.txt`, and an empty folder produces unique case-insensitive entries, zero file/dir collisions, and preserves the empty folder entry.
  2. Corrupted ZIP central directory returns `422 INVALID_ARCHIVE`; RAR duplicate entry path is marked `extractable: false` (never concatenated); RAR `L_ lrwxrwxrwx` and `Hard Link` entries are blocked.
  3. `LocalDiskAdapter.uploadPart` racing with `abortMultipartUpload` never recreates the deleted upload dir; S3 `InvalidPart` returns `400` and `NoSuchUpload` aborts the session instead of reopening it.
  4. `Range: bytes=0-10, 20-30` returns `200 OK` (full file) and `Range: BYTES=0-3` returns `206 Partial Content`.
  5. `listExpiredTrashedRoots` returns only trashed roots even when child files have older UUIDs than their trashed parent folder.
  6. Deterministic Sharp decode error transitions directly to `FAILED`.
- Update `Vexel-Docs/03-Reference/Archive-Preview-Specification.md` and mark Plan `020` `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Closure Proof & Related-Feature Regression Matrix

| Check Type | Target Feature / Edge Case | Verification Method |
| :--- | :--- | :--- |
| **Closure Proof** | Batch ZIP case-insensitive dedup, file-vs-dir collision, empty folder preservation, bounded subtree query | New tests in `backend-hardening.test.ts` |
| **Closure Proof** | Corrupted ZIP CD -> `422`; RAR duplicate entry blocked; RAR mixed-attr symlink/hardlink blocked | New tests in `archive-inspector.test.ts` |
| **Closure Proof** | Local `uploadPart` anti-resurrection + atomic write; S3 `InvalidPart` -> `400` & `NoSuchUpload` -> `ABORTED` | New tests in `local.adapter.test.ts` & `s3.adapter.test.ts` |
| **Closure Proof** | Multi-range `Range` -> `200 OK`, uppercase `BYTES=` -> `206` | New tests in `backend-hardening.test.ts` |
| **Closure Proof** | `listExpiredTrashedRoots` selects roots only; Sharp corrupt image -> `FAILED` immediately | New tests in `repositories.repo.test.ts` & thumbnail tests |
| **Related Regression** | Standard ZIP & RAR preview/extract (including ZIP64, CP437, macOS NFD, Data Descriptor) | Existing `archive-inspector.test.ts` |
| **Related Regression** | Single-range video/audio/PDF streaming (`bytes=0-99`, `bytes=-500`, out-of-bounds `416`) | Existing range & stream tests |
| **Related Regression** | Normal multi-part local & S3 presigned uploads + client WebP video thumbnails | Existing upload, thumbnail & `real-infra.integration.test.ts` |
| **Related Regression** | Share `maxDownloads` enforcement on folder ZIP downloads | Existing `security-remediations.test.ts` |

## Done criteria

- [x] Batch ZIP handles case-insensitive duplicates, file-vs-directory collisions, empty folders, and bounded SQL subtree limits.
- [x] ZIP corrupted CD throws `422`; RAR duplicate entries are never concatenated; RAR mixed-attribute symlinks & hardlinks are blocked.
- [x] Local `uploadPart` is atomic and cannot resurrect aborted dirs; S3 multipart client errors map cleanly to `400`/`404` without reopening dead `NoSuchUpload` sessions.
- [x] Multi-range & uppercase `BYTES=` follow RFC 9110; `listExpiredTrashedRoots` filters roots only; deterministic Sharp decode errors mark `FAILED`; `assertNodeWithinShareScope` enforces trailing-slash invariant.
- [x] All closure tests and related-feature regression tests pass; `bun run verify` exits 0; docs & `README.md` updated.

## STOP conditions

- If adding empty-folder ZIP entries causes `archive-zip-reader.ts` or frontend archive download tests to disagree on entry count, inspect both sides before modifying test expectations.
- If `bun run verify` fails after two targeted fix attempts, stop and report.

## Maintenance notes

- **0-Byte File Uploads (Finding #22)**: Currently rejected end-to-end (`InitUploadSchema` `totalSize > 0`, PG `CHECK (total_size > 0)`, `upload.store.ts:75`). If product requirements later decide to support empty files (`.gitkeep`, `__init__.py`), implement via a dedicated small change relaxing `CHECK (total_size >= 0)` and allowing a 0-part `completeUpload` path without breaking chunked upload validation.

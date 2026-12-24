---
title: "Plan 019: Filename Sanitization (BiDi, Surrogates, Windows Safety), Atomic Copy Rollback & Search NFC"
description: Reject lone UTF-16 surrogates, Unicode BiDi spoofing (RTLO), C1 controls, trailing dots, and Windows-illegal names in sanitizeNodeName; make copy/restore name truncation surrogate-safe; harden copyNodes with rollback cleanup, bounded queries, and concurrency/byte guards; and normalize search queries to Unicode NFC.
type: plan
status: done
priority: P1
effort: M
risk: MED
planned_at: 7037d48
updated: 2026-12-24
tags:
  - vexel/plans
  - vexel/security
  - vexel/correctness
  - vexel/wave-3
---

# Plan 019: Filename Sanitization (BiDi, Surrogates, Windows Safety), Atomic Copy Rollback & Search NFC

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. After closing each defect, execute **both** the closure tests and the **Related-Feature Regression Matrix**. When done, update Plan `019` status to `DONE` in [[06-Improvement-Plans/README|README]].
>
> **Drift check (run first)**: `git diff --stat 7037d48..HEAD -- packages/shared/src/sanitize.ts packages/shared/src/mime.ts packages/shared/src/schemas/node.schema.ts apps/api/src/services/node-copy.ts apps/api/src/db/repositories/node.repo.types.ts apps/api/src/db/repositories/node.sqlite.repo.ts apps/api/src/db/repositories/node.pg.repo.ts`
> If any in-scope file changed since `7037d48`, compare against live code before proceeding.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: [[018-atomic-tree-writes-path-integrity-and-sibling-uniqueness|Plan 018]]
- **Category**: security, correctness, file-manager
- **Planned at**: commit `7037d48` (`v1.5.0`), 2026-12-24

## Why this matters

Four high-severity filename, encoding, and copy-engine defects can permanently crash downloads, enable visual file-extension spoofing, corrupt Windows ZIP extractions, or leave partial copied subtrees/blobs behind:

1. **Lone UTF-16 surrogates permanently break downloads (`500 URIError`)**:
   - `sanitizeNodeName()` (`packages/shared/src/sanitize.ts:13-36`) accepts unpaired UTF-16 surrogates (`\uD800–\uDFFF`), and Copy/Restore name truncation (`node-copy.ts:36-38`, `node.repo.types.ts:139-149`) slices by UTF-16 code units, splitting 4-byte emoji near 255 chars into a lone surrogate.
   - `resolveContentDisposition()` (`packages/shared/src/mime.ts:249`) calls `encodeURIComponent(params.fileName)`, which throws an unhandled `URIError` (`500`) on any lone surrogate — permanently bricking downloads for that file.
2. **Unicode BiDi RTLO spoofing & Windows-illegal names**:
   - `sanitizeNodeName()` allows BiDi override/isolate controls (`U+202A–U+202E`, `U+2066–U+2069`, `U+200E`, `U+200F`, `U+061C`) and C1 controls (`U+0080–U+009F`), letting attackers upload `invoice_\u202Efdp.exe` (visually renders as `invoice_exe.pdf`).
   - Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), trailing dots (`"folder."`, `"..."`), and Windows-illegal chars (`: < > " | ? *`, e.g. `C:evil.txt`) are accepted and break Windows ZIP extraction.
   - `preserveFileExtension()` (`sanitize.ts:83-85`) falls back to `"..."` when `requestedName` is `"..."` on `"foo.txt"`, producing `"....txt"`.
3. **`copyNodes` partial failure leaves orphan subtrees/blobs & lacks concurrency/byte/query bounds**:
   - `copyNodesSubtree()` (`node-copy.ts:360-446`) has no cleanup/rollback when file #25 of 50 fails mid-copy, leaving half-copied nodes and blobs permanently charged to `storage_used`.
   - `listActiveSubtreeNodes()` has no SQL `LIMIT`, loading unbounded trees into RAM before checking `MAX_COPY_NODES`.
   - Unlimited-quota users (`storageQuota = -1`) have no byte cap or concurrency semaphore on parallel multi-GB copies (and S3 copies stream through API RAM rather than using bounded/server-side copy).
   - `updateThumbnailState()` boolean return (`node-copy.ts:181`) is ignored, leaking copied thumbnail blobs if the target node was concurrently trashed.
4. **Search does not normalize query to Unicode NFC**:
   - `SearchNodesQuerySchema` (`packages/shared/src/schemas/node.schema.ts:34-38`) and `searchActive` do not call `.normalize("NFC")`, so macOS NFD pasted queries fail to match stored NFC filenames.

## Current state

- `packages/shared/src/sanitize.ts:4, 13-36, 68-86` — only blocks `/[\x00-\x1F\x7F/\\]/`; no BiDi, C1, surrogate, Windows device name, trailing-dot, or Windows-illegal char checks; `preserveFileExtension` trailing-dot fallback bug.
- `packages/shared/src/mime.ts:249` — bare `encodeURIComponent(params.fileName)` with no surrogate sanitization.
- `apps/api/src/services/node-copy.ts:36-38, 154-195, 285-446` — UTF-16 `.slice()`, ignored `updateThumbnailState` boolean, unbounded `listActiveSubtreeNodes`, no concurrency/byte cap, no partial-failure rollback.
- `apps/api/src/db/repositories/node.repo.types.ts:139-149` — UTF-16 `.slice()` in `resolveRestoredName`.
- `packages/shared/src/schemas/node.schema.ts:34-38` — `SearchNodesQuerySchema` trims `q` without `.normalize("NFC")`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Shared sanitize & MIME tests | `bun test packages/shared` | all pass |
| Copy, search & backend hardening tests | `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/security-remediations.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `typescript-advanced-types`, `ponytail`.

## Scope

**In scope**:
- `packages/shared/src/sanitize.ts`
- `packages/shared/src/mime.ts`
- `packages/shared/src/schemas/node.schema.ts`
- `packages/shared/src/__tests__/` (sanitize & mime tests)
- `apps/api/src/services/node-copy.ts`
- `apps/api/src/db/repositories/node.repo.ts`, `node.repo.types.ts`, `node.sqlite.repo.ts`, `node.pg.repo.ts` (bounded `listActiveSubtreeNodes` limit parameter)
- `apps/api/src/storage/adapter.ts`, `apps/api/src/storage/s3.adapter.ts`, `apps/api/src/storage/local.adapter.ts` (optional `copyObject` helper if beneficial for S3 server-side copy without breaking existing tests)
- Tests in `apps/api/src/__tests__/backend-hardening.test.ts`, `apps/api/src/__tests__/security-remediations.test.ts`
- `Vexel-Docs/03-Reference/Security-and-Access-Control.md` & `Vexel-Docs/06-Improvement-Plans/README.md`

**Out of scope**:
- Frontend Rename/Create inline validation (handled in [[022-frontend-dialogs-picker-selection-shortcuts-and-preview-hygiene|Plan 022]], which will directly reuse the hardened `sanitizeNodeName` from `@vexel/shared/core`).
- Archive ZIP/RAR reader fixes (handled in [[020-zip-rar-storage-range-and-housekeeping-hardening|Plan 020]]).

## Git workflow

Work on `main` or branch `fix/019-sanitize-copy-safety`. Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Harden `sanitizeNodeName`, `preserveFileExtension`, and `resolveContentDisposition`
- In `packages/shared/src/sanitize.ts`:
  - Reject unpaired UTF-16 surrogates (check `normalized.toWellFormed() !== normalized` or regex check).
  - Reject Unicode BiDi override/isolate/mark characters (`\u202A-\u202E`, `\u2066-\u2069`, `\u200E`, `\u200F`, `\u061C`) and C1 controls (`\u0080-\u009F`).
  - Reject Windows-illegal filename characters (`: < > " | ? *`), trailing dots (`name.endsWith(".")`), and Windows reserved device names (`^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$` case-insensitive).
  - Fix `preserveFileExtension()` so requesting `"..."` (or dots-only stem) fails validation cleanly rather than falling back to `"....txt"`.
  - Export a pure `sliceUtf16Safe(input: string, maxCodeUnits: number): string` helper that never splits a UTF-16 surrogate pair (if the boundary lands on a high surrogate, step back by 1 code unit).
- In `packages/shared/src/mime.ts`:
  - In `resolveContentDisposition()`, defensively normalize `const safeName = params.fileName.toWellFormed ? params.fileName.toWellFormed() : params.fileName;` (and strip any residual BiDi/control chars) before `encodeURIComponent(safeName)` so even legacy pre-existing DB rows can never crash downloads with `500 URIError`.
- **Verify**: `bun test packages/shared`

### Step 2: Make Copy & Restore truncation surrogate-safe + normalize Search queries to NFC
- In `apps/api/src/services/node-copy.ts` and `apps/api/src/db/repositories/node.repo.types.ts`:
  - Replace raw `.slice(0, maxStemLength)` / `.slice(0, maxExtLength)` with `sliceUtf16Safe(...)` from `@vexel/shared`.
- In `packages/shared/src/schemas/node.schema.ts` (`SearchNodesQuerySchema`):
  - Transform `q` with `.trim().normalize("NFC")` so NFD pasted queries match NFC stored names on both SQLite and PostgreSQL.
- **Verify**: `bun test packages/shared apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`

### Step 3: Harden `copyNodes` (bounded query, concurrency/byte cap, thumbnail return check, and partial-failure rollback)
- In `node.repo.ts`, `node.sqlite.repo.ts`, `node.pg.repo.ts`:
  - Add an optional `limit?: number` parameter to `listActiveSubtreeNodes()` (`LIMIT limit + 1` so callers detect overflow without loading 100k rows into RAM).
- In `apps/api/src/services/node-copy.ts`:
  - Pass `limit: MAX_COPY_NODES` to `listActiveSubtreeNodes()`.
  - Add a bounded copy concurrency semaphore (e.g., `MAX_CONCURRENT_COPIES = 4` with fail-fast `503` + `Retry-After`) and a sane per-request total byte cap (e.g., `MAX_COPY_TOTAL_BYTES = 10 GiB`, matching `MAX_ARCHIVE_ESTIMATED_BYTES`) so unlimited-quota users cannot exhaust API RAM/bandwidth with unbounded parallel copies.
  - Track every created root node ID and written storage blob/thumbnail key during `copyNodesSubtree()`; if any file/folder copy fails partway through, execute a best-effort rollback (permanently remove the newly created partial roots via repo + delete newly written blobs/thumbnails) so failed copies do not leave half-copied trees or leaked `storage_used`.
  - Check the boolean return of `updateThumbnailState()` (`line 181`); if `false`, delete `newThumbKey` immediately.
  - Ensure `copyNodes` also respects the unified sibling uniqueness & atomic path validation from Plan `018`.
- **Verify**: `bun test apps/api/src/__tests__/backend-hardening.test.ts apps/api/src/__tests__/enterprise-resilience.test.ts`

### Step 4: Closure proofs, related-feature regression checks & docs sync
- Add automated tests proving:
  1. `sanitizeNodeName` rejects lone surrogates, RTLO/BiDi (`invoice_\u202Efdp.exe`), C1 controls, `CON`/`NUL`/`COM1.txt`, trailing dots (`folder.`, `...`), and `C:evil.txt`/`a*b`; `preserveFileExtension` rejects `"..."` on `"foo.txt"`.
  2. Copying or restoring a 249-code-unit filename ending in an emoji (`"a".repeat(243) + "😀.txt"`) produces a valid well-formed UTF-16 string that downloads cleanly (`200`, no `URIError`).
  3. `resolveContentDisposition` survives a legacy corrupted lone-surrogate string without throwing `URIError`.
  4. `copyNodes` failing on file #3 of 5 rolls back files #1–#2 and their folder/blobs and leaves `users.storage_used` unchanged; copy fails cleanly when subtree exceeds `MAX_COPY_NODES` without loading unlimited rows.
  5. `searchActive` matches `"café"` (NFC) when queried with `"cafe\u0301"` (NFD).
- Update `Vexel-Docs/03-Reference/Security-and-Access-Control.md` and mark Plan `019` `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Closure Proof & Related-Feature Regression Matrix

| Check Type | Target Feature / Edge Case | Verification Method |
| :--- | :--- | :--- |
| **Closure Proof** | BiDi RTLO, lone surrogates, C1 controls, Windows device names, trailing dots, `: < > " \| ? *` rejected | New tests in `packages/shared` & `security-remediations.test.ts` |
| **Closure Proof** | Copy/Restore emoji filename truncation produces well-formed UTF-16 & downloads with 200 | New tests in `backend-hardening.test.ts` & `packages/shared` |
| **Closure Proof** | Mid-copy failure rolls back partial nodes, blobs, and `storage_used`; thumbnail orphan deleted if `updateThumbnailState` returns `false` | New tests in `backend-hardening.test.ts` |
| **Closure Proof** | Search with macOS NFD query matches NFC stored nodes | New test in `repositories.repo.test.ts` |
| **Related Regression** | Valid international filenames (Indonesian, Japanese, Arabic without BiDi overrides, emoji, dotfiles like `.env`/`.gitignore`, spaces, parentheses, hyphens) remain accepted | New positive cases in `packages/shared` tests |
| **Related Regression** | Rename with `preserveFileExtension` still preserves extensions for normal names & allows extensionless files | Existing `sanitize` & `node.service` tests |
| **Related Regression** | Multi-file copy into same folder auto-renames `(copy)`, `(copy 2)` cleanly & isolates blobs | Existing `backend-hardening.test.ts` |
| **Related Regression** | Natural numeric sorting & cursor pagination unaffected | Existing `repositories.repo.test.ts` |

## Done criteria

- [x] `sanitizeNodeName` blocks lone surrogates, BiDi controls, C1 controls, trailing dots, Windows device names, and Windows-illegal chars while still permitting legitimate dotfiles (`.env`, `.gitignore`) and international/emoji names.
- [x] Copy/Restore truncation is surrogate-safe and `resolveContentDisposition` is immune to `URIError`.
- [x] `copyNodes` uses bounded SQL subtree queries, enforces concurrency/byte guards, cleans up partial failures, and handles `updateThumbnailState` false returns.
- [x] Search normalizes input queries to NFC.
- [x] All closure tests and related-feature regression tests pass; `bun run verify` exits 0; docs & `README.md` updated.

## STOP conditions

- If rejecting a Windows-illegal character (e.g., `:`) breaks an existing test fixture that intentionally creates filenames containing `:`, inspect whether the fixture should be updated or whether the rule should remain strict, and report if ambiguous.
- If `bun run verify` fails after two targeted fix attempts, stop and report.

---
title: "Plan 009: Close Residual Security & Correctness Gaps from Plans 001–006"
description: Isolate share-unlock rate limiter from share archive routes, fix Neon/Railway/Render sslmode=require ordering, sanitize S3 putStream ContentType, enforce aggregate solid-RAR ratio & cancel guard, add archiveInspector draining latch, and stop prerelease Docker tags from overwriting latest.
type: plan
status: todo
priority: P0
effort: S
risk: LOW
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/security
  - vexel/wave-2
---

# Plan 009: Close Residual Security & Correctness Gaps from Plans 001–006

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `009` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/api/src/app.ts apps/api/src/routes/shares.route.ts apps/api/src/db/index.ts apps/api/src/storage/s3.adapter.ts apps/api/src/services/archive-rar-reader.ts apps/api/src/services/archive-inspector.service.ts .github/workflows/docker-publish.yml`
> If any in-scope file changed since `42594ff`, compare "Current state" excerpts against live code before proceeding; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P0
- **Effort**: S
- **Risk**: LOW
- **Depends on**: Plans `001`–`006` (DONE)
- **Category**: security, bug
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

A post-remediation adversarial audit of Plans `001`–`006` uncovered six concrete residual loopholes that must be closed before release:
1. `shareRateLimiter` (`app.ts:63`) is shared between `POST /api/s/:token/unlock` and the three public-share archive endpoints (`archive-preview`, `archive-extract`, `archive`), which lack a coarse per-IP cap. One IP can spray 10,000 random `:token` requests to `archive-preview` to evict all `share-unlock-*` counters and bypass password brute-force limits.
2. `resolvePostgresSsl` (`db/index.ts:133`) checks `url.includes("sslmode=require")` *before* `PUBLIC_CA_CLOUD_TLS_HOST_SUFFIXES`, so standard Neon/Railway/Render dashboard URLs containing `?sslmode=require` still downgrade to `rejectUnauthorized: false`.
3. `S3CompatibleAdapter.putStream()` (`s3.adapter.ts:201, 239`) writes raw `ContentType` on `<= 5 MiB` objects, letting `POST /api/nodes/copy` on HTML/SVG/XML files bypass Plan `006`'s `initMultipartUpload` allowlist.
4. `parse7zSltOutput()` (`archive-rar-reader.ts:256-267`) checks solid-RAR ratio per entry only (bypassable via a 1 MiB solid RAR containing 200 × 99 MiB entries = 19.8 GiB total), and `extractRarEntryStream()` (`lines 717-763`) can call `controller.close()` after `cancel()`, throwing `Invalid state`.
5. `ArchiveInspectorService.abortAll()` (`archive-inspector.service.ts:213-221`) sets no `draining` latch, allowing in-flight requests arriving during `server.stop()` to spawn new `7zz` processes.
6. `.github/workflows/docker-publish.yml:102-125` overwrites `:latest`, `:MAJOR`, and `:MAJOR.MINOR` when pushing a prerelease tag like `v1.2.3-rc.1`.

## Current state

- `apps/api/src/app.ts:62-64` & `apps/api/src/routes/shares.route.ts:56-105` — one `shareRateLimiter` shared across unlock and archive endpoints; archive limiters lack coarse per-IP caps.
- `apps/api/src/db/index.ts:127-146` — line 133 `if (url.includes("sslmode=require"))` precedes lines 136–138 `PUBLIC_CA_CLOUD_TLS_HOST_SUFFIXES`.
- `apps/api/src/storage/s3.adapter.ts:201, 239, 540-549` — only `initMultipartUpload` normalizes `ContentType` against `SAFE_INLINE_MIME_TYPES`; `putStream` uses raw `params.mimeType`.
- `apps/api/src/services/archive-rar-reader.ts:250-290, 717-763` — per-entry ratio only; no `cancelled` boolean guard in `extractRarEntryStream`.
- `apps/api/src/services/archive-inspector.service.ts:213-221` — `abortAll()` aborts current controllers without setting a `draining` flag.
- `.github/workflows/docker-publish.yml:113-127` — unconditionally emits `:MAJOR.MINOR`, `:MAJOR`, and `:latest` for all semver tags including prereleases (`* - *`).

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Security & RAR & S3 & Repo tests | `bun test apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/archive-rar.security.test.ts apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/app.ts`
- `apps/api/src/routes/shares.route.ts`
- `apps/api/src/db/index.ts`
- `apps/api/src/storage/s3.adapter.ts`
- `apps/api/src/services/archive-rar-reader.ts`
- `apps/api/src/services/archive-inspector.service.ts`
- `.github/workflows/docker-publish.yml`
- `apps/api/src/__tests__/security-remediations.test.ts`
- `apps/api/src/__tests__/archive-rar.security.test.ts`
- `apps/api/src/storage/__tests__/s3.adapter.test.ts`
- `apps/api/src/db/repositories/__tests__/repositories.repo.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Singleflight `resolveManifest` poisoning fix (handled in [[011-harden-client-thumbnail-oom-and-singleflight-poisoning|Plan 011]]).
- Drizzle migrations/indexes (handled in [[010-fix-sqlite-thumbnail-index-hijack-and-drizzle-snapshots|Plan 010]]).

## Git workflow

- Branch: `fix/plan-009-close-wave1-residual-gaps`
- Commit style: `fix(security): isolate share-unlock limiter, harden S3 putStream, PG sslmode, solid RAR, and prerelease tags`
- Do NOT push unless instructed.

## Steps

### Step 1: Isolate `shareUnlockRateLimiter` and add coarse IP cap on public-share archive routes

1. In `apps/api/src/app.ts`, pass both `rateLimiter: shareRateLimiter` and `unlockRateLimiter: deps.rateLimiter ?? new SlidingWindowRateLimiter()` into `createSharesRoutes(...)`.
2. In `apps/api/src/routes/shares.route.ts`:
   - Use `unlockRateLimiter` exclusively for `unlockIpRateLimit`, `unlockRateLimit`, and the secondary `share-unlock-token:<hash>` bucket.
   - Add a coarse IP-only limiter `shareArchiveIpRateLimit` (e.g. `120` requests / 5 minutes per IP, no `extraKey`) on `shareRateLimiter` and mount it ahead of `shareArchivePreviewRateLimit`, `shareArchiveExtractRateLimit`, and `shareArchiveRateLimit`.

**Verify**: `bun test apps/api/src/__tests__/security-remediations.test.ts` → all pass.

### Step 2: Fix `resolvePostgresSsl` `?sslmode=require` precedence for public-CA cloud hosts

In `apps/api/src/db/index.ts:118-146`:
- Parse `sslmode` via `new URL(url).searchParams.get("sslmode")?.toLowerCase()` (safe fallback in `try/catch`).
- Evaluate explicit `sslMode === "disable"` / `"verify-full"` / `sslmode === "verify-full" | "verify-ca"` / `sslMode === "require"` first.
- Then under `sslMode === "auto"`, check `PUBLIC_CA_CLOUD_TLS_HOST_SUFFIXES` (returning `verifiedTls` even if the URL has `?sslmode=require`), then `CUSTOM_CA_CLOUD_TLS_HOST_SUFFIXES` (`caPem ? verifiedTls : "require"`), and finally fallback to `sslmode === "require"` -> `caPem ? verifiedTls : "require"`.

**Verify**: `bun test apps/api/src/db/repositories/__tests__/repositories.repo.test.ts` → all pass.

### Step 3: Sanitize `ContentType` in `S3CompatibleAdapter.putStream()`

In `apps/api/src/storage/s3.adapter.ts`:
- Extract `function resolveSafeStoredContentType(mimeType: string | undefined): string` using `normalizeMimeType(mimeType)` + `SAFE_INLINE_MIME_TYPES.has(...)` -> `"application/octet-stream"`.
- Use `resolveSafeStoredContentType(params.mimeType)` in BOTH `putStream()` (`line 201`) and `initMultipartUpload()` (`lines 540-544`).

**Verify**: `bun test apps/api/src/storage/__tests__/s3.adapter.test.ts` → all pass.

### Step 4: Enforce aggregate solid-RAR ratio, `extractRarEntryStream` cancel guard, and `draining` latch

1. In `apps/api/src/services/archive-rar-reader.ts`:
   - In `parse7zSltOutput()`, track `let hasSolidEntry = false;` whenever `!isDirectory && !isSymlink && compressedSize === 0 && size > 0`.
   - After parsing all entries, if `hasSolidEntry && archiveFileSize && archiveFileSize > 0 && isSuspiciousCompressionRatio(totalUncompressedSize, archiveFileSize, limits.maxCompressionRatio)`, mark all entries non-extractable (`dto.extractable = false` by rebuilding the immutable entry DTOs or mutating before freeze).
   - In `extractRarEntryStream()`, add `let cancelled = false;`, set `cancelled = true` in `cancel()`, and return early inside `if (done)` and `catch` when `cancelled` is true before calling `controller.close()` / `controller.error()`.
2. In `apps/api/src/services/archive-inspector.service.ts`:
   - Add `private draining = false;`, set `this.draining = true` inside `abortAll()`, and throw `new AppError("ARCHIVE_BUSY", 503, "Server is shutting down.", { retryAfterSec: 5 })` at the entry of `inspectArchive()` and `extractArchiveEntry()` when `this.draining` is true.

**Verify**: `bun test apps/api/src/__tests__/archive-rar.security.test.ts apps/api/src/__tests__/archive-preview.integration.test.ts` → all pass.

### Step 5: Prevent prerelease tags from overwriting `:latest` / `:MAJOR` / `:MAJOR.MINOR` in `docker-publish.yml`

In `.github/workflows/docker-publish.yml:113-127`, wrap `:MAJOR.MINOR`, `:MAJOR`, and `:latest` for both GHCR and Docker Hub inside `if [[ "$RAW_VER" != *-* ]]; then ... fi` so prerelease tags (`v1.2.3-rc.1`) publish only `:${RAW_VER}`.

**Verify**: Inspect `.github/workflows/docker-publish.yml` lines 110–130.

## Test plan

1. `security-remediations.test.ts`: Spray random `:token` requests to `GET /api/s/:token/nodes/00000000-0000-0000-0000-000000000000/archive-preview` and assert (a) coarse IP cap returns `429` and (b) `POST /api/s/:token/unlock` rate-limit counters remain intact.
2. `repositories.repo.test.ts`: Assert `resolvePostgresSsl("auto", "postgresql://u:p@ep-x.aws.neon.tech/db?sslmode=require")` returns `{ rejectUnauthorized: true }` while Supabase with `?sslmode=require` (no CA) returns `"require"`.
3. `s3.adapter.test.ts`: Assert `putStream()` with `mimeType: "text/html"` and `<= 5 MiB` stores `contentType: "application/octet-stream"`.
4. `archive-rar.security.test.ts`: Add multi-entry solid RAR test (1 MiB archive, 200 entries × 99 MiB each, blank `Packed Size`) and assert all entries have `extractable === false`.

**Verify**: `bun run verify` → exits 0.

## Done criteria

- [ ] `bun run verify` exits 0 (lint, typecheck, test, build, `astryx doctor`)
- [ ] All 4 new regression tests pass
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `009` updated to `DONE`

## STOP conditions

Stop and report back if:
- Any existing test expects `putStream()` with `text/html` to store `Content-Type: text/html`.
- A step's verification fails twice after a reasonable fix attempt.

## Maintenance notes

- Always keep `resolveSafeStoredContentType()` applied to every S3 write path (`putStream`, `initMultipartUpload`, and any future `copyObject`).

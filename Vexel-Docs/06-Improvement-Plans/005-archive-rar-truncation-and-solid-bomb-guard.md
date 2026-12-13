---
title: "Plan 005: Fix RAR Stream Silent Truncation & Solid-Archive Compression Ratio Bypass"
description: Ensure RAR single-file streaming checks 7zz exit code/timeout/abort before closing the stream and enforces compression ratio limits on solid RAR entries with blank Packed Size.
type: plan
status: done
priority: P1
effort: S
risk: LOW
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/security
  - vexel/archive
---

# Plan 005: Fix RAR Stream Silent Truncation & Solid-Archive Compression Ratio Bypass

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `005` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/api/src/services/archive-rar-reader.ts apps/api/src/__tests__/archive-rar.security.test.ts`
> *(Note: `archive-rar-reader.ts` and `archive-rar.security.test.ts` were added in the working tree at planning time. Compare the "Current state" excerpts below against live files before editing; on a mismatch, treat it as a STOP condition.)*

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]]
- **Category**: security, bug
- **Planned at**: commit `13c3094` (with uncommitted Archive Preview working-tree changes), 2026-12-13

## Why this matters

Two defects exist in the Phase 2 RAR extraction path (`apps/api/src/services/archive-rar-reader.ts`):
1. **Silent truncation / corrupt 0-byte downloads**: In `extractRarEntryStream` (`lines 696-713`), when `stdoutReader.read()` returns `{ done: true }`, `pull()` calls `finalize(false)` and `controller.close()` **without** checking `timedOut`/`aborted` or awaiting `proc.exited`. If `7zz` is killed by `extractTimeoutMs`, fails on a corrupt solid block, or fails on an encrypted entry, the browser receives a clean HTTP 200 EOF with a silently truncated or 0-byte file.
2. **Solid-RAR decompression bomb bypass**: In `parse7zSltOutput` (`lines 250-255`), when `7zz l -slt` omits `Packed Size` (`compressedSize === 0`, standard for entries after the first in solid RAR archives), `suspiciousRatio` is hardcoded to `false`. A 50 KB crafted solid RAR5 archive can bypass `ARCHIVE_MAX_COMPRESSION_RATIO` (100:1) and force `7zz` to decompress hundreds of megabytes per request up to `archive_max_extract_bytes`.

## Current state

- `apps/api/src/services/archive-rar-reader.ts:250-258`:
```ts
    // For solid RAR archives, 7z may leave Packed Size blank (0) on subsequent entries;
    // only flag ratio when compressedSize > 0 or size is extreme.
    const suspiciousRatio =
      compressedSize > 0
        ? isSuspiciousCompressionRatio(size, compressedSize, limits.maxCompressionRatio)
        : false;
```
- `apps/api/src/services/archive-rar-reader.ts:696-717`:
```ts
    const timeoutId = setTimeout(() => finalize(true), this.extractTimeoutMs);
    const onAbort = () => finalize(true);
    params.signal?.addEventListener("abort", onAbort, { once: true });

    void drainAndDiscardStream(proc.stderr);

    const stdoutReader = proc.stdout.getReader();
    const guardedStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await stdoutReader.read();
          if (done) {
            stdoutReader.releaseLock();
            finalize(false);
            controller.close();
            return;
          }
```

ADR constraints:
- `ADR-0006`: Must maintain zero-shell `Bun.spawn([...args])`, `-p` + `stdin: "ignore"`, `createByteLimitTransformStream`, and deterministic temp-file cleanup on every exit path.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| RAR security tests | `bun test apps/api/src/__tests__/archive-rar.security.test.ts` | all pass |
| All archive tests | `bun test apps/api/src/__tests__/archive-preview.integration.test.ts apps/api/src/__tests__/archive-rar.security.test.ts` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck & Lint | `bun run typecheck && bun run lint` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `ponytail`.
- Reference: `Vexel-Docs/03-Reference/Archive-Preview-Specification.md`.

## Scope

**In scope**:
- `apps/api/src/services/archive-rar-reader.ts`
- `apps/api/src/__tests__/archive-rar.security.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- `apps/api/src/services/archive-zip-reader.ts` and `apps/api/src/services/archive-zip.ts`.
- Changing `ADR-0006` default RAR settings.

## Git workflow

- Branch: `fix/plan-005-archive-rar-hardening`
- Commit style: `fix(archive): verify 7zz exit status on RAR stream EOF and enforce solid-archive ratio limits`
- Do NOT push unless instructed.

## Steps

### Step 1: Enforce compression-ratio ceiling on solid RAR entries with `compressedSize === 0`

In `apps/api/src/services/archive-rar-reader.ts`:
1. Add optional parameter `archiveFileSize?: number` to `parse7zSltOutput(output, limits, archiveFileSize?)` and pass `params.fileSize` from `inspectRarArchive()`.
2. Replace lines 252–255:
```ts
    const effectiveCompressedSize =
      compressedSize > 0 ? compressedSize : (archiveFileSize ?? 0);
    const suspiciousRatio =
      effectiveCompressedSize > 0
        ? isSuspiciousCompressionRatio(size, effectiveCompressedSize, limits.maxCompressionRatio)
        : size > limits.maxExtractBytes;
```
Comparing an entry's `size` against the full `archiveFileSize` when `Packed Size` is blank is strictly conservative (an entry's compressed payload cannot exceed the entire archive), so legitimate solid RARs are never false-positived while solid RAR bombs are blocked (`extractable: false`).

**Verify**: `bun test apps/api/src/__tests__/archive-rar.security.test.ts` → all pass.

### Step 2: Await `proc.exited` and check `timedOut`/`aborted`/exit code on stdout EOF in `extractRarEntryStream`

In `apps/api/src/services/archive-rar-reader.ts:675-736`:
1. Track `let timedOut = false;` and `let aborted = false;` set by `timeoutId` and `onAbort` callbacks before calling `finalize(true)`.
2. On `if (done)` inside `pull(controller)`:
   - `stdoutReader.releaseLock();`
   - `const exitCode = await proc.exited.catch(() => -1);`
   - `finalize(false);`
   - If `timedOut`, call `controller.error(new AppError("ARCHIVE_TIMEOUT", 504, "Archive extraction timed out."))` and return.
   - If `aborted`, call `controller.error(new DOMException("Archive extraction aborted.", "AbortError"))` and return.
   - If `exitCode !== 0`, call `controller.error(new AppError("INVALID_ARCHIVE", 422, "Failed to extract entry from archive."))` and return.
   - Only call `controller.close()` when `exitCode === 0 && !timedOut && !aborted`.

**Verify**: `bun test apps/api/src/__tests__/archive-rar.security.test.ts` → all pass.

## Test plan

Add tests in `apps/api/src/__tests__/archive-rar.security.test.ts`:
1. **Solid RAR bomb ratio guard**: Pass a synthetic `7zz l -slt` block with `Size = 200_000_000`, blank `Packed Size`, and `archiveFileSize = 50_000` (4000:1 ratio) to `parse7zSltOutput`; assert `entry.extractable === false`.
2. **Legitimate solid RAR allowed**: Pass a synthetic `7zz l -slt` block with `Size = 5_000_000`, blank `Packed Size`, and `archiveFileSize = 2_000_000` (2.5:1 ratio); assert `entry.extractable === true`.
3. **Non-zero `7zz` exit errors stream**: Using a stub script/binary (or mocked subprocess exiting with code 2 after writing partial bytes), assert consuming `extractRarEntryStream()` rejects instead of closing cleanly with truncated bytes.
4. **Cleanup bonus**: Replace the fixed 150ms `setTimeout` sleep at `archive-rar.security.test.ts:393` with a short condition-based polling helper (max 1000ms, 10ms interval) so temp-file cleanup assertions are deterministic.

**Verify**: `bun test apps/api/src/__tests__/archive-rar.security.test.ts` → all pass, including all new tests.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with all new RAR security tests passing
- [ ] `bun run build` exits 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `005` updated to `DONE`

## STOP conditions

Stop and report back if:
- `extractRarEntryStream`'s `proc.exited` hangs on Windows/Linux after `stdout` closes because `stderr` is still open — verify `drainAndDiscardStream(proc.stderr)` completes cleanly and report if not.
- A step's verification fails twice after a reasonable fix attempt.

## Maintenance notes

- Because HTTP 200 response headers are already sent once the first byte streams to the client, calling `controller.error(...)` on mid-stream failure aborts the chunked HTTP response cleanly so browsers mark the download as failed/interrupted rather than saving a corrupt partial file as complete.

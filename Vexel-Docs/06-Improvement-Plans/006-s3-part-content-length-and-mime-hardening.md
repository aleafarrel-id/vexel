---
title: "Plan 006: Enforce Presigned S3 Part ContentLength & Inline PDF/MIME Hardening"
description: Sign exact ContentLength on presigned S3 UploadPartCommand URLs to close uncompleted-part storage abuse, add sandbox CSP to inline PDF/text responses, and replace the attachment MIME denylist with allowlist normalization.
type: plan
status: done
priority: P1
effort: M
risk: MED
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/security
  - vexel/storage
---

# Plan 006: Enforce Presigned S3 Part ContentLength & Inline PDF/MIME Hardening

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `006` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/api/src/storage/adapter.ts apps/api/src/storage/s3.adapter.ts apps/api/src/services/upload.service.ts packages/shared/src/mime.ts`
> Compare the "Current state" excerpts below against live code before editing; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]]
- **Category**: security
- **Planned at**: commit `13c3094`, 2026-12-13

## Why this matters

Two security boundaries have concrete gaps:
1. **Unbounded uncompleted S3/R2 multipart storage abuse**: `S3CompatibleAdapter.getPresignedPartUploadUrl` (`s3.adapter.ts:712-729`) signs `UploadPartCommand` *without* `ContentLength`. A low-quota user or anonymous `EDITOR` share guest can initialize an upload declaring `totalSize: 1` byte (passing quota & `maxFileSizeBytes` checks), fetch a presigned part URL, and upload up to 5 GiB per part directly to S3/R2 across 32 concurrent sessions (up to 160 GiB) without ever calling `/complete` — persisting for 24 hours until housekeeping sweeps it.
2. **Inline PDF/text without CSP sandbox & denylist-based attachment MIME**: `resolveContentDisposition` (`packages/shared/src/mime.ts:212-269`) serves `application/pdf` and `text/plain` inline from Vexel's authenticated origin with no `Content-Security-Policy` header, and only normalizes 7 denylisted attachment MIME types (`DANGEROUS_ATTACHMENT_MIME_TYPES`), letting active XML/script types (`application/mathml+xml`, `application/xslt+xml`, `text/xsl`, `multipart/related`, etc.) pass through to S3 `ResponseContentType` and object `ContentType`.

## Current state

- `apps/api/src/storage/s3.adapter.ts:712-729`:
```ts
  public async getPresignedPartUploadUrl(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    expiresInSec: number;
  }): Promise<string> {
    const objectKey = this.resolveObjectKey(params.key);
    const command = new UploadPartCommand({
      Bucket: this.bucket,
      Key: objectKey,
      UploadId: params.providerUploadId,
      PartNumber: params.partNumber,
    });

    return getSignedUrl(this.presignClient, command, {
      expiresIn: params.expiresInSec,
    });
  }
```
- `apps/api/src/services/upload.service.ts:254-261`: calls `this.storage.getPresignedPartUploadUrl({ key, providerUploadId, partNumber, expiresInSec })` without passing `contentLength`.
- `packages/shared/src/mime.ts:249-263`:
```ts
  const safeContentType =
    dispositionType === "attachment" && DANGEROUS_ATTACHMENT_MIME_TYPES.has(effectiveMime)
      ? "application/octet-stream"
      : effectiveMime === "text/plain"
        ? "text/plain; charset=utf-8"
        : effectiveMime;

  const securityHeaders: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
  };

  if (dispositionType === "attachment") {
    securityHeaders["Content-Security-Policy"] = "default-src 'none'; sandbox";
  }
```
- Verified frontend behavior: `PdfPreview.tsx` and `TextPreview.tsx` fetch bytes via `fetch(?proxy=1)` (not `<iframe>` or direct navigation), so adding `Content-Security-Policy: default-src 'none'; sandbox` on inline `application/pdf` and `text/plain` responses does NOT break in-app previews.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Shared MIME tests | `bun test packages/shared/` | all pass |
| S3 & upload tests | `bun test apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/__tests__/shares-uploads.integration.test.ts apps/api/src/__tests__/security-remediations.test.ts` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck & Lint | `bun run typecheck && bun run lint` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `ponytail`.
- Reference: `Vexel-Docs/03-Reference/Storage-Adapter-Specification.md`, `Vexel-Docs/03-Reference/Security-and-Access-Control.md`.

## Scope

**In scope**:
- `apps/api/src/storage/adapter.ts`
- `apps/api/src/storage/s3.adapter.ts`
- `apps/api/src/services/upload.service.ts`
- `packages/shared/src/mime.ts`
- `packages/shared/src/__tests__/` (update/add MIME tests)
- `apps/api/src/storage/__tests__/s3.adapter.test.ts` (add presigned `ContentLength` test)
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Changing browser `upload-engine.ts` chunk slicing (it already slices exact `chunkSize` and remainder for the last part, matching `totalSize`).
- Changing `SAFE_INLINE_MIME_TYPES` for images/audio/video.

## Git workflow

- Branch: `fix/plan-006-s3-content-length-and-mime-hardening`
- Commit style: `fix(security): sign S3 UploadPart ContentLength and harden inline PDF/attachment MIME headers`
- Do NOT push unless instructed.

## Steps

### Step 1: Add optional `contentLength` to `getPresignedPartUploadUrl` in `adapter.ts`, `s3.adapter.ts`, and `upload.service.ts`

1. In `apps/api/src/storage/adapter.ts`, add `contentLength?: number | undefined;` to `getPresignedPartUploadUrl` parameter type.
2. In `apps/api/src/services/upload.service.ts:254-261` (`getPartUrl`), compute the exact expected byte length for `params.partNumber`:
```ts
    const expectedPartBytes =
      params.partNumber === session.totalParts
        ? session.totalSize - (session.totalParts - 1) * session.chunkSize
        : session.chunkSize;
    const contentLength = Math.max(1, Math.min(session.chunkSize, expectedPartBytes));
```
   Pass `contentLength` into `this.storage.getPresignedPartUploadUrl(...)`.
3. In `apps/api/src/storage/s3.adapter.ts:712-729`, pass `...(params.contentLength !== undefined ? { ContentLength: params.contentLength } : {})` into `new UploadPartCommand({ ... })`.
4. Also in `apps/api/src/storage/s3.adapter.ts:535-541` (`initMultipartUpload`), normalize stored S3 `ContentType` using `SAFE_INLINE_MIME_TYPES.has(normalized) ? normalized : "application/octet-stream"` so untrusted active MIME types are never persisted as live object `ContentType` metadata in S3/R2.

**Verify**: `bun test apps/api/src/storage/__tests__/s3.adapter.test.ts apps/api/src/__tests__/shares-uploads.integration.test.ts` → all pass.

### Step 2: Harden `resolveContentDisposition` in `packages/shared/src/mime.ts`

In `packages/shared/src/mime.ts`:
1. Normalize **all** `attachment` responses to `"application/octet-stream"` (allowlist approach instead of 7-item `DANGEROUS_ATTACHMENT_MIME_TYPES` denylist) so unlisted active XML/HTML/script types (`application/mathml+xml`, `application/xslt+xml`, `text/xsl`, `multipart/related`, etc.) can never leak into `Content-Type` or S3 `ResponseContentType`.
2. Emit `securityHeaders["Content-Security-Policy"] = "default-src 'none'; sandbox"` not only when `dispositionType === "attachment"`, but ALSO when `effectiveMime === "application/pdf"` or `effectiveMime === "text/plain"`.

**Verify**: `bun test packages/shared/ apps/api/src/__tests__/security-remediations.test.ts` → all pass.

## Test plan

1. In `apps/api/src/storage/__tests__/s3.adapter.test.ts`: Assert `getPresignedPartUploadUrl({ ..., contentLength: 1024 })` produces a URL whose signed headers include `content-length` (or `X-Amz-SignedHeaders` contains `content-length`) and verify `initMultipartUpload` normalizes `text/html` / `application/xslt+xml` to `application/octet-stream`.
2. In `packages/shared/src/__tests__/`: Add tests asserting:
   - `resolveContentDisposition({ mimeType: "application/pdf", fileName: "doc.pdf" })` includes `Content-Security-Policy: default-src 'none'; sandbox`.
   - `resolveContentDisposition({ mimeType: "application/xslt+xml", fileName: "x.xsl" })` returns `dispositionType: "attachment"` and `safeContentType: "application/octet-stream"`.
   - `resolveContentDisposition({ mimeType: "image/png", fileName: "a.png" })` remains `dispositionType: "inline"`, `safeContentType: "image/png"`.

**Verify**: `bun test` → all pass.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with all new S3 & MIME hardening tests passing
- [ ] `bun run build` exits 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `006` updated to `DONE`

## STOP conditions

Stop and report back if:
- Any existing test expects `resolveContentDisposition` for an attachment MIME (e.g., `application/zip` or `application/vnd.openxmlformats-...`) to preserve its original `safeContentType` instead of `application/octet-stream` — surface those tests before changing them.
- AWS SDK v3 `getSignedUrl` fails to sign `ContentLength` cleanly or rejects in `s3.adapter.test.ts`.

## Maintenance notes

- After deploying to Cloudflare R2 / AWS S3 / Supabase Storage, perform a quick live smoke test of a direct multi-part browser upload (1 small file + 1 multi-part file `> 5 MiB`) to verify bucket CORS `AllowedHeaders` permits `Content-Length` (standard browsers send `Content-Length` automatically on `PUT`, and R2/S3 validate it against the signed value).

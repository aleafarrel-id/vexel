---
title: Full-Stack Security Audit Report (Backend, Frontend & Infrastructure)
description: Comprehensive source-code and configuration security assessment of Vexel covering authentication, authorization, file handling, client previewers, cryptography, and container deployment.
type: explanation
quadrant: explanation
status: active
updated: 2026-12-04
tags:
  - vexel/explanation
  - vexel/security
  - vexel/audit
aliases:
  - Security Audit Report
  - Vexel Security Assessment
related:
  - "[[00-Home]]"
  - "[[Security-and-Access-Control]]"
  - "[[Security-Audit-and-Verification]]"
  - "[[Storage-Adapter-Specification]]"
  - "[[Implementation-Roadmap]]"
---

# Full-Stack Security Audit Report

> [!abstract] Audit Scope & Methodology
> This report documents a comprehensive, evidence-based security audit of the entire **Vexel** codebase as of **2026-12-04**, covering:
> - **Backend API & Shared Contracts:** `apps/api/src/**` and `packages/shared/src/**` (Hono routes, middleware, services, Drizzle SQLite/PostgreSQL repositories, and local/S3 storage adapters).
> - **Frontend SPA & Client Previewers:** `apps/web/src/**` and `apps/web/index.html` (TanStack Router/Query, auth flows, upload engine, public share guest UI, and PDF/OOXML/media/text previewers).
> - **Container & Deployment Infrastructure:** `docker/Dockerfile`, `compose.yaml`, `docker/compose.cloud.yaml`, `docker/compose.dev-infra.yaml`, `.dockerignore`, and `.env.example`.
>
> Every finding below was verified directly against checked-in source code by tracing attacker-controlled inputs through validation, authorization, and framework mitigations. Following the initial audit, **P0, P1, and core P2 remediations were implemented and verified** via automated unit/integration suites (`bun test`, 121/121 passing) and live Docker Engine container architecture testing (Section 6).

---

## 1. Executive Summary

Vexel's core security architecture is **well-designed and unusually strong** for a self-hosted & cloud-ready workspace. The codebase consistently enforces parameterized Drizzle queries, Argon2id password hashing with timing equalization, stateful `HttpOnly` sessions, `Origin`/`Sec-Fetch-Site` CSRF validation, strict `ShareScope` materialized-path containment, atomic per-user SQL quota updates, and React-escaped plain-text file rendering.

However, deep end-to-end auditing uncovered **15 actionable security findings** across subtle trust boundaries - primarily around **unvalidated client-controlled MIME/binary content** (audio album-art `blob:` URLs, `sharp` image decoding, and HTTP `Content-Type`), **public share edge cases** (`maxDownloads` HTTP `Range` bypass and suspended-owner share persistence), **resource amplification** (`copyNodes`, ZIP archives, unthrottled Argon2id password changes), **missing SPA CSP/HSTS headers**, and **cloud Docker Compose defaults**.

### Severity Overview

| Severity | Count | Finding IDs | Focus Area |
| :--- | :---: | :--- | :--- |
| **Critical** | **0** | - | No unauthenticated RCE, SQLi, or horizontal auth bypass found |
| **High** | **3** | `VEX-SEC-001`, `VEX-SEC-002`, `VEX-SEC-003` | Same-origin `blob:` XSS, `sharp`/`librsvg` SVG bypass, `maxDownloads` Range bypass |
| **Medium** | **7** | `VEX-SEC-004` - `VEX-SEC-010` | Suspended-owner shares, `mimeType` header validation, CSP/HSTS, rate limits & DoS caps, Compose defaults, PDF.js hardening, workspace plan TOCTOU |
| **Low / Hardening** | **5** | `VEX-SEC-011` - `VEX-SEC-015` | Query `shareToken`, URL token cleanup, local ETag / S3 part length binding, Docker hardening, defense-in-depth polish |

---

## 2. Trust Boundary & Attack Surface Map

```mermaid
flowchart LR
    Guest["Untrusted Guest / Public Link"] -->|"/s/:token + /api/s/:token/*"| Edge["Edge / Reverse Proxy"]
    User["Authenticated User / Admin"] -->|"HttpOnly Session Cookie"| Edge
    Edge -->|"X-Forwarded-* (TRUST_PROXY)"| API["Vexel Hono API (Bun)"]

    API -->|"CSRF + Rate Limit + Auth"| Services["Domain Services"]
    Services -->|"Drizzle Parameterized SQL"| DB["SQLite WAL / PostgreSQL (RLS)"]
    Services -->|"Sharded Disk / S3 Presigned"| Storage["StorageAdapter"]
    Services -->|"Untrusted Raster/Video Poster"| Sharp["ThumbnailService (sharp / libvips)"]

    API -->|"SPA HTML + /api/* Streams"| Browser["Client Browser SPA"]
    Browser -->|"PDF.js / @silurus/ooxml / music-metadata"| Preview["In-App File Previewers"]
```

---

## 3. Detailed Findings

### 3.1 High-Severity Findings

---

#### `VEX-SEC-001` - Same-Origin `blob:` XSS via Unvalidated Audio Cover Art MIME Type

| Attribute | Value |
| :--- | :--- |
| **Severity** | **High** |
| **Confidence** | High |
| **Scope** | Frontend (`apps/web`) |
| **Category** | Cross-Site Scripting (CWE-79) |
| **Locations** | `apps/web/src/features/preview/media/audio-metadata.ts:72-79`, `apps/web/src/features/preview/media/AudioPreview.tsx:245-251` |

**Technical Analysis:**
When previewing an audio file (`.mp3`, `.flac`, `.m4a`, `.ogg`, etc.), `AudioPreview` fetches the first 2 MiB via `extractAudioMetadata()` and parses embedded artwork tags (`ID3 APIC`, Vorbis `METADATA_BLOCK_PICTURE`, MP4 `covr`) using `music-metadata`. The extracted `cover.format` string - which is attacker-controlled metadata embedded in the uploaded audio file - is passed verbatim as the `Blob` MIME type when creating a same-origin `blob:` URL:

```ts
const cover = selectCover(parsed.common.picture);
if (cover && cover.data.byteLength > 0) {
  const safeBytes = new Uint8Array(cover.data.byteLength);
  safeBytes.set(cover.data);
  const blob = new Blob([safeBytes], { type: cover.format || "image/jpeg" });
  coverUrl = URL.createObjectURL(blob);
}
```

Although rendering `coverUrl` inside `<img src={metadata.coverUrl} />` does not execute embedded scripts directly, `blob:` URLs inherit the creating document's exact origin (`blob:https://<vexel-host>/<uuid>`). If a user right-clicks the album art and selects **"Open image in new tab"** (or navigates to the copied `blob:` URL) for a crafted audio file declaring `cover.format` as `text/html` or `image/svg+xml`, the browser renders the `blob:` document as top-level active content inside Vexel's origin.

**Security Impact:**
Arbitrary JavaScript execution in Vexel's primary origin. Because Vexel authenticates API calls with same-origin `HttpOnly` session cookies and validates `Origin`, same-origin script execution can invoke authenticated `/api/*` endpoints (reading/deleting files, creating public share links, or exercising admin APIs if the victim is an administrator).

**Recommended Remediation:**
1. Strictly allowlist `cover.format` against raster image MIME types (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`) after normalizing (`split(";")[0].trim().toLowerCase()`).
2. Validate the leading magic bytes of `cover.data` match the declared raster format before constructing the `Blob`.
3. Discard cover artwork if the format or magic bytes are not in the strict raster allowlist.

---

#### `VEX-SEC-002` - SVG / Non-Raster Format Passed Directly to `sharp` (`librsvg` Exclusion Bypass)

| Attribute | Value |
| :--- | :--- |
| **Severity** | **High** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`) |
| **Category** | Unrestricted File Processing / Parser DoS & SSRF Surface (CWE-434, CWE-776) |
| **Locations** | `apps/api/src/services/thumbnail.service.ts:96-118`, `apps/api/src/services/thumbnail.service.ts:188-224`, `apps/api/src/services/upload.service.ts:470` |

**Technical Analysis:**
Vexel's security specification (`[[Security-and-Access-Control]]` and `packages/shared/src/mime.ts:3`) explicitly excludes `image/svg+xml` from server-side thumbnailing to eliminate `librsvg` XML/entity DoS, filter amplification, and SSRF/XXE vectors. However, **neither thumbnail entry point validates actual binary file headers before invoking `sharp()`**:

1. **Client Video Poster Upload (`PUT /api/nodes/:id/thumbnail`):** `NodeService.saveVideoThumbnail()` reads up to 512 KiB of raw request body bytes and passes them directly into `ThumbnailService.saveClientThumbnail()` -> `sharp(params.sourceBytes, ...)`. No `Content-Type` or binary signature check is performed.
2. **Background Image Thumbnailer (`ThumbnailService.runJob`):** `UploadService.completeUpload()` checks `isThumbnailableMime(session.mimeType)` against the **client-supplied** `mimeType` field. An uploader (authenticated user or `EDITOR` share guest) can declare `mimeType: "image/png"` while uploading an SVG XML document (up to 50 MiB). Because `libvips` auto-detects input formats from file bytes rather than the MIME string, `sharp(sourceBytes)` dispatches the payload to `librsvg` regardless of the declared MIME type.

**Security Impact:**
Bypasses the documented SVG-exclusion invariant, exposing the single-process Bun API server to CPU/memory exhaustion via crafted SVG filters/entities or native parser vulnerabilities in `libvips`/`librsvg`/TIFF/PDF loaders.

**Recommended Remediation:**
1. Implement a binary magic-byte validator (`detectAllowedRasterFormat(bytes: Uint8Array)`) in `apps/api/src/services/thumbnail.service.ts` that accepts **only**:
   - JPEG (`FF D8 FF`)
   - PNG (`89 50 4E 47 0D 0A 1A 0A`)
   - GIF (`47 49 46 38 37 61` or `47 49 46 38 39 61`)
   - WebP (`RIFF....WEBP`)
   - AVIF (`....ftypavif` / `....ftypavis`)
2. Reject non-matching buffers **before** calling `sharp()` in both `saveClientThumbnail()` (return `400 VALIDATION_ERROR`) and `runJob()` (mark thumbnail `FAILED`).
3. Keep `limitInputPixels`, `sequentialRead: true`, and `failOn: "error"` enabled as secondary defense.

---

#### `VEX-SEC-003` - `maxDownloads` Share Cap Bypass via Non-Zero HTTP `Range` + `?proxy=1`

| Attribute | Value |
| :--- | :--- |
| **Severity** | **High** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`) |
| **Category** | Business Logic / Authorization Limit Bypass (CWE-840) |
| **Locations** | `apps/api/src/services/share.service.ts:557-598`, `apps/api/src/routes/shares.route.ts:156-178` |

**Technical Analysis:**
In `ShareService.streamShareFile()`, download counting is intentionally skipped for mid-stream byte-range seeks (`parsedRange.start > 0`) so HTML5 media scrubbing does not exhaust `maxDownloads`:

```ts
if (!parsedRange || parsedRange.start === 0) {
  const allowed = await this.repos.shares.atomicIncrementDownload(ctx.share.id);
  ...
}
```

Two behaviors combine to turn this into a full bypass of `maxDownloads`:
1. While `downloadCount < maxDownloads`, `resolveShareAccess(..., { checkDownloadLimit: true })` succeeds, and sending `Range: bytes=1-` bypasses `atomicIncrementDownload()` completely while returning bytes `1..EOF` (everything except the first byte). On a shared folder with `maxDownloads: 1`, a guest can download `bytes=1-` of every file repeatedly while `downloadCount` remains `0`.
2. Even when `STORAGE_DRIVER=s3` and `S3_DIRECT_TRANSFER=true` (where presigned redirects normally increment unconditionally before redirecting), `GET /api/s/:token/nodes/:nodeId/content` honors the client-controlled query parameter `?proxy=1` (`shares.route.ts:161-163`), allowing any anonymous guest to force the server into the proxied local-streaming branch and bypass both `maxDownloads` and S3 egress offloading.

**Security Impact:**
- Complete bypass of owner-configured `maxDownloads` caps on public shares.
- In S3 cloud deployments, anonymous share visitors can use `?proxy=1` on large files to force egress bandwidth through the Vexel API server instead of S3/R2.

**Recommended Remediation:**
1. When `share.maxDownloads !== null`, require `atomicIncrementDownload()` on every non-seeking request and issue a short-lived, HMAC-signed seek cookie/token scoped to `(shareId, nodeId)` only after a counted initial request (`!parsedRange || parsedRange.start === 0`). Only honor uncounted `start > 0` range requests when a valid seek token is presented; otherwise increment `downloadCount` on `start > 0` as well.
2. Restrict `?proxy=1` on public share streams (or enforce a size ceiling for proxied preview requests such as `<= 32 MiB` for Office/PDF/text/audio-metadata probes) so large binary downloads always redirect to S3 presigned URLs when `S3_DIRECT_TRANSFER=true`.

---

### 3.2 Medium-Severity Findings

---

#### `VEX-SEC-004` - Suspended Accounts Retain Active Public Share Links & Guest `EDITOR` Upload Access

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`) |
| **Category** | Broken Access Control / Incomplete Account Suspension (CWE-613) |
| **Locations** | `apps/api/src/services/share.service.ts:293-346`, `apps/api/src/services/share.service.ts:359-395`, `apps/api/src/services/upload.service.ts:92-93` |

**Technical Analysis:**
When an administrator suspends a user (`PATCH /api/admin/users/:id` with `{ isActive: false }`), `UserRepository.updateUserAdmin()` atomically deletes all `sessions` rows for that user and `authenticateSession()` rejects future authenticated requests with `403 ACCOUNT_SUSPENDED`.

However, `ShareService.resolveShareAccess()`, `ShareService.getPublicInfo()`, and `UploadService.initUpload()` never check `owner.isActive`:
- Public links previously created by the suspended user continue serving files, thumbnails, and ZIP archives.
- Public `EDITOR` links continue allowing guests (or the suspended user holding their own share token) to create folders, rename/trash files, and upload new files under the suspended owner's account (`UploadService.initUpload` checks `if (!owner)` but not `if (!owner.isActive)`).

**Security Impact:**
An administrator suspending a compromised or abusive user account does not halt external data distribution or write activity through existing share links.

**Recommended Remediation:**
1. In `ShareService.resolveShareAccess()` and `ShareService.getPublicInfo()`, verify the owner of `rootNode` (`rootNode.ownerId`) exists and has `isActive === true`; if suspended, return `404 SHARE_NOT_FOUND` (avoiding account-status disclosure to anonymous callers).
2. In `UploadService.initUpload()`, reject uploads when `!owner.isActive` with `403 ACCOUNT_SUSPENDED`.

---

#### `VEX-SEC-005` - Unvalidated Client `mimeType` Flows Into HTTP `Content-Type` & S3 `ResponseContentType`

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Backend & Shared (`packages/shared`, `apps/api`) |
| **Category** | Improper Input Validation / Header Safety (CWE-20, CWE-113) |
| **Locations** | `packages/shared/src/schemas/upload.schema.ts:12`, `packages/shared/src/mime.ts:75-95`, `apps/api/src/services/node.service.ts:1007`, `apps/api/src/storage/s3.adapter.ts:448, 571` |

**Technical Analysis:**
`InitUploadSchema` validates `mimeType` only as `z.string().trim().min(1).max(255)` with no MIME syntax pattern. `resolveContentDisposition()` strips parameters after `;` and lowercases the result, then emits `safeContentType` directly into HTTP `Content-Type` headers and S3 `CreateMultipartUploadCommand.ContentType` / `GetObjectCommand.ResponseContentType`.

**Security Impact:**
- **Persistent File Access DoS:** Storing a crafted `mimeType` containing spaces, CR/LF (`\r\n`), or non-RFC-2045 characters causes `new Response(..., { headers })` in Bun/WHATWG Fetch to throw a `TypeError` (`500 INTERNAL_ERROR`) whenever the file is streamed, or triggers S3 400 signature/header errors.
- **S3 Presigned Defense-in-Depth:** In S3 direct-transfer mode, S3/R2/MinIO presigned GET responses honor `ResponseContentDisposition` and `ResponseContentType`, but do **not** attach `resolveContentDisposition()`'s `Content-Security-Policy: default-src 'none'; sandbox` or `X-Content-Type-Options: nosniff` headers. While the bucket is isolated on a separate origin and served as `attachment`, returning `application/octet-stream` for non-inline/dangerous MIME types (`text/html`, `image/svg+xml`, `application/javascript`, `text/xml`) eliminates browser content-type ambiguity across all S3-compatible providers.

**Recommended Remediation:**
1. Validate `InitUploadSchema.mimeType` against a strict RFC 6838 MIME token regex (allowing optional parameters to be stripped or rejecting invalid syntax):
   ```ts
   const MIME_TYPE_REGEX = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
   ```
2. In `resolveContentDisposition()`, validate `effectiveMime` against `MIME_TYPE_REGEX` and fall back to `"application/octet-stream"` if malformed.
3. For `dispositionType === "attachment"`, normalize dangerous active MIME types (`text/html`, `image/svg+xml`, `application/xhtml+xml`, `text/xml`, `application/xml`, `application/javascript`, `text/javascript`) to `"application/octet-stream"`.

---

#### `VEX-SEC-006` - Missing `Content-Security-Policy` (CSP) and `Strict-Transport-Security` (HSTS) on SPA & API Responses

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Backend & Frontend (`apps/api`, `apps/web`) |
| **Category** | Security Misconfiguration / Missing Defense-in-Depth Headers (CWE-693) |
| **Locations** | `apps/api/src/middleware/error.middleware.ts:5-22`, `apps/api/src/index.ts:35-51`, `apps/web/index.html:10-28` |

**Technical Analysis:**
`securityHeadersMiddleware` emits `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, and `Permissions-Policy`, but sets:
- **No `Content-Security-Policy`** on SPA HTML (`index.html`) or JSON API responses.
- **No `Strict-Transport-Security` (HSTS)** header when the instance is served over HTTPS.

Note that `apps/web/index.html:10-28` currently contains an inline theme-initialization `<script>` block, which would block a strict `script-src 'self'` policy unless moved to a static script or pinned via SHA-256 hash.

**Security Impact:**
Without CSP, any client-side injection (such as `VEX-SEC-001` or a third-party dependency vulnerability) faces no browser-enforced restriction on script execution, external data exfiltration, or `<base>` / `<object>` injection. Without HSTS on HTTPS cloud deployments, initial HTTP requests remain vulnerable to protocol downgrade.

**Recommended Remediation:**
1. Move the theme bootstrap logic from inline `<script>` in `apps/web/index.html:10-28` to a static file `apps/web/public/theme-init.js` loaded via `<script src="/theme-init.js"></script>`.
2. Emit a tailored `Content-Security-Policy` on SPA responses (dynamically adding the origin of `S3_PUBLIC_ENDPOINT` / `S3_ENDPOINT` when `STORAGE_DRIVER=s3` + `S3_DIRECT_TRANSFER=true`):
   - `default-src 'self'`
   - `script-src 'self' 'wasm-unsafe-eval'` (required for `@silurus/ooxml` WebAssembly)
   - `worker-src 'self' blob:` (required for PDF.js and OOXML Web Workers)
   - `style-src 'self' 'unsafe-inline'` (verify Astryx/StyleX runtime style requirements; tighten if static-only)
   - `img-src 'self' blob: data: <s3-origin?>`
   - `media-src 'self' blob: <s3-origin?>`
   - `connect-src 'self' <s3-origin?>`
   - `object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
3. Conditionally set `Strict-Transport-Security: max-age=31536000; includeSubDomains` when `resolveCookieSecure(...)` evaluates to `true` (never on plain HTTP LAN deployments so CasaOS/ZimaOS homelab access stays unbroken).

---

#### `VEX-SEC-007` - Missing Rate Limiting & Unbounded Resource Amplification on Expensive Endpoints

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`) |
| **Category** | Allocation of Resources Without Limits / Missing Throttling (CWE-400, CWE-770, CWE-307) |
| **Locations** | `apps/api/src/routes/auth.route.ts:97-112`, `apps/api/src/routes/nodes.route.ts:68, 137, 157`, `apps/api/src/routes/shares.route.ts:197-217`, `apps/api/src/services/node.service.ts:591-603, 726-880` |

**Technical Analysis:**
Rate limiting currently protects only `/api/setup`, `/api/auth/login`, `/api/auth/register`, `/api/auth/reset-password`, and `/api/s/:token/unlock`. Several security-sensitive and compute-heavy endpoints remain unthrottled or unbounded:

1. **`POST /api/auth/change-password`:** Invokes Argon2id (`19 MiB` RAM per hash/verify) with no rate limit. A compromised session can brute-force `currentPassword`, or any authenticated user can saturate CPU/RAM with concurrent Argon2id calls.
2. **`POST /api/nodes/copy` (Zero-Quota Folder Amplification):** Accepts up to 500 `nodeIds` and recursively copies the entire subtree (`listActiveSubtreeNodes`) with **no maximum node count cap**. Because folders consume `0` bytes of `storage_quota`, an authenticated user with even a minimal quota can exponentially duplicate empty folder trees (`100 -> 200 -> 400 -> ...`), creating tens of thousands of database rows rapidly. Additionally, `resolveCopyName()` (`node.service.ts:591-603`) runs up to 1,000 sequential DB queries per conflict.
3. **`POST /api/s/:token/archive` (Unauthenticated) & `POST /api/nodes/archive`:** No rate limit, no max file count, and no max total byte limit. Any anonymous visitor holding a public folder link can spawn concurrent streaming `ZipDeflate` (level 6) jobs, amplifying CPU and storage read bandwidth.
4. **`PUT /api/nodes/:id/thumbnail`:** Unthrottled `sharp` image decoding on up to 512 KiB per call.
5. **IP-Only Login Throttling:** `POST /api/auth/login` limits by IP (`10 / 5m`) only; distributed credential stuffing across multiple IPs against one account email is not throttled.

**Security Impact:**
Application-level Denial of Service (CPU, memory, storage I/O, and database row exhaustion) from an anonymous share visitor or a low-privilege authenticated user, plus unthrottled password verification on `/change-password`.

**Recommended Remediation:**
1. Add rate limiters:
   - `POST /api/auth/change-password`: `5 / 5m` keyed by `userId` + IP.
   - `POST /api/s/:token/archive` and `POST /api/nodes/archive`: e.g. `10 / 5m` per IP/user + per-process concurrency semaphore for active ZIP streams.
   - `POST /api/nodes/copy` and `PUT /api/nodes/:id/thumbnail`: moderate per-user sliding window.
   - `POST /api/auth/login`: add a secondary per-email bucket (e.g., `20 / 15m` per normalized email hash) alongside the IP bucket.
2. Enforce hard operational ceilings:
   - Cap total copied nodes per `POST /api/nodes/copy` request (e.g., `MAX_COPY_NODES = 2_000`) and optionally enforce a per-user node count ceiling.
   - Replace the 1,000-query loop in `resolveCopyName()` with a single sibling name query.
   - Cap total file count and total bytes per ZIP archive (e.g., `MAX_ARCHIVE_FILES = 5_000`, configurable byte limit).

---

#### `VEX-SEC-008` - Insecure Defaults in `docker/compose.cloud.yaml` (`TRUST_PROXY=true`, Public MinIO Console `:9001`, `DB_SSL=disable`)

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Infrastructure (`docker/`) |
| **Category** | Security Misconfiguration (CWE-16, CWE-290) |
| **Locations** | `docker/compose.cloud.yaml:22-23, 42, 46, 84-90` |

**Technical Analysis:**
`docker/compose.cloud.yaml` ships three defaults that are unsafe if deployed on a VPS or internet-facing host without careful edits:
1. **`TRUST_PROXY: ${TRUST_PROXY:-true}` with direct `ports: ["8080:8080"]`:** No reverse proxy is included in the Compose file, yet `TRUST_PROXY` defaults to `true`. When `vexel` is directly reachable on port `8080`, any external client can forge:
   - `CF-Connecting-IP` / `X-Forwarded-For` -> bypasses all rate limits (`rate-limit.middleware.ts:14-23`) and spoofs `sessions.ip_address`.
   - `X-Forwarded-Host` / `X-Forwarded-Proto` -> influences `resolveRequestTargetOrigin()` in `csrf.middleware.ts:20-37` and `resolveCookieSecure()`.
2. **MinIO Admin Console (`9001:9001`) exposed on `0.0.0.0`:** Lines `84-86` bind both the S3 API (`9000`) and the MinIO Admin Console (`9001`) to all interfaces, paired with fallback default credentials (`vexel_minio_admin` / `vexel_minio_secret_123`).
3. **`DB_SSL: ${DB_SSL:-disable}`:** Appropriate only for the co-located internal Docker `postgres` service; risky if operators point `DATABASE_URL` at an external PostgreSQL host without overriding `DB_SSL`.

**Security Impact:**
Rate-limit bypass, audit-IP spoofing, and CSRF target-origin confusion on directly exposed instances; public exposure of the object storage administrative interface.

**Recommended Remediation:**
1. Change `TRUST_PROXY` default in `docker/compose.cloud.yaml` to `${TRUST_PROXY:-false}` and document setting `TRUST_PROXY=true` **only** when bound to `127.0.0.1:8080:8080` behind Caddy/Nginx/Traefik/Cloudflare that overwrites `X-Forwarded-*` headers.
2. Bind MinIO Console to loopback only (`127.0.0.1:9001:9001`) and use required variable syntax (`${S3_ACCESS_KEY_ID:?Set S3_ACCESS_KEY_ID}`, `${S3_SECRET_ACCESS_KEY:?Set S3_SECRET_ACCESS_KEY}`, `${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD}`) instead of hardcoded weak fallback secrets.
3. Keep `DB_SSL=disable` scoped clearly to the local container service comment, and recommend `DB_SSL=require` for all external/managed PostgreSQL hosts.

---

#### `VEX-SEC-009` - Unbounded Client PDF Preview Buffer (PDF.js v6 Verified Eval-Free)

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Frontend (`apps/web`) |
| **Category** | Client Memory Exhaustion (CWE-770) |
| **Locations** | `apps/web/src/features/preview/pdf/PdfPreview.tsx:47-97, 151` |

**Technical Analysis:**
1. Verification against `pdfjs-dist@6.5.438` confirmed that PDF.js v6 has already removed the legacy `isEvalSupported` / `Function` evaluation path upstream.
2. However, unlike Office previews (`office-fetch.ts` enforces `MAX_OFFICE_PREVIEW_BYTES = 32 MiB`), `fetchPdfBytesWithProgress()` previously streamed and merged the entire PDF into a single `Uint8Array` with no size ceiling, allowing an oversized shared PDF to exhaust client tab memory.

**Security Impact:**
Easy client-tab OOM crash when opening oversized PDFs (particularly on public share links).

**Recommended Remediation (Implemented):**
Enforce a bounded client preview size cap (`MAX_PDF_PREVIEW_BYTES = 64 MiB`) before and during streaming in `fetchPdfBytesWithProgress()`, surfacing a clean Download fallback for larger PDFs.

---

#### `VEX-SEC-010` - Non-Atomic Workspace Storage Plan (`storage_plan_bytes`) Enforcement (TOCTOU)

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Medium** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`) |
| **Category** | Time-of-Check Time-of-Use Race Condition (CWE-367) |
| **Locations** | `apps/api/src/services/upload.service.ts:31-42, 438`, `apps/api/src/services/node.service.ts:782-787, 818-830` |

**Technical Analysis:**
Per-user `storage_quota` is safely enforced via an atomic conditional SQL `UPDATE` inside `NodeRepository.insertFileNodeWithQuota()`. In contrast, the global workspace cap (`storage_plan_bytes`) is checked via a separate `SELECT SUM(storage_used)` (`repos.users.getAdminStats()`) **outside** the insert transaction.

**Security Impact:**
Concurrent upload completions or concurrent `POST /api/nodes/copy` operations can race past `storage_plan_bytes`, allowing total workspace usage to exceed an operator's cloud storage plan or host disk budget.

**Recommended Remediation:**
Move the `storage_plan_bytes` check inside the `insertFileNodeWithQuota()` database transaction (inherently serialized in SQLite `BEGIN IMMEDIATE` transactions; on PostgreSQL, guard with `pg_advisory_xact_lock(hashtext('vexel_workspace_quota'))` when `storage_plan_bytes > 0` before checking `SUM(storage_used)` and updating `users.storage_used`).

---

### 3.3 Low-Severity & Defense-in-Depth Findings

---

#### `VEX-SEC-011` - Query-String `shareToken` Accepted on Upload Endpoints

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Low** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`, `packages/shared`) |
| **Locations** | `apps/api/src/routes/uploads.route.ts:89-96, 111-118, 152-161, 179-186`, `packages/shared/src/schemas/upload.schema.ts:20-22` |

**Analysis:**
The first-party frontend (`upload-engine.ts:46-48`) properly transmits guest upload share tokens via the `X-Share-Token` HTTP header (and JSON request body on `/init`). However, `uploads.route.ts` still accepts `?shareToken=<token>` in URL query strings, which can leak capability tokens into reverse-proxy and CDN access logs if any client uses the query parameter.

**Recommended Remediation:**
Remove `UploadShareTokenQuerySchema` from `/part-url/:n`, `/part/:n`, `/complete`, and `DELETE /:uploadId`, requiring `X-Share-Token` exclusively.

---

#### `VEX-SEC-012` - One-Time Reset & Invite Tokens Persist in Browser URL Bar & History

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Low** |
| **Confidence** | High |
| **Scope** | Frontend & Backend (`apps/web`, `apps/api`) |
| **Locations** | `apps/web/src/features/auth/ResetPasswordPage.tsx:38-50`, `apps/web/src/features/auth/RegisterPage.tsx:36-50`, `apps/api/src/services/admin.service.ts:238, 291` |

**Analysis:**
Admin-generated password reset (`/reset-password?token=...`) and invite (`/register?invite=...`) links pass raw one-time tokens in the URL query string. Although `Referrer-Policy: strict-origin-when-cross-origin` prevents cross-origin leakage, the token remains visible in the browser address bar, browser history, and proxy access logs.

**Recommended Remediation:**
Immediately remove `token` / `invite` from the browser URL via `window.history.replaceState` (or TanStack Router `navigate({ search: {}, replace: true })`) once captured into React component state. For future versions, consider emitting tokens in the URL fragment (`#token=...`) so reverse-proxy access logs never record them.

---

#### `VEX-SEC-013` - Unverified `part.etag` in `LocalDiskAdapter` & Unbounded S3 Presigned Part Length

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Low** |
| **Confidence** | High |
| **Scope** | Backend (`apps/api`) |
| **Locations** | `apps/api/src/storage/local.adapter.ts:287-313`, `apps/api/src/storage/s3.adapter.ts:580-597`, `apps/api/src/services/upload.service.ts:236-241` |

**Analysis:**
1. `LocalDiskAdapter.completeMultipartUpload()` checks only that each `part_NNNNN` file exists on disk and ignores the client-submitted `part.etag` (unlike S3, which rejects mismatched part ETags on completion).
2. `S3CompatibleAdapter.getPresignedPartUploadUrl()` does not sign `ContentLength` into `UploadPartCommand`. Although post-completion `HeadObject` catches and deletes oversized assembled blobs, an authenticated user can temporarily upload multi-GiB unbilled parts to S3 until the 24-hour housekeeping job aborts the session.

**Recommended Remediation:**
1. Verify each assembled part's SHA-256 hash matches `part.etag` in `LocalDiskAdapter.completeMultipartUpload()` (throwing `400 UPLOAD_PART_MISMATCH` on mismatch).
2. Compute the exact expected byte length of part `partNumber` from `session.totalSize` and `session.chunkSize` (`partNumber < totalParts ? chunkSize : totalSize - (totalParts - 1) * chunkSize`) and bind `ContentLength` into `UploadPartCommand` when signing presigned part URLs (requires verifying compatibility with all target S3 providers: R2, AWS S3, Supabase Storage, MinIO).

---

#### `VEX-SEC-014` - Docker Container Hardening & Production Image Hygiene

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Low** |
| **Confidence** | High |
| **Scope** | Infrastructure (`docker/`, `compose.yaml`) |
| **Locations** | `docker/Dockerfile:5, 45, 79`, `compose.yaml:5-22`, `docker/compose.cloud.yaml:18-56` |

**Analysis:**
The container build already follows strong fundamentals (multi-stage build, non-root `USER 1001:1001`, `--frozen-lockfile`, `no-new-privileges:true`, and a solid `.dockerignore`). Four additional hardening improvements remain:
1. Base image `oven/bun:1.4.5-slim` is pinned by tag without an immutable `@sha256:...` digest.
2. `COPY --from=build /app/apps/api/src ./apps/api/src` (`docker/Dockerfile:79`) includes `apps/api/src/__tests__/` and `apps/api/src/db/repositories/__tests__/` inside the production runtime image.
3. Compose definitions omit `cap_drop: [ALL]`, `read_only: true` (with `tmpfs: [/tmp]`), and resource limits (`mem_limit`, `pids_limit`).
4. `docker/Dockerfile` does not explicitly verify the container runs cleanly under a read-only root filesystem (writable mounts needed only for `/data` and `/tmp`).

**Recommended Remediation:**
- Add `cap_drop: [ALL]`, `read_only: true`, `tmpfs: [/tmp:size=64m,noexec,nosuid]`, and `pids_limit: 256` to `compose.yaml` and `docker/compose.cloud.yaml`.
- Prune `__tests__` directories in the Docker build stage before copying into the runtime stage.
- Pin `oven/bun:1.4.5-slim@sha256:...` digests in release pipelines.

---

#### `VEX-SEC-015` - Minor Defense-in-Depth Items (Multi-Replica Rate Limit, `RouterLink`, Archive Filename, Postgres TLS Verification)

| Attribute | Value |
| :--- | :--- |
| **Severity** | **Low / Informational** |
| **Confidence** | High |
| **Scope** | Backend & Frontend |
| **Locations** | `apps/api/src/middleware/rate-limit.middleware.ts:33-98`, `apps/web/src/components/RouterLink.tsx:25-30`, `apps/web/src/lib/queries/nodes.queries.ts:131-133`, `apps/api/src/db/index.ts:88-110` |

**Analysis & Recommendations:**
1. **In-Memory Rate Limiter Scope:** `SlidingWindowRateLimiter` is process-local (resets on restart and does not coordinate across multi-replica cloud deployments). Document edge rate limiting (Cloudflare / Nginx / Caddy) or an optional Redis-backed limiter for horizontally scaled cloud deployments.
2. **`RouterLink.tsx`:** When `target === "_blank"`, default `rel={rest.rel ?? "noopener noreferrer"}` as explicit defense-in-depth.
3. **`downloadNodesArchive` (`nodes.queries.ts:131-133`):** Align `Content-Disposition` filename decoding with `public-share.queries.ts:56-57` (handling `filename*=UTF-8''...` safely inside `try/catch` and stripping `/` / `\` defensively).
4. **PostgreSQL TLS Certificate Verification (`db/index.ts:88-110`):** `DB_SSL=require` enables encrypted transport in `postgres.js`, but does not enforce CA/hostname verification (`verify-full`). Document passing `sslmode=verify-full` / custom CA certificates for zero-trust network environments.
5. **Continuous Dependency Auditing:** Lockfile inspection confirmed modern releases (`hono@4.13.23`, `pdfjs-dist@6.5.438`, `sharp@0.33.5`, `drizzle-orm@0.40.1`, `fflate@0.8.3`, `@silurus/ooxml@0.91.0`, `music-metadata@13.0.4`, `react@19.0.0`, `vite@6.2.0`). Because this audit ran offline in an isolated environment, run `bun audit` in CI and before every production release.

---

## 4. Verified Strong Security Controls

The following controls were explicitly audited in source code and verified to be properly implemented:

> [!success] Controls Verified Clean
> - **Password & Session Cryptography (`apps/api/src/services/auth.service.ts`):** Argon2id (`19 MiB`, `timeCost: 2`), dummy-hash timing equalization on unknown emails, 256-bit CSPRNG session tokens stored strictly as SHA-256 hashes, session rotation on login, revocation of other sessions on password change, revocation of all sessions on password reset and admin account suspension, and zero auth tokens in `localStorage`/`sessionStorage`.
> - **SQL Injection & ORM Safety (`apps/api/src/db/**`):** 100% parameterized Drizzle `db.select()` query builder across SQLite and PostgreSQL, zero `sql.raw()`, escaped `LIKE` patterns (`escapeLikePattern` + `ESCAPE '\\'`), strict cursor validation in `decodeCursor()`, and `.enableRLS()` enabled on all 7 PostgreSQL tables (default-deny for Supabase PostgREST roles).
> - **Horizontal Ownership & `ShareScope` Anti-IDOR (`node.service.ts`, `share.service.ts`, `upload.service.ts`):** Every `/api/nodes/*` and `/api/shares/*` operation scopes strictly by authenticated `user.id`. Every `/api/s/:token/*` operation enforces `assertNodeWithinShareScope()`, root immutability (`SHARE_ROOT_IMMUTABLE`), breadcrumb slicing from `rootSharedNode`, guest `parentId: null` coercion, and HMAC-SHA256 `timingSafeEqual` unlock cookies bound to a SHA-256 fingerprint of the share password hash.
> - **CSRF Defense (`apps/api/src/middleware/csrf.middleware.ts`):** Rejects `Sec-Fetch-Site: cross-site`, rejects `Origin: null`, validates exact `Origin`/`Referer` allowlist, and mandates `Origin` whenever a `Cookie` header is present.
> - **Storage Key & Path Traversal Containment (`packages/shared/src/ids.ts`, `sanitize.ts`, `local.adapter.ts`):** Strict `StorageKeySchema` regex + `..` rejection + `resolve(...).startsWith(rootDir + sep)` containment checks, Unicode NFC filename normalization rejecting slashes/control bytes/`. `/`..`, and `preserveFileExtension()` preventing extension spoofing during renames.
> - **Frontend Rendering & Third-Party Document Viewers (`apps/web/src/**`):** Zero `dangerouslySetInnerHTML`, zero `innerHTML`/`eval`/`new Function` in first-party frontend code; `TextPreview` renders HTML/SVG/code strictly as React-escaped text inside `<pre><code>`; `@silurus/ooxml` (`hyperlink-BOJHX05H.js`) verified to strip control chars, allowlist only `http`/`https`/`mailto`/`tel`, and open links with `noopener,noreferrer`; `useLogout()` cleanly purges React Query caches, active uploads, and cached video thumbnail `blob:` URLs; `router.tsx` has zero open-redirect parameters.
> - **Admin RBAC & Anti-Lockout (`apps/api/src/routes/admin.route.ts`, `admin.service.ts`):** Every `/api/admin/*` endpoint enforces `requireAuth` + `requireAdmin`; self-demotion, self-suspension, and removing the last active administrator are explicitly blocked.

---

## 5. Remediation Status & Live Container Architecture Verification

### 5.1 Finding Remediation Matrix

| Priority | Finding IDs | Status | Verification Evidence |
| :---: | :--- | :--- | :--- |
| **P0** | `VEX-SEC-001`, `VEX-SEC-002`, `VEX-SEC-003` | **Implemented & Verified** | Shared `detectRasterImageMagicBytes()` enforced in `audio-metadata.ts` and `thumbnail.service.ts`; HMAC-signed `vexel_seek_<shareId>` cookie + bounded `?proxy=1` enforced in `share.service.ts` / `shares.route.ts`; verified in `security-remediations.test.ts` and live Docker containers. |
| **P1** | `VEX-SEC-004` - `VEX-SEC-010` | **Implemented & Verified** | Suspended-owner share/upload blocking, RFC 6838 `mimeType` validation & dangerous attachment normalization, externalized `/theme-init.js` + SPA CSP & HTTPS HSTS, expanded rate limits + `MAX_COPY_NODES` / `MAX_ARCHIVE_FILES`, hardened Compose defaults, 64 MiB PDF preview cap, and transactional `storage_plan_bytes` (SQLite + PG `pg_advisory_xact_lock`) verified across 121 tests. |
| **P2** | `VEX-SEC-011` - `VEX-SEC-014`, `VEX-SEC-015` (code) | **Implemented & Verified** | Removed query `?shareToken=`, stripped `?token=`/`?invite=` from browser URL bar, verified per-part SHA-256 ETag in `LocalDiskAdapter`, hardened `Dockerfile` (pruned `__tests__`, `prod-deps` `--filter '@vexel/api'`) + `cap_drop: [ALL]`/`read_only: true`/`pids_limit: 256`, added `RouterLink` `noopener noreferrer` and safe archive filename decoding. |
| **Ops / CI** | `VEX-SEC-013` (S3 `ContentLength`), `VEX-SEC-014` (`@sha256` digest), `VEX-SEC-015` (`bun audit`, Redis limiter) | **Tracked for CI / Multi-Replica** | Run `bun audit` in online CI, pin `@sha256` base image digests in release builds, evaluate S3 `UploadPartCommand` `ContentLength` across R2/Supabase/RustFS, and configure edge/Redis rate limiting for horizontally scaled clusters. |

---

### 5.2 Live Docker Engine Container Architecture Verification (2026-12-04)

Running real container builds and end-to-end runtime verification on **Docker Engine 29.9.2** uncovered and fixed three real production container issues before release:

1. **Bun Workspace Isolated `node_modules` & Image Size Reduction (`docker/Dockerfile`):**
   - *Found:* The initial runtime image failed to boot (`Cannot find module 'hono/bun'`) because Bun's isolated workspace linker stores workspace dependencies in `apps/api/node_modules` and `packages/shared/node_modules`, which were not copied into the runtime stage. Additionally, installing the full workspace pulled frontend-only dependencies (`@silurus/ooxml`, `pdfjs-dist`, `@astryxdesign/core`, `react`) into the backend runtime image (**980 MB**).
   - *Fixed & Verified:* Switched `prod-deps` to `bun install --frozen-lockfile --production --filter '@vexel/api'` and copied root + workspace `node_modules`. Image size dropped from **980 MB -> 452 MB** (`109 MB` `node_modules`, `22 MB` `/app/public`, `0` test files).
2. **`GET /` Cache-Control Header (`apps/api/src/index.ts`):**
   - *Found:* `serveStatic` served `GET /` before the SPA fallback route, omitting `Cache-Control: no-cache` on root HTML requests.
   - *Fixed & Verified:* Added static middleware setting `Cache-Control: no-cache` on `/` and HTML responses and `public, max-age=31536000, immutable` on `/assets/*`.
3. **Docker Hub `minio/minio` Public Pull Removal (`docker/compose.cloud.yaml`, `docker/compose.dev-infra.yaml`):**
   - *Found:* Pulling `minio/minio` / `minio/mc` failed with `pull access denied` because MinIO removed public Docker Hub repositories.
   - *Fixed & Verified:* Migrated `docker/compose.cloud.yaml` and `docker/compose.dev-infra.yaml` to **RustFS `1.0.7`** (`rustfs/rustfs:1.0.7`, Apache-2.0 S3-compatible storage) with a self-contained `s3-init` step using Vexel's own image (`@aws-sdk/client-s3`) and loopback-bound Admin Console (`127.0.0.1:9001`).

> [!success] Verified Container Architectures
> - **Homelab Stack (`compose.yaml` — SQLite WAL + Sharded Local Disk):** Verified live as non-root `uid=1001(vexel)` with `--read-only`, `--cap-drop ALL`, `no-new-privileges:true`, `--pids-limit 256`, and `--tmpfs /tmp`. Passed `/api/health`, SPA CSP & security headers, `/theme-init.js`, `/api/setup`, CSRF 403, malformed MIME 400, multipart upload + native Linux `sharp` WebP thumbnailing, byte-for-byte download, live `maxDownloads` Range-bypass block, immutable rootfs check (`Read-only file system`), `secret.key` `0600` permissions, and full data persistence across `docker restart`.
> - **Cloud Stack (`docker/compose.cloud.yaml` — PostgreSQL 17.4 + RustFS 1.0.7 S3 + Vexel):** Verified full Compose dependency ordering (`postgres` healthy -> `rustfs` healthy -> `s3-init` completed -> `vexel` healthy), PostgreSQL advisory-locked Drizzle migrations, presigned direct S3 multipart PUT + post-completion `HeadObject` verification, Sharp WebP thumbnailing to/from S3, 302 presigned download redirects, public share `maxDownloads` Range defense, and full persistence across container restart.

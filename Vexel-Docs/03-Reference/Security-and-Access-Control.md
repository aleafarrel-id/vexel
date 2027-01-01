---
title: Security & Access Control Specification
description: Mandatory security controls covering authentication, CSRF Origin enforcement, anti-IDOR ShareScope, anti-XSS file serving, and atomic quota protection.
type: reference
quadrant: reference
status: active
updated: 2026-12-24
tags:
  - vexel/reference
  - vexel/security
aliases:
  - Security Specification
  - Access Control
related:
  - "[[00-Home]]"
  - "[[ADR-0004-Capability-Share-Links-and-Session-Auth]]"
  - "[[Security-Audit-and-Verification]]"
---

# Security & Access Control Specification

> [!danger] Zero-Trust Trust Boundaries
> Every HTTP query parameter, path parameter, JSON body, header, cookie, filename, MIME header, and presigned S3 object size is **attacker-controlled** until verified on the server. UI hiding is never an authorization control.

---

## 1. Password & Token Cryptography

| Secret Type | Algorithm | Storage Rule |
| :--- | :--- | :--- |
| **User & Share Passwords** | `Argon2id` (`Bun.password.hash`, `memoryCost: 19456`, `timeCost: 2`) | Store Argon2id PHC string only; never log plaintext passwords. |
| **Session Cookie (`vexel_session`)** | 32-byte CSPRNG `base64url` | Store `SHA-256` hex digest in `sessions.token_hash`; compare safely. |
| **Invite / Reset Tokens** | 32-byte CSPRNG `base64url` | Store `SHA-256` hex digest in `invites.token_hash`; return raw URL once to Admin. |
| **Public Share Token** | 24-byte (32-char) CSPRNG `base64url` | High-entropy capability URL (`/s/:token`). |
| **Share Unlock Cookie** | `HMAC-SHA256` (`APP_SECRET`) | Payload `<shareId>.<pwdHashSha256Prefix8>.<exp>` signed with `APP_SECRET` (`Path=/api`, `HttpOnly`, `SameSite=Lax`) so changing a share's password immediately invalidates existing unlock cookies without matching the constant `$argon2id` PHC header! |
| **Share Mid-Stream Seek Cookie** | `HMAC-SHA256` (`APP_SECRET`) | Payload `<shareId>.<nodeId>.<exp>` (`vexel_seek_<shareId>`, `Path=/api/s`, `HttpOnly`, `SameSite=Lax`, 2h TTL) issued after a counted download so media seeking (`Range: bytes>0`) works smoothly without allowing unauthenticated `Range: bytes=1-` bypasses of `maxDownloads`. |

---

## 2. Dynamic `Secure` Cookie & CSRF Protection

### 2.1 LAN-Compatible `Secure` Attribute
```typescript
export function resolveCookieSecure(params: {
  cookieSecureEnv: "auto" | "true" | "false";
  appUrl: string;
  trustProxy: boolean;
  forwardedProtoHeader?: string;
}): boolean {
  if (params.cookieSecureEnv === "true") return true;
  if (params.cookieSecureEnv === "false") return false;
  if (params.appUrl.startsWith("https://")) return true;
  if (params.trustProxy) {
    // Use rightmost proxy-appended value so spoofed client-prepended headers cannot win
    const primaryProto = extractRightmostHeaderValue(params.forwardedProtoHeader)?.toLowerCase();
    if (primaryProto === "https") return true;
  }
  return false;
}
```

### 2.2 State-Mutating `Origin` Verification (`csrf.middleware.ts`)
For all `POST`, `PUT`, `PATCH`, and `DELETE` requests to `/api/*`:
1. Extract `Origin` header (falling back to `Referer` origin if `Origin` is absent; reject if `Sec-Fetch-Site === 'cross-site'`).
2. Verify that request origin matches `new URL(env.APP_URL).origin` (or `new URL(env.FRONTEND_URL).origin` in local development).
3. Reject mismatches with `403 CSRF_ORIGIN_MISMATCH`.

---

## 3. Anti-IDOR Ownership & `ShareScope` Enforcement

### 3.1 Private Drive Endpoints (`/api/nodes/*`)
Every repository query **must** include `eq(nodes.ownerId, currentUser.id)` directly in the SQL `WHERE` clause - never fetch by `id` alone and check `ownerId` afterward in memory without guarding every branch.

### 3.2 Public Share Endpoints (`/api/s/:token/*` & Guest `/api/uploads/*`)
`requireShareAccess(requiredPermission)` enforces all 7 checks in order:
1. Lookup `share` by `:token`; if absent -> `404 SHARE_NOT_FOUND`.
2. If `share.expiresAt !== null && share.expiresAt <= Date.now()` -> `410 SHARE_EXPIRED`.
3. If `share.maxDownloads !== null && share.downloadCount >= share.maxDownloads` (on content preview, download, ZIP archive, or archive extraction) -> `410 SHARE_DOWNLOAD_LIMIT_REACHED`. Inline previews intentionally count toward `maxDownloads` (while `HEAD` and HMAC-signed mid-stream `Range` seeks do not) because omitting `?download=1` returns the exact same bytes and would otherwise allow trivial bypass. Similarly, `allowDownload: false` is a convenience/UX restriction (blocking `?download=1`, ZIP archives, and non-inline attachments while still streaming `SAFE_INLINE_MIME_TYPES` for in-browser preview), not DRM.
4. If `share.passwordHash !== null`, verify HMAC signature, `shareId`, `pwdHashSha256Prefix8` (8-char SHA-256 base64url digest of the full Argon2id hash), and expiry on `vexel_share_<share.id>` cookie; if missing/invalid -> `401 SHARE_PASSWORD_REQUIRED`.
5. Load `rootSharedNode` and its owner; if `!rootSharedNode || rootSharedNode.deletedAt !== null || !owner?.isActive` -> `404 SHARE_NOT_FOUND` (suspending a user immediately disables all of their public share links and guest `EDITOR` uploads).
6. If `requiredPermission === 'EDITOR' && share.permission !== 'EDITOR'` -> `403 FORBIDDEN`.
7. Guest upload continuation endpoints (`/api/uploads/:id/*`) authenticate share tokens strictly via the `X-Share-Token` header (never URL query strings).
8. **Subtree Containment Check** on any `:nodeId` or `parentId`:
   ```typescript
   const isWithinScope =
     targetNode.ownerId === rootSharedNode.ownerId &&
     targetNode.deletedAt === null &&
     (targetNode.id === rootSharedNode.id ||
       targetNode.path.startsWith(rootSharedNode.path));

   if (!isWithinScope) {
     throw new AppError("NODE_OUT_OF_SHARE_SCOPE", 403);
   }
   ```
   - Additionally, on guest `rename` or `delete`: if `targetNode.id === rootSharedNode.id`, reject with `403 SHARE_ROOT_IMMUTABLE`.
   - On guest `POST /api/uploads/init`: if `parentId === null`, coerce `parentId = rootSharedNode.id` (provided `rootSharedNode.type === 'FOLDER'`; reject uploads to single-file shares).
   - On guest `POST /api/uploads/:id/complete`: verify that `session.parentId` is non-null and still resolves to an active (`deletedAt === null`) folder within `ShareScope` (if the target subfolder was deleted or trashed mid-upload, immediately clean up the orphaned blob and reject with `404 NODE_NOT_FOUND` so guest files can never escape into the owner's private drive root `/`).

---

## 4. Anti-XSS File Streaming & Filename Sanitization

### 4.1 Strict Safe Inline MIME Allowlist (`packages/shared/src/mime.ts`)
Only the following MIME types may ever be served with `Content-Disposition: inline` (and only when `?download=1` is NOT set):
- **Images:** `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif` *(Note: `image/svg+xml` is **explicitly banned** from inline serving because SVG executes embedded `<script>`!)*
- **Video:** `video/mp4`, `video/webm`
- **Audio:** `audio/mpeg`, `audio/ogg`, `audio/wav`, `audio/mp4`
- **Documents / Plain Text:** `application/pdf`, `text/plain; charset=utf-8`

All other MIME types (`text/html`, `image/svg+xml`, `application/javascript`, `text/xml`, `application/xhtml+xml`, `application/octet-stream`, etc.) **must** be served with:
```http
Content-Disposition: attachment; filename="<ascii_fallback>"; filename*=UTF-8''<rfc5987_encoded>
X-Content-Type-Options: nosniff
Content-Security-Policy: default-src 'none'; sandbox
```
- Client-supplied `mimeType` is validated against RFC 6838 syntax (`MIME_TYPE_REGEX`) at upload initialization, and active document/script attachment MIME types (`text/html`, `image/svg+xml`, `application/javascript`, `text/xml`, etc.) are normalized to `application/octet-stream` for defense-in-depth across S3 presigned redirects.
- Both server-side `ThumbnailService` (`sharp`) and client-side audio album-art `blob:` URL extraction (`audio-metadata.ts`) verify binary raster magic bytes (`detectRasterImageMagicBytes()`) before decoding or constructing object URLs, blocking disguised SVG/HTML payloads.
- SPA HTML responses emit `Content-Security-Policy` (`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`, dynamically including configured S3 direct-transfer origins for both path-style and virtual-hosted bucket endpoints as well as native AWS S3) with theme initialization served from `/theme-init.js`, and emit `Strict-Transport-Security` when served over HTTPS (`resolveCookieSecure === true`).

### 4.2 Node Name Sanitization (`packages/shared/src/sanitize.ts`)
Reject (with `400 VALIDATION_ERROR`) any file or folder name that:
- Is empty after trimming, or exceeds `255` UTF-16 code units.
- Equals `.` or `..`, or ends with a trailing period (`.` - while preserving legitimate dotfiles such as `.env` or `.gitignore`).
- Contains `/`, `\`, null byte `\x00`, ASCII/C1 control characters (`\x00–\x1F`, `\x7F`, `\u0080–\u009F`), Unicode BiDi overrides/isolates/marks (`\u061C`, `\u200E`, `\u200F`, `\u202A–\u202E`, `\u2066–\u2069`), unpaired UTF-16 surrogates, Windows-illegal characters (`< > : " | ? *`), or Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with or without extensions).
- Normalize Unicode to `NFC` before storing (and normalize search queries to `NFC`) so macOS (`NFD`) and Windows/Linux (`NFC`) filenames compare identically. Copy/restore truncation uses `sliceUtf16Safe()` so 4-byte emoji are never split into lone surrogates, and `resolveContentDisposition()` defensively sanitizes legacy strings before `encodeURIComponent()`.

---

## 5. Atomic Quota Enforcement (Anti-TOCTOU Race)

To prevent parallel upload completions from exceeding a user's `storage_quota`:
1. At `POST /api/uploads/init`, enforce quota and session limits atomically via `uploadSessions.createWithLimits()` (SQLite `BEGIN IMMEDIATE` / PostgreSQL `pg_advisory_xact_lock`). Owner uploads count only `ownerPendingBytes` (`share_id IS NULL`) so unauthenticated guest `EDITOR` upload reservations cannot lock out owner or workspace uploads; guest sessions use a shorter 2-hour TTL (`GUEST_UPLOAD_SESSION_TTL_MS`), an isolated concurrency cap (`MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER = 8` vs owner `32`), and are immediately aborted on `EDITOR -> VIEWER` downgrade, folder trash, or permanent delete.
2. At `PUT /api/uploads/:uploadId/part/:partNumber`, bound received bytes strictly to `min(chunkSize, remainingDeclaredBytes)` for the final part so low-quota users or guest editors cannot write oversized chunks to temporary disk storage.
3. At `POST /api/uploads/:uploadId/complete`, atomically claim the `ACTIVE` upload session (`UPDATE upload_sessions SET status = 'COMPLETED' WHERE id = :id AND status = 'ACTIVE'`) before finalizing storage so concurrent retries cannot double-complete or delete a live blob, then measure **actual** stored byte size (`actualSize` from `LocalDiskAdapter` stream counter or `S3CompatibleAdapter` `HeadObject`).
4. Execute an **atomic conditional SQL transaction** (`insertFileNodeWithQuota`):
   - When `storage_plan_bytes > 0`, verify global `SUM(storage_used) + actualSize <= storage_plan_bytes` inside the same transaction (serialized by SQLite's writer lock or PostgreSQL `pg_advisory_xact_lock`).
   - Execute the per-user conditional update:
   ```sql
   UPDATE users
   SET storage_used = storage_used + :actualSize,
       updated_at = :now
   WHERE id = :ownerId
     AND (storage_quota = -1 OR storage_used + :actualSize <= storage_quota);
   ```
5. If affected rows === `0` (or global plan cap is exceeded), immediately `storageAdapter.delete(storageKey)` and return `413 QUOTA_EXCEEDED`.
6. Security-critical authentication and unlock routes (`/api/auth/login`, `/api/auth/register`, `/api/auth/reset-password`, `/api/auth/change-password`, `/api/auth/delete-account`, `/api/setup`, and `/api/s/:token/unlock`) enforce **database-backed atomic rate limits (`rate_limit_buckets`)** shared across all multi-container replicas without Redis (expired rows purged hourly by `HousekeepingJob`). On `/api/auth/login`, per-account protection uses a failure-tracked `(IP + emailHash)` cap (10 failures / 15m, reset on clean login) plus bounded progressive backoff on distributed multi-IP failures (`auth-email-fail:<hash>`) instead of a hard global email lockout so attackers cannot lock out legitimate users on clean IPs. High-frequency compute routes (`/api/nodes/copy`, `/api/nodes/archive`, `/api/nodes/:id/thumbnail`, `/api/uploads/init`, `/api/s/:token/archive`) remain on isolated in-memory sliding-window limiters to avoid unnecessary DB writes, alongside operational caps (`MAX_COPY_NODES = 2_000`, `MAX_ARCHIVE_FILES = 5_000`). Client IP extraction honors `CF-Connecting-IP` only when both `TRUST_PROXY=true` and `TRUST_CLOUDFLARE=true`, and otherwise prefers the rightmost proxy-appended `X-Forwarded-For` entry, falling back to `X-Real-IP` only when `X-Forwarded-For` is absent. Keep `TRUST_PROXY=false` whenever Vexel is directly reachable without a reverse proxy so attackers cannot spoof client IPs via forwarded headers.

> [!note] Direct-upload quota preflight
> The quota check at upload initialization uses the declared size but does not reserve bytes for that session. For direct S3 uploads, the actual size is only available after multipart completion, so bytes may already have reached the provider before a maximum-size or quota rejection. The atomic completion update prevents the user's recorded quota from being exceeded; it does not provide a generic S3 bucket-capacity limit.

---

## 6. Archive Preview & Single-File Streaming Hardening (`ADR-0006`)

- **Magic-Byte & Format Verification:** Archive endpoints (`/api/nodes/:id/archive-preview`, `/api/nodes/:id/archive-extract`, and `/api/s/:token/archive-*`) verify file header magic bytes (`PK\x03\x04`/`PK\x05\x06`/`PK\x06\x06` for ZIP; `Rar!\x1a\x07\x00`/`Rar!\x1a\x07\x01\x00` for RAR4/RAR5) rather than trusting file extensions.
- **Anti-Zip Slip & Symlink Isolation:** `normalizeArchiveEntryPath()` normalizes Unicode to `NFC`, rejects `..` traversal, drive prefixes, NUL/control bytes, and Unicode BiDi overrides, and blocks extraction of directories, POSIX symlinks, encrypted entries, or unsupported compression methods. Extraction always matches the verified manifest entry rather than forwarding raw query strings.
- **Anti-Zip Bomb Live Byte-Limit Stream:** Every single-file extraction streams through `createByteLimitTransformStream()`, aborting decompression immediately if actual emitted bytes exceed `min(declaredSize + 64 KiB, archiveMaxExtractBytes)` - defending against spoofed header sizes and solid-archive decompression bombs.
- **Anti-XSS Forced Attachment & `HEAD`-Safe Probing:** Extracted archive entries are always served with `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, no-store`, and compression middleware bypass. `HEAD` requests on `/content`, `/thumbnail`, and `/archive-extract` validate authorization/manifest metadata directly without opening storage streams, minting S3 presigned `GetObject` redirect URLs, acquiring extraction semaphores, spawning `7zz`, or incrementing `share.downloadCount`. `POST /api/s/:token/unlock` verifies target liveness (`deletedAt === null`) and active owner status before password verification.
- **Hardened `7zz` Subprocess & Multi-Container Isolation (RAR):** `7zz` runs without a shell (`Bun.spawn` argument array), with `-p` (non-interactive empty password), `-bd`, `-spd`, `--`, a minimal sanitized environment (no `DATABASE_URL`/`APP_SECRET`/`S3_SECRET_ACCESS_KEY`), `-`/`@` argument injection rejection, per-container bounded semaphores (`503 Retry-After`), atomic temp-disk quota reservation (`ARCHIVE_TEMP_TOTAL_MAX_BYTES`), and `mtime`-based orphan temp sweeping.

---

## 7. Lightweight Structured Security & Mutation Audit Logging (`apps/api/src/lib/audit-log.ts`)

To answer *"who performed a sensitive or destructive action, when, and from where?"* without adding database write amplification or storage bloat on small servers, Vexel emits structured `pino` JSON events tagged with `audit: true` directly to stdout (consumable by `docker logs`, Loki, Datadog, or journald):

- **Covered Actions:** Authentication (`auth.setup`, `auth.register`, `auth.login.success`, `auth.login.failed`, `auth.logout`, `auth.password_changed`, `auth.password_reset`, `auth.account_deleted`), Administration (`admin.user.updated`, `admin.user.deleted`, `admin.password_reset_issued`, `admin.settings.updated`, `admin.invite.created`, `admin.invite.revoked`, `admin.backup.created`, `admin.backup.uploaded`, `admin.backup.downloaded`, `admin.backup.deleted`, `admin.backup.restore_scheduled`), Shares (`share.created`, `share.updated`, `share.revoked`, `share.unlock.failed`), Destructive Drive Mutations (`node.trashed`, `node.restored`, `node.permanently_deleted`, `node.trash_emptied`), and Guest `EDITOR` Mutations (`share.guest.folder_created`, `share.guest.upload_completed`, `share.guest.node_renamed`, `share.guest.node_deleted`).
- **Standard Fields:** `{ audit: true, action, actorType, actorId?, shareId?, targetId?, targetCount?, ip?, requestId?, meta? }`.
- **Secret Redaction Invariant:** Audit logs **never** record passwords, raw session tokens, password-reset tokens, or secret capability URL tokens (`/api/s/:token`) - public share events reference only the opaque `shareId` UUID. Read/list/preview hot paths emit zero audit events. All structured logs include replica `instanceId` and ISO-8601 UTC `time`.
- **Owner-Scoped Share Revocation & Suspended Reset Guard:** `ShareService.revokeShare` verifies share ownership and scopes `claimActiveByShareId` by `ownerId` so cross-user revocation attempts cannot abort another user's active guest `EDITOR` uploads. `consumePasswordReset` atomically requires `users.is_active = true` before consuming a reset token or updating `password_hash`.

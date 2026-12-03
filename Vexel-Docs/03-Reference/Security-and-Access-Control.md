---
title: Security & Access Control Specification
description: Mandatory security controls covering authentication, CSRF Origin enforcement, anti-IDOR ShareScope, anti-XSS file serving, and atomic quota protection.
type: reference
quadrant: reference
status: active
updated: 2026-12-03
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
    const primaryProto = params.forwardedProtoHeader?.split(",")[0]?.trim().toLowerCase();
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
3. If `share.maxDownloads !== null && share.downloadCount >= share.maxDownloads` (on download) -> `410 SHARE_DOWNLOAD_LIMIT_REACHED`.
4. If `share.passwordHash !== null`, verify HMAC signature, `shareId`, `pwdHashSha256Prefix8` (8-char SHA-256 base64url digest of the full Argon2id hash), and expiry on `vexel_share_<share.id>` cookie; if missing/invalid -> `401 SHARE_PASSWORD_REQUIRED`.
5. Load `rootSharedNode`; if `!rootSharedNode || rootSharedNode.deletedAt !== null` -> `404 SHARE_NOT_FOUND`.
6. If `requiredPermission === 'EDITOR' && share.permission !== 'EDITOR'` -> `403 FORBIDDEN`.
7. **Subtree Containment Check** on any `:nodeId` or `parentId`:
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

### 4.2 Node Name Sanitization (`packages/shared/src/sanitize.ts`)
Reject (with `400 VALIDATION_ERROR`) any file or folder name that:
- Is empty after trimming, or exceeds `255` UTF-8 characters.
- Equals `.` or `..`.
- Contains `/`, `\`, null byte `\x00`, or ASCII control characters (`\x00–\x1F`, `\x7F`).
- Normalize Unicode to `NFC` before storing so macOS (`NFD`) and Windows/Linux (`NFC`) filenames compare identically.

---

## 5. Atomic Quota Enforcement (Anti-TOCTOU Race)

To prevent parallel upload completions from exceeding a user's `storage_quota`:
1. At `POST /api/uploads/init`, reject early if `user.storageQuota !== -1 && user.storageUsed + declaredTotalSize > user.storageQuota`.
2. At `POST /api/uploads/:uploadId/complete`, atomically claim the `ACTIVE` upload session (`UPDATE upload_sessions SET status = 'COMPLETED' WHERE id = :id AND status = 'ACTIVE'`) before finalizing storage so concurrent retries cannot double-complete or delete a live blob, then measure **actual** stored byte size (`actualSize` from `LocalDiskAdapter` stream counter or `S3CompatibleAdapter` `HeadObject`).
3. Execute an **atomic conditional SQL update**:
   ```sql
   UPDATE users
   SET storage_used = storage_used + :actualSize,
       updated_at = :now
   WHERE id = :ownerId
     AND (storage_quota = -1 OR storage_used + :actualSize <= storage_quota);
   ```
4. If affected rows === `0`, immediately `storageAdapter.delete(storageKey)` and return `413 QUOTA_EXCEEDED`.

> [!note] Direct-upload quota preflight
> The quota check at upload initialization uses the declared size but does not reserve bytes for that session. For direct S3 uploads, the actual size is only available after multipart completion, so bytes may already have reached the provider before a maximum-size or quota rejection. The atomic completion update prevents the user's recorded quota from being exceeded; it does not provide a generic S3 bucket-capacity limit.

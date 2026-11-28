---
title: Security Audit & Verification Playbook
description: Step-by-step verification recipes for IDOR resistance, XSS prevention, CSRF enforcement, and atomic quota concurrency.
type: how-to
quadrant: how-to
status: active
updated: 2026-11-28
tags:
  - vexel/howto
  - vexel/security
  - vexel/testing
aliases:
  - Security Audit
  - Penetration Checklist
related:
  - "[[00-Home]]"
  - "[[Security-and-Access-Control]]"
---

# How to Run Security, IDOR & Quota Verification

Use this playbook alongside `.agents/skills/security-review/SKILL.md` before marking Phases 1, 3, or 4 complete.

---

## 1. Horizontal Ownership Isolation Suite (`/api/nodes/*`)

Verify with automated integration tests (`bun test`):
- [ ] Create `UserA` and `UserB`, plus `NodeA` owned by `UserA`.
- [ ] Authenticate as `UserB` and invoke `GET /api/nodes/:NodeA/content`, `PATCH /api/nodes/:NodeA/rename`, `PATCH /api/nodes/move` (`nodeIds: [NodeA]`), `POST /api/nodes/trash`, and `DELETE /api/nodes/permanent`.
- [ ] **Expected:** Every call returns `404 NODE_NOT_FOUND` or `403 FORBIDDEN`; `NodeA` remains untouched in DB and storage.

---

## 2. Public Share `ShareScope` Anti-IDOR Suite (`/api/s/:token/*`)

Create folder tree for `UserA`:
- `/PrivateSecret/payroll.pdf`
- `/SharedRoot/` (shared via `:token` with `EDITOR` permission)
  - `/SharedRoot/Subfolder/notes.txt`

Verify all 6 attack vectors fail:
- [ ] **Sibling Escape:** `GET /api/s/:token/nodes/:payrollNodeId/content` -> `403 NODE_OUT_OF_SHARE_SCOPE`.
- [ ] **Parent Listing Escape:** `GET /api/s/:token/nodes?parentId=<PrivateSecretId>` -> `403 NODE_OUT_OF_SHARE_SCOPE`.
- [ ] **Root Deletion by Guest Editor:** `DELETE /api/s/:token/nodes/:SharedRootId` -> `403 SHARE_ROOT_IMMUTABLE`.
- [ ] **Root Rename by Guest Editor:** `PATCH /api/s/:token/nodes/:SharedRootId/rename` -> `403 SHARE_ROOT_IMMUTABLE`.
- [ ] **Null-Parent Upload Escape:** `POST /api/uploads/init` with `{ shareToken: token, parentId: null, ... }` -> Resulting `Node` lands inside `SharedRootId`, **never** `UserA`'s root drive (`parent_id = null`).
- [ ] **Password Forgery / Rotation:** Forge `Cookie: vexel_share_<id>=true` -> `401 SHARE_PASSWORD_REQUIRED`. Change share password via `PATCH /api/shares/:id` -> previously issued valid unlock cookie immediately fails with `401 SHARE_PASSWORD_REQUIRED`.

---

## 3. Stored XSS File Serving Suite

Upload malicious payloads named `xss.svg` (`image/svg+xml` containing `<script>alert(1)</script>`) and `phish.html` (`text/html`):
- [ ] Request `GET /api/nodes/:id/content` (without `?download=1`).
- [ ] **Expected Headers:**
  - `Content-Disposition` starts with `attachment;` (never `inline`)
  - `X-Content-Type-Options: nosniff`
  - `Content-Security-Policy: default-src 'none'; sandbox`

---

## 4. Concurrent Upload Quota Race Suite (TOCTOU)

Set `UserA.storageQuota = 10 * 1024 * 1024` (10 MiB), `storageUsed = 0`.
- [ ] Initialize two `8 MiB` uploads simultaneously (`Upload1`, `Upload2` — both pass `/init` since `0 + 8 MiB <= 10 MiB`).
- [ ] Fire `POST /api/uploads/:id/complete` for `Upload1` and `Upload2` concurrently via `Promise.all()`.
- [ ] **Expected:** Exactly **one** succeeds (`200`) and **one** fails (`413 QUOTA_EXCEEDED`), its blob is deleted from `StorageAdapter`, and final `UserA.storageUsed === 8388608`.

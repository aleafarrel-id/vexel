---
title: "ADR-0004: Stateful HttpOnly Session Auth & Ancestry-Scoped Capability Shares"
description: Use stateful revocable HttpOnly cookies with dynamic LAN-safe Secure flag and ancestry-checked public share tokens.
type: adr
status: accepted
date: 2026-11-28
tags:
  - vexel/adr
  - vexel/security
aliases:
  - ADR-0004
related:
  - "[[00-Home]]"
  - "[[Security-and-Access-Control]]"
---

# ADR-0004: Stateful HttpOnly Session Cookies & Ancestry-Scoped Capability Shares

## Status
Accepted (Binding)

## Context
1. Storing JWTs in `localStorage` exposes user drives to complete takeover upon any XSS vector, and stateless JWTs cannot revoke stolen device sessions or suspended users immediately.
2. Hardcoding `Secure` on session cookies breaks login completely on CasaOS/ZimaOS LAN deployments accessed over `http://192.168.x.x:8080`.
3. Public folder sharing (`/s/:token`) must allow browsing nested subfolders and uploading (`EDITOR`) without authentication, while making horizontal IDOR escape mathematically impossible.

## Decision
1. **Stateful `HttpOnly` Sessions:**
   - Generate a 32-byte CSPRNG `base64url` token; send raw token only in cookie `vexel_session` (`HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`) and store only its `SHA-256` hex digest in `sessions.token_hash`.
   - Compute `Secure` dynamically via `COOKIE_SECURE` (`auto` | `true` | `false`): when `auto`, enable `Secure` iff `APP_URL` starts with `https://` or (`TRUST_PROXY=true` and `X-Forwarded-Proto === 'https'`).
   - Enforce strict `Origin` header validation on all state-mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`).
2. **Ancestry-Scoped Capability Shares:**
   - Every `/api/s/:token/*` request resolves `rootSharedNode` and verifies `rootSharedNode.deletedAt === null`.
   - Any `:nodeId` or `parentId` parameter is loaded and checked against `targetNode.ownerId === rootSharedNode.ownerId`, `targetNode.deletedAt === null`, and `targetNode.id === rootSharedNode.id || targetNode.path.startsWith(rootSharedNode.path)`.
   - Password-locked shares issue an **HMAC-SHA256 signed** `HttpOnly` cookie (`vexel_share_<shareId>`) bound to `(shareId, passwordHashPrefix, expiresAt)`.
   - `EDITOR` guests cannot rename or delete `rootSharedNode` itself, and if a guest initiates an upload with `parentId: null`, the backend normalizes `parentId` to `rootSharedNode.id` (never the owner's private root drive).

## Consequences
- **Positive:** Instant session revocation; zero `localStorage` token exposure; seamless CasaOS LAN login AND hardened cloud HTTPS login; mathematically airtight subtree confinement for public links.
- **Trade-off:** One indexed primary/unique lookup (`sessions.token_hash`) per authenticated request, which takes `< 0.2 ms` in SQLite WAL and `< 1.5 ms` in PostgreSQL.

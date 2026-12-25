# Security Policy

## Supported Versions

Security updates are provided for the latest minor release line of Vexel.

| Version | Supported |
| :--- | :--- |
| `1.6.x` | Yes |
| `< 1.6.0` | No — please upgrade to the latest `1.6.x` release |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately through GitHub Security Advisories:

- **Private Advisory Form:** https://github.com/aleafarrel-id/vexel/security/advisories/new

When reporting, please include as much of the following as possible:

- Affected Vexel version / Docker image tag and deployment mode (`sqlite` vs `postgres`, `local` vs `s3`, reverse proxy configuration)
- Clear reproduction steps or a minimal proof of concept
- Expected vs. actual security impact

We aim to acknowledge reports within **72 hours** and coordinate remediation and disclosure before publishing details.

## Security Architecture Highlights

For reference, Vexel enforces the following baseline security controls (documented in `Vexel-Docs/03-Reference/Security-and-Access-Control.md`):

- **Authentication & Sessions:** Argon2id password hashing, 32-byte CSPRNG `HttpOnly` session cookies stored as SHA-256 hashes, DB-backed multi-replica rate limiting with anti-lockout `(IP + email)` caps, CSRF `Origin`/`Sec-Fetch-Site` checks, and LAN-safe dynamic `COOKIE_SECURE=auto`.
- **Authorization, Audit & Anti-IDOR:** Owner-scoped SQL queries on private drive routes, strict `ShareScope` subtree containment + HMAC-bound unlock cookies on public shares (`/api/s/:token/*`), and lightweight structured `audit: true` `pino` logging for auth, admin, share, destructive node, and guest `EDITOR` mutations (without logging secrets or share tokens).
- **Safe File & Archive Handling:** Strict safe inline MIME allowlist (blocking inline `.svg`/`.html`/`.js`), forced attachment + `Content-Security-Policy: default-src 'none'; sandbox` on extracted archive entries, live byte-counting anti-Zip-Bomb streams, magic-byte validation, and hardened `7zz` subprocess execution.
- **Container Hardening:** Official multi-arch Docker images run as non-root user `vexel:1001` with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, bounded `pids_limit`, and SHA-256 verified `7zz` binaries.

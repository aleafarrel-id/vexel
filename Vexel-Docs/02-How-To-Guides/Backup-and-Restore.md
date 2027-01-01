---
title: How to Back Up and Restore Vexel
description: Production backup, encryption, restore, and recovery-drill procedures for Homelab (SQLite + Local Disk) and Cloud/Multi-Replica (PostgreSQL + S3/R2) deployments.
type: how-to
status: active
updated: 2027-01-01
tags:
  - vexel/how-to
  - vexel/backup
  - vexel/restore
  - vexel/operations
aliases:
  - Backup and Restore
  - Disaster Recovery
---

# How to Back Up and Restore Vexel

> [!important] Backups Are Unverified Until You Run a Restore Drill
> Vexel separates **metadata** (users, folder hierarchy, filenames, quotas, share links in SQLite or PostgreSQL) from **file blobs** (Local Disk or S3/R2). Always back up **both** off-box with client-side encryption, and test a restore on a temporary folder or staging database before trusting Vexel with critical data.

---

## 1. What Needs to Be Backed Up

| Deployment Mode | Database (Priority #1) | File Blobs | Secrets |
| :--- | :--- | :--- | :--- |
| **Homelab (`SQLite + Local Disk`)** | `/data/backups/vexel-*.sqlite` *(online `VACUUM INTO` snapshots verified with `PRAGMA quick_check`)* | `/data/blobs/` | `/data/config/secret.key` *(if `APP_SECRET` env is not set)* |
| **Cloud / Multi-Replica (`PostgreSQL + S3 / R2`)** | Managed PITR (Supabase / Neon / RDS) or scheduled `pg_dump -Fc` from a single dedicated job/host | S3 Bucket Versioning *(AWS S3 / Backblaze B2 / MinIO)* or periodic off-site `rclone` / `restic` copy *(for Cloudflare R2, which does not support bucket versioning)* | `APP_SECRET` stored in your secret manager / Swarm Secrets |

> [!warning] Encrypt Off-Box Database Backups
> Database snapshots contain user emails, Argon2id password hashes, session/invite hashes, file/folder names, and plaintext `shares.token` capability URLs. Always encrypt off-box backups with `restic`, `rclone crypt`, or `age`. Note that `secret.key` / `APP_SECRET` only signs ephemeral share-unlock cookies and does **not** encrypt database rows or blobs at rest.

> [!tip] Safe Directories to Exclude (Homelab)
> Never copy live `/data/db/vexel.sqlite` (`-wal`/`-shm`) while the container is running - always back up `/data/backups/` instead. You can also exclude `/data/tmp/` (ephemeral upload/archive staging) and `/data/thumbs/` (regenerable thumbnails) to save bandwidth and storage.

---

## 2. Homelab (`SQLite WAL + Local Disk`)

### 2.1 Built-In Online Snapshots, Admin UI & Health Monitoring
By default (`SQLITE_BACKUP_ENABLED=true`), Vexel runs an online `VACUUM INTO` snapshot every `24` hours (`SQLITE_BACKUP_INTERVAL_HOURS`), verifies the new snapshot with `PRAGMA quick_check` **before** publishing or pruning older snapshots, sets `0600` permissions, and keeps the newest `7` automatic snapshots (`SQLITE_BACKUP_RETENTION_COUNT`) in `/data/backups/`.

- **Admin UI (`Workspace Settings -> Administration -> Backups`):** View snapshot health (`Healthy`, `Pending first run`, `Overdue`, `Disabled`, or `Attention needed`), trigger **`Back up now`** on demand, download `.sqlite` copies for off-site storage, delete old snapshots, or run a password-confirmed **Staged Atomic Restore** from a saved snapshot or an uploaded `.sqlite` file (Vexel automatically saves a `pre-restore` safety snapshot, validates integrity/schema/active-admin invariants, swaps the DB atomically after `db.close()`, and restarts cleanly under Docker `restart: unless-stopped`).
- **Prometheus (`/api/metrics`):** Alert on `vexel_sqlite_backup_last_ok == 0` or stale `vexel_sqlite_backup_last_timestamp_seconds`.

### 2.2 Off-Box Encrypted Backup with `restic` (Recommended)
Use an additive snapshot tool like `restic` (never `rsync --delete` after a DB snapshot) so files permanently deleted between DB snapshot and blob sync remain recoverable in prior snapshots:

```bash
# Example for bind-mounted host directory (/DATA/AppData/vexel -> /data)
export RESTIC_REPOSITORY="s3:https://<offbox-endpoint>/<backup-bucket>/vexel"
export RESTIC_PASSWORD_FILE="/root/.vexel-restic-pass"

restic backup \
  /DATA/AppData/vexel/backups \
  /DATA/AppData/vexel/blobs \
  /DATA/AppData/vexel/config/secret.key

restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
```

If you use the default Docker named volume (`vexel_data`), mount it read-only into an ephemeral `restic` container:

```bash
docker run --rm \
  -v vexel_vexel_data:/data:ro \
  -e RESTIC_REPOSITORY="s3:https://<offbox-endpoint>/<backup-bucket>/vexel" \
  -e RESTIC_PASSWORD="<strong-backup-passphrase>" \
  restic/restic backup /data/backups /data/blobs /data/config/secret.key
```

### 2.3 Cold Restore Procedure (Homelab)
1. **Stop Vexel cleanly** (triggers `PRAGMA wal_checkpoint(TRUNCATE)`):
   ```bash
   docker compose stop vexel
   ```
2. **Verify the snapshot before replacing live data:**
   ```bash
   sqlite3 /DATA/AppData/vexel/backups/vexel-YYYYMMDD-HHMMSS-SSS.sqlite "PRAGMA integrity_check;"
   # Must output: ok
   ```
3. **Replace the database and remove stale WAL sidecar files:**
   ```bash
   rm -f /DATA/AppData/vexel/db/vexel.sqlite-wal /DATA/AppData/vexel/db/vexel.sqlite-shm
   cp /DATA/AppData/vexel/backups/vexel-YYYYMMDD-HHMMSS-SSS.sqlite /DATA/AppData/vexel/db/vexel.sqlite
   ```
4. **Restore ownership for Vexel's non-root container user (`vexel:1001`)** *(critical - copying as `root` causes `SQLITE_READONLY` on boot)*:
   ```bash
   chown 1001:1001 /DATA/AppData/vexel/db/vexel.sqlite
   chmod 0600 /DATA/AppData/vexel/db/vexel.sqlite
   ```
   *(If restoring `/data/blobs/` and `/data/config/secret.key` from off-box backup, also run `chown -R 1001:1001 /DATA/AppData/vexel/blobs /DATA/AppData/vexel/config`.)*
5. **Start Vexel and verify readiness:**
   ```bash
   docker compose up -d vexel
   curl -fsS http://127.0.0.1:8080/api/health/ready
   ```

---

## 3. Cloud & Multi-Replica (`PostgreSQL + S3 / R2`)

In multi-replica / Docker Swarm / Kubernetes deployments, every `vexel` container is stateless (`read_only: true`, no `/data` volume). **Do not run database backups inside individual app replicas** - back up PostgreSQL and object storage centrally.

### 3.1 PostgreSQL Database Backup
- **Managed PostgreSQL (Supabase Pro, Neon, AWS RDS, Cloud SQL):** Enable provider-managed daily snapshots and Point-in-Time Recovery (PITR).
- **Self-Hosted PostgreSQL (`docker/compose.cloud.yaml`):** Run a single scheduled `pg_dump` job against the `postgres` service (custom compressed format `-Fc` for fast, selective `pg_restore`), then encrypt and ship off-box:
  ```bash
  docker compose -f docker/compose.cloud.yaml exec -T postgres \
    pg_dump -U "${POSTGRES_USER:-vexel}" -Fc "${POSTGRES_DB:-vexel}" \
    > "vexel-pg-$(date -u +%Y%m%d-%H%M%S).dump"
  ```

### 3.2 Object Storage Protection (Avoiding Permanent-Delete Skew)
Cloud object storage protects against hardware failure, **not** application-level `DeleteObject` calls (such as **Empty Trash**, **Delete permanently**, or account deletion). If you restore a database backup from `02:00` after a user permanently deleted a file at `10:00`, the restored database row will return `404` unless the blob is recoverable:

- **AWS S3 / Backblaze B2 / MinIO:** Enable **Bucket Versioning** with a lifecycle rule expiring noncurrent object versions after `30–90` days (matching or exceeding your DB backup retention).
- **Cloudflare R2:** R2 does **not** currently provide native S3 Bucket Versioning. Pair Vexel's built-in 30-day Trash retention (`TRASH_RETENTION_DAYS=30`) with a scheduled off-site additive backup (e.g., `rclone copy` or `restic` to a secondary bucket/NAS without `--delete` on short windows) if you require recovery from permanent deletions.

### 3.3 Cloud Restore Procedure
1. **Scale Vexel replicas to 0** (or stop the `vexel` service) so no writes occur during restore.
2. **Restore PostgreSQL** into a clean database via provider PITR or `pg_restore`:
   ```bash
   pg_restore --clean --if-exists --no-owner --dbname="$DIRECT_DATABASE_URL" vexel-pg-YYYYMMDD-HHMMSS.dump
   ```
3. **Ensure `APP_SECRET`** matches your original environment configuration (or accept that existing password-protected public-share unlock cookies will prompt once to re-unlock).
4. **Start Vexel replicas** and verify `/api/health/ready`, login, and sample file downloads.

---

## 4. 10-Minute Restore Drill Checklist (Run Before Production)

1. Take a fresh snapshot (`SQLite` `/data/backups/vexel-*.sqlite` or `pg_dump -Fc`).
2. Restore into a **temporary directory or staging database** (never overwrite live data during a drill).
3. Verify database integrity (`PRAGMA integrity_check;` returns `ok`, or `pg_restore` exits `0` with expected `users` and `nodes` counts).
4. Boot a temporary Vexel container against the restored copy on an alternate port (e.g., `PORT=8081`).
5. Sign in, open a folder, preview a file, and download a file to confirm DB metadata and blobs match end-to-end.
6. Tear down the temporary drill container and directory.

---

## Related Guides
- [[Deploy-Homelab-CasaOS-ZimaOS|How to Deploy on CasaOS, ZimaOS, and Homelab LAN]]
- [[Deploy-Cloud-Postgres-S3|How to Deploy on Cloud SaaS with PostgreSQL & S3/R2]]
- [[Security-and-Access-Control|Security Controls & Audit Logging]]

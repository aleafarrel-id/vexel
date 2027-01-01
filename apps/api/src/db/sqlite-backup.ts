import { Database } from "bun:sqlite";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  statfsSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  type AdminBackupEntryDto,
  type AdminBackupStatusDto,
  BACKUP_FILENAME_REGEX,
  type BackupOrigin,
} from "@vexel/shared";
import type { Logger } from "pino";
import { AppError } from "../errors/app-error";

const SQLITE_MAGIC_HEADER = Buffer.from("SQLite format 3\0", "ascii");
const MIN_SQLITE_FILE_BYTES = 4096;
export const MAX_BACKUP_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB
const DISK_HEADROOM_MIN_BYTES = 32 * 1024 * 1024; // 32 MiB safety buffer
const HEADROOM_RECHECK_INTERVAL_BYTES = 16 * 1024 * 1024; // Re-check free space every 16 MiB during streaming upload
const MAX_RETAINED_AUXILIARY_SNAPSHOTS = 10; // Cap retained uploaded & pre-restore files per origin
const RESTORE_PENDING_SUFFIX = ".restore-pending";

const REQUIRED_TABLES = [
  "users",
  "nodes",
  "system_settings",
  "sessions",
  "shares",
  "invites",
  "upload_sessions",
  "job_locks",
  "rate_limit_buckets",
  "__drizzle_migrations",
] as const;

const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ["id", "email", "password_hash", "role", "is_active"],
  nodes: ["id", "owner_id", "path", "name"],
  system_settings: ["key", "value"],
  __drizzle_migrations: ["hash", "created_at"],
};

export interface StagedRestoreResult {
  readonly applied: boolean;
  readonly quarantined: boolean;
}

export interface SqliteBackupCreateOptions {
  /** Force creating a backup even if the latest snapshot is younger than SQLITE_BACKUP_INTERVAL_HOURS. */
  readonly force?: boolean | undefined;
  /** Override current timestamp (ms) for deterministic testing. */
  readonly now?: number | undefined;
  /** Snapshot origin prefix (`snapshot` = auto/manual rolling, `pre-restore` = exempt from auto-pruning). */
  readonly origin?: "snapshot" | "pre-restore" | undefined;
}

export interface SqliteBackupDownloadHandle {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly stream: ReadableStream<Uint8Array>;
}

export interface SqliteBackupManagerDeps {
  readonly sqlitePath: string;
  readonly backupDir: string;
  readonly enabled: boolean;
  readonly intervalHours: number;
  readonly retentionCount: number;
  readonly migrationsFolder: string;
  readonly maxUploadBytes?: number | undefined;
  readonly getLiveDb: () => Database;
  readonly logger?: Logger | undefined;
}

export interface SqliteBackupManager {
  getStatus(nowMs?: number): AdminBackupStatusDto;
  isRestoreScheduled(): boolean;
  list(): AdminBackupEntryDto[];
  create(options?: SqliteBackupCreateOptions): Promise<AdminBackupEntryDto | null>;
  statDownload(name: string): { readonly fileName: string; readonly sizeBytes: number };
  openDownload(name: string): SqliteBackupDownloadHandle;
  delete(name: string): Promise<void>;
  importStream(params: {
    readonly stream: ReadableStream<Uint8Array>;
    readonly contentLength?: number | undefined;
    readonly now?: number | undefined;
  }): Promise<AdminBackupEntryDto>;
  scheduleRestore(
    name: string,
    now?: number,
  ): Promise<{ readonly preRestoreBackupName: string | null }>;
}

function formatBackupTimestamp(nowMs: number): string {
  const d = new Date(nowMs);
  const yyyy = String(d.getUTCFullYear()).padStart(4, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  const sec = String(d.getUTCSeconds()).padStart(2, "0");
  const ms = String(d.getUTCMilliseconds()).padStart(3, "0");
  return `${yyyy}${mm}${dd}-${hh}${min}${sec}-${ms}`;
}

function parseBackupOrigin(name: string): BackupOrigin {
  if (name.startsWith("vexel-pre-restore-")) return "pre-restore";
  if (name.startsWith("vexel-uploaded-")) return "uploaded";
  return "snapshot";
}

const BACKUP_TIMESTAMP_EXTRACT_REGEX =
  /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})\.sqlite$/;

function parseBackupTimestampMs(name: string, fallbackMs: number): number {
  const m = BACKUP_TIMESTAMP_EXTRACT_REGEX.exec(name);
  if (!m) return Math.round(fallbackMs);
  const ts = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
    Number(m[7]),
  );
  return Number.isFinite(ts) ? ts : Math.round(fallbackMs);
}

function stripSqlComments(sqlText: string): string {
  return sqlText.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

const VIRTUAL_TABLE_REGEX = /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?VIRTUAL\s+TABLE\b/i;

function hasSqliteMagicHeader(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(SQLITE_MAGIC_HEADER.length);
    const bytesRead = readSync(fd, header, 0, header.length, 0);
    return bytesRead === header.length && header.equals(SQLITE_MAGIC_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

function tryFsyncFile(filePath: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r+");
    fsyncSync(fd);
  } catch {
    // Best-effort fsync (may be unsupported on some virtual filesystems)
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
}

function tryFsyncDirectory(dirPath: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dirPath, "r");
    fsyncSync(fd);
  } catch {
    // Expected no-op on Windows where directory fds cannot be opened with openSync
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
}

function removeWalSidecars(sqlitePath: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try {
      unlinkSync(`${sqlitePath}${suffix}`);
    } catch {
      // Ignore absent sidecar files
    }
  }
}

/**
 * Standalone, DB-handle-free helper invoked BOTH right after `db.close()` during graceful
 * shutdown AND at the top of `initializeDatabase()` before `new Database(sqlitePath)` opens.
 * Guarantees crash-recovery parity and prevents stale WAL frames from replaying onto a restored DB.
 */
export function applyStagedSqliteRestore(sqlitePath: string, logger?: Logger): StagedRestoreResult {
  if (sqlitePath === ":memory:") {
    return { applied: false, quarantined: false };
  }

  const resolvedPath = resolve(sqlitePath);
  const pendingPath = `${resolvedPath}${RESTORE_PENDING_SUFFIX}`;

  let pendingStat: ReturnType<typeof lstatSync>;
  try {
    pendingStat = lstatSync(pendingPath);
  } catch {
    return { applied: false, quarantined: false };
  }

  // Quarantine symlinks or corrupt pending files so a tampered staging artifact can never brick boot
  if (
    pendingStat.isSymbolicLink() ||
    !pendingStat.isFile() ||
    pendingStat.size < MIN_SQLITE_FILE_BYTES ||
    !hasSqliteMagicHeader(pendingPath)
  ) {
    const failedPath = `${resolvedPath}.restore-failed-${formatBackupTimestamp(Date.now())}`;
    try {
      renameSync(pendingPath, failedPath);
    } catch {
      try {
        unlinkSync(pendingPath);
      } catch {
        // Ignore
      }
    }
    logger?.error(
      { pendingPath, failedPath },
      "Quarantined invalid staged SQLite restore file; preserving live database",
    );
    return { applied: false, quarantined: true };
  }

  removeWalSidecars(resolvedPath);
  renameSync(pendingPath, resolvedPath);
  try {
    chmodSync(resolvedPath, 0o600);
  } catch {
    // chmod may be a no-op on Windows volumes
  }
  removeWalSidecars(resolvedPath);
  tryFsyncDirectory(dirname(resolvedPath));

  logger?.info({ sqlitePath: resolvedPath }, "Applied staged SQLite database restore");
  return { applied: true, quarantined: false };
}

interface DrizzleJournalFile {
  readonly entries?: ReadonlyArray<{ readonly when: number }>;
}

function loadKnownMigrationTimestamps(migrationsFolder: string): {
  readonly knownWhenSet: ReadonlySet<number>;
  readonly maxWhen: number;
} {
  const journalPath = join(migrationsFolder, "meta", "_journal.json");
  const raw = readFileSync(journalPath, "utf8");
  const parsed = JSON.parse(raw) as DrizzleJournalFile;
  const timestamps = (parsed.entries ?? [])
    .map((e) => Number(e.when))
    .filter((v) => Number.isFinite(v));
  const maxWhen = timestamps.length > 0 ? Math.max(...timestamps) : 0;
  return { knownWhenSet: new Set(timestamps), maxWhen };
}

function assertDiskHeadroom(targetDir: string, requiredBytes: number): void {
  try {
    const stats = statfsSync(targetDir);
    const availableBytes = Number(stats.bavail) * Number(stats.bsize);
    if (Number.isFinite(availableBytes) && availableBytes < requiredBytes) {
      throw new AppError(
        "QUOTA_EXCEEDED",
        507,
        "Insufficient free disk space on the data volume to safely complete this backup operation.",
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    // Ignore unsupported statfs platforms
  }
}

/**
 * Validates an untrusted or local SQLite backup file in a hardened read-only sandbox:
 * magic bytes -> `trusted_schema=OFF` -> no triggers/views/virtual tables -> `integrity_check(10)`
 * -> Vexel schema tables/columns -> `__drizzle_migrations` downgrade/foreign guard -> >=1 active ADMIN.
 */
function validateSqliteBackupFile(filePath: string, migrationsFolder: string): void {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(filePath);
  } catch {
    throw new AppError("VALIDATION_ERROR", 400, "Backup file could not be read.");
  }

  if (st.isSymbolicLink() || !st.isFile() || st.size < MIN_SQLITE_FILE_BYTES) {
    throw new AppError("VALIDATION_ERROR", 400, "The selected file is not a valid SQLite backup.");
  }

  if (!hasSqliteMagicHeader(filePath)) {
    throw new AppError(
      "VALIDATION_ERROR",
      400,
      "The selected file is not a valid SQLite 3 database.",
    );
  }

  let checkDb: Database | null = null;
  try {
    checkDb = new Database(filePath, { readonly: true });
    checkDb.exec("PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON;");

    // Block malicious triggers, views, or virtual tables (Vexel uses plain tables & indexes only)
    const masterRows = checkDb.query("SELECT name, type, sql FROM sqlite_master;").all() as Array<{
      name: string;
      type: string;
      sql: string | null;
    }>;
    for (const row of masterRows) {
      if (
        row.type === "trigger" ||
        row.type === "view" ||
        (row.sql && VIRTUAL_TABLE_REGEX.test(stripSqlComments(row.sql)))
      ) {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          "This SQLite file contains unsupported schema objects (views, triggers, or virtual tables) and cannot be restored.",
        );
      }
    }

    const integrityRows = checkDb.query("PRAGMA integrity_check(10);").all() as Array<{
      integrity_check?: string;
    }>;
    if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== "ok") {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "This backup file failed SQLite integrity verification and appears corrupted.",
      );
    }

    // Verify required real tables exist
    const tableRows = checkDb
      .query("SELECT name FROM sqlite_master WHERE type = 'table';")
      .all() as Array<{ name: string }>;
    const existingTables = new Set(tableRows.map((r) => r.name));
    for (const requiredTable of REQUIRED_TABLES) {
      if (!existingTables.has(requiredTable)) {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          `This file is not a valid Vexel backup (missing table '${requiredTable}').`,
        );
      }
    }

    // Verify core columns on key tables
    for (const [tableName, cols] of Object.entries(REQUIRED_COLUMNS)) {
      const colRows = checkDb.query(`PRAGMA table_info("${tableName}");`).all() as Array<{
        name: string;
      }>;
      const existingCols = new Set(colRows.map((c) => c.name));
      for (const col of cols) {
        if (!existingCols.has(col)) {
          throw new AppError(
            "VALIDATION_ERROR",
            400,
            `This backup file is incompatible with Vexel (missing column '${tableName}.${col}').`,
          );
        }
      }
    }

    // Check migration journal parity (block downgrades from newer Vexel versions or foreign DBs)
    const { knownWhenSet, maxWhen } = loadKnownMigrationTimestamps(migrationsFolder);
    const migrationRows = checkDb
      .query("SELECT created_at FROM __drizzle_migrations;")
      .all() as Array<{ created_at: number | string }>;
    if (migrationRows.length === 0) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "This backup file has no recorded Vexel schema migrations.",
      );
    }
    let snapshotMaxWhen = 0;
    for (const row of migrationRows) {
      const when = Number(row.created_at);
      if (!Number.isFinite(when)) {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          "This backup file contains invalid schema migration metadata.",
        );
      }
      if (when > snapshotMaxWhen) snapshotMaxWhen = when;
      if (when <= maxWhen && !knownWhenSet.has(when)) {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          "This backup file contains unrecognized schema migrations.",
        );
      }
    }
    if (snapshotMaxWhen > maxWhen) {
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "This backup was created by a newer version of Vexel. Upgrade Vexel before restoring it.",
      );
    }

    // Anti-lockout guard: require at least one active administrator account
    const adminRow = checkDb
      .query(
        "SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN' AND is_active = 1 AND LENGTH(password_hash) > 0;",
      )
      .get() as { count: number } | null;
    if (!adminRow || Number(adminRow.count) < 1) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "This backup has no active administrator account and cannot be restored.",
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      "VALIDATION_ERROR",
      400,
      "This backup file could not be validated as an intact Vexel database.",
    );
  } finally {
    if (checkDb) {
      try {
        checkDb.close(false);
      } catch {
        // Ignore close errors
      }
    }
    // Clean up any -shm/-wal sidecars SQLite may have created when inspecting a WAL-mode upload
    removeWalSidecars(filePath);
  }
}

function sweepStaleTempFiles(backupDir: string): void {
  let entries: string[];
  try {
    entries = readdirSync(backupDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.startsWith(".tmp-")) continue;
    try {
      unlinkSync(join(backupDir, name));
    } catch {
      // Ignore busy/removed temp files
    }
  }
}

export function createSqliteBackupManager(deps: SqliteBackupManagerDeps): SqliteBackupManager {
  const isMemoryDb = deps.sqlitePath === ":memory:";
  const resolvedSqlitePath = isMemoryDb ? ":memory:" : resolve(deps.sqlitePath);
  const resolvedBackupDir = resolve(deps.backupDir);
  const backupIntervalMs = deps.intervalHours * 60 * 60 * 1000;
  const maxUploadBytes = deps.maxUploadBytes ?? MAX_BACKUP_UPLOAD_BYTES;

  let lastRunOk = true;
  let operationInFlight = false;
  let restoreScheduled = false;
  const activeDownloads = new Map<string, number>();

  if (!isMemoryDb) {
    mkdirSync(resolvedBackupDir, { recursive: true });
    sweepStaleTempFiles(resolvedBackupDir);
  }

  function resolveSafeSnapshotPath(name: string): {
    readonly fullPath: string;
    readonly sizeBytes: number;
    readonly mtimeMs: number;
  } {
    if (!BACKUP_FILENAME_REGEX.test(name)) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid backup filename.");
    }
    const fullPath = join(resolvedBackupDir, name);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(fullPath);
    } catch {
      throw new AppError("NOT_FOUND", 404, "Backup snapshot not found.");
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new AppError("NOT_FOUND", 404, "Backup snapshot not found.");
    }
    const realDir = realpathSync(resolvedBackupDir);
    const realFile = realpathSync(fullPath);
    if (!realFile.startsWith(`${realDir}${sep}`)) {
      throw new AppError("NOT_FOUND", 404, "Backup snapshot not found.");
    }
    return { fullPath: realFile, sizeBytes: st.size, mtimeMs: st.mtimeMs };
  }

  function listInternal(): Array<AdminBackupEntryDto & { readonly fullPath: string }> {
    if (isMemoryDb) return [];
    let entries: string[];
    try {
      entries = readdirSync(resolvedBackupDir);
    } catch {
      return [];
    }

    let realDir: string;
    try {
      realDir = realpathSync(resolvedBackupDir);
    } catch {
      return [];
    }

    const snapshots: Array<AdminBackupEntryDto & { readonly fullPath: string }> = [];
    for (const name of entries) {
      if (!BACKUP_FILENAME_REGEX.test(name)) continue;
      const fullPath = join(resolvedBackupDir, name);
      try {
        const st = lstatSync(fullPath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        const realFile = realpathSync(fullPath);
        if (!realFile.startsWith(`${realDir}${sep}`)) continue;
        snapshots.push({
          name,
          sizeBytes: st.size,
          createdAt: parseBackupTimestampMs(name, st.mtimeMs),
          origin: parseBackupOrigin(name),
          fullPath: realFile,
        });
      } catch {
        // Ignore files removed concurrently
      }
    }

    // Sort newest first by embedded UTC filename timestamp (immune to filesystem mtime shifts)
    snapshots.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name));
    return snapshots;
  }

  function allocateUniqueBackupName(prefix: string, baseNowMs: number): string {
    let candidateMs = baseNowMs;
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const candidate = `${prefix}${formatBackupTimestamp(candidateMs)}.sqlite`;
      if (!existsSync(join(resolvedBackupDir, candidate))) {
        return candidate;
      }
      candidateMs += 1;
    }
    return `${prefix}${formatBackupTimestamp(Date.now() + Math.floor(Math.random() * 1000))}.sqlite`;
  }

  function pruneOriginSnapshots(origin: BackupOrigin, keepCount: number): void {
    const matching = listInternal().filter((s) => s.origin === origin);
    for (const stale of matching.slice(keepCount)) {
      if ((activeDownloads.get(stale.name) ?? 0) > 0) continue;
      try {
        unlinkSync(stale.fullPath);
        removeWalSidecars(stale.fullPath);
      } catch {
        // Ignore already-removed files
      }
    }
  }

  function assertNotMemoryDb(): void {
    if (isMemoryDb) {
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "Database backups are unavailable for in-memory SQLite instances.",
      );
    }
  }

  async function withMutationLock<T>(fn: () => Promise<T> | T): Promise<T> {
    if (restoreScheduled) {
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "A database restore is already scheduled and Vexel is restarting.",
      );
    }
    if (operationInFlight) {
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "Another backup or restore operation is already in progress. Please wait a moment.",
      );
    }
    operationInFlight = true;
    try {
      return await fn();
    } finally {
      operationInFlight = false;
    }
  }

  function getLiveDbAndWalSizeBytes(): number {
    const dbBytes = existsSync(resolvedSqlitePath) ? lstatSync(resolvedSqlitePath).size : 0;
    const walPath = `${resolvedSqlitePath}-wal`;
    const walBytes = existsSync(walPath) ? lstatSync(walPath).size : 0;
    return dbBytes + walBytes;
  }

  function createSnapshotUnlocked(
    options?: SqliteBackupCreateOptions & { readonly skipPrune?: boolean | undefined },
  ): AdminBackupEntryDto | null {
    if (isMemoryDb) return null;
    const origin = options?.origin ?? "snapshot";
    if (!deps.enabled && !options?.force && origin === "snapshot") return null;

    const nowMs = options?.now ?? Date.now();
    const prefix = origin === "pre-restore" ? "vexel-pre-restore-" : "vexel-";
    let finalName = "";
    let tmpPath = "";
    let finalPath = "";

    try {
      mkdirSync(resolvedBackupDir, { recursive: true });

      const existingSnapshots = listInternal();
      const regularSnapshots = existingSnapshots.filter((s) => s.origin === "snapshot");
      if (!options?.force && origin === "snapshot" && regularSnapshots.length > 0) {
        const newest = regularSnapshots[0];
        if (newest && newest.createdAt > nowMs) {
          deps.logger?.warn(
            {
              newestSnapshot: newest.name,
              newestCreatedAt: newest.createdAt,
              nowMs,
            },
            "Newest SQLite backup snapshot timestamp is in the future (clock stepped backward); creating a fresh snapshot",
          );
        } else if (newest && nowMs - newest.createdAt < backupIntervalMs) {
          return null;
        }
      }

      const currentDbSize = getLiveDbAndWalSizeBytes();
      assertDiskHeadroom(resolvedBackupDir, currentDbSize + DISK_HEADROOM_MIN_BYTES);

      finalName = allocateUniqueBackupName(prefix, nowMs);
      tmpPath = join(resolvedBackupDir, `.tmp-${finalName}`);
      finalPath = join(resolvedBackupDir, finalName);

      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore if absent
      }
      deps.getLiveDb().query("VACUUM INTO ?").run(tmpPath);

      // Verify snapshot integrity BEFORE atomic publish and BEFORE pruning older snapshots
      const verifyDb = new Database(tmpPath, { readonly: true });
      try {
        const check = verifyDb.query("PRAGMA quick_check;").get() as {
          quick_check?: string;
        } | null;
        if (check?.quick_check !== "ok") {
          throw new Error(
            `SQLite backup integrity quick_check failed: ${String(check?.quick_check ?? "unknown")}`,
          );
        }
      } finally {
        verifyDb.close(false);
      }

      renameSync(tmpPath, finalPath);
      try {
        chmodSync(finalPath, 0o600);
      } catch {
        // chmod may be a no-op on Windows volumes
      }
      tryFsyncDirectory(resolvedBackupDir);
      if (origin === "snapshot") {
        lastRunOk = true;
      }
    } catch (err) {
      if (origin === "snapshot") {
        lastRunOk = false;
      }
      if (tmpPath) {
        try {
          unlinkSync(tmpPath);
          removeWalSidecars(tmpPath);
        } catch {
          // Best-effort temp cleanup
        }
      }
      throw err;
    }

    if (!options?.skipPrune) {
      if (origin === "snapshot") {
        pruneOriginSnapshots("snapshot", deps.retentionCount);
      } else {
        pruneOriginSnapshots("pre-restore", MAX_RETAINED_AUXILIARY_SNAPSHOTS);
      }
    }

    const st = lstatSync(finalPath);
    return {
      name: finalName,
      sizeBytes: st.size,
      createdAt: parseBackupTimestampMs(finalName, st.mtimeMs),
      origin,
    };
  }

  return {
    getStatus(nowMs = Date.now()): AdminBackupStatusDto {
      const snapshots = listInternal();
      const regularSnapshots = snapshots.filter((s) => s.origin === "snapshot");
      const newest = regularSnapshots[0];
      const latestSnapshotAt = newest ? newest.createdAt : null;
      const latestSnapshotBytes = newest ? newest.sizeBytes : null;
      const enabled = deps.enabled && !isMemoryDb;
      const overdue =
        enabled &&
        (!lastRunOk ||
          (latestSnapshotAt !== null &&
            (nowMs - latestSnapshotAt > backupIntervalMs * 2 ||
              latestSnapshotAt - nowMs > 60_000)));
      return {
        mode: "sqlite",
        enabled,
        intervalHours: deps.intervalHours,
        retentionCount: deps.retentionCount,
        snapshotCount: snapshots.length,
        latestSnapshotAt,
        latestSnapshotBytes,
        overdue,
        lastRunOk,
        restoreScheduled,
      };
    },

    isRestoreScheduled() {
      return restoreScheduled;
    },

    list() {
      return listInternal().map(({ name, sizeBytes, createdAt, origin }) => ({
        name,
        sizeBytes,
        createdAt,
        origin,
      }));
    },

    async create(options) {
      if (isMemoryDb) return null;
      if (restoreScheduled) return null;
      return withMutationLock(() => createSnapshotUnlocked(options));
    },

    statDownload(name) {
      assertNotMemoryDb();
      const resolved = resolveSafeSnapshotPath(name);
      return {
        fileName: name,
        sizeBytes: resolved.sizeBytes,
      };
    },

    openDownload(name) {
      assertNotMemoryDb();
      const resolved = resolveSafeSnapshotPath(name);
      activeDownloads.set(name, (activeDownloads.get(name) ?? 0) + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const next = (activeDownloads.get(name) ?? 1) - 1;
        if (next <= 0) activeDownloads.delete(name);
        else activeDownloads.set(name, next);
      };

      const sourceStream = Bun.file(resolved.fullPath).stream();
      const reader = sourceStream.getReader();
      const trackedStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              release();
              controller.close();
              return;
            }
            if (value) controller.enqueue(value);
          } catch (err) {
            release();
            controller.error(err);
          }
        },
        async cancel(reason) {
          try {
            await reader.cancel(reason);
          } finally {
            release();
          }
        },
      });

      return {
        fileName: name,
        sizeBytes: resolved.sizeBytes,
        stream: trackedStream,
      };
    },

    async delete(name) {
      assertNotMemoryDb();
      await withMutationLock(() => {
        const resolved = resolveSafeSnapshotPath(name);
        if ((activeDownloads.get(name) ?? 0) > 0) {
          throw new AppError(
            "VALIDATION_ERROR",
            409,
            "This backup snapshot is currently being downloaded. Try again once the download finishes.",
          );
        }
        try {
          unlinkSync(resolved.fullPath);
          removeWalSidecars(resolved.fullPath);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === "EBUSY" || code === "EPERM") {
            throw new AppError(
              "VALIDATION_ERROR",
              409,
              "This backup snapshot is currently in use and cannot be deleted right now.",
            );
          }
          throw err;
        }
      });
    },

    async importStream(params) {
      assertNotMemoryDb();
      if (
        params.contentLength !== undefined &&
        Number.isFinite(params.contentLength) &&
        params.contentLength > maxUploadBytes
      ) {
        throw new AppError(
          "FILE_TOO_LARGE",
          413,
          `Backup upload exceeds maximum allowed size of ${Math.round(maxUploadBytes / (1024 * 1024))} MiB.`,
        );
      }

      return withMutationLock(async () => {
        mkdirSync(resolvedBackupDir, { recursive: true });
        const expectedBytes =
          params.contentLength && params.contentLength > 0 ? params.contentLength : 0;
        assertDiskHeadroom(resolvedBackupDir, expectedBytes + DISK_HEADROOM_MIN_BYTES);

        const nowMs = params.now ?? Date.now();
        const finalName = allocateUniqueBackupName("vexel-uploaded-", nowMs);
        const tmpPath = join(resolvedBackupDir, `.tmp-upload-${Bun.randomUUIDv7()}.sqlite`);
        const finalPath = join(resolvedBackupDir, finalName);

        let fd: number | null = null;
        let totalWritten = 0;
        let nextHeadroomCheckBytes = HEADROOM_RECHECK_INTERVAL_BYTES;
        const headerBuf = Buffer.alloc(SQLITE_MAGIC_HEADER.length);
        let headerFilled = 0;
        const reader = params.stream.getReader();
        try {
          fd = openSync(tmpPath, "w", 0o600);
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            // Fail fast on the first 16 bytes if this is not a SQLite 3 file
            if (headerFilled < SQLITE_MAGIC_HEADER.length) {
              const need = SQLITE_MAGIC_HEADER.length - headerFilled;
              const copyLen = Math.min(need, value.byteLength);
              headerBuf.set(value.subarray(0, copyLen), headerFilled);
              headerFilled += copyLen;
              if (
                headerFilled === SQLITE_MAGIC_HEADER.length &&
                !headerBuf.equals(SQLITE_MAGIC_HEADER)
              ) {
                await reader.cancel().catch(() => undefined);
                throw new AppError(
                  "VALIDATION_ERROR",
                  400,
                  "The selected file is not a valid SQLite 3 database.",
                );
              }
            }

            totalWritten += value.byteLength;
            if (totalWritten > maxUploadBytes) {
              await reader.cancel().catch(() => undefined);
              throw new AppError(
                "FILE_TOO_LARGE",
                413,
                `Backup upload exceeds maximum allowed size of ${Math.round(maxUploadBytes / (1024 * 1024))} MiB.`,
              );
            }
            if (totalWritten >= nextHeadroomCheckBytes) {
              assertDiskHeadroom(resolvedBackupDir, DISK_HEADROOM_MIN_BYTES);
              nextHeadroomCheckBytes += HEADROOM_RECHECK_INTERVAL_BYTES;
            }
            writeSync(fd, value);
          }
          fsyncSync(fd);
          closeSync(fd);
          fd = null;

          if (totalWritten === 0) {
            throw new AppError("VALIDATION_ERROR", 400, "Backup upload body cannot be empty.");
          }

          // Full sandboxed SQLite + Vexel schema + active ADMIN + migration-journal validation
          validateSqliteBackupFile(tmpPath, deps.migrationsFolder);

          renameSync(tmpPath, finalPath);
          try {
            chmodSync(finalPath, 0o600);
          } catch {
            // chmod may be a no-op on Windows volumes
          }
          tryFsyncDirectory(resolvedBackupDir);
          pruneOriginSnapshots("uploaded", MAX_RETAINED_AUXILIARY_SNAPSHOTS);

          const st = lstatSync(finalPath);
          return {
            name: finalName,
            sizeBytes: st.size,
            createdAt: parseBackupTimestampMs(finalName, st.mtimeMs),
            origin: "uploaded" as const,
          };
        } catch (err) {
          if (fd !== null) {
            try {
              closeSync(fd);
            } catch {
              // Ignore
            }
          }
          try {
            unlinkSync(tmpPath);
            removeWalSidecars(tmpPath);
          } catch {
            // Cleanup temp file on failure
          }
          throw err;
        } finally {
          reader.releaseLock();
        }
      });
    },

    async scheduleRestore(name, now = Date.now()) {
      assertNotMemoryDb();
      return withMutationLock(() => {
        const resolved = resolveSafeSnapshotPath(name);
        validateSqliteBackupFile(resolved.fullPath, deps.migrationsFolder);

        const dbDir = dirname(resolvedSqlitePath);
        const currentDbSize = getLiveDbAndWalSizeBytes();
        const combinedRequiredBytes = resolved.sizeBytes + currentDbSize + DISK_HEADROOM_MIN_BYTES;
        assertDiskHeadroom(dbDir, combinedRequiredBytes);
        assertDiskHeadroom(resolvedBackupDir, combinedRequiredBytes);

        // 1. Always create a mandatory pre-restore safety snapshot before touching staging.
        // Defer pruning until after `copyFileSync` so restoring the oldest pre-restore snapshot
        // cannot delete the target file before it is staged.
        const safetySnapshot = createSnapshotUnlocked({
          force: true,
          now,
          origin: "pre-restore",
          skipPrune: true,
        });

        // 2. Stage copy inside dirname(sqlitePath) (same filesystem -> zero EXDEV on atomic swap)
        const pendingTmpPath = `${resolvedSqlitePath}${RESTORE_PENDING_SUFFIX}.tmp`;
        const pendingPath = `${resolvedSqlitePath}${RESTORE_PENDING_SUFFIX}`;
        try {
          try {
            unlinkSync(pendingTmpPath);
          } catch {
            // Ignore
          }
          copyFileSync(resolved.fullPath, pendingTmpPath);
          tryFsyncFile(pendingTmpPath);
          renameSync(pendingTmpPath, pendingPath);
          try {
            chmodSync(pendingPath, 0o600);
          } catch {
            // Ignore
          }
          tryFsyncDirectory(dbDir);
        } catch (err) {
          try {
            unlinkSync(pendingTmpPath);
          } catch {
            // Ignore
          }
          throw err;
        }

        pruneOriginSnapshots("pre-restore", MAX_RETAINED_AUXILIARY_SNAPSHOTS);
        restoreScheduled = true;
        return { preRestoreBackupName: safetySnapshot?.name ?? null };
      });
    },
  };
}

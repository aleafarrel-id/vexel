import { Database } from "bun:sqlite";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { migrate as migrateSqlite } from "drizzle-orm/bun-sqlite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/postgres-js";
import { migrate as migratePg } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import type { AppEnv } from "../config/env";
import {
  type InviteRepository,
  createPgInviteRepository,
  createSqliteInviteRepository,
} from "./repositories/invite.repo";
import {
  type JobLockRepository,
  createPgJobLockRepository,
  createSqliteJobLockRepository,
} from "./repositories/job-lock.repo";
import {
  type NodeRepository,
  createPgNodeRepository,
  createSqliteNodeRepository,
} from "./repositories/node.repo";
import {
  computeNaturalSortKey,
  normalizeSiblingNameKey,
  resolveRestoredName,
} from "./repositories/node.repo.types";
import {
  type RateLimitRepository,
  createPgRateLimitRepository,
  createSqliteRateLimitRepository,
} from "./repositories/rate-limit.repo";
import {
  type SessionRepository,
  createPgSessionRepository,
  createSqliteSessionRepository,
} from "./repositories/session.repo";
import {
  type SettingsRepository,
  createPgSettingsRepository,
  createSqliteSettingsRepository,
} from "./repositories/settings.repo";
import {
  type ShareRepository,
  createPgShareRepository,
  createSqliteShareRepository,
} from "./repositories/share.repo";
import {
  type UploadSessionRepository,
  createPgUploadSessionRepository,
  createSqliteUploadSessionRepository,
} from "./repositories/upload-session.repo";
import {
  type UserRepository,
  createPgUserRepository,
  createSqliteUserRepository,
} from "./repositories/user.repo";
import type { AnyPgDatabase } from "./schema/pg-client";

export interface Repositories {
  readonly settings: SettingsRepository;
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly invites: InviteRepository;
  readonly nodes: NodeRepository;
  readonly shares: ShareRepository;
  readonly uploadSessions: UploadSessionRepository;
  readonly jobLocks: JobLockRepository;
  readonly rateLimits: RateLimitRepository;
}

export interface DatabaseBackupOptions {
  /** Force creating a backup even if the latest snapshot is younger than SQLITE_BACKUP_INTERVAL_HOURS. */
  readonly force?: boolean | undefined;
  /** Override current timestamp (ms) for deterministic testing. */
  readonly now?: number | undefined;
}

export interface DatabaseContext {
  readonly driver: "sqlite" | "postgres";
  readonly repos: Repositories;
  ping(): Promise<boolean>;
  /** Creates a consistent online database snapshot (SQLite `VACUUM INTO`). Returns path or `null` if skipped. */
  backup?(options?: DatabaseBackupOptions): Promise<string | null>;
  close(): Promise<void>;
}

export const SQLITE_MIGRATIONS_FOLDER = resolve(import.meta.dir, "migrations", "sqlite");
export const PG_MIGRATIONS_FOLDER = resolve(import.meta.dir, "migrations", "pg");

export function createPgRepositories(db: AnyPgDatabase): Repositories {
  return {
    settings: createPgSettingsRepository(db),
    users: createPgUserRepository(db),
    sessions: createPgSessionRepository(db),
    invites: createPgInviteRepository(db),
    nodes: createPgNodeRepository(db),
    shares: createPgShareRepository(db),
    uploadSessions: createPgUploadSessionRepository(db),
    jobLocks: createPgJobLockRepository(db),
    rateLimits: createPgRateLimitRepository(db),
  };
}

/** Managed PostgreSQL providers whose TLS certificates chain to public system CAs. */
const PUBLIC_CA_CLOUD_TLS_HOST_SUFFIXES = [".neon.tech", ".railway.app", ".render.com"] as const;

/**
 * Managed PostgreSQL poolers/hosts that use provider-specific Root CAs (not in default
 * system CA stores). Without `DB_SSL_CA_PATH`, `rejectUnauthorized: true` fails with
 * `SELF_SIGNED_CERT_IN_CHAIN`, so `auto` uses encrypted TLS (`"require"`) unless a CA
 * bundle is supplied or the operator explicitly opts into `DB_SSL=verify-full` / `sslmode=verify-full`.
 */
const CUSTOM_CA_CLOUD_TLS_HOST_SUFFIXES = [
  ".supabase.co",
  ".supabase.com",
  ".aivencloud.com",
] as const;

export function resolvePostgresSsl(
  sslMode: AppEnv["DB_SSL"],
  url: string,
  caPem?: string,
): "require" | { readonly rejectUnauthorized: true; readonly ca?: string } | false | undefined {
  const verifiedTls = caPem
    ? ({ rejectUnauthorized: true, ca: caPem } as const)
    : ({ rejectUnauthorized: true } as const);

  let hostname: string | null = null;
  let urlSslMode: string | null = null;
  try {
    const parsed = new URL(url);
    hostname = parsed.hostname.toLowerCase();
    urlSslMode = parsed.searchParams.get("sslmode")?.toLowerCase() ?? null;
  } catch {
    // Ignore malformed URL here; postgres() will surface connection errors directly
  }

  if (sslMode === "disable") return false;
  if (sslMode === "verify-full") return verifiedTls;
  if (
    urlSslMode === "verify-full" ||
    urlSslMode === "verify-ca" ||
    url.includes("sslmode=verify-full") ||
    url.includes("sslmode=verify-ca")
  ) {
    return verifiedTls;
  }
  if (sslMode === "require") return caPem ? verifiedTls : "require";

  // Under `DB_SSL=auto`, verify public-CA cloud hosts even when dashboard connection strings
  // include `?sslmode=require` (e.g., Neon, Railway, Render).
  if (hostname) {
    if (PUBLIC_CA_CLOUD_TLS_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      return verifiedTls;
    }
    if (CUSTOM_CA_CLOUD_TLS_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      return caPem ? verifiedTls : "require";
    }
  }
  if (urlSslMode === "require" || url.includes("sslmode=require")) {
    return caPem ? verifiedTls : "require";
  }
  return undefined;
}

function isLikelyTransactionPoolerUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.port === "6543" && parsed.hostname.toLowerCase().includes("pooler");
  } catch {
    return false;
  }
}

async function withStartupRetry<T>(operation: () => Promise<T>, maxAttempts: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        const delayMs = Math.min(500 * 2 ** (attempt - 1), 4000);
        await Bun.sleep(delayMs);
      }
    }
  }
  throw lastError;
}

export async function initializeDatabase(env: AppEnv): Promise<DatabaseContext> {
  if (env.DB_DRIVER === "sqlite") {
    if (env.SQLITE_PATH !== ":memory:") {
      mkdirSync(dirname(resolve(env.SQLITE_PATH)), { recursive: true });
    }

    const sqliteClient = new Database(env.SQLITE_PATH, { create: true });
    sqliteClient.exec("PRAGMA journal_mode = WAL;");
    sqliteClient.exec("PRAGMA synchronous = NORMAL;");
    sqliteClient.exec("PRAGMA foreign_keys = ON;");
    sqliteClient.exec("PRAGMA busy_timeout = 5000;");
    sqliteClient.exec("PRAGMA temp_store = MEMORY;");
    sqliteClient.exec("PRAGMA cache_size = -16000;");
    if (env.SQLITE_PATH !== ":memory:") {
      sqliteClient.exec("PRAGMA mmap_size = 67108864;");
    }
    sqliteClient.function("natural_sort_key", (value: unknown) =>
      computeNaturalSortKey(String(value ?? "")),
    );

    const db = drizzleSqlite(sqliteClient);
    migrateSqlite(db, { migrationsFolder: SQLITE_MIGRATIONS_FOLDER });
    syncUnicodeNameLowerSqlite(sqliteClient);

    const repos: Repositories = {
      settings: createSqliteSettingsRepository(db),
      users: createSqliteUserRepository(db),
      sessions: createSqliteSessionRepository(db),
      invites: createSqliteInviteRepository(db),
      nodes: createSqliteNodeRepository(db),
      shares: createSqliteShareRepository(db),
      uploadSessions: createSqliteUploadSessionRepository(db),
      jobLocks: createSqliteJobLockRepository(db),
      rateLimits: createSqliteRateLimitRepository(db),
    };

    await repos.settings.seedDefaults();

    const backupDir = resolve(env.DATA_DIR, "backups");
    const backupIntervalMs = env.SQLITE_BACKUP_INTERVAL_HOURS * 60 * 60 * 1000;
    const backupRetentionCount = env.SQLITE_BACKUP_RETENTION_COUNT;

    return {
      driver: "sqlite",
      repos,
      async ping() {
        const res = sqliteClient.query("SELECT 1 AS ok").get();
        return Boolean(res);
      },
      async backup(options) {
        if (env.SQLITE_PATH === ":memory:") return null;
        if (!env.SQLITE_BACKUP_ENABLED && !options?.force) return null;

        const nowMs = options?.now ?? Date.now();
        mkdirSync(backupDir, { recursive: true });

        const existingSnapshots = listSqliteBackupFiles(backupDir);
        if (!options?.force && existingSnapshots.length > 0) {
          const newest = existingSnapshots[0];
          if (newest && nowMs - newest.mtimeMs < backupIntervalMs) {
            return null;
          }
        }

        const stamp = formatBackupTimestamp(nowMs);
        const finalName = `vexel-${stamp}.sqlite`;
        const tmpPath = join(backupDir, `.tmp-${finalName}`);
        const finalPath = join(backupDir, finalName);

        try {
          try {
            unlinkSync(tmpPath);
          } catch {
            // Ignore if temp file does not exist
          }
          sqliteClient.query("VACUUM INTO ?").run(tmpPath);
          renameSync(tmpPath, finalPath);
          try {
            chmodSync(finalPath, 0o600);
          } catch {
            // chmod may be a no-op on Windows volumes
          }
        } catch (err) {
          try {
            unlinkSync(tmpPath);
          } catch {
            // Best-effort temp cleanup
          }
          throw err;
        }

        // Prune oldest snapshots beyond retention limit
        const updatedSnapshots = listSqliteBackupFiles(backupDir);
        for (const stale of updatedSnapshots.slice(backupRetentionCount)) {
          try {
            unlinkSync(stale.fullPath);
          } catch {
            // Ignore already-removed files
          }
        }

        return finalPath;
      },
      async close() {
        try {
          if (env.SQLITE_PATH !== ":memory:") {
            sqliteClient.exec("PRAGMA wal_checkpoint(TRUNCATE);");
          }
        } finally {
          Bun.gc(true);
          sqliteClient.close(false);
        }
      },
    };
  }

  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required when DB_DRIVER=postgres.");
  }

  const maxAttempts = env.NODE_ENV === "test" ? 1 : 5;
  const caPem = env.DB_SSL_CA_PATH ? readFileSync(env.DB_SSL_CA_PATH, "utf8") : undefined;
  const migrationUrl = env.DIRECT_DATABASE_URL ?? env.DATABASE_URL;
  const migrationSsl = resolvePostgresSsl(env.DB_SSL, migrationUrl, caPem);

  // Run migrations over a dedicated single connection guarded by a PG advisory lock
  // so multi-replica cloud deployments (Fly/Railway/Coolify/K8s) never collide on startup.
  // Skip session-level advisory lock only if user pointed migrations directly at a port-6543
  // transaction pooler without configuring DIRECT_DATABASE_URL (port 5432 session mode).
  const useSessionAdvisoryLock = !isLikelyTransactionPoolerUrl(migrationUrl);
  await withStartupRetry(async () => {
    const migrationSql = postgres(migrationUrl, {
      max: 1,
      idle_timeout: 5,
      connect_timeout: 10,
      prepare: false,
      ...(migrationSsl !== undefined ? { ssl: migrationSsl } : {}),
    });
    try {
      if (useSessionAdvisoryLock) {
        await migrationSql`SELECT pg_advisory_lock(hashtext('vexel_schema_migrations'))`;
      }
      try {
        const migrationDb = drizzlePg(migrationSql);
        await migratePg(migrationDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });
      } finally {
        if (useSessionAdvisoryLock) {
          await migrationSql`SELECT pg_advisory_unlock(hashtext('vexel_schema_migrations'))`;
        }
      }
    } finally {
      await migrationSql.end({ timeout: 5 });
    }
  }, maxAttempts);

  const runtimeSsl = resolvePostgresSsl(env.DB_SSL, env.DATABASE_URL, caPem);
  const sqlClient = postgres(env.DATABASE_URL, {
    max: env.DB_POOL_MAX,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false, // Safe for Supabase Supavisor / PgBouncer transaction poolers
    ...(runtimeSsl !== undefined ? { ssl: runtimeSsl } : {}),
  });

  const db = drizzlePg(sqlClient);
  const repos = createPgRepositories(db);
  await repos.settings.seedDefaults();

  return {
    driver: "postgres",
    repos,
    async ping() {
      const rows = await sqlClient`SELECT 1 AS ok`;
      return rows.length > 0;
    },
    async close() {
      await sqlClient.end({ timeout: 5 });
    },
  };
}

interface SqliteUnicodeNodeRow {
  readonly id: string;
  readonly owner_id: string;
  readonly parent_id: string | null;
  readonly type: string;
  readonly name: string;
  readonly name_lower: string;
  readonly deleted_at: number | null;
}

/**
 * SQLite's built-in `LOWER()` only folds ASCII A–Z, so upgraded pre-0007 databases
 * with non-ASCII uppercase characters (e.g. `Été.png`, `ÜBER`) keep un-folded `name_lower`.
 * This fast, idempotent startup sync normalizes any non-ASCII rows to Unicode NFC lowercase
 * (`normalizeSiblingNameKey`), safely disambiguating any pre-existing Unicode case-only
 * active sibling duplicates before updating so `uq_nodes_active_sibling` is never violated.
 */
function syncUnicodeNameLowerSqlite(sqliteClient: Database): void {
  const candidates = sqliteClient
    .query<SqliteUnicodeNodeRow, []>(
      "SELECT id, owner_id, parent_id, type, name, name_lower, deleted_at FROM nodes WHERE name GLOB '*[^ -~]*' ORDER BY created_at ASC, id ASC",
    )
    .all();
  const mismatched = candidates.filter(
    (row) => row.name_lower !== normalizeSiblingNameKey(row.name),
  );
  if (mismatched.length === 0) return;

  const updateRow = sqliteClient.query("UPDATE nodes SET name = ?, name_lower = ? WHERE id = ?");
  const selectActiveSiblings = sqliteClient.query<
    { id: string; name_lower: string },
    [string, string]
  >("SELECT id, name_lower FROM nodes WHERE owner_id = ? AND parent_id = ? AND deleted_at IS NULL");
  const selectActiveRootSiblings = sqliteClient.query<{ id: string; name_lower: string }, [string]>(
    "SELECT id, name_lower FROM nodes WHERE owner_id = ? AND parent_id IS NULL AND deleted_at IS NULL",
  );

  sqliteClient.transaction(() => {
    for (const row of mismatched) {
      const targetLower = normalizeSiblingNameKey(row.name);
      if (row.deleted_at !== null) {
        updateRow.run(row.name, targetLower, row.id);
        continue;
      }

      const siblings =
        row.parent_id === null
          ? selectActiveRootSiblings.all(row.owner_id)
          : selectActiveSiblings.all(row.owner_id, row.parent_id);
      const existingLower = new Set(
        siblings.filter((s) => s.id !== row.id).map((s) => s.name_lower),
      );

      if (!existingLower.has(targetLower)) {
        updateRow.run(row.name, targetLower, row.id);
      } else {
        const resolvedName = resolveRestoredName(existingLower, row.name, row.type === "FOLDER");
        updateRow.run(resolvedName, normalizeSiblingNameKey(resolvedName), row.id);
      }
    }
  })();
}

interface SqliteBackupEntry {
  readonly name: string;
  readonly fullPath: string;
  readonly mtimeMs: number;
}

const BACKUP_FILE_REGEX = /^vexel-\d{8}-\d{6}-\d{3}\.sqlite$/;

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

function listSqliteBackupFiles(backupDir: string): SqliteBackupEntry[] {
  let entries: string[];
  try {
    entries = readdirSync(backupDir);
  } catch {
    return [];
  }

  const snapshots: SqliteBackupEntry[] = [];
  for (const name of entries) {
    if (!BACKUP_FILE_REGEX.test(name)) continue;
    const fullPath = join(backupDir, name);
    try {
      const st = statSync(fullPath);
      if (st.isFile()) {
        snapshots.push({ name, fullPath, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Ignore files removed concurrently
    }
  }

  // Sort newest first (filename timestamp is UTC-lexicographically ordered; break ties by mtime)
  snapshots.sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs);
  return snapshots;
}

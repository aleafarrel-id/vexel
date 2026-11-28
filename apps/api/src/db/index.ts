import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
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
  type NodeRepository,
  createPgNodeRepository,
  createSqliteNodeRepository,
} from "./repositories/node.repo";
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
  type UserRepository,
  createPgUserRepository,
  createSqliteUserRepository,
} from "./repositories/user.repo";

export interface Repositories {
  readonly settings: SettingsRepository;
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly invites: InviteRepository;
  readonly nodes: NodeRepository;
}

export interface DatabaseContext {
  readonly driver: "sqlite" | "postgres";
  readonly repos: Repositories;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

const SQLITE_MIGRATIONS_FOLDER = resolve(import.meta.dir, "migrations", "sqlite");
const PG_MIGRATIONS_FOLDER = resolve(import.meta.dir, "migrations", "pg");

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

    const db = drizzleSqlite(sqliteClient);
    migrateSqlite(db, { migrationsFolder: SQLITE_MIGRATIONS_FOLDER });

    const repos: Repositories = {
      settings: createSqliteSettingsRepository(db),
      users: createSqliteUserRepository(db),
      sessions: createSqliteSessionRepository(db),
      invites: createSqliteInviteRepository(db),
      nodes: createSqliteNodeRepository(db),
    };

    await repos.settings.seedDefaults();

    return {
      driver: "sqlite",
      repos,
      async ping() {
        const res = sqliteClient.query("SELECT 1 AS ok").get();
        return Boolean(res);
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

  const sqlClient = postgres(env.DATABASE_URL, {
    max: 10,
    prepare: false, // Safe with Supabase Transaction Pooler (Supavisor)
  });

  const db = drizzlePg(sqlClient);
  await migratePg(db, { migrationsFolder: PG_MIGRATIONS_FOLDER });

  const repos: Repositories = {
    settings: createPgSettingsRepository(db),
    users: createPgUserRepository(db),
    sessions: createPgSessionRepository(db),
    invites: createPgInviteRepository(db),
    nodes: createPgNodeRepository(db),
  };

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

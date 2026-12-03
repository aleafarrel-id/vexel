import {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  DEFAULT_USER_QUOTA_BYTES,
  REGISTRATION_MODES,
} from "@vexel/shared";
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { z } from "zod";
import { systemSettingsPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { systemSettingsSqlite } from "../schema/sqlite";
import type { SystemSettingKey, SystemSettingsMap } from "../schema/types";

export const DEFAULT_SYSTEM_SETTINGS: SystemSettingsMap = {
  setup_completed: false,
  instance_name: "Vexel",
  registration_mode: "INVITE_ONLY",
  default_quota_bytes: DEFAULT_USER_QUOTA_BYTES,
  max_file_size_bytes: DEFAULT_MAX_FILE_SIZE_BYTES,
  storage_plan_bytes: -1,
};

const SettingValidators: { [K in SystemSettingKey]: z.ZodType<SystemSettingsMap[K]> } = {
  setup_completed: z.boolean(),
  instance_name: z.string().min(1).max(100),
  registration_mode: z.enum(REGISTRATION_MODES),
  default_quota_bytes: z.number().int().min(-1),
  max_file_size_bytes: z.number().int().min(1),
  storage_plan_bytes: z.number().int().min(-1),
};

function parseSettingFromSqlite<K extends SystemSettingKey>(
  key: K,
  rawJson: string | undefined,
): SystemSettingsMap[K] {
  if (rawJson === undefined) {
    return DEFAULT_SYSTEM_SETTINGS[key];
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const validated = SettingValidators[key].safeParse(parsed);
    return validated.success ? validated.data : DEFAULT_SYSTEM_SETTINGS[key];
  } catch {
    return DEFAULT_SYSTEM_SETTINGS[key];
  }
}

function parseSettingFromJsonb<K extends SystemSettingKey>(
  key: K,
  rawValue: unknown,
): SystemSettingsMap[K] {
  if (rawValue === undefined) {
    return DEFAULT_SYSTEM_SETTINGS[key];
  }
  const validated = SettingValidators[key].safeParse(rawValue);
  return validated.success ? validated.data : DEFAULT_SYSTEM_SETTINGS[key];
}

export interface SettingsRepository {
  seedDefaults(): Promise<void>;
  get<K extends SystemSettingKey>(key: K): Promise<SystemSettingsMap[K]>;
  getAll(): Promise<SystemSettingsMap>;
  set<K extends SystemSettingKey>(key: K, value: SystemSettingsMap[K]): Promise<void>;
}

const SETTING_KEYS: readonly SystemSettingKey[] = [
  "setup_completed",
  "instance_name",
  "registration_mode",
  "default_quota_bytes",
  "max_file_size_bytes",
  "storage_plan_bytes",
];

export function createSqliteSettingsRepository(db: BunSQLiteDatabase): SettingsRepository {
  return {
    async seedDefaults() {
      const now = Date.now();
      db.transaction((tx) => {
        for (const key of SETTING_KEYS) {
          tx.insert(systemSettingsSqlite)
            .values({
              key,
              value: JSON.stringify(DEFAULT_SYSTEM_SETTINGS[key]),
              updatedAt: now,
            })
            .onConflictDoNothing()
            .run();
        }
      });
    },

    async get(key) {
      const [row] = await db
        .select()
        .from(systemSettingsSqlite)
        .where(eq(systemSettingsSqlite.key, key))
        .limit(1);
      return parseSettingFromSqlite(key, row?.value);
    },

    async getAll() {
      const rows = await db.select().from(systemSettingsSqlite);
      const map = new Map(rows.map((r) => [r.key, r.value]));
      return {
        setup_completed: parseSettingFromSqlite("setup_completed", map.get("setup_completed")),
        instance_name: parseSettingFromSqlite("instance_name", map.get("instance_name")),
        registration_mode: parseSettingFromSqlite(
          "registration_mode",
          map.get("registration_mode"),
        ),
        default_quota_bytes: parseSettingFromSqlite(
          "default_quota_bytes",
          map.get("default_quota_bytes"),
        ),
        max_file_size_bytes: parseSettingFromSqlite(
          "max_file_size_bytes",
          map.get("max_file_size_bytes"),
        ),
        storage_plan_bytes: parseSettingFromSqlite(
          "storage_plan_bytes",
          map.get("storage_plan_bytes"),
        ),
      };
    },

    async set(key, value) {
      const now = Date.now();
      const serialized = JSON.stringify(value);
      await db
        .insert(systemSettingsSqlite)
        .values({ key, value: serialized, updatedAt: now })
        .onConflictDoUpdate({
          target: systemSettingsSqlite.key,
          set: { value: serialized, updatedAt: now },
        });
    },
  };
}

export function createPgSettingsRepository(db: AnyPgDatabase): SettingsRepository {
  return {
    async seedDefaults() {
      const now = new Date();
      await db.transaction(async (tx) => {
        for (const key of SETTING_KEYS) {
          await tx
            .insert(systemSettingsPg)
            .values({
              key,
              value: DEFAULT_SYSTEM_SETTINGS[key],
              updatedAt: now,
            })
            .onConflictDoNothing();
        }
      });
    },

    async get(key) {
      const [row] = await db
        .select()
        .from(systemSettingsPg)
        .where(eq(systemSettingsPg.key, key))
        .limit(1);
      return parseSettingFromJsonb(key, row?.value);
    },

    async getAll() {
      const rows = await db.select().from(systemSettingsPg);
      const map = new Map(rows.map((r) => [r.key, r.value]));
      return {
        setup_completed: parseSettingFromJsonb("setup_completed", map.get("setup_completed")),
        instance_name: parseSettingFromJsonb("instance_name", map.get("instance_name")),
        registration_mode: parseSettingFromJsonb("registration_mode", map.get("registration_mode")),
        default_quota_bytes: parseSettingFromJsonb(
          "default_quota_bytes",
          map.get("default_quota_bytes"),
        ),
        max_file_size_bytes: parseSettingFromJsonb(
          "max_file_size_bytes",
          map.get("max_file_size_bytes"),
        ),
        storage_plan_bytes: parseSettingFromJsonb(
          "storage_plan_bytes",
          map.get("storage_plan_bytes"),
        ),
      };
    },

    async set(key, value) {
      const now = new Date();
      await db
        .insert(systemSettingsPg)
        .values({ key, value, updatedAt: now })
        .onConflictDoUpdate({
          target: systemSettingsPg.key,
          set: { value, updatedAt: now },
        });
    },
  };
}

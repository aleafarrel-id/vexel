import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { invitesPg, sessionsPg, systemSettingsPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { invitesSqlite, sessionsSqlite, systemSettingsSqlite, usersSqlite } from "../schema/sqlite";
import type { NewSessionInput, NewUserInput, SessionRow, UserRow } from "../schema/types";

export type SetupFirstAdminOutcome =
  | { readonly ok: true; readonly user: UserRow; readonly session: SessionRow }
  | { readonly ok: false; readonly reason: "SETUP_ALREADY_COMPLETED" };

export type RegisterUserOutcome =
  | { readonly ok: true; readonly user: UserRow; readonly session: SessionRow }
  | {
      readonly ok: false;
      readonly reason: "EMAIL_ALREADY_EXISTS" | "INVALID_INVITE_TOKEN";
    };

export interface UserRepository {
  countUsers(): Promise<number>;
  findById(id: string): Promise<UserRow | null>;
  findByEmail(email: string): Promise<UserRow | null>;
  createFirstAdminWithSession(params: {
    user: NewUserInput;
    session: Omit<NewSessionInput, "userId">;
  }): Promise<SetupFirstAdminOutcome>;
  registerUserWithSession(params: {
    user: NewUserInput;
    session: Omit<NewSessionInput, "userId">;
    inviteTokenHash?: string | undefined;
  }): Promise<RegisterUserOutcome>;
  tryIncrementStorageUsed(userId: string, deltaBytes: number): Promise<boolean>;
  decrementStorageUsed(userId: string, deltaBytes: number): Promise<void>;
}

export function createSqliteUserRepository(db: BunSQLiteDatabase): UserRepository {
  return {
    async countUsers() {
      const [row] = await db.select({ total: count() }).from(usersSqlite);
      return row?.total ?? 0;
    },

    async findById(id) {
      const [row] = await db.select().from(usersSqlite).where(eq(usersSqlite.id, id)).limit(1);
      return row ?? null;
    },

    async findByEmail(email) {
      const normalized = email.trim().toLowerCase();
      const [row] = await db
        .select()
        .from(usersSqlite)
        .where(eq(usersSqlite.email, normalized))
        .limit(1);
      return row ?? null;
    },

    async createFirstAdminWithSession(params) {
      const now = Date.now();
      return db.transaction((tx): SetupFirstAdminOutcome => {
        const [existing] = tx.select({ total: count() }).from(usersSqlite).all();
        if ((existing?.total ?? 0) > 0) {
          return { ok: false, reason: "SETUP_ALREADY_COMPLETED" };
        }

        const userId = params.user.id ?? Bun.randomUUIDv7();
        const [createdUser] = tx
          .insert(usersSqlite)
          .values({
            id: userId,
            email: params.user.email.trim().toLowerCase(),
            name: params.user.name,
            passwordHash: params.user.passwordHash,
            role: "ADMIN",
            isActive: true,
            storageQuota: -1,
            storageUsed: 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .all();

        if (!createdUser) {
          throw new Error("Failed to insert initial administrator.");
        }

        tx.insert(systemSettingsSqlite)
          .values({
            key: "setup_completed",
            value: JSON.stringify(true),
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: systemSettingsSqlite.key,
            set: { value: JSON.stringify(true), updatedAt: now },
          })
          .run();

        const [createdSession] = tx
          .insert(sessionsSqlite)
          .values({
            id: params.session.id ?? Bun.randomUUIDv7(),
            userId: createdUser.id,
            tokenHash: params.session.tokenHash,
            ipAddress: params.session.ipAddress ?? null,
            userAgent: params.session.userAgent ?? null,
            expiresAt: params.session.expiresAt,
            createdAt: now,
          })
          .returning()
          .all();

        if (!createdSession) {
          throw new Error("Failed to insert initial administrator session.");
        }

        return { ok: true, user: createdUser, session: createdSession };
      });
    },

    async registerUserWithSession(params) {
      const now = Date.now();
      const normalizedEmail = params.user.email.trim().toLowerCase();

      return db.transaction((tx): RegisterUserOutcome => {
        if (params.inviteTokenHash) {
          const updatedInvites = tx
            .update(invitesSqlite)
            .set({ usedCount: sql`${invitesSqlite.usedCount} + 1` })
            .where(
              and(
                eq(invitesSqlite.tokenHash, params.inviteTokenHash),
                eq(invitesSqlite.type, "REGISTRATION_INVITE"),
                gt(invitesSqlite.expiresAt, now),
                lt(invitesSqlite.usedCount, invitesSqlite.maxUses),
              ),
            )
            .returning({ id: invitesSqlite.id })
            .all();

          if (updatedInvites.length === 0) {
            return { ok: false, reason: "INVALID_INVITE_TOKEN" };
          }
        }

        const [existingEmail] = tx
          .select({ id: usersSqlite.id })
          .from(usersSqlite)
          .where(eq(usersSqlite.email, normalizedEmail))
          .limit(1)
          .all();

        if (existingEmail) {
          // Roll back invite consumption if email already exists
          if (params.inviteTokenHash) {
            tx.update(invitesSqlite)
              .set({ usedCount: sql`${invitesSqlite.usedCount} - 1` })
              .where(eq(invitesSqlite.tokenHash, params.inviteTokenHash))
              .run();
          }
          return { ok: false, reason: "EMAIL_ALREADY_EXISTS" };
        }

        const userId = params.user.id ?? Bun.randomUUIDv7();
        const [createdUser] = tx
          .insert(usersSqlite)
          .values({
            id: userId,
            email: normalizedEmail,
            name: params.user.name,
            passwordHash: params.user.passwordHash,
            role: params.user.role,
            isActive: params.user.isActive ?? true,
            storageQuota: params.user.storageQuota,
            storageUsed: 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .all();

        if (!createdUser) {
          throw new Error("Failed to create user record.");
        }

        const [createdSession] = tx
          .insert(sessionsSqlite)
          .values({
            id: params.session.id ?? Bun.randomUUIDv7(),
            userId: createdUser.id,
            tokenHash: params.session.tokenHash,
            ipAddress: params.session.ipAddress ?? null,
            userAgent: params.session.userAgent ?? null,
            expiresAt: params.session.expiresAt,
            createdAt: now,
          })
          .returning()
          .all();

        if (!createdSession) {
          throw new Error("Failed to create user session.");
        }

        return { ok: true, user: createdUser, session: createdSession };
      });
    },

    async tryIncrementStorageUsed(userId, deltaBytes) {
      if (deltaBytes <= 0) return true;
      const now = Date.now();
      const updated = await db
        .update(usersSqlite)
        .set({
          storageUsed: sql`${usersSqlite.storageUsed} + ${deltaBytes}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(usersSqlite.id, userId),
            sql`(${usersSqlite.storageQuota} = -1 OR ${usersSqlite.storageUsed} + ${deltaBytes} <= ${usersSqlite.storageQuota})`,
          ),
        )
        .returning({ id: usersSqlite.id });
      return updated.length > 0;
    },

    async decrementStorageUsed(userId, deltaBytes) {
      if (deltaBytes <= 0) return;
      const now = Date.now();
      await db
        .update(usersSqlite)
        .set({
          storageUsed: sql`CASE WHEN ${usersSqlite.storageUsed} > ${deltaBytes} THEN ${usersSqlite.storageUsed} - ${deltaBytes} ELSE 0 END`,
          updatedAt: now,
        })
        .where(eq(usersSqlite.id, userId));
    },
  };
}

export function createPgUserRepository(db: AnyPgDatabase): UserRepository {
  return {
    async countUsers() {
      const [row] = await db.select({ total: count() }).from(usersPg);
      return row?.total ?? 0;
    },

    async findById(id) {
      const [row] = await db.select().from(usersPg).where(eq(usersPg.id, id)).limit(1);
      return row ?? null;
    },

    async findByEmail(email) {
      const normalized = email.trim().toLowerCase();
      const [row] = await db.select().from(usersPg).where(eq(usersPg.email, normalized)).limit(1);
      return row ?? null;
    },

    async createFirstAdminWithSession(params) {
      const now = Date.now();
      return db.transaction(async (tx): Promise<SetupFirstAdminOutcome> => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('vexel_first_run_setup'))`);
        const [existing] = await tx.select({ total: count() }).from(usersPg);
        if ((existing?.total ?? 0) > 0) {
          return { ok: false, reason: "SETUP_ALREADY_COMPLETED" };
        }

        const userId = params.user.id ?? Bun.randomUUIDv7();
        const [createdUser] = await tx
          .insert(usersPg)
          .values({
            id: userId,
            email: params.user.email.trim().toLowerCase(),
            name: params.user.name,
            passwordHash: params.user.passwordHash,
            role: "ADMIN",
            isActive: true,
            storageQuota: -1,
            storageUsed: 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (!createdUser) {
          throw new Error("Failed to insert initial administrator.");
        }

        await tx
          .insert(systemSettingsPg)
          .values({
            key: "setup_completed",
            value: JSON.stringify(true),
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: systemSettingsPg.key,
            set: { value: JSON.stringify(true), updatedAt: now },
          });

        const [createdSession] = await tx
          .insert(sessionsPg)
          .values({
            id: params.session.id ?? Bun.randomUUIDv7(),
            userId: createdUser.id,
            tokenHash: params.session.tokenHash,
            ipAddress: params.session.ipAddress ?? null,
            userAgent: params.session.userAgent ?? null,
            expiresAt: params.session.expiresAt,
            createdAt: now,
          })
          .returning();

        if (!createdSession) {
          throw new Error("Failed to insert initial administrator session.");
        }

        return { ok: true, user: createdUser, session: createdSession };
      });
    },

    async registerUserWithSession(params) {
      const now = Date.now();
      const normalizedEmail = params.user.email.trim().toLowerCase();

      return db.transaction(async (tx): Promise<RegisterUserOutcome> => {
        const [existingEmail] = await tx
          .select({ id: usersPg.id })
          .from(usersPg)
          .where(eq(usersPg.email, normalizedEmail))
          .limit(1);

        if (existingEmail) {
          return { ok: false, reason: "EMAIL_ALREADY_EXISTS" };
        }

        if (params.inviteTokenHash) {
          const updatedInvites = await tx
            .update(invitesPg)
            .set({ usedCount: sql`${invitesPg.usedCount} + 1` })
            .where(
              and(
                eq(invitesPg.tokenHash, params.inviteTokenHash),
                eq(invitesPg.type, "REGISTRATION_INVITE"),
                gt(invitesPg.expiresAt, now),
                lt(invitesPg.usedCount, invitesPg.maxUses),
              ),
            )
            .returning({ id: invitesPg.id });

          if (updatedInvites.length === 0) {
            return { ok: false, reason: "INVALID_INVITE_TOKEN" };
          }
        }

        const userId = params.user.id ?? Bun.randomUUIDv7();
        const [createdUser] = await tx
          .insert(usersPg)
          .values({
            id: userId,
            email: normalizedEmail,
            name: params.user.name,
            passwordHash: params.user.passwordHash,
            role: params.user.role,
            isActive: params.user.isActive ?? true,
            storageQuota: params.user.storageQuota,
            storageUsed: 0,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (!createdUser) {
          throw new Error("Failed to create user record.");
        }

        const [createdSession] = await tx
          .insert(sessionsPg)
          .values({
            id: params.session.id ?? Bun.randomUUIDv7(),
            userId: createdUser.id,
            tokenHash: params.session.tokenHash,
            ipAddress: params.session.ipAddress ?? null,
            userAgent: params.session.userAgent ?? null,
            expiresAt: params.session.expiresAt,
            createdAt: now,
          })
          .returning();

        if (!createdSession) {
          throw new Error("Failed to create user session.");
        }

        return { ok: true, user: createdUser, session: createdSession };
      });
    },

    async tryIncrementStorageUsed(userId, deltaBytes) {
      if (deltaBytes <= 0) return true;
      const now = Date.now();
      const updated = await db
        .update(usersPg)
        .set({
          storageUsed: sql`${usersPg.storageUsed} + CAST(${deltaBytes} AS BIGINT)`,
          updatedAt: now,
        })
        .where(
          and(
            eq(usersPg.id, userId),
            sql`(${usersPg.storageQuota} = -1 OR ${usersPg.storageUsed} + CAST(${deltaBytes} AS BIGINT) <= ${usersPg.storageQuota})`,
          ),
        )
        .returning({ id: usersPg.id });
      return updated.length > 0;
    },

    async decrementStorageUsed(userId, deltaBytes) {
      if (deltaBytes <= 0) return;
      const now = Date.now();
      await db
        .update(usersPg)
        .set({
          storageUsed: sql`CASE WHEN ${usersPg.storageUsed} > CAST(${deltaBytes} AS BIGINT) THEN ${usersPg.storageUsed} - CAST(${deltaBytes} AS BIGINT) ELSE 0 END`,
          updatedAt: now,
        })
        .where(eq(usersPg.id, userId));
    },
  };
}

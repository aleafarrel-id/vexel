import { and, count, desc, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import {
  invitesSqlite,
  nodesSqlite,
  sessionsSqlite,
  systemSettingsSqlite,
  uploadSessionsSqlite,
  usersSqlite,
} from "../schema/sqlite";
import type { UserRow } from "../schema/types";
import { escapeLikePattern } from "./node.repo.types";
import type {
  DeleteUserAccountOutcome,
  RegisterUserOutcome,
  SetupFirstAdminOutcome,
  UpdateUserAdminOutcome,
  UserRepository,
} from "./user.repo.types";

export function createSqliteUserRepository(db: BunSQLiteDatabase): UserRepository {
  return {
    async countUsers() {
      const [row] = await db.select({ total: count() }).from(usersSqlite);
      return row?.total ?? 0;
    },

    async countActiveAdmins() {
      const [row] = await db
        .select({ total: count() })
        .from(usersSqlite)
        .where(and(eq(usersSqlite.role, "ADMIN"), eq(usersSqlite.isActive, true)));
      return row?.total ?? 0;
    },

    async getAdminStats() {
      const [row] = await db
        .select({
          totalUsers: count(),
          activeUsers: sql<number>`COALESCE(SUM(CASE WHEN ${usersSqlite.isActive} = 1 THEN 1 ELSE 0 END), 0)`,
          totalStorageUsed: sql<number>`COALESCE(SUM(${usersSqlite.storageUsed}), 0)`,
        })
        .from(usersSqlite);
      return {
        totalUsers: Number(row?.totalUsers ?? 0),
        activeUsers: Number(row?.activeUsers ?? 0),
        totalStorageUsed: Number(row?.totalStorageUsed ?? 0),
      };
    },

    async listUsers(params) {
      const search = params.search?.trim().toLowerCase();
      const whereClause =
        search && search.length > 0
          ? (() => {
              const pattern = `%${escapeLikePattern(search)}%`;
              return or(
                sql`LOWER(${usersSqlite.email}) LIKE ${pattern} ESCAPE '\\'`,
                sql`LOWER(${usersSqlite.name}) LIKE ${pattern} ESCAPE '\\'`,
              );
            })()
          : undefined;

      const [countRow] = whereClause
        ? await db.select({ total: count() }).from(usersSqlite).where(whereClause)
        : await db.select({ total: count() }).from(usersSqlite);

      const baseQuery = db.select().from(usersSqlite);
      const users = whereClause
        ? await baseQuery
            .where(whereClause)
            .orderBy(desc(usersSqlite.createdAt), desc(usersSqlite.id))
            .limit(params.limit)
            .offset(params.offset)
        : await baseQuery
            .orderBy(desc(usersSqlite.createdAt), desc(usersSqlite.id))
            .limit(params.limit)
            .offset(params.offset);

      return { users, total: Number(countRow?.total ?? 0) };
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

    async updateUserAdmin(params) {
      const now = params.now ?? Date.now();
      return db.transaction((tx): UpdateUserAdminOutcome => {
        const [target] = tx
          .select()
          .from(usersSqlite)
          .where(eq(usersSqlite.id, params.userId))
          .limit(1)
          .all();
        if (!target) {
          return { ok: false, reason: "NOT_FOUND" };
        }

        const wouldRemoveAdminAccess =
          target.role === "ADMIN" &&
          target.isActive &&
          (params.role === "USER" || params.isActive === false);
        if (wouldRemoveAdminAccess) {
          const [adminRow] = tx
            .select({ total: count() })
            .from(usersSqlite)
            .where(and(eq(usersSqlite.role, "ADMIN"), eq(usersSqlite.isActive, true)))
            .all();
          if ((adminRow?.total ?? 0) <= 1) {
            return { ok: false, reason: "LAST_ACTIVE_ADMIN" };
          }
        }

        const setClause: Partial<typeof usersSqlite.$inferInsert> = { updatedAt: now };
        if (params.role !== undefined) setClause.role = params.role;
        if (params.storageQuota !== undefined) setClause.storageQuota = params.storageQuota;
        if (params.isActive !== undefined) setClause.isActive = params.isActive;

        const [updated] = tx
          .update(usersSqlite)
          .set(setClause)
          .where(eq(usersSqlite.id, params.userId))
          .returning()
          .all();

        if (!updated) return { ok: false, reason: "NOT_FOUND" };

        if (params.isActive === false) {
          tx.delete(sessionsSqlite).where(eq(sessionsSqlite.userId, params.userId)).run();
        }

        return { ok: true, user: updated };
      });
    },

    async updateProfileName(userId, name, now = Date.now()) {
      const [updated] = await db
        .update(usersSqlite)
        .set({ name, updatedAt: now })
        .where(eq(usersSqlite.id, userId))
        .returning();
      return updated ?? null;
    },

    async updatePasswordAndRevokeOtherSessions(params) {
      const now = params.now ?? Date.now();
      return db.transaction((tx): boolean => {
        const updated = tx
          .update(usersSqlite)
          .set({ passwordHash: params.newPasswordHash, updatedAt: now })
          .where(eq(usersSqlite.id, params.userId))
          .returning({ id: usersSqlite.id })
          .all();
        if (updated.length === 0) return false;

        if (params.keepSessionId) {
          tx.delete(sessionsSqlite)
            .where(
              and(
                eq(sessionsSqlite.userId, params.userId),
                ne(sessionsSqlite.id, params.keepSessionId),
              ),
            )
            .run();
        } else {
          tx.delete(sessionsSqlite).where(eq(sessionsSqlite.userId, params.userId)).run();
        }
        return true;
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

    async deleteUserAccount(userId) {
      return db.transaction((tx): DeleteUserAccountOutcome => {
        const [target] = tx
          .select()
          .from(usersSqlite)
          .where(eq(usersSqlite.id, userId))
          .limit(1)
          .all();
        if (!target) {
          return { ok: false, reason: "NOT_FOUND" };
        }

        if (target.role === "ADMIN" && target.isActive) {
          const [adminRow] = tx
            .select({ total: count() })
            .from(usersSqlite)
            .where(and(eq(usersSqlite.role, "ADMIN"), eq(usersSqlite.isActive, true)))
            .all();
          if ((adminRow?.total ?? 0) <= 1) {
            return { ok: false, reason: "LAST_ACTIVE_ADMIN" };
          }
        }

        const ownedNodes = tx
          .select({
            storageKey: nodesSqlite.storageKey,
            thumbnailKey: nodesSqlite.thumbnailKey,
          })
          .from(nodesSqlite)
          .where(eq(nodesSqlite.ownerId, userId))
          .all();

        const storageKeys: string[] = [];
        const thumbnailKeys: string[] = [];
        for (const node of ownedNodes) {
          if (node.storageKey) storageKeys.push(node.storageKey);
          if (node.thumbnailKey) thumbnailKeys.push(node.thumbnailKey);
        }

        const activeUploads = tx
          .select({
            id: uploadSessionsSqlite.id,
            storageKey: uploadSessionsSqlite.storageKey,
            providerUploadId: uploadSessionsSqlite.providerUploadId,
          })
          .from(uploadSessionsSqlite)
          .where(
            and(
              eq(uploadSessionsSqlite.ownerId, userId),
              eq(uploadSessionsSqlite.status, "ACTIVE"),
            ),
          )
          .all();

        tx.delete(usersSqlite).where(eq(usersSqlite.id, userId)).run();

        return {
          ok: true,
          deletedUser: target,
          storageKeys,
          thumbnailKeys,
          activeUploads,
        };
      });
    },
  };
}

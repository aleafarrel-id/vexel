import { and, count, desc, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import {
  invitesPg,
  nodesPg,
  sessionsPg,
  systemSettingsPg,
  uploadSessionsPg,
  usersPg,
} from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import type { UserRow } from "../schema/types";
import { escapeLikePattern } from "./node.repo.types";
import { mapPgSessionRow, mapPgUserRow, toPgDate } from "./pg-mappers";
import type {
  DeleteUserAccountOutcome,
  RegisterUserOutcome,
  SetupFirstAdminOutcome,
  UpdateUserAdminOutcome,
  UserRepository,
} from "./user.repo.types";

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const record = err as { code?: unknown; cause?: unknown };
  if (record.code === "23505") return true;
  if (typeof record.cause === "object" && record.cause !== null) {
    return (record.cause as { code?: unknown }).code === "23505";
  }
  return false;
}

export function createPgUserRepository(db: AnyPgDatabase): UserRepository {
  return {
    async countUsers() {
      const [row] = await db.select({ total: count() }).from(usersPg);
      return row?.total ?? 0;
    },

    async countActiveAdmins() {
      const [row] = await db
        .select({ total: count() })
        .from(usersPg)
        .where(and(eq(usersPg.role, "ADMIN"), eq(usersPg.isActive, true)));
      return row?.total ?? 0;
    },

    async getAdminStats() {
      const [row] = await db
        .select({
          totalUsers: count(),
          activeUsers: sql<number>`COALESCE(SUM(CASE WHEN ${usersPg.isActive} THEN 1 ELSE 0 END), 0)`,
          totalStorageUsed: sql<number>`COALESCE(SUM(${usersPg.storageUsed}), 0)`,
        })
        .from(usersPg);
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
                sql`LOWER(${usersPg.email}) LIKE ${pattern} ESCAPE '\\'`,
                sql`LOWER(${usersPg.name}) LIKE ${pattern} ESCAPE '\\'`,
              );
            })()
          : undefined;

      const [countRow] = whereClause
        ? await db.select({ total: count() }).from(usersPg).where(whereClause)
        : await db.select({ total: count() }).from(usersPg);

      const baseQuery = db.select().from(usersPg);
      const users = whereClause
        ? await baseQuery
            .where(whereClause)
            .orderBy(desc(usersPg.createdAt), desc(usersPg.id))
            .limit(params.limit)
            .offset(params.offset)
        : await baseQuery
            .orderBy(desc(usersPg.createdAt), desc(usersPg.id))
            .limit(params.limit)
            .offset(params.offset);

      return { users: users.map(mapPgUserRow), total: Number(countRow?.total ?? 0) };
    },

    async findById(id) {
      const [row] = await db.select().from(usersPg).where(eq(usersPg.id, id)).limit(1);
      return row ? mapPgUserRow(row) : null;
    },

    async findByEmail(email) {
      const normalized = email.trim().toLowerCase();
      const [row] = await db.select().from(usersPg).where(eq(usersPg.email, normalized)).limit(1);
      return row ? mapPgUserRow(row) : null;
    },

    async createFirstAdminWithSession(params) {
      const nowDate = new Date();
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
            createdAt: nowDate,
            updatedAt: nowDate,
          })
          .returning();

        if (!createdUser) {
          throw new Error("Failed to insert initial administrator.");
        }

        await tx
          .insert(systemSettingsPg)
          .values({
            key: "setup_completed",
            value: true,
            updatedAt: nowDate,
          })
          .onConflictDoUpdate({
            target: systemSettingsPg.key,
            set: { value: true, updatedAt: nowDate },
          });

        const [createdSession] = await tx
          .insert(sessionsPg)
          .values({
            id: params.session.id ?? Bun.randomUUIDv7(),
            userId: createdUser.id,
            tokenHash: params.session.tokenHash,
            ipAddress: params.session.ipAddress ?? null,
            userAgent: params.session.userAgent ?? null,
            expiresAt: toPgDate(params.session.expiresAt),
            createdAt: nowDate,
          })
          .returning();

        if (!createdSession) {
          throw new Error("Failed to insert initial administrator session.");
        }

        return {
          ok: true,
          user: mapPgUserRow(createdUser),
          session: mapPgSessionRow(createdSession),
        };
      });
    },

    async registerUserWithSession(params) {
      const nowDate = new Date();
      const normalizedEmail = params.user.email.trim().toLowerCase();

      try {
        return await db.transaction(async (tx): Promise<RegisterUserOutcome> => {
          // Validate and consume invite token BEFORE checking email existence so
          // unauthenticated callers in INVITE_ONLY mode cannot enumerate registered emails.
          if (params.inviteTokenHash) {
            const updatedInvites = await tx
              .update(invitesPg)
              .set({ usedCount: sql`${invitesPg.usedCount} + 1` })
              .where(
                and(
                  eq(invitesPg.tokenHash, params.inviteTokenHash),
                  eq(invitesPg.type, "REGISTRATION_INVITE"),
                  gt(invitesPg.expiresAt, nowDate),
                  lt(invitesPg.usedCount, invitesPg.maxUses),
                ),
              )
              .returning({ id: invitesPg.id });

            if (updatedInvites.length === 0) {
              return { ok: false, reason: "INVALID_INVITE_TOKEN" };
            }
          }

          const [existingEmail] = await tx
            .select({ id: usersPg.id })
            .from(usersPg)
            .where(eq(usersPg.email, normalizedEmail))
            .limit(1);

          if (existingEmail) {
            if (params.inviteTokenHash) {
              await tx
                .update(invitesPg)
                .set({ usedCount: sql`${invitesPg.usedCount} - 1` })
                .where(eq(invitesPg.tokenHash, params.inviteTokenHash));
            }
            return { ok: false, reason: "EMAIL_ALREADY_EXISTS" };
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
              createdAt: nowDate,
              updatedAt: nowDate,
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
              expiresAt: toPgDate(params.session.expiresAt),
              createdAt: nowDate,
            })
            .returning();

          if (!createdSession) {
            throw new Error("Failed to create user session.");
          }

          return {
            ok: true,
            user: mapPgUserRow(createdUser),
            session: mapPgSessionRow(createdSession),
          };
        });
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          return { ok: false, reason: "EMAIL_ALREADY_EXISTS" };
        }
        throw err;
      }
    },

    async updateUserAdmin(params) {
      const nowDate = toPgDate(params.now ?? Date.now());
      return db.transaction(async (tx): Promise<UpdateUserAdminOutcome> => {
        // Serialize admin roster mutations across concurrent transactions/replicas.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('vexel_admin_roster'))`);

        const [target] = await tx
          .select()
          .from(usersPg)
          .where(eq(usersPg.id, params.userId))
          .limit(1);
        if (!target) {
          return { ok: false, reason: "NOT_FOUND" };
        }

        const wouldRemoveAdminAccess =
          target.role === "ADMIN" &&
          target.isActive &&
          (params.role === "USER" || params.isActive === false);
        if (wouldRemoveAdminAccess) {
          const [adminRow] = await tx
            .select({ total: count() })
            .from(usersPg)
            .where(and(eq(usersPg.role, "ADMIN"), eq(usersPg.isActive, true)));
          if (Number(adminRow?.total ?? 0) <= 1) {
            return { ok: false, reason: "LAST_ACTIVE_ADMIN" };
          }
        }

        const setClause: Partial<typeof usersPg.$inferInsert> = { updatedAt: nowDate };
        if (params.role !== undefined) setClause.role = params.role;
        if (params.storageQuota !== undefined) setClause.storageQuota = params.storageQuota;
        if (params.isActive !== undefined) setClause.isActive = params.isActive;

        const [updated] = await tx
          .update(usersPg)
          .set(setClause)
          .where(eq(usersPg.id, params.userId))
          .returning();

        if (!updated) return { ok: false, reason: "NOT_FOUND" };

        if (params.isActive === false) {
          await tx.delete(sessionsPg).where(eq(sessionsPg.userId, params.userId));
        }

        return { ok: true, user: mapPgUserRow(updated) };
      });
    },

    async updateProfileName(userId, name, now = Date.now()) {
      const [updated] = await db
        .update(usersPg)
        .set({ name, updatedAt: toPgDate(now) })
        .where(eq(usersPg.id, userId))
        .returning();
      return updated ? mapPgUserRow(updated) : null;
    },

    async updatePasswordAndRevokeOtherSessions(params) {
      const nowDate = toPgDate(params.now ?? Date.now());
      return db.transaction(async (tx): Promise<boolean> => {
        const updated = await tx
          .update(usersPg)
          .set({ passwordHash: params.newPasswordHash, updatedAt: nowDate })
          .where(eq(usersPg.id, params.userId))
          .returning({ id: usersPg.id });
        if (updated.length === 0) return false;

        if (params.keepSessionId) {
          await tx
            .delete(sessionsPg)
            .where(
              and(eq(sessionsPg.userId, params.userId), ne(sessionsPg.id, params.keepSessionId)),
            );
        } else {
          await tx.delete(sessionsPg).where(eq(sessionsPg.userId, params.userId));
        }
        return true;
      });
    },

    async tryIncrementStorageUsed(userId, deltaBytes) {
      if (deltaBytes <= 0) return true;
      const nowDate = new Date();
      const updated = await db
        .update(usersPg)
        .set({
          storageUsed: sql`${usersPg.storageUsed} + CAST(${deltaBytes} AS BIGINT)`,
          updatedAt: nowDate,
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
      const nowDate = new Date();
      await db
        .update(usersPg)
        .set({
          storageUsed: sql`CASE WHEN ${usersPg.storageUsed} > CAST(${deltaBytes} AS BIGINT) THEN ${usersPg.storageUsed} - CAST(${deltaBytes} AS BIGINT) ELSE 0 END`,
          updatedAt: nowDate,
        })
        .where(eq(usersPg.id, userId));
    },

    async deleteUserAccount(userId) {
      return db.transaction(async (tx): Promise<DeleteUserAccountOutcome> => {
        // Serialize admin roster mutations across concurrent transactions/replicas.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('vexel_admin_roster'))`);

        const [target] = await tx.select().from(usersPg).where(eq(usersPg.id, userId)).limit(1);
        if (!target) {
          return { ok: false, reason: "NOT_FOUND" };
        }

        if (target.role === "ADMIN" && target.isActive) {
          const [adminRow] = await tx
            .select({ total: count() })
            .from(usersPg)
            .where(and(eq(usersPg.role, "ADMIN"), eq(usersPg.isActive, true)));
          if (Number(adminRow?.total ?? 0) <= 1) {
            return { ok: false, reason: "LAST_ACTIVE_ADMIN" };
          }
        }

        const ownedNodes = await tx
          .select({
            storageKey: nodesPg.storageKey,
            thumbnailKey: nodesPg.thumbnailKey,
          })
          .from(nodesPg)
          .where(eq(nodesPg.ownerId, userId));

        const storageKeys: string[] = [];
        const thumbnailKeys: string[] = [];
        for (const node of ownedNodes) {
          if (node.storageKey) storageKeys.push(node.storageKey);
          if (node.thumbnailKey) thumbnailKeys.push(node.thumbnailKey);
        }

        const activeUploads = await tx
          .select({
            id: uploadSessionsPg.id,
            storageKey: uploadSessionsPg.storageKey,
            providerUploadId: uploadSessionsPg.providerUploadId,
          })
          .from(uploadSessionsPg)
          .where(and(eq(uploadSessionsPg.ownerId, userId), eq(uploadSessionsPg.status, "ACTIVE")));

        await tx.delete(usersPg).where(eq(usersPg.id, userId));

        return {
          ok: true,
          deletedUser: mapPgUserRow(target),
          storageKeys,
          thumbnailKeys,
          activeUploads,
        };
      });
    },
  };
}

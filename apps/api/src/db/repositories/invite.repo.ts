import type { InviteType } from "@vexel/shared";
import { and, desc, eq, gt, lt, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { invitesPg, sessionsPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { invitesSqlite, sessionsSqlite, usersSqlite } from "../schema/sqlite";
import type { InviteRow, NewInviteInput } from "../schema/types";
import { mapPgInviteRow, toPgDate } from "./pg-mappers";

export type ConsumePasswordResetOutcome =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: "INVALID_INVITE_TOKEN" };

export interface InviteRepository {
  create(input: NewInviteInput): Promise<InviteRow>;
  findByTokenHash(tokenHash: string): Promise<InviteRow | null>;
  listByType(type: InviteType): Promise<InviteRow[]>;
  deleteById(id: string): Promise<boolean>;
  consumePasswordReset(params: {
    tokenHash: string;
    newPasswordHash: string;
    now?: number;
  }): Promise<ConsumePasswordResetOutcome>;
  deleteExpired(now?: number): Promise<number>;
}

export function createSqliteInviteRepository(db: BunSQLiteDatabase): InviteRepository {
  return {
    async create(input) {
      const [created] = await db
        .insert(invitesSqlite)
        .values({
          id: input.id ?? Bun.randomUUIDv7(),
          tokenHash: input.tokenHash,
          type: input.type,
          targetUserId: input.targetUserId ?? null,
          createdBy: input.createdBy,
          maxUses: input.maxUses ?? 1,
          usedCount: 0,
          expiresAt: input.expiresAt,
          createdAt: input.createdAt ?? Date.now(),
        })
        .returning();
      if (!created) {
        throw new Error("Failed to create invite token.");
      }
      return created;
    },

    async findByTokenHash(tokenHash) {
      const [row] = await db
        .select()
        .from(invitesSqlite)
        .where(eq(invitesSqlite.tokenHash, tokenHash))
        .limit(1);
      return row ?? null;
    },

    async listByType(type) {
      return db
        .select()
        .from(invitesSqlite)
        .where(eq(invitesSqlite.type, type))
        .orderBy(desc(invitesSqlite.createdAt), desc(invitesSqlite.id));
    },

    async deleteById(id) {
      const deleted = await db
        .delete(invitesSqlite)
        .where(eq(invitesSqlite.id, id))
        .returning({ id: invitesSqlite.id });
      return deleted.length > 0;
    },

    async consumePasswordReset(params) {
      const now = params.now ?? Date.now();
      return db.transaction((tx): ConsumePasswordResetOutcome => {
        const [consumed] = tx
          .update(invitesSqlite)
          .set({ usedCount: sql`${invitesSqlite.usedCount} + 1` })
          .where(
            and(
              eq(invitesSqlite.tokenHash, params.tokenHash),
              eq(invitesSqlite.type, "PASSWORD_RESET"),
              gt(invitesSqlite.expiresAt, now),
              lt(invitesSqlite.usedCount, invitesSqlite.maxUses),
              sql`EXISTS (SELECT 1 FROM ${usersSqlite} WHERE ${usersSqlite.id} = ${invitesSqlite.targetUserId} AND ${usersSqlite.isActive} = 1)`,
            ),
          )
          .returning()
          .all();

        if (!consumed || !consumed.targetUserId) {
          return { ok: false, reason: "INVALID_INVITE_TOKEN" };
        }

        const updatedUsers = tx
          .update(usersSqlite)
          .set({
            passwordHash: params.newPasswordHash,
            updatedAt: now,
          })
          .where(and(eq(usersSqlite.id, consumed.targetUserId), eq(usersSqlite.isActive, true)))
          .returning({ id: usersSqlite.id })
          .all();

        if (updatedUsers.length === 0) {
          return { ok: false, reason: "INVALID_INVITE_TOKEN" };
        }

        tx.delete(sessionsSqlite).where(eq(sessionsSqlite.userId, consumed.targetUserId)).run();

        return { ok: true, userId: consumed.targetUserId };
      });
    },

    async deleteExpired(now = Date.now()) {
      const deleted = await db
        .delete(invitesSqlite)
        .where(lt(invitesSqlite.expiresAt, now))
        .returning({ id: invitesSqlite.id });
      return deleted.length;
    },
  };
}

export function createPgInviteRepository(db: AnyPgDatabase): InviteRepository {
  return {
    async create(input) {
      const [created] = await db
        .insert(invitesPg)
        .values({
          id: input.id ?? Bun.randomUUIDv7(),
          tokenHash: input.tokenHash,
          type: input.type,
          targetUserId: input.targetUserId ?? null,
          createdBy: input.createdBy,
          maxUses: input.maxUses ?? 1,
          usedCount: 0,
          expiresAt: toPgDate(input.expiresAt),
          createdAt: toPgDate(input.createdAt ?? Date.now()),
        })
        .returning();
      if (!created) {
        throw new Error("Failed to create invite token.");
      }
      return mapPgInviteRow(created);
    },

    async findByTokenHash(tokenHash) {
      const [row] = await db
        .select()
        .from(invitesPg)
        .where(eq(invitesPg.tokenHash, tokenHash))
        .limit(1);
      return row ? mapPgInviteRow(row) : null;
    },

    async listByType(type) {
      const rows = await db
        .select()
        .from(invitesPg)
        .where(eq(invitesPg.type, type))
        .orderBy(desc(invitesPg.createdAt), desc(invitesPg.id));
      return rows.map(mapPgInviteRow);
    },

    async deleteById(id) {
      const deleted = await db
        .delete(invitesPg)
        .where(eq(invitesPg.id, id))
        .returning({ id: invitesPg.id });
      return deleted.length > 0;
    },

    async consumePasswordReset(params) {
      const nowDate = toPgDate(params.now ?? Date.now());
      return db.transaction(async (tx): Promise<ConsumePasswordResetOutcome> => {
        const [consumed] = await tx
          .update(invitesPg)
          .set({ usedCount: sql`${invitesPg.usedCount} + 1` })
          .where(
            and(
              eq(invitesPg.tokenHash, params.tokenHash),
              eq(invitesPg.type, "PASSWORD_RESET"),
              gt(invitesPg.expiresAt, nowDate),
              lt(invitesPg.usedCount, invitesPg.maxUses),
              sql`EXISTS (SELECT 1 FROM ${usersPg} WHERE ${usersPg.id} = ${invitesPg.targetUserId} AND ${usersPg.isActive} = true)`,
            ),
          )
          .returning();

        if (!consumed || !consumed.targetUserId) {
          return { ok: false, reason: "INVALID_INVITE_TOKEN" };
        }

        const updatedUsers = await tx
          .update(usersPg)
          .set({
            passwordHash: params.newPasswordHash,
            updatedAt: nowDate,
          })
          .where(and(eq(usersPg.id, consumed.targetUserId), eq(usersPg.isActive, true)))
          .returning({ id: usersPg.id });

        if (updatedUsers.length === 0) {
          return { ok: false, reason: "INVALID_INVITE_TOKEN" };
        }

        await tx.delete(sessionsPg).where(eq(sessionsPg.userId, consumed.targetUserId));

        return { ok: true, userId: consumed.targetUserId };
      });
    },

    async deleteExpired(now = Date.now()) {
      const deleted = await db
        .delete(invitesPg)
        .where(lt(invitesPg.expiresAt, toPgDate(now)))
        .returning({ id: invitesPg.id });
      return deleted.length;
    },
  };
}

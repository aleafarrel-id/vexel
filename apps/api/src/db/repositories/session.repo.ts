import { and, eq, gt, lt } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { sessionsPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { sessionsSqlite, usersSqlite } from "../schema/sqlite";
import type { NewSessionInput, SessionRow, UserRow } from "../schema/types";
import { mapPgSessionRow, mapPgUserRow, toPgDate } from "./pg-mappers";

export interface AuthenticatedSessionResult {
  readonly session: SessionRow;
  readonly user: UserRow;
}

export interface SessionRepository {
  create(input: NewSessionInput): Promise<SessionRow>;
  findValidSessionWithUser(
    tokenHash: string,
    now?: number,
  ): Promise<AuthenticatedSessionResult | null>;
  deleteByTokenHash(tokenHash: string): Promise<void>;
  deleteAllForUser(userId: string): Promise<void>;
  deleteExpired(now?: number): Promise<number>;
}

export function createSqliteSessionRepository(db: BunSQLiteDatabase): SessionRepository {
  return {
    async create(input) {
      const [created] = await db
        .insert(sessionsSqlite)
        .values({
          id: input.id ?? Bun.randomUUIDv7(),
          userId: input.userId,
          tokenHash: input.tokenHash,
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
          expiresAt: input.expiresAt,
          createdAt: input.createdAt ?? Date.now(),
        })
        .returning();
      if (!created) {
        throw new Error("Failed to insert session.");
      }
      return created;
    },

    async findValidSessionWithUser(tokenHash, now = Date.now()) {
      const [row] = await db
        .select({
          session: sessionsSqlite,
          user: usersSqlite,
        })
        .from(sessionsSqlite)
        .innerJoin(usersSqlite, eq(sessionsSqlite.userId, usersSqlite.id))
        .where(and(eq(sessionsSqlite.tokenHash, tokenHash), gt(sessionsSqlite.expiresAt, now)))
        .limit(1);

      return row ?? null;
    },

    async deleteByTokenHash(tokenHash) {
      await db.delete(sessionsSqlite).where(eq(sessionsSqlite.tokenHash, tokenHash));
    },

    async deleteAllForUser(userId) {
      await db.delete(sessionsSqlite).where(eq(sessionsSqlite.userId, userId));
    },

    async deleteExpired(now = Date.now()) {
      const deleted = await db
        .delete(sessionsSqlite)
        .where(lt(sessionsSqlite.expiresAt, now))
        .returning({ id: sessionsSqlite.id });
      return deleted.length;
    },
  };
}

export function createPgSessionRepository(db: AnyPgDatabase): SessionRepository {
  return {
    async create(input) {
      const [created] = await db
        .insert(sessionsPg)
        .values({
          id: input.id ?? Bun.randomUUIDv7(),
          userId: input.userId,
          tokenHash: input.tokenHash,
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
          expiresAt: toPgDate(input.expiresAt),
          createdAt: toPgDate(input.createdAt ?? Date.now()),
        })
        .returning();
      if (!created) {
        throw new Error("Failed to insert session.");
      }
      return mapPgSessionRow(created);
    },

    async findValidSessionWithUser(tokenHash, now = Date.now()) {
      const [row] = await db
        .select({
          session: sessionsPg,
          user: usersPg,
        })
        .from(sessionsPg)
        .innerJoin(usersPg, eq(sessionsPg.userId, usersPg.id))
        .where(and(eq(sessionsPg.tokenHash, tokenHash), gt(sessionsPg.expiresAt, toPgDate(now))))
        .limit(1);

      if (!row) return null;
      return {
        session: mapPgSessionRow(row.session),
        user: mapPgUserRow(row.user),
      };
    },

    async deleteByTokenHash(tokenHash) {
      await db.delete(sessionsPg).where(eq(sessionsPg.tokenHash, tokenHash));
    },

    async deleteAllForUser(userId) {
      await db.delete(sessionsPg).where(eq(sessionsPg.userId, userId));
    },

    async deleteExpired(now = Date.now()) {
      const deleted = await db
        .delete(sessionsPg)
        .where(lt(sessionsPg.expiresAt, toPgDate(now)))
        .returning({ id: sessionsPg.id });
      return deleted.length;
    },
  };
}

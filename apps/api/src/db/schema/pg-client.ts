import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

/**
 * Shared Drizzle PostgreSQL database contract accepted by all PG repositories.
 * Satisfied by both `drizzle-orm/postgres-js` (production) and `drizzle-orm/pglite` (in-process PG tests).
 */
export type AnyPgDatabase = PgDatabase<PgQueryResultHKT, Record<string, never>>;

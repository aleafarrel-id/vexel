import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema/sqlite.ts",
  out: "./src/db/migrations/sqlite",
  dbCredentials: {
    url: process.env.SQLITE_PATH ?? "./data/db/vexel.sqlite",
  },
  strict: true,
});

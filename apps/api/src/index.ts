import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serveStatic } from "hono/bun";
import pino from "pino";
import { createApp } from "./app";
import { parseEnv } from "./config/env";
import { initializeDatabase } from "./db";
import { createStorageAdapter } from "./storage/factory";

const env = parseEnv();
const logger = pino({
  level: env.NODE_ENV === "production" ? "info" : "debug",
});

const db = await initializeDatabase(env);
const storage = createStorageAdapter(env);
const { app } = createApp({ env, db, storage, logger });

// Single-container production static serving (Vite SPA build in ./public)
const publicDir = resolve(process.cwd(), "public");
if (existsSync(publicDir)) {
  app.use("/*", serveStatic({ root: "./public" }));
  app.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api/") || c.req.path === "/api") {
      return next();
    }
    const indexFile = Bun.file(resolve(publicDir, "index.html"));
    if (await indexFile.exists()) {
      return new Response(indexFile, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return next();
  });
}

const server = Bun.serve({
  hostname: env.HOST,
  port: env.PORT,
  fetch: app.fetch,
});

logger.info(
  {
    host: env.HOST,
    port: server.port,
    dbDriver: env.DB_DRIVER,
    storageDriver: env.STORAGE_DRIVER,
  },
  "Vexel API server listening",
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down Vexel server gracefully");
  await server.stop();
  await db.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

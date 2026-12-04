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
const { app, thumbnailService, housekeepingJob } = createApp({ env, db, storage, logger });

// Single-container production static serving (supports STATIC_DIR, ./public, or ./apps/web/dist)
const candidateStaticDirs = [
  ...(env.STATIC_DIR ? [resolve(env.STATIC_DIR)] : []),
  resolve(process.cwd(), "public"),
  resolve(process.cwd(), "apps", "web", "dist"),
  resolve(import.meta.dir, "..", "..", "web", "dist"),
];
const publicDir = candidateStaticDirs.find((dir) => existsSync(resolve(dir, "index.html")));

if (publicDir) {
  app.use("/*", async (c, next) => {
    await next();
    if (c.res.status !== 200 || c.res.headers.has("Cache-Control")) return;
    if (c.req.path.startsWith("/assets/")) {
      c.res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
    } else if (
      c.req.path === "/" ||
      c.req.path === "/index.html" ||
      c.res.headers.get("Content-Type")?.toLowerCase().startsWith("text/html")
    ) {
      c.res.headers.set("Cache-Control", "no-cache");
    }
  });
  app.use("/*", serveStatic({ root: publicDir }));
  app.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api/") || c.req.path === "/api") {
      return next();
    }
    const indexFile = Bun.file(resolve(publicDir, "index.html"));
    if (await indexFile.exists()) {
      return new Response(indexFile, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }
    return next();
  });
}

const server = Bun.serve({
  hostname: env.HOST,
  port: env.PORT,
  // Prevent premature connection drops during slow chunked uploads, ZIP streaming, or Range seeks
  idleTimeout: 120,
  fetch: app.fetch,
});

housekeepingJob.start({ initialDelayMs: 10_000 });
void thumbnailService.recoverPendingJobs().catch((err: unknown) => {
  logger.warn({ err }, "Failed to recover pending thumbnail jobs on startup");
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
  housekeepingJob.stop();
  await server.stop();
  await thumbnailService.stop();
  await db.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

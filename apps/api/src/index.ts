import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serveStatic } from "hono/bun";
import pino from "pino";
import { createApp } from "./app";
import { parseEnv } from "./config/env";
import { hasExplicitAppSecret } from "./config/secret";
import { initializeDatabase } from "./db";
import { MAX_BACKUP_UPLOAD_BYTES, applyStagedSqliteRestore } from "./db/sqlite-backup";
import { createStorageAdapter } from "./storage/factory";

const env = parseEnv();
const instanceId = Bun.randomUUIDv7();
const logger = pino({
  level: env.LOG_LEVEL,
  base: { instanceId },
  timestamp: pino.stdTimeFunctions.isoTime,
});

const db = await initializeDatabase(env, logger);
const storage = createStorageAdapter(env);
const { app, markDraining, thumbnailService, archiveInspector, housekeepingJob } = createApp({
  env,
  db,
  storage,
  logger,
  instanceId,
  onRestoreRestart: () => {
    setTimeout(() => {
      void shutdown("RESTORE");
    }, 200);
  },
});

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
  // Match SqliteBackupManager's 512 MiB cap so large backup uploads reach Hono's structured 413 handler
  maxRequestBodySize: MAX_BACKUP_UPLOAD_BYTES + 1024 * 1024,
  fetch: app.fetch,
});

if ((env.DB_DRIVER === "postgres" || env.STORAGE_DRIVER === "s3") && !hasExplicitAppSecret(env)) {
  logger.warn(
    { dbDriver: env.DB_DRIVER, storageDriver: env.STORAGE_DRIVER },
    "APP_SECRET is not explicitly configured via environment variable; falling back to local secret file. Multi-container deployments MUST set an identical APP_SECRET (>=32 chars) across all replicas.",
  );
}

if (env.DB_DRIVER === "postgres" && (env.STORAGE_DRIVER === "local" || !env.S3_DIRECT_TRANSFER)) {
  logger.warn(
    {
      dbDriver: env.DB_DRIVER,
      storageDriver: env.STORAGE_DRIVER,
      s3DirectTransfer: env.S3_DIRECT_TRANSFER,
    },
    "Multi-container cloud deployments with PostgreSQL require STORAGE_DRIVER=s3 and S3_DIRECT_TRANSFER=true so all replicas share object storage and bypass container bandwidth for direct transfers.",
  );
}

// Startup orphan sweep for any container-local RAR staging files left after SIGKILL/OOMKill
void archiveInspector.sweepOrphanTempFiles().catch((err: unknown) => {
  logger.warn({ err }, "Failed to sweep orphaned archive temp files on startup");
});

if (!archiveInspector.hasRarBinary()) {
  logger.info(
    { rarBin: env.ARCHIVE_RAR_BIN ?? "7zz/7z" },
    "Neither 7zz nor 7z binary found on host; ZIP preview is active, RAR preview will stay unavailable until 7zz is installed.",
  );
}

if (env.ENABLE_WORKERS) {
  housekeepingJob.start({ initialDelayMs: 10_000 });
  void thumbnailService.recoverPendingJobs().catch((err: unknown) => {
    logger.warn({ err }, "Failed to recover pending thumbnail jobs on startup");
  });
} else {
  // Prevent API-only replicas from running background sharp thumbnail jobs on upload
  void thumbnailService.stop();
  logger.info(
    "Background workers disabled (ENABLE_WORKERS=false); running in API-only replica mode",
  );
}

logger.info(
  {
    host: env.HOST,
    port: server.port,
    dbDriver: env.DB_DRIVER,
    storageDriver: env.STORAGE_DRIVER,
    enableWorkers: env.ENABLE_WORKERS,
    thumbnailCacheMaxMb: env.THUMBNAIL_CACHE_MAX_MB,
    trustProxy: env.TRUST_PROXY,
    trustCloudflare: env.TRUST_CLOUDFLARE,
  },
  "Vexel API server listening",
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const startedAt = Date.now();
  const forceExitTimer = setTimeout(() => {
    logger.error(
      { signal, timeoutMs: env.SHUTDOWN_TIMEOUT_MS },
      "Graceful shutdown timed out; forcing exit",
    );
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  if (typeof forceExitTimer.unref === "function") {
    forceExitTimer.unref();
  }

  logger.info(
    { signal, timeoutMs: env.SHUTDOWN_TIMEOUT_MS },
    "Draining traffic and shutting down Vexel server gracefully",
  );

  // 1. Mark draining immediately so GET /api/health/ready returns 503 and abort long-lived archive streams
  markDraining();
  archiveInspector.abortAll();

  // 2. Stop accepting new HTTP connections; bound drain grace so active download/video streams
  // never stall restore shutdown into forceExitTimer before db.close() & applyStagedSqliteRestore().
  const httpDrainGraceMs = signal === "RESTORE" ? 2_000 : 5_000;
  let drainTimer: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    server.stop(),
    new Promise<void>((resolveRace) => {
      drainTimer = setTimeout(() => {
        void server.stop(true);
        resolveRace();
      }, httpDrainGraceMs);
    }),
  ]);
  if (drainTimer) clearTimeout(drainTimer);

  // 3. Stop housekeeping scheduler and drain in-flight housekeeping & thumbnail jobs
  const remainingWorkerTimeout = Math.max(
    1000,
    env.SHUTDOWN_TIMEOUT_MS - (Date.now() - startedAt) - 3000,
  );
  await Promise.all([
    housekeepingJob.stop(remainingWorkerTimeout),
    thumbnailService.stop(remainingWorkerTimeout),
  ]);

  // 4. Release any job_locks leases still held by this instance
  await db.repos.jobLocks.releaseAllForInstance(instanceId).catch((err: unknown) => {
    logger.warn({ err }, "Failed to release job_locks leases during shutdown");
  });

  // 5. Checkpoint SQLite WAL (truncate) / close Postgres pool cleanly
  await db.close();

  // 6. Apply any staged SQLite restore atomically now that all DB handles are closed
  if (env.DB_DRIVER === "sqlite" && env.SQLITE_PATH !== ":memory:") {
    try {
      applyStagedSqliteRestore(resolve(env.SQLITE_PATH), logger);
    } catch (err: unknown) {
      logger.error(
        { err, signal },
        "Failed to apply staged SQLite restore during shutdown; boot-time recovery will retry",
      );
      clearTimeout(forceExitTimer);
      process.exit(1);
    }
  }

  clearTimeout(forceExitTimer);
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

import { Hono } from "hono";
import { cors } from "hono/cors";
import pino, { type Logger } from "pino";
import type { AppEnv } from "./config/env";
import { resolveAppSecret } from "./config/secret";
import type { DatabaseContext } from "./db";
import { HousekeepingJob } from "./jobs/housekeeping.job";
import { MetricsRegistry } from "./lib/metrics";
import { createCompressionMiddleware } from "./middleware/compress.middleware";
import { createCsrfMiddleware } from "./middleware/csrf.middleware";
import {
  createErrorHandler,
  createSecurityHeadersMiddleware,
  notFoundHandler,
} from "./middleware/error.middleware";
import { createObservabilityMiddleware } from "./middleware/observability.middleware";
import { SlidingWindowRateLimiter } from "./middleware/rate-limit.middleware";
import { createAdminRoutes } from "./routes/admin.route";
import { createAuthRoutes } from "./routes/auth.route";
import { createNodesRoutes } from "./routes/nodes.route";
import { createSharesRoutes } from "./routes/shares.route";
import { createSystemRoutes } from "./routes/system.route";
import { createUploadsRoutes } from "./routes/uploads.route";
import { AdminService } from "./services/admin.service";
import { ArchiveInspectorService } from "./services/archive-inspector.service";
import { AuthService } from "./services/auth.service";
import { NodeService } from "./services/node.service";
import { ShareService } from "./services/share.service";
import { ThumbnailService } from "./services/thumbnail.service";
import { UploadService } from "./services/upload.service";
import type { StorageAdapter } from "./storage/adapter";
import { ThumbnailCache } from "./storage/thumbnail-cache";
import type { HonoAppBindings } from "./types/context";

export interface AppDependencies {
  readonly env: AppEnv;
  readonly db: DatabaseContext;
  readonly storage: StorageAdapter;
  readonly logger?: Logger | undefined;
  readonly rateLimiter?: SlidingWindowRateLimiter | undefined;
  readonly instanceId?: string | undefined;
  readonly isDraining?: (() => boolean) | undefined;
  readonly onRestoreRestart?: (() => void) | undefined;
}

export function createApp(deps: AppDependencies) {
  const instanceId = deps.instanceId ?? Bun.randomUUIDv7();
  const logger = deps.logger
    ? typeof deps.logger.bindings === "function" && deps.logger.bindings().instanceId
      ? deps.logger
      : typeof deps.logger.child === "function"
        ? deps.logger.child({ instanceId })
        : deps.logger
    : pino({
        level: deps.env.NODE_ENV === "test" ? "silent" : deps.env.LOG_LEVEL,
        base: { instanceId },
        timestamp: pino.stdTimeFunctions.isoTime,
      });

  const metrics = new MetricsRegistry();

  let internalDraining = false;
  const isDraining = () => internalDraining || Boolean(deps.isDraining?.());
  const markDraining = () => {
    internalDraining = true;
  };

  // Ensure persistent HMAC secret is initialized in <DATA_DIR>/config/secret.key
  const appSecret = resolveAppSecret(deps.env);

  // Isolate rate-limiter bucket maps by route family so unauthenticated public-share
  // token spraying can never evict auth/setup/API or share-unlock brute-force counters.
  const authRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter();
  const shareRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter();
  const shareUnlockRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter();
  const apiRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter();
  const thumbnailCache = new ThumbnailCache({
    maxBytes: deps.env.THUMBNAIL_CACHE_MAX_MB * 1024 * 1024,
  });
  const thumbnailService = new ThumbnailService({
    repos: deps.db.repos,
    storage: deps.storage,
    logger,
    maxConcurrency: deps.env.MAX_THUMBNAIL_CONCURRENCY,
    cache: thumbnailCache,
  });
  const archiveInspector = new ArchiveInspectorService(deps.storage, {
    limits: {
      maxCentralDirBytes: deps.env.ARCHIVE_MAX_CENTRAL_DIR_BYTES,
      maxEntries: deps.env.ARCHIVE_MAX_ENTRIES,
      maxExtractBytes: deps.env.ARCHIVE_MAX_EXTRACT_BYTES,
      maxCompressionRatio: deps.env.ARCHIVE_MAX_COMPRESSION_RATIO,
    },
    zipConcurrency: deps.env.ARCHIVE_ZIP_CONCURRENCY,
    zipMaxQueue: deps.env.ARCHIVE_ZIP_MAX_QUEUE,
    rarConcurrency: deps.env.ARCHIVE_RAR_CONCURRENCY,
    rarMaxQueue: deps.env.ARCHIVE_RAR_MAX_QUEUE,
    cacheMaxBytes: deps.env.ARCHIVE_CACHE_MAX_MB * 1024 * 1024,
    rarEnabled: deps.env.ARCHIVE_RAR_ENABLED,
    maxRarBytes: deps.env.ARCHIVE_RAR_MAX_BYTES,
    tempTotalMaxBytes: deps.env.ARCHIVE_TEMP_TOTAL_MAX_BYTES,
    tempDir: deps.env.ARCHIVE_TEMP_DIR,
    rarBinaryPath: deps.env.ARCHIVE_RAR_BIN,
    instanceId,
    listTimeoutMs: deps.env.ARCHIVE_LIST_TIMEOUT_MS,
    extractTimeoutMs: deps.env.ARCHIVE_EXTRACT_TIMEOUT_MS,
  });
  const housekeepingJob = new HousekeepingJob({
    repos: deps.db.repos,
    storage: deps.storage,
    logger,
    trashRetentionDays: deps.env.TRASH_RETENTION_DAYS,
    instanceId,
    thumbnailService,
    thumbnailCache,
    backupDatabase: deps.db.backup
      ? (options) => deps.db.backup?.(options) ?? Promise.resolve(null)
      : undefined,
    sweepArchiveTempFiles: () => archiveInspector.sweepOrphanTempFiles(),
  });

  const authService = new AuthService(deps.db.repos, {
    storage: deps.storage,
    thumbnailCache,
    logger,
  });
  const nodeService = new NodeService(
    deps.db.repos,
    deps.storage,
    thumbnailService,
    thumbnailCache,
    archiveInspector,
    logger,
  );
  const shareService = new ShareService(
    deps.db.repos,
    deps.storage,
    appSecret,
    thumbnailCache,
    archiveInspector,
  );
  const uploadService = new UploadService(deps.db.repos, deps.storage, thumbnailService);
  const adminService = new AdminService({
    env: deps.env,
    db: deps.db,
    storage: deps.storage,
    thumbnailService,
    thumbnailCache,
    archiveInspector,
    logger,
  });

  const baseApp = new Hono<HonoAppBindings>();

  baseApp.use("*", createSecurityHeadersMiddleware(deps.env));
  baseApp.use("*", createCompressionMiddleware());
  baseApp.use(
    "/api/*",
    createObservabilityMiddleware({
      env: deps.env,
      logger,
      metrics,
    }),
  );

  // Build the allowed-origin set from FRONTEND_URL + any extra ALLOWED_ORIGINS.
  // We reflect the matched origin back (instead of a wildcard) so credentials work
  // across multiple trusted domains (e.g. reverse-proxy aliases, Tailscale domains).
  const allowedOrigins = new Set<string>();
  if (deps.env.FRONTEND_URL) {
    allowedOrigins.add(new URL(deps.env.FRONTEND_URL).origin);
  }
  if (deps.env.ALLOWED_ORIGINS) {
    for (const raw of deps.env.ALLOWED_ORIGINS.split(",")) {
      try {
        allowedOrigins.add(new URL(raw.trim()).origin);
      } catch {
        // skip malformed entries
      }
    }
  }
  if (allowedOrigins.size > 0) {
    baseApp.use(
      "/api/*",
      cors({
        origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
        credentials: true,
        allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowHeaders: ["Content-Type", "Range", "X-Share-Token"],
        exposeHeaders: ["Content-Range", "Accept-Ranges", "Content-Disposition", "ETag"],
      }),
    );
  }

  baseApp.use("/api/*", async (c, next) => {
    if (
      isDraining() &&
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      c.req.method !== "OPTIONS"
    ) {
      return c.json(
        {
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Vexel is restarting to apply a database restore. Please try again shortly.",
          },
        },
        503,
        { "Retry-After": "5" },
      );
    }
    await next();
  });

  baseApp.use("/api/*", createCsrfMiddleware(deps.env));
  baseApp.onError(createErrorHandler(logger));
  baseApp.notFound(notFoundHandler);

  const shareRoutes = createSharesRoutes({
    env: deps.env,
    repos: deps.db.repos,
    shareService,
    rateLimiter: shareRateLimiter,
    unlockRateLimiter: shareUnlockRateLimiter,
    logger,
  });

  const app = baseApp
    .route(
      "/api",
      createSystemRoutes({
        env: deps.env,
        db: deps.db,
        storage: deps.storage,
        authService,
        archiveInspector,
        rateLimiter: authRateLimiter,
        metrics,
        metricsSources: {
          getThumbnailCacheStats: () => ({
            bytes: thumbnailCache.sizeBytes,
            items: thumbnailCache.entryCount,
          }),
          getBackupStatus: () => deps.db.getBackupStatus?.() ?? { mode: "external" },
        },
        isDraining,
        logger,
      }),
    )
    .route(
      "/api/auth",
      createAuthRoutes({
        env: deps.env,
        repos: deps.db.repos,
        authService,
        rateLimiter: authRateLimiter,
        logger,
      }),
    )
    .route(
      "/api/nodes",
      createNodesRoutes({
        env: deps.env,
        repos: deps.db.repos,
        nodeService,
        rateLimiter: apiRateLimiter,
        logger,
      }),
    )
    .route("/api/shares", shareRoutes.ownerRoutes)
    .route("/api/s", shareRoutes.publicRoutes)
    .route(
      "/api/uploads",
      createUploadsRoutes({
        env: deps.env,
        repos: deps.db.repos,
        uploadService,
        shareService,
        rateLimiter: apiRateLimiter,
        logger,
      }),
    )
    .route(
      "/api/admin",
      createAdminRoutes({
        env: deps.env,
        repos: deps.db.repos,
        adminService,
        rateLimiter: authRateLimiter,
        markDraining,
        onRestoreRestart: deps.onRestoreRestart,
        logger,
      }),
    );

  return {
    app,
    instanceId,
    isDraining,
    markDraining,
    authService,
    nodeService,
    shareService,
    uploadService,
    adminService,
    thumbnailService,
    archiveInspector,
    housekeepingJob,
    thumbnailCache,
    rateLimiter: authRateLimiter,
    metrics,
    logger,
  };
}

export type AppType = ReturnType<typeof createApp>["app"];

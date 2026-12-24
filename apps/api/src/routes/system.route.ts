import { zValidator } from "@hono/zod-validator";
import { SetupRequestSchema } from "@vexel/shared";
import { type Context, Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { type AppEnv, resolveCookieSecure } from "../config/env";
import type { DatabaseContext } from "../db";
import { createRequireAuth } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
  createRateLimitMiddleware,
  resolveClientIp,
} from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import type { ArchiveInspectorService } from "../services/archive-inspector.service";
import {
  type AuthService,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
} from "../services/auth.service";
import type { StorageAdapter } from "../storage/adapter";
import type { HonoAppBindings } from "../types/context";

export function writeSessionCookie(c: Context, rawToken: string, env: AppEnv): void {
  const isSecure = resolveCookieSecure({
    cookieSecureEnv: env.COOKIE_SECURE,
    appUrl: env.APP_URL,
    trustProxy: env.TRUST_PROXY,
    forwardedProtoHeader: c.req.header("x-forwarded-proto"),
  });

  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
    secure: isSecure,
  });
}

export function clearSessionCookie(c: Context, env: AppEnv): void {
  const isSecure = resolveCookieSecure({
    cookieSecureEnv: env.COOKIE_SECURE,
    appUrl: env.APP_URL,
    trustProxy: env.TRUST_PROXY,
    forwardedProtoHeader: c.req.header("x-forwarded-proto"),
  });

  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: "/",
    secure: isSecure,
  });
}

export interface SystemRouteDeps {
  readonly env: AppEnv;
  readonly db: DatabaseContext;
  readonly storage: StorageAdapter;
  readonly authService: AuthService;
  readonly archiveInspector?: ArchiveInspectorService | undefined;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly isDraining?: (() => boolean) | undefined;
}

export function createSystemRoutes(deps: SystemRouteDeps) {
  const requireAuth = createRequireAuth(deps.db.repos);

  const setupRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    persistentStore: deps.db.repos.rateLimits,
    env: deps.env,
    keyPrefix: "setup",
    maxRequests: 10,
    windowMs: 5 * 60 * 1000,
  });

  return new Hono<HonoAppBindings>()
    .get("/health", async (c) => {
      const [dbOk, storageOk] = await Promise.all([
        deps.db.ping().catch(() => false),
        deps.storage.ping().catch(() => false),
      ]);
      const healthy = dbOk && storageOk;
      return c.json(
        {
          status: healthy ? ("ok" as const) : ("degraded" as const),
          db: dbOk ? ("ok" as const) : ("error" as const),
          dbDriver: deps.db.driver,
          storage: storageOk ? ("ok" as const) : ("error" as const),
          storageDriver: deps.storage.driverName,
        },
        healthy ? 200 : 503,
      );
    })
    .get("/health/ready", async (c) => {
      if (deps.isDraining?.()) {
        return c.json(
          {
            status: "draining" as const,
            ready: false as const,
          },
          503,
        );
      }
      const dbOk = await deps.db.ping().catch(() => false);
      return c.json(
        {
          status: dbOk ? ("ready" as const) : ("not_ready" as const),
          ready: dbOk,
          db: dbOk ? ("ok" as const) : ("error" as const),
        },
        dbOk ? 200 : 503,
      );
    })
    .get("/system/status", async (c) => {
      const [status, settings] = await Promise.all([
        deps.authService.getSystemStatus(),
        deps.archiveInspector ? deps.db.repos.settings.getAll() : Promise.resolve(undefined),
      ]);
      return c.json(
        {
          ...status,
          ...(deps.archiveInspector && settings
            ? {
                capabilities: {
                  archivePreview: deps.archiveInspector.getCapabilities({
                    maxExtractBytes: settings.archive_max_extract_bytes,
                    rarEnabled: settings.archive_rar_enabled,
                    maxRarBytes: settings.archive_rar_max_bytes,
                  }),
                },
              }
            : {}),
        },
        200,
      );
    })
    .get("/system/storage", requireAuth, async (c) => {
      const user = c.get("user");
      // Only expose host volume or cloud plan capacity to admins or accounts with unlimited quota.
      const canInspectCapacity = user.role === "ADMIN" || user.storageQuota < 0;
      const disk = canInspectCapacity ? await deps.storage.getDiskSpace() : null;

      let planCapacityBytes: number | null = null;
      let workspaceStorageUsed: number | null = null;
      if (canInspectCapacity) {
        const configuredPlan = await deps.db.repos.settings.get("storage_plan_bytes");
        if (configuredPlan > 0) {
          planCapacityBytes = configuredPlan;
          const stats = await deps.db.repos.users.getAdminStats();
          workspaceStorageUsed = stats.totalStorageUsed;
        }
      }

      return c.json(
        {
          driver: deps.storage.driverName,
          disk,
          planCapacityBytes,
          workspaceStorageUsed,
        },
        200,
      );
    })
    .post("/setup", setupRateLimit, zValidator("json", SetupRequestSchema, zodHook), async (c) => {
      const input = c.req.valid("json");
      const result = await deps.authService.setupFirstAdmin(input, {
        ipAddress: resolveClientIp(c, deps.env),
        userAgent: c.req.header("user-agent"),
      });

      writeSessionCookie(c, result.rawSessionToken, deps.env);
      return c.json({ user: result.user }, 201);
    });
}

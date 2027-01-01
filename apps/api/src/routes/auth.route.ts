import { zValidator } from "@hono/zod-validator";
import {
  ChangePasswordRequestSchema,
  DeleteAccountRequestSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  ResetPasswordRequestSchema,
  UpdateProfileRequestSchema,
} from "@vexel/shared";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { Logger } from "pino";
import type { AppEnv } from "../config/env";
import type { Repositories } from "../db";
import { AppError } from "../errors/app-error";
import { emitAuditEvent } from "../lib/audit-log";
import { createRequireAuth } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
  computeProgressiveDelayMs,
  createRateLimitMiddleware,
  resolveClientIp,
} from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import {
  type AuthService,
  SESSION_COOKIE_NAME,
  hashOpaqueToken,
  toPublicUser,
} from "../services/auth.service";
import type { HonoAppBindings } from "../types/context";
import { clearSessionCookie, writeSessionCookie } from "./system.route";

export interface AuthRouteDeps {
  readonly env: AppEnv;
  readonly repos: Repositories;
  readonly authService: AuthService;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly logger?: Logger | undefined;
}

export function createAuthRoutes(deps: AuthRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);

  const authRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    persistentStore: deps.repos.rateLimits,
    env: deps.env,
    keyPrefix: "auth",
    maxRequests: 10,
    windowMs: 5 * 60 * 1000,
  });

  const resetRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    persistentStore: deps.repos.rateLimits,
    env: deps.env,
    keyPrefix: "reset-password",
    maxRequests: 5,
    windowMs: 5 * 60 * 1000,
  });

  const changePasswordRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    persistentStore: deps.repos.rateLimits,
    env: deps.env,
    keyPrefix: "change-password",
    maxRequests: 5,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  const deleteAccountRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    persistentStore: deps.repos.rateLimits,
    env: deps.env,
    keyPrefix: "delete-account",
    maxRequests: 5,
    windowMs: 15 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  return new Hono<HonoAppBindings>()
    .post(
      "/register",
      authRateLimit,
      zValidator("json", RegisterRequestSchema, zodHook),
      async (c) => {
        const input = c.req.valid("json");
        const clientIp = resolveClientIp(c, deps.env);
        const result = await deps.authService.register(input, {
          ipAddress: clientIp,
          userAgent: c.req.header("user-agent"),
        });

        writeSessionCookie(c, result.rawSessionToken, deps.env);
        emitAuditEvent(deps.logger, {
          action: "auth.register",
          actorType: "user",
          actorId: result.user.id,
          ip: clientIp,
          requestId: c.get("requestId"),
        });
        return c.json({ user: result.user }, 201);
      },
    )
    .post("/login", authRateLimit, zValidator("json", LoginRequestSchema, zodHook), async (c) => {
      const input = c.req.valid("json");
      const clientIp = resolveClientIp(c, deps.env);
      const emailHash = hashOpaqueToken(input.email.trim().toLowerCase());
      const ipEmailKey = `auth-ip-email:${clientIp}:${emailHash}`;
      const globalEmailFailKey = `auth-email-fail:${emailHash}`;
      const failureWindowMs = 15 * 60 * 1000;

      // Pair (IP + email) failure cap stops targeted guessing from one IP without letting
      // attackers on other IPs lock out the legitimate account owner (anti-lockout DoS).
      const [ipEmailState, globalEmailState] = await Promise.all([
        deps.repos.rateLimits.peek(ipEmailKey),
        deps.repos.rateLimits.peek(globalEmailFailKey),
      ]);

      if (ipEmailState.count >= 10) {
        c.header("Retry-After", ipEmailState.retryAfterSec.toString());
        throw new AppError(
          "RATE_LIMITED",
          429,
          "Too many sign-in attempts for this account. Please wait a moment before trying again.",
          { retryAfterSec: ipEmailState.retryAfterSec },
        );
      }

      // Distributed multi-IP stuffing slows down progressively without hard-blocking clean IPs.
      const backoffMs = computeProgressiveDelayMs({
        failures: globalEmailState.count,
        threshold: 10,
        stepMs: deps.env.NODE_ENV === "test" ? 5 : 150,
        maxMs: deps.env.NODE_ENV === "test" ? 25 : 1_500,
      });
      if (backoffMs > 0) {
        await Bun.sleep(backoffMs);
      }

      try {
        const result = await deps.authService.login(input, {
          ipAddress: clientIp,
          userAgent: c.req.header("user-agent"),
        });

        if (ipEmailState.count > 0) {
          await deps.repos.rateLimits.reset(ipEmailKey);
        }

        writeSessionCookie(c, result.rawSessionToken, deps.env);
        emitAuditEvent(deps.logger, {
          action: "auth.login.success",
          actorType: result.user.role === "ADMIN" ? "admin" : "user",
          actorId: result.user.id,
          ip: clientIp,
          requestId: c.get("requestId"),
        });
        return c.json({ user: result.user }, 200);
      } catch (err) {
        emitAuditEvent(deps.logger, {
          action: "auth.login.failed",
          actorType: "anonymous",
          ip: clientIp,
          requestId: c.get("requestId"),
          meta: { emailHash: emailHash.slice(0, 12) },
        });
        await Promise.all([
          deps.repos.rateLimits.recordFailure({
            key: ipEmailKey,
            windowMs: failureWindowMs,
            cap: 15,
          }),
          deps.repos.rateLimits.recordFailure({
            key: globalEmailFailKey,
            windowMs: failureWindowMs,
            cap: 100,
          }),
        ]);
        throw err;
      }
    })
    .post("/logout", requireAuth, async (c) => {
      const user = c.get("user");
      const rawToken = getCookie(c, SESSION_COOKIE_NAME);
      await deps.authService.logout(rawToken);
      clearSessionCookie(c, deps.env);
      emitAuditEvent(deps.logger, {
        action: "auth.logout",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        ip: resolveClientIp(c, deps.env),
        requestId: c.get("requestId"),
      });
      return c.json({ ok: true as const }, 200);
    })
    .get("/me", requireAuth, async (c) => {
      const user = c.get("user");
      return c.json({ user: toPublicUser(user) }, 200);
    })
    .patch(
      "/profile",
      requireAuth,
      zValidator("json", UpdateProfileRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const input = c.req.valid("json");
        const updated = await deps.authService.updateProfile(user.id, input);
        return c.json({ user: updated }, 200);
      },
    )
    .post(
      "/change-password",
      requireAuth,
      changePasswordRateLimit,
      zValidator("json", ChangePasswordRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const session = c.get("session");
        const input = c.req.valid("json");
        const clientIp = resolveClientIp(c, deps.env);
        const { rawSessionToken } = await deps.authService.changePassword({
          userId: user.id,
          currentSessionId: session.id,
          input,
          meta: {
            ipAddress: clientIp,
            userAgent: c.req.header("user-agent"),
          },
        });
        writeSessionCookie(c, rawSessionToken, deps.env);
        emitAuditEvent(deps.logger, {
          action: "auth.password_changed",
          actorType: user.role === "ADMIN" ? "admin" : "user",
          actorId: user.id,
          ip: clientIp,
          requestId: c.get("requestId"),
        });
        return c.json({ ok: true as const }, 200);
      },
    )
    .post(
      "/reset-password",
      resetRateLimit,
      zValidator("json", ResetPasswordRequestSchema, zodHook),
      async (c) => {
        const input = c.req.valid("json");
        const { userId } = await deps.authService.resetPassword(input);
        clearSessionCookie(c, deps.env);
        emitAuditEvent(deps.logger, {
          action: "auth.password_reset",
          actorType: "anonymous",
          targetId: userId,
          ip: resolveClientIp(c, deps.env),
          requestId: c.get("requestId"),
        });
        return c.json({ ok: true as const }, 200);
      },
    )
    .delete(
      "/me",
      requireAuth,
      deleteAccountRateLimit,
      zValidator("json", DeleteAccountRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const input = c.req.valid("json");
        await deps.authService.deleteOwnAccount({
          userId: user.id,
          input,
        });
        clearSessionCookie(c, deps.env);
        emitAuditEvent(deps.logger, {
          action: "auth.account_deleted",
          actorType: user.role === "ADMIN" ? "admin" : "user",
          actorId: user.id,
          targetId: user.id,
          ip: resolveClientIp(c, deps.env),
          requestId: c.get("requestId"),
        });
        return c.json({ ok: true as const }, 200);
      },
    );
}

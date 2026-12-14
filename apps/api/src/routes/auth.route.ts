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
import type { AppEnv } from "../config/env";
import type { Repositories } from "../db";
import { AppError } from "../errors/app-error";
import { createRequireAuth } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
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
}

export function createAuthRoutes(deps: AuthRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);

  const authRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "auth",
    maxRequests: 10,
    windowMs: 5 * 60 * 1000,
  });

  const resetRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "reset-password",
    maxRequests: 5,
    windowMs: 5 * 60 * 1000,
  });

  const changePasswordRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "change-password",
    maxRequests: 5,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  const deleteAccountRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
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
        const result = await deps.authService.register(input, {
          ipAddress: resolveClientIp(c, deps.env),
          userAgent: c.req.header("user-agent"),
        });

        writeSessionCookie(c, result.rawSessionToken, deps.env);
        return c.json({ user: result.user }, 201);
      },
    )
    .post("/login", authRateLimit, zValidator("json", LoginRequestSchema, zodHook), async (c) => {
      const input = c.req.valid("json");
      // Secondary per-account bucket defends against distributed multi-IP credential stuffing
      const emailLimit = deps.rateLimiter.consume({
        key: `auth-email:${hashOpaqueToken(input.email)}`,
        maxRequests: 20,
        windowMs: 15 * 60 * 1000,
      });
      if (!emailLimit.allowed) {
        c.header("Retry-After", emailLimit.retryAfterSec.toString());
        throw new AppError(
          "RATE_LIMITED",
          429,
          "Too many sign-in attempts for this account. Please wait a moment before trying again.",
          { retryAfterSec: emailLimit.retryAfterSec },
        );
      }

      const result = await deps.authService.login(input, {
        ipAddress: resolveClientIp(c, deps.env),
        userAgent: c.req.header("user-agent"),
      });

      writeSessionCookie(c, result.rawSessionToken, deps.env);
      return c.json({ user: result.user }, 200);
    })
    .post("/logout", requireAuth, async (c) => {
      const rawToken = getCookie(c, SESSION_COOKIE_NAME);
      await deps.authService.logout(rawToken);
      clearSessionCookie(c, deps.env);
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
        const { rawSessionToken } = await deps.authService.changePassword({
          userId: user.id,
          currentSessionId: session.id,
          input,
          meta: {
            ipAddress: resolveClientIp(c, deps.env),
            userAgent: c.req.header("user-agent"),
          },
        });
        writeSessionCookie(c, rawSessionToken, deps.env);
        return c.json({ ok: true as const }, 200);
      },
    )
    .post(
      "/reset-password",
      resetRateLimit,
      zValidator("json", ResetPasswordRequestSchema, zodHook),
      async (c) => {
        const input = c.req.valid("json");
        await deps.authService.resetPassword(input);
        clearSessionCookie(c, deps.env);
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
        return c.json({ ok: true as const }, 200);
      },
    );
}

import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Repositories } from "../db";
import type { SessionRow, UserRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import { SESSION_COOKIE_NAME, hashOpaqueToken } from "../services/auth.service";
import type { HonoAppBindings } from "../types/context";

/**
 * Validates the `vexel_session` HttpOnly cookie and returns the active user + session.
 * Throws `401 UNAUTHORIZED` or `403 ACCOUNT_SUSPENDED` on failure.
 */
export async function authenticateSession(
  c: Context<HonoAppBindings>,
  repos: Repositories,
): Promise<{ user: UserRow; session: SessionRow }> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (!rawToken) {
    throw new AppError("UNAUTHORIZED", 401, "Sign in is required to access this resource.");
  }

  const tokenHash = hashOpaqueToken(rawToken);
  const found = await repos.sessions.findValidSessionWithUser(tokenHash);
  if (!found) {
    throw new AppError("UNAUTHORIZED", 401, "Your session has expired. Please sign in again.");
  }

  if (!found.user.isActive) {
    throw new AppError(
      "ACCOUNT_SUSPENDED",
      403,
      "This account has been suspended. Contact your administrator.",
    );
  }

  return found;
}

export function createRequireAuth(repos: Repositories): MiddlewareHandler<HonoAppBindings> {
  return async (c, next) => {
    const found = await authenticateSession(c, repos);
    c.set("user", found.user);
    c.set("session", found.session);
    return next();
  };
}

export const requireAdmin: MiddlewareHandler<HonoAppBindings> = async (c, next) => {
  const user = c.get("user");
  if (user.role !== "ADMIN") {
    throw new AppError("FORBIDDEN", 403, "Administrator access is required.");
  }
  return next();
};

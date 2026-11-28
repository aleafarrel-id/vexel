import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../config/env";
import { AppError } from "../errors/app-error";

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

function tryParseOrigin(urlLike: string): string | null {
  try {
    return new URL(urlLike).origin;
  } catch {
    return null;
  }
}

/**
 * Protects cookie-authenticated state-mutating endpoints against Cross-Site Request Forgery
 * using Fetch Metadata (`Sec-Fetch-Site`) and strict `Origin` / `Referer` verification.
 */
export function createCsrfMiddleware(env: AppEnv): MiddlewareHandler {
  const allowedOrigins = new Set<string>();
  const appOrigin = tryParseOrigin(env.APP_URL);
  if (appOrigin) allowedOrigins.add(appOrigin);
  if (env.FRONTEND_URL) {
    const frontendOrigin = tryParseOrigin(env.FRONTEND_URL);
    if (frontendOrigin) allowedOrigins.add(frontendOrigin);
  }

  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
      return next();
    }

    const secFetchSite = c.req.header("sec-fetch-site");
    if (secFetchSite === "cross-site") {
      throw new AppError(
        "CSRF_ORIGIN_MISMATCH",
        403,
        "Cross-site state-mutating request rejected.",
      );
    }

    const originHeader = c.req.header("origin");
    if (originHeader !== undefined) {
      if (originHeader === "null" || !allowedOrigins.has(originHeader)) {
        throw new AppError("CSRF_ORIGIN_MISMATCH", 403, "Untrusted request origin.");
      }
      return next();
    }

    const refererHeader = c.req.header("referer");
    if (refererHeader !== undefined) {
      const refererOrigin = tryParseOrigin(refererHeader);
      if (!refererOrigin || !allowedOrigins.has(refererOrigin)) {
        throw new AppError("CSRF_ORIGIN_MISMATCH", 403, "Untrusted request referer.");
      }
      return next();
    }

    // If ambient cookies are present on a mutating request, require explicit Origin or Referer
    if (c.req.header("cookie")) {
      throw new AppError(
        "CSRF_ORIGIN_MISMATCH",
        403,
        "Origin header is required for authenticated requests.",
      );
    }

    return next();
  };
}

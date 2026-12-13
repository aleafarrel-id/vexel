import type { Context, MiddlewareHandler } from "hono";
import { type AppEnv, extractRightmostHeaderValue } from "../config/env";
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
 * Computes the effective same-origin target (`scheme://host`) of the incoming request,
 * honoring `X-Forwarded-Proto` / `X-Forwarded-Host` strictly when `TRUST_PROXY=true`.
 * Enables zero-config LAN access (e.g. CasaOS `http://192.168.x.x:8080`) without weakening CSRF defense.
 */
function resolveRequestTargetOrigin(c: Context, env: AppEnv): string | null {
  const url = tryParseOrigin(c.req.url);
  const rawHost =
    (env.TRUST_PROXY ? extractRightmostHeaderValue(c.req.header("x-forwarded-host")) : undefined) ??
    c.req.header("host")?.trim();

  if (!rawHost || /[\s/\\@]/.test(rawHost)) return url;

  const forwardedProto = env.TRUST_PROXY
    ? extractRightmostHeaderValue(c.req.header("x-forwarded-proto"))?.toLowerCase()
    : undefined;
  const scheme =
    forwardedProto === "https" || forwardedProto === "http"
      ? forwardedProto
      : new URL(c.req.url).protocol.replace(":", "");

  return tryParseOrigin(`${scheme}://${rawHost}`);
}

/**
 * Protects cookie-authenticated state-mutating endpoints against Cross-Site Request Forgery
 * using Fetch Metadata (`Sec-Fetch-Site`) and strict `Origin` / `Referer` verification.
 */
export function createCsrfMiddleware(env: AppEnv): MiddlewareHandler {
  const staticAllowedOrigins = new Set<string>();
  const appOrigin = tryParseOrigin(env.APP_URL);
  if (appOrigin) staticAllowedOrigins.add(appOrigin);
  if (env.FRONTEND_URL) {
    const frontendOrigin = tryParseOrigin(env.FRONTEND_URL);
    if (frontendOrigin) staticAllowedOrigins.add(frontendOrigin);
  }
  if (env.ALLOWED_ORIGINS) {
    for (const raw of env.ALLOWED_ORIGINS.split(",")) {
      const parsed = tryParseOrigin(raw.trim());
      if (parsed) staticAllowedOrigins.add(parsed);
    }
  }

  const isTrustedOrigin = (candidateOrigin: string, c: Context): boolean => {
    if (candidateOrigin === "null") return false;
    if (staticAllowedOrigins.has(candidateOrigin)) return true;
    const targetOrigin = resolveRequestTargetOrigin(c, env);
    return targetOrigin !== null && candidateOrigin === targetOrigin;
  };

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
      if (!isTrustedOrigin(originHeader, c)) {
        throw new AppError("CSRF_ORIGIN_MISMATCH", 403, "Untrusted request origin.");
      }
      return next();
    }

    const refererHeader = c.req.header("referer");
    if (refererHeader !== undefined) {
      const refererOrigin = tryParseOrigin(refererHeader);
      if (!refererOrigin || !isTrustedOrigin(refererOrigin, c)) {
        throw new AppError("CSRF_ORIGIN_MISMATCH", 403, "Untrusted request referer.");
      }
      return next();
    }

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

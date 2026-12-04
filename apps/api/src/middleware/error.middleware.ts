import type { ErrorHandler, MiddlewareHandler, NotFoundHandler } from "hono";
import type { Logger } from "pino";
import { type AppEnv, resolveCookieSecure } from "../config/env";
import { AppError } from "../errors/app-error";

function resolveS3ConnectOrigin(env: AppEnv): string | null {
  if (env.STORAGE_DRIVER !== "s3" || !env.S3_DIRECT_TRANSFER) return null;
  const raw = env.S3_PUBLIC_ENDPOINT ?? env.S3_ENDPOINT;
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function buildSpaCspHeader(env: AppEnv): string {
  const s3Origin = resolveS3ConnectOrigin(env);
  const s3Suffix = s3Origin ? ` ${s3Origin}` : "";
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' blob: data:${s3Suffix}`,
    `media-src 'self' blob:${s3Suffix}`,
    `connect-src 'self'${s3Suffix}`,
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function createSecurityHeadersMiddleware(env: AppEnv): MiddlewareHandler {
  const spaCsp = buildSpaCspHeader(env);

  return async (c, next) => {
    await next();
    if (!c.res.headers.has("X-Content-Type-Options")) {
      c.res.headers.set("X-Content-Type-Options", "nosniff");
    }
    if (!c.res.headers.has("X-Frame-Options")) {
      c.res.headers.set("X-Frame-Options", "DENY");
    }
    if (!c.res.headers.has("Referrer-Policy")) {
      c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    if (!c.res.headers.has("Cross-Origin-Opener-Policy")) {
      c.res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
    }
    if (!c.res.headers.has("Permissions-Policy")) {
      c.res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    }

    const isHttps = resolveCookieSecure({
      cookieSecureEnv: env.COOKIE_SECURE,
      appUrl: env.APP_URL,
      trustProxy: env.TRUST_PROXY,
      forwardedProtoHeader: c.req.header("x-forwarded-proto"),
    });
    if (isHttps && !c.res.headers.has("Strict-Transport-Security")) {
      c.res.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }

    const contentType = c.res.headers.get("Content-Type")?.toLowerCase() ?? "";
    if (contentType.startsWith("text/html") && !c.res.headers.has("Content-Security-Policy")) {
      c.res.headers.set("Content-Security-Policy", spaCsp);
    }
  };
}

export const securityHeadersMiddleware: MiddlewareHandler = async (c, next) => {
  await next();
  if (!c.res.headers.has("X-Content-Type-Options")) {
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  }
  if (!c.res.headers.has("X-Frame-Options")) {
    c.res.headers.set("X-Frame-Options", "DENY");
  }
  if (!c.res.headers.has("Referrer-Policy")) {
    c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  }
  if (!c.res.headers.has("Cross-Origin-Opener-Policy")) {
    c.res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  }
  if (!c.res.headers.has("Permissions-Policy")) {
    c.res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
};

export function createErrorHandler(logger: Logger): ErrorHandler {
  return (err, c) => {
    if (err instanceof AppError) {
      if (err.status === 416 && err.details && typeof err.details.totalSize === "number") {
        c.header("Content-Range", `bytes */${err.details.totalSize}`);
      }
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        },
        err.status,
      );
    }

    logger.error(
      {
        err,
        method: c.req.method,
        path: c.req.path,
      },
      "Unhandled API error",
    );

    return c.json(
      {
        error: {
          code: "INTERNAL_ERROR" as const,
          message: "An unexpected server error occurred.",
        },
      },
      500,
    );
  };
}

export const notFoundHandler: NotFoundHandler = (c) => {
  return c.json(
    {
      error: {
        code: "NOT_FOUND" as const,
        message: `Route ${c.req.method} ${c.req.path} was not found.`,
      },
    },
    404,
  );
};

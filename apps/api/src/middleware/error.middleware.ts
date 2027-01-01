import type { ErrorHandler, MiddlewareHandler, NotFoundHandler } from "hono";
import type { Logger } from "pino";
import { type AppEnv, resolveCookieSecure } from "../config/env";
import { AppError } from "../errors/app-error";

function resolveS3ConnectOrigins(env: AppEnv): string[] {
  if (env.STORAGE_DRIVER !== "s3" || !env.S3_DIRECT_TRANSFER) return [];
  const origins = new Set<string>();
  const raw = env.S3_PUBLIC_ENDPOINT ?? env.S3_ENDPOINT;
  if (raw) {
    try {
      const parsed = new URL(raw);
      origins.add(parsed.origin);
      // Virtual-hosted style (default when S3_FORCE_PATH_STYLE=false) signs URLs at
      // `<protocol>//<bucket>.<host>`, which is a distinct browser origin from `<endpoint>`.
      if (!env.S3_FORCE_PATH_STYLE && env.S3_BUCKET) {
        const virtualHosted = new URL(`${parsed.protocol}//${env.S3_BUCKET}.${parsed.host}`);
        origins.add(virtualHosted.origin);
      }
    } catch {
      // Ignore malformed endpoint URL
    }
  } else if (env.S3_BUCKET) {
    // Native AWS S3 (no custom S3_ENDPOINT)
    const region = env.S3_REGION || "us-east-1";
    const awsOrigin = env.S3_FORCE_PATH_STYLE
      ? `https://s3.${region}.amazonaws.com`
      : `https://${env.S3_BUCKET}.s3.${region}.amazonaws.com`;
    try {
      origins.add(new URL(awsOrigin).origin);
    } catch {
      // Ignore malformed bucket/region combination
    }
  }
  return [...origins];
}

function buildSpaCspHeader(env: AppEnv): string {
  const s3Origins = resolveS3ConnectOrigins(env);
  const s3Suffix = s3Origins.length > 0 ? ` ${s3Origins.join(" ")}` : "";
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
    "form-action 'self'",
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

function sanitizeErrorDetails(
  details: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!details) return undefined;
  const { nonReopenable: _internal, ...publicDetails } = details;
  return Object.keys(publicDetails).length > 0 ? publicDetails : undefined;
}

export function createErrorHandler(logger: Logger): ErrorHandler {
  return (err, c) => {
    if (err instanceof AppError) {
      if (err.status === 416 && err.details && typeof err.details.totalSize === "number") {
        c.header("Content-Range", `bytes */${err.details.totalSize}`);
      }
      if (err.status === 503 && err.details && typeof err.details.retryAfterSec === "number") {
        c.header("Retry-After", String(Math.max(1, Math.ceil(err.details.retryAfterSec))));
      }
      const publicDetails = sanitizeErrorDetails(err.details);
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(publicDetails ? { details: publicDetails } : {}),
          },
        },
        err.status,
      );
    }

    logger.error(
      {
        err,
        requestId: c.get("requestId"),
        method: c.req.method,
        path: c.req.path.replace(/^\/api\/s\/[^/]+/, "/api/s/:token"),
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

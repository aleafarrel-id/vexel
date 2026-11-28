import type { ErrorHandler, MiddlewareHandler, NotFoundHandler } from "hono";
import type { Logger } from "pino";
import { AppError } from "../errors/app-error";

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

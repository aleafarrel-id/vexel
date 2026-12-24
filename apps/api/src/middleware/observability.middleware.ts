import type { MiddlewareHandler } from "hono";
import type { Logger } from "pino";
import type { AppEnv } from "../config/env";
import type { MetricsRegistry } from "../lib/metrics";
import type { HonoAppBindings } from "../types/context";

const SAFE_REQUEST_ID_REGEX = /^[a-zA-Z0-9._-]{8,64}$/;
const PUBLIC_SHARE_TOKEN_PATH_REGEX = /^\/api\/s\/[^/]+/;
const SLOW_REQUEST_THRESHOLD_MS = 1_000;

/**
 * Redacts secret capability tokens from `/api/s/:token/*` paths before writing logs
 * so public share secrets never leak into stdout or log aggregators.
 */
export function sanitizeLogPath(path: string): string {
  return path.replace(PUBLIC_SHARE_TOKEN_PATH_REGEX, "/api/s/:token");
}

function resolveRequestId(incoming: string | undefined): string {
  if (incoming && SAFE_REQUEST_ID_REGEX.test(incoming)) {
    return incoming;
  }
  return Bun.randomUUIDv7();
}

export function createObservabilityMiddleware(params: {
  readonly env: AppEnv;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly slowThresholdMs?: number;
}): MiddlewareHandler<HonoAppBindings> {
  const { env, logger, metrics } = params;
  const slowThresholdMs = params.slowThresholdMs ?? SLOW_REQUEST_THRESHOLD_MS;

  return async (c, next) => {
    const requestId = resolveRequestId(c.req.header("x-request-id"));
    c.set("requestId", requestId);
    const startMs = performance.now();
    metrics.onRequestStart();

    try {
      await next();
    } finally {
      const durationMs = Math.round((performance.now() - startMs) * 100) / 100;
      const status = c.res.status;
      c.res.headers.set("X-Request-Id", requestId);
      metrics.onRequestEnd(status, durationMs);

      if (env.ACCESS_LOG_MODE !== "off") {
        const rawPath = c.req.path;
        const isHealthProbe = rawPath === "/api/health" || rawPath === "/api/health/ready";
        const isError = status >= 400;
        const isSlow = durationMs >= slowThresholdMs;

        const shouldLog =
          env.ACCESS_LOG_MODE === "all"
            ? !isHealthProbe || isError
            : isError || (isSlow && !isHealthProbe);

        if (shouldLog) {
          const logPayload = {
            requestId,
            method: c.req.method,
            path: sanitizeLogPath(rawPath),
            status,
            durationMs,
          };
          if (status >= 500) {
            logger.error(logPayload, "HTTP request failed");
          } else if (status >= 400 || isSlow) {
            logger.warn(logPayload, isSlow && !isError ? "Slow HTTP request" : "HTTP client error");
          } else {
            logger.info(logPayload, "HTTP request");
          }
        }
      }
    }
  };
}

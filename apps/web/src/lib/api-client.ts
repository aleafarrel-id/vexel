import type { AppType } from "@vexel/api/src/app";
import { hc } from "hono/client";

export const apiClient = hc<AppType>("/", {
  init: {
    credentials: "include",
  },
});

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSec?: number | undefined;

  constructor(message: string, code: string, status: number, retryAfterSec?: number) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly details?: {
      readonly retryAfterSec?: unknown;
    };
  };
}

function parseRetryAfterSec(
  headers: { get?(name: string): string | null } | undefined,
  body: ErrorEnvelope | null,
): number | undefined {
  const fromDetails = body?.error?.details?.retryAfterSec;
  if (typeof fromDetails === "number" && Number.isFinite(fromDetails) && fromDetails > 0) {
    return Math.ceil(fromDetails);
  }
  const headerVal = headers?.get?.("retry-after")?.trim();
  if (headerVal) {
    const parsed = Number(headerVal);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  return undefined;
}

/**
 * Formats a short, human-readable wait duration for rate-limited actions.
 */
export function formatRetryWait(retryAfterSec: number | undefined): string {
  if (!retryAfterSec || retryAfterSec <= 1) return "a moment";
  if (retryAfterSec < 60) return `${retryAfterSec}s`;
  const minutes = Math.ceil(retryAfterSec / 60);
  return minutes === 1 ? "about a minute" : `about ${minutes} minutes`;
}

/**
 * Extracts a clean, user-facing error message from Vexel's standard API error envelope:
 * `{ error: { code, message, details? } }`.
 */
export async function parseApiError(
  response: {
    readonly status: number;
    readonly headers?: { get?(name: string): string | null };
    json(): Promise<unknown>;
  },
  fallbackMessage: string,
): Promise<ApiClientError> {
  try {
    const body = (await response.json()) as ErrorEnvelope;
    const retryAfterSec =
      response.status === 429 ? parseRetryAfterSec(response.headers, body) : undefined;
    const rawMessage =
      typeof body?.error?.message === "string" && body.error.message.trim().length > 0
        ? body.error.message
        : null;
    const message =
      rawMessage ??
      (response.status === 429
        ? `Too many requests right now. Please wait ${formatRetryWait(retryAfterSec)} and try again.`
        : fallbackMessage);
    const code =
      typeof body?.error?.code === "string" ? body.error.code : `HTTP_${response.status}`;
    return new ApiClientError(message, code, response.status, retryAfterSec);
  } catch {
    const retryAfterSec =
      response.status === 429 ? parseRetryAfterSec(response.headers, null) : undefined;
    const message =
      response.status === 429
        ? `Too many requests right now. Please wait ${formatRetryWait(retryAfterSec)} and try again.`
        : fallbackMessage;
    return new ApiClientError(message, `HTTP_${response.status}`, response.status, retryAfterSec);
  }
}

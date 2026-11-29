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

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
  }
}

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
  };
}

/**
 * Extracts a clean, user-facing error message from Vexel's standard API error envelope:
 * `{ error: { code, message, details? } }`.
 */
export async function parseApiError(
  response: { readonly status: number; json(): Promise<unknown> },
  fallbackMessage: string,
): Promise<ApiClientError> {
  try {
    const body = (await response.json()) as ErrorEnvelope;
    const message =
      typeof body?.error?.message === "string" && body.error.message.trim().length > 0
        ? body.error.message
        : fallbackMessage;
    const code =
      typeof body?.error?.code === "string" ? body.error.code : `HTTP_${response.status}`;
    return new ApiClientError(message, code, response.status);
  } catch {
    return new ApiClientError(fallbackMessage, `HTTP_${response.status}`, response.status);
  }
}

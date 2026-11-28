import type { AppErrorCode } from "@vexel/shared";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class AppError extends Error {
  public readonly code: AppErrorCode;
  public readonly status: ContentfulStatusCode;
  public readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: AppErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

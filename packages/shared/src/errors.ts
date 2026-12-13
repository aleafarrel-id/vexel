import { z } from "zod";

export const ERROR_CODES = [
  "SETUP_ALREADY_COMPLETED",
  "SETUP_REQUIRED",
  "VALIDATION_ERROR",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  "INVALID_CREDENTIALS",
  "UNAUTHORIZED",
  "ACCOUNT_SUSPENDED",
  "FORBIDDEN",
  "CSRF_ORIGIN_MISMATCH",
  "REGISTRATION_CLOSED",
  "INVALID_INVITE_TOKEN",
  "NOT_FOUND",
  "NODE_NOT_FOUND",
  "NAME_CONFLICT",
  "INVALID_NODE_MOVE",
  "QUOTA_EXCEEDED",
  "FILE_TOO_LARGE",
  "RANGE_NOT_SATISFIABLE",
  "SHARE_NOT_FOUND",
  "SHARE_EXPIRED",
  "SHARE_DOWNLOAD_LIMIT_REACHED",
  "SHARE_PASSWORD_REQUIRED",
  "SHARE_INVALID_PASSWORD",
  "NODE_OUT_OF_SHARE_SCOPE",
  "SHARE_ROOT_IMMUTABLE",
  "UPLOAD_SESSION_NOT_FOUND",
  "UPLOAD_SESSION_EXPIRED",
  "UPLOAD_PART_MISMATCH",
  "ARCHIVE_TOO_LARGE",
  "INVALID_ARCHIVE",
  "ARCHIVE_ENCRYPTED_HEADER",
  "UNSUPPORTED_ARCHIVE_ENTRY",
  "ARCHIVE_FORMAT_DISABLED",
  "ARCHIVE_BUSY",
] as const;

export type AppErrorCode = (typeof ERROR_CODES)[number];

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

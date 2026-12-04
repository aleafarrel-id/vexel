import { z } from "zod";
import { UUID_V7_REGEX } from "../ids";
import { normalizeMimeType } from "../mime";
import { ValidatedNodeNameSchema } from "./node.schema";

// ---------------------------------------------------------------------------
// Upload init
// ---------------------------------------------------------------------------

export const ValidatedMimeTypeSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .transform((val, ctx) => {
    const normalized = normalizeMimeType(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid MIME type format.",
      });
      return z.NEVER;
    }
    return normalized;
  });

export const InitUploadSchema = z.object({
  parentId: z.string().regex(UUID_V7_REGEX, "Invalid parent folder ID.").nullable(),
  fileName: ValidatedNodeNameSchema,
  mimeType: ValidatedMimeTypeSchema,
  /** Client-declared total bytes used for init-time limits and multipart part-count calculation. */
  totalSize: z.number().int().positive(),
  /** Optional share token for guest EDITOR uploads into a shared folder. */
  shareToken: z.string().min(1).max(128).optional(),
});
export type InitUploadRequest = z.infer<typeof InitUploadSchema>;

// ---------------------------------------------------------------------------
// Complete multipart
// ---------------------------------------------------------------------------

export const CompletePartSchema = z.object({
  partNumber: z.number().int().min(1).max(10000),
  etag: z.string().min(1),
});

export const CompleteUploadSchema = z.object({
  parts: z.array(CompletePartSchema).min(1).max(10000),
});
export type CompleteUploadRequest = z.infer<typeof CompleteUploadSchema>;

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export const UploadSessionDtoSchema = z.object({
  uploadId: z.string(),
  chunkSize: z.number(),
  totalParts: z.number(),
  /** true -> client must call GET /part-url/:n for presigned S3 PUT URLs. */
  directUpload: z.boolean(),
});
export type UploadSessionDto = z.infer<typeof UploadSessionDtoSchema>;

export const UploadPartUrlDtoSchema = z.object({
  url: z.string().url(),
  expiresInSec: z.number(),
});
export type UploadPartUrlDto = z.infer<typeof UploadPartUrlDtoSchema>;

export const UploadedPartDtoSchema = z.object({
  partNumber: z.number(),
  etag: z.string(),
});
export type UploadedPartDto = z.infer<typeof UploadedPartDtoSchema>;

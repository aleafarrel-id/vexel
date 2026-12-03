import { z } from "zod";
import { NODE_TYPES, SHARE_PERMISSIONS, THUMBNAIL_STATUSES } from "../constants";
import { UUID_V7_REGEX } from "../ids";
import { ValidatedNodeNameSchema } from "./node.schema";

// ---------------------------------------------------------------------------
// Owner: create / update / list share links
// ---------------------------------------------------------------------------

export const ListSharesQuerySchema = z.object({
  nodeId: z.string().regex(UUID_V7_REGEX, "Invalid item ID.").optional(),
});
export type ListSharesQuery = z.infer<typeof ListSharesQuerySchema>;

export const CreateShareSchema = z.object({
  nodeId: z.string().regex(UUID_V7_REGEX, "Invalid item ID."),
  permission: z.enum(SHARE_PERMISSIONS).default("VIEWER"),
  /** Optional Argon2id-hashed passphrase; plaintext supplied by caller, hashed by service. */
  password: z.string().min(1).max(128).optional(),
  /** Unix epoch ms; null means no expiry. */
  expiresAt: z.number().int().positive().optional(),
  allowDownload: z.boolean().default(true),
  maxDownloads: z.number().int().positive().optional(),
});
export type CreateShareRequest = z.infer<typeof CreateShareSchema>;

export const UpdateShareSchema = z
  .object({
    permission: z.enum(SHARE_PERMISSIONS).optional(),
    /** Set to null to remove password. */
    password: z.string().min(1).max(128).nullable().optional(),
    /** Set to null to clear expiry. */
    expiresAt: z.number().int().positive().nullable().optional(),
    allowDownload: z.boolean().optional(),
    /** Set to null to remove download cap. */
    maxDownloads: z.number().int().positive().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "At least one field must be updated." });
export type UpdateShareRequest = z.infer<typeof UpdateShareSchema>;

// ---------------------------------------------------------------------------
// Public: unlock & guest EDITOR folder creation
// ---------------------------------------------------------------------------

export const UnlockShareSchema = z.object({
  password: z.string().min(1, "Password is required.").max(128),
});
export type UnlockShareRequest = z.infer<typeof UnlockShareSchema>;

export const CreateShareFolderSchema = z.object({
  parentId: z.string().regex(UUID_V7_REGEX, "Invalid parent folder ID.").nullable().optional(),
  name: ValidatedNodeNameSchema,
});
export type CreateShareFolderRequest = z.infer<typeof CreateShareFolderSchema>;

export const ShareArchiveRequestSchema = z.object({
  nodeIds: z.array(z.string().regex(UUID_V7_REGEX, "Invalid item ID.")).max(500).optional(),
});
export type ShareArchiveRequest = z.infer<typeof ShareArchiveRequestSchema>;

// ---------------------------------------------------------------------------
// DTOs returned to callers
// ---------------------------------------------------------------------------

/** Lightweight summary of the shared file/folder attached to owner share DTOs. */
export const ShareNodeSummaryDtoSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  name: z.string(),
  type: z.enum(NODE_TYPES),
  size: z.number(),
  mimeType: z.string().nullable(),
  thumbnailStatus: z.enum(THUMBNAIL_STATUSES),
  deletedAt: z.number().nullable(),
});
export type ShareNodeSummaryDto = z.infer<typeof ShareNodeSummaryDtoSchema>;

/** Full share DTO exposed to the authenticated owner. */
export const ShareDtoSchema = z.object({
  id: z.string(),
  token: z.string(),
  nodeId: z.string(),
  permission: z.enum(SHARE_PERMISSIONS),
  requiresPassword: z.boolean(),
  expiresAt: z.number().nullable(),
  allowDownload: z.boolean(),
  downloadCount: z.number(),
  maxDownloads: z.number().nullable(),
  createdAt: z.number(),
  node: ShareNodeSummaryDtoSchema.optional(),
});
export type ShareDto = z.infer<typeof ShareDtoSchema>;

/** Minimal public metadata exposed without authentication. */
export const SharePublicInfoDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(NODE_TYPES),
  permission: z.enum(SHARE_PERMISSIONS),
  requiresPassword: z.boolean(),
  isUnlocked: z.boolean(),
  allowDownload: z.boolean(),
  expiresAt: z.number().nullable(),
});
export type SharePublicInfoDto = z.infer<typeof SharePublicInfoDtoSchema>;

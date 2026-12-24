import { z } from "zod";
import { NODE_SORT_FIELDS, NODE_TYPES, SORT_DIRECTIONS, THUMBNAIL_STATUSES } from "../constants";
import { UUID_V7_REGEX } from "../ids";
import { sanitizeNodeName } from "../sanitize";

export const ValidatedNodeNameSchema = z.string().transform((val, ctx) => {
  const res = sanitizeNodeName(val);
  if (!res.ok) {
    ctx.addIssue({
      code: "custom",
      message: res.reason,
    });
    return z.NEVER;
  }
  return res.name;
});

const OptionalBooleanQuerySchema = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();

export const ListNodesQuerySchema = z.object({
  parentId: z.string().regex(UUID_V7_REGEX, "Invalid folder ID.").optional(),
  sortBy: z.enum(NODE_SORT_FIELDS).default("name"),
  sortDir: z.enum(SORT_DIRECTIONS).default("asc"),
  starred: OptionalBooleanQuerySchema,
  trashed: OptionalBooleanQuerySchema,
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(250).default(100),
});
export type ListNodesQuery = z.infer<typeof ListNodesQuerySchema>;

export const SearchNodesQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .transform((v) => v.normalize("NFC"))
    .pipe(z.string().min(1, "Search query is required.").max(255)),
  type: z.enum(NODE_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type SearchNodesQuery = z.infer<typeof SearchNodesQuerySchema>;

export const NodeIdParamSchema = z.object({
  id: z.string().regex(UUID_V7_REGEX, "Invalid item ID."),
});

export const CreateFolderRequestSchema = z.object({
  parentId: z.string().regex(UUID_V7_REGEX, "Invalid parent folder ID.").nullable(),
  name: ValidatedNodeNameSchema,
});
export type CreateFolderRequest = z.infer<typeof CreateFolderRequestSchema>;

export const RenameNodeRequestSchema = z.object({
  name: ValidatedNodeNameSchema,
});
export type RenameNodeRequest = z.infer<typeof RenameNodeRequestSchema>;

export const MoveNodesRequestSchema = z.object({
  nodeIds: z.array(z.string().regex(UUID_V7_REGEX, "Invalid item ID.")).min(1).max(500),
  targetParentId: z.string().regex(UUID_V7_REGEX, "Invalid destination folder ID.").nullable(),
});
export type MoveNodesRequest = z.infer<typeof MoveNodesRequestSchema>;

export const CopyNodesRequestSchema = MoveNodesRequestSchema;
export type CopyNodesRequest = z.infer<typeof CopyNodesRequestSchema>;

export const StarNodeRequestSchema = z.object({
  isStarred: z.boolean(),
});
export type StarNodeRequest = z.infer<typeof StarNodeRequestSchema>;

export const BatchNodeIdsRequestSchema = z.object({
  nodeIds: z.array(z.string().regex(UUID_V7_REGEX, "Invalid item ID.")).min(1).max(500),
});
export type BatchNodeIdsRequest = z.infer<typeof BatchNodeIdsRequestSchema>;

export const ContentDownloadQuerySchema = z.object({
  download: z.enum(["0", "1", "true", "false"]).optional(),
  proxy: z.enum(["0", "1", "true", "false"]).optional(),
});

export const NodeDtoSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  type: z.enum(NODE_TYPES),
  name: z.string(),
  size: z.number(),
  mimeType: z.string().nullable(),
  thumbnailStatus: z.enum(THUMBNAIL_STATUSES),
  thumbnailVersion: z.string().nullable().optional(),
  isStarred: z.boolean(),
  isShared: z.boolean().default(false),
  deletedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type NodeDto = z.infer<typeof NodeDtoSchema>;

export const BreadcrumbItemSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type BreadcrumbItem = z.infer<typeof BreadcrumbItemSchema>;

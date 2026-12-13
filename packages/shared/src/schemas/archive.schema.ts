import { z } from "zod";

export const ArchiveFormatSchema = z.enum(["zip", "rar"]);
export type ArchiveFormat = z.infer<typeof ArchiveFormatSchema>;

export const ArchiveEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  parentPath: z.string(),
  isDirectory: z.boolean(),
  isSymlink: z.boolean(),
  size: z.number().int().nonnegative(),
  compressedSize: z.number().int().nonnegative(),
  isEncrypted: z.boolean(),
  extractable: z.boolean(),
  lastModified: z.string().datetime().nullable(),
});
export type ArchiveEntryDto = z.infer<typeof ArchiveEntrySchema>;

export const ArchivePreviewResponseSchema = z.object({
  nodeId: z.string(),
  fileName: z.string(),
  format: ArchiveFormatSchema,
  isEncrypted: z.boolean(),
  headerEncrypted: z.boolean(),
  totalEntries: z.number().int().nonnegative(),
  totalUncompressedSize: z.number().int().nonnegative(),
  truncated: z.boolean(),
  entries: z.array(ArchiveEntrySchema),
});
export type ArchivePreviewResponse = z.infer<typeof ArchivePreviewResponseSchema>;

export const ArchiveExtractQuerySchema = z.object({
  entryPath: z.string().min(1, "Entry path is required.").max(1024, "Entry path is too long."),
});
export type ArchiveExtractQuery = z.infer<typeof ArchiveExtractQuerySchema>;

export const ArchiveCapabilitiesSchema = z.object({
  zip: z.boolean(),
  rar: z.boolean(),
  maxRarBytes: z.number().int().nonnegative(),
  maxExtractBytes: z.number().int().nonnegative(),
});
export type ArchiveCapabilities = z.infer<typeof ArchiveCapabilitiesSchema>;

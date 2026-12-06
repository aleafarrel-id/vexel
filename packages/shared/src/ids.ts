import { z } from "zod";
import { UUID_V7_REGEX } from "./constants";

export { UUID_V7_REGEX };

export const UserIdSchema = z.string().regex(UUID_V7_REGEX, "Invalid UserId").brand<"UserId">();
export type UserId = z.infer<typeof UserIdSchema>;

export const NodeIdSchema = z.string().regex(UUID_V7_REGEX, "Invalid NodeId").brand<"NodeId">();
export type NodeId = z.infer<typeof NodeIdSchema>;

export const ShareIdSchema = z.string().regex(UUID_V7_REGEX, "Invalid ShareId").brand<"ShareId">();
export type ShareId = z.infer<typeof ShareIdSchema>;

export const UploadSessionIdSchema = z
  .string()
  .regex(UUID_V7_REGEX, "Invalid UploadSessionId")
  .brand<"UploadSessionId">();
export type UploadSessionId = z.infer<typeof UploadSessionIdSchema>;

export const ShareTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{21,64}$/, "Invalid ShareToken")
  .brand<"ShareToken">();
export type ShareToken = z.infer<typeof ShareTokenSchema>;

export const StorageKeySchema = z
  .string()
  .regex(/^(blobs|thumbs)\/[a-zA-Z0-9._-]{8,128}$/, "Invalid StorageKey")
  .refine((val) => !val.includes(".."), "Path traversal sequence rejected")
  .brand<"StorageKey">();
export type StorageKey = z.infer<typeof StorageKeySchema>;

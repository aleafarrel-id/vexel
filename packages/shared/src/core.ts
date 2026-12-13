/**
 * Zero-Zod runtime entrypoint for client bundles (`@vexel/shared/core`).
 * Exports pure constants, MIME/filename utilities, and TypeScript types without pulling
 * Zod runtime schemas into non-form frontend chunks.
 */
export * from "./constants";
export * from "./mime";
export * from "./sanitize";
export type * from "./errors";
export type * from "./ids";
export type * from "./schemas/admin.schema";
export type * from "./schemas/archive.schema";
export type * from "./schemas/auth.schema";
export type * from "./schemas/node.schema";
export type * from "./schemas/share.schema";
export type * from "./schemas/upload.schema";

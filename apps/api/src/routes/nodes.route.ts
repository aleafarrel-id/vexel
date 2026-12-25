import { zValidator } from "@hono/zod-validator";
import {
  ArchiveExtractQuerySchema,
  BatchNodeIdsRequestSchema,
  ContentDownloadQuerySchema,
  CopyNodesRequestSchema,
  CreateFolderRequestSchema,
  ListNodesQuerySchema,
  MoveNodesRequestSchema,
  NodeIdParamSchema,
  RenameNodeRequestSchema,
  SearchNodesQuerySchema,
  StarNodeRequestSchema,
} from "@vexel/shared";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { AppEnv } from "../config/env";
import type { Repositories } from "../db";
import { emitAuditEvent } from "../lib/audit-log";
import { createRequireAuth } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
  createRateLimitMiddleware,
  resolveClientIp,
} from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import type { NodeService } from "../services/node.service";
import type { HonoAppBindings } from "../types/context";
import {
  createArchiveExtractHeadResponse,
  createArchiveExtractResponse,
  createZipArchiveResponse,
  sendStreamOutcome,
} from "./stream-response";

export interface NodesRouteDeps {
  readonly env: AppEnv;
  readonly repos: Repositories;
  readonly nodeService: NodeService;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly logger?: Logger | undefined;
}

export function createNodesRoutes(deps: NodesRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);

  const copyRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "nodes-copy",
    maxRequests: 20,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  const archiveRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "nodes-archive",
    maxRequests: 15,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  const archivePreviewRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "nodes-archive-preview",
    maxRequests: 60,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  const archiveExtractRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "nodes-archive-extract",
    maxRequests: 40,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  // Folders of documents/videos generate one bounded (<= 512 KiB) upload per file the first time
  // they are viewed, so the window is sized for a few hundred files while still capping `sharp` work.
  const thumbnailUploadRateLimit = createRateLimitMiddleware({
    limiter: deps.rateLimiter,
    env: deps.env,
    keyPrefix: "nodes-thumb-put",
    maxRequests: 300,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.get("user")?.id ?? "",
  });

  return new Hono<HonoAppBindings>()
    .use("*", requireAuth)
    .get("/", zValidator("query", ListNodesQuerySchema, zodHook), async (c) => {
      const user = c.get("user");
      const query = c.req.valid("query");
      const result = await deps.nodeService.listFolder(user.id, query);
      return c.json(result, 200);
    })
    .get("/search", zValidator("query", SearchNodesQuerySchema, zodHook), async (c) => {
      const user = c.get("user");
      const query = c.req.valid("query");
      const result = await deps.nodeService.search(user.id, query);
      return c.json(result, 200);
    })
    .post("/folder", zValidator("json", CreateFolderRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const input = c.req.valid("json");
      const node = await deps.nodeService.createFolder(user.id, input);
      return c.json({ node }, 201);
    })
    .patch(
      "/:id/rename",
      zValidator("param", NodeIdParamSchema, zodHook),
      zValidator("json", RenameNodeRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const { name } = c.req.valid("json");
        const node = await deps.nodeService.renameNode(user.id, id, name);
        return c.json({ node }, 200);
      },
    )
    .patch("/move", zValidator("json", MoveNodesRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const input = c.req.valid("json");
      const result = await deps.nodeService.moveNodes(user.id, input);
      return c.json(result, 200);
    })
    .post(
      "/copy",
      copyRateLimit,
      zValidator("json", CopyNodesRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const input = c.req.valid("json");
        const result = await deps.nodeService.copyNodes(user.id, input);
        return c.json(result, 201);
      },
    )
    .patch(
      "/:id/star",
      zValidator("param", NodeIdParamSchema, zodHook),
      zValidator("json", StarNodeRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const { isStarred } = c.req.valid("json");
        const node = await deps.nodeService.setStarred(user.id, id, isStarred);
        return c.json({ node }, 200);
      },
    )
    .post("/trash", zValidator("json", BatchNodeIdsRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeIds } = c.req.valid("json");
      const result = await deps.nodeService.trashNodes(user.id, nodeIds);
      emitAuditEvent(deps.logger, {
        action: "node.trashed",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        targetId: nodeIds.length === 1 ? nodeIds[0] : undefined,
        targetCount: result.trashedCount,
        ip: resolveClientIp(c, deps.env),
        requestId: c.get("requestId"),
      });
      return c.json(result, 200);
    })
    .post("/restore", zValidator("json", BatchNodeIdsRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeIds } = c.req.valid("json");
      const result = await deps.nodeService.restoreNodes(user.id, nodeIds);
      emitAuditEvent(deps.logger, {
        action: "node.restored",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        targetId: nodeIds.length === 1 ? nodeIds[0] : undefined,
        targetCount: result.restoredCount,
        ip: resolveClientIp(c, deps.env),
        requestId: c.get("requestId"),
      });
      return c.json(result, 200);
    })
    .delete("/permanent", zValidator("json", BatchNodeIdsRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeIds } = c.req.valid("json");
      const result = await deps.nodeService.permanentlyDeleteNodes(user.id, nodeIds);
      emitAuditEvent(deps.logger, {
        action: "node.permanently_deleted",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        targetId: nodeIds.length === 1 ? nodeIds[0] : undefined,
        targetCount: result.deletedCount,
        ip: resolveClientIp(c, deps.env),
        requestId: c.get("requestId"),
        meta: { freedBytes: result.freedBytes },
      });
      return c.json(result, 200);
    })
    .delete("/trash/empty", async (c) => {
      const user = c.get("user");
      const result = await deps.nodeService.emptyTrash(user.id);
      emitAuditEvent(deps.logger, {
        action: "node.trash_emptied",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        targetCount: result.deletedCount,
        ip: resolveClientIp(c, deps.env),
        requestId: c.get("requestId"),
        meta: { freedBytes: result.freedBytes },
      });
      return c.json(result, 200);
    })
    .get(
      "/:id/content",
      zValidator("param", NodeIdParamSchema, zodHook),
      zValidator("query", ContentDownloadQuerySchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const { download, proxy } = c.req.valid("query");
        const forceDownload = download === "1" || download === "true";
        const forceProxy = proxy === "1" || proxy === "true";

        const outcome = await deps.nodeService.streamFileContent({
          ownerId: user.id,
          nodeId: id,
          forceDownload,
          forceProxy,
          rangeHeader: c.req.header("range"),
          ifNoneMatch: c.req.header("if-none-match"),
          headOnly: c.req.method === "HEAD",
        });

        return sendStreamOutcome(c, outcome);
      },
    )
    .get("/:id/thumbnail", zValidator("param", NodeIdParamSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const outcome = await deps.nodeService.streamFileThumbnail(
        user.id,
        id,
        c.req.header("if-none-match"),
        c.req.query("v"),
        c.req.method === "HEAD",
      );
      return sendStreamOutcome(c, outcome);
    })
    .put(
      "/:id/thumbnail",
      thumbnailUploadRateLimit,
      zValidator("param", NodeIdParamSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const body = c.req.raw.body;
        if (!body) {
          return c.json(
            { error: { code: "VALIDATION_ERROR", message: "Thumbnail body cannot be empty." } },
            400,
          );
        }
        const rawLength = c.req.header("content-length");
        const parsedLength = rawLength ? Number.parseInt(rawLength, 10) : undefined;
        const result = await deps.nodeService.saveClientThumbnail({
          ownerId: user.id,
          nodeId: id,
          stream: body,
          contentLength: Number.isFinite(parsedLength) ? parsedLength : undefined,
        });
        return c.json(result, 200);
      },
    )
    .post(
      "/:id/thumbnail/unavailable",
      thumbnailUploadRateLimit,
      zValidator("param", NodeIdParamSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const result = await deps.nodeService.markClientThumbnailUnavailable({
          ownerId: user.id,
          nodeId: id,
        });
        return c.json(result, 200);
      },
    )
    .post(
      "/archive",
      archiveRateLimit,
      zValidator("json", BatchNodeIdsRequestSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { nodeIds } = c.req.valid("json");
        const { stream, archiveFileName, estimatedBytes, fileCount } =
          await deps.nodeService.createArchiveZipStream({
            ownerId: user.id,
            nodeIds,
            signal: c.req.raw.signal,
          });

        return createZipArchiveResponse(stream, archiveFileName, {
          estimatedBytes,
          fileCount,
        });
      },
    )
    .get(
      "/:id/archive-preview",
      archivePreviewRateLimit,
      zValidator("param", NodeIdParamSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const result = await deps.nodeService.inspectArchiveForOwner({
          ownerId: user.id,
          nodeId: id,
          signal: c.req.raw.signal,
        });
        return c.json(result, 200);
      },
    )
    .get(
      "/:id/archive-extract",
      archiveExtractRateLimit,
      zValidator("param", NodeIdParamSchema, zodHook),
      zValidator("query", ArchiveExtractQuerySchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const { entryPath } = c.req.valid("query");
        if (c.req.method === "HEAD") {
          const meta = await deps.nodeService.headArchiveEntryForOwner({
            ownerId: user.id,
            nodeId: id,
            entryPath,
            signal: c.req.raw.signal,
          });
          return createArchiveExtractHeadResponse(meta.fileName, meta.declaredSize);
        }
        const extracted = await deps.nodeService.extractArchiveEntryForOwner({
          ownerId: user.id,
          nodeId: id,
          entryPath,
          signal: c.req.raw.signal,
        });
        return createArchiveExtractResponse(extracted.stream, extracted.fileName);
      },
    );
}

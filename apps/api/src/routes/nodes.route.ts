import { zValidator } from "@hono/zod-validator";
import {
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
  resolveContentDisposition,
} from "@vexel/shared";
import { Hono } from "hono";
import type { Repositories } from "../db";
import { createRequireAuth } from "../middleware/auth.middleware";
import { zodHook } from "../middleware/validate";
import type { NodeService } from "../services/node.service";
import type { HonoAppBindings } from "../types/context";

export interface NodesRouteDeps {
  readonly repos: Repositories;
  readonly nodeService: NodeService;
}

export function createNodesRoutes(deps: NodesRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);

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
    .post("/copy", zValidator("json", CopyNodesRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const input = c.req.valid("json");
      const result = await deps.nodeService.copyNodes(user.id, input);
      return c.json(result, 201);
    })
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
      return c.json(result, 200);
    })
    .post("/restore", zValidator("json", BatchNodeIdsRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeIds } = c.req.valid("json");
      const result = await deps.nodeService.restoreNodes(user.id, nodeIds);
      return c.json(result, 200);
    })
    .delete("/permanent", zValidator("json", BatchNodeIdsRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeIds } = c.req.valid("json");
      const result = await deps.nodeService.permanentlyDeleteNodes(user.id, nodeIds);
      return c.json(result, 200);
    })
    .delete("/trash/empty", async (c) => {
      const user = c.get("user");
      const result = await deps.nodeService.emptyTrash(user.id);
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
        });

        if (outcome.kind === "redirect") {
          for (const [k, v] of Object.entries(outcome.headers)) {
            c.header(k, v);
          }
          return c.redirect(outcome.url, 302);
        }

        return new Response(outcome.stream, {
          status: outcome.status,
          headers: outcome.headers,
        });
      },
    )
    .get("/:id/thumbnail", zValidator("param", NodeIdParamSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      const outcome = await deps.nodeService.streamFileThumbnail(user.id, id);

      if (outcome.kind === "redirect") {
        for (const [k, v] of Object.entries(outcome.headers)) {
          c.header(k, v);
        }
        return c.redirect(outcome.url, 302);
      }

      return new Response(outcome.stream, {
        status: outcome.status,
        headers: outcome.headers,
      });
    })
    .put("/:id/thumbnail", zValidator("param", NodeIdParamSchema, zodHook), async (c) => {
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
      const result = await deps.nodeService.saveVideoThumbnail({
        ownerId: user.id,
        nodeId: id,
        stream: body,
        contentLength: Number.isFinite(parsedLength) ? parsedLength : undefined,
      });
      return c.json(result, 200);
    })
    .post("/archive", zValidator("json", BatchNodeIdsRequestSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeIds } = c.req.valid("json");
      const { stream, archiveFileName } = await deps.nodeService.createArchiveZipStream({
        ownerId: user.id,
        nodeIds,
      });

      const disposition = resolveContentDisposition({
        mimeType: "application/zip",
        fileName: archiveFileName,
        forceDownload: true,
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": disposition.contentDispositionHeader,
          "Cache-Control": "private, no-store",
          ...disposition.securityHeaders,
        },
      });
    });
}

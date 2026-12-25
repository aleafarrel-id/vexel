import { zValidator } from "@hono/zod-validator";
import { CompleteUploadSchema, InitUploadSchema, UUID_V7_REGEX } from "@vexel/shared";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { Logger } from "pino";
import { z } from "zod";
import type { AppEnv } from "../config/env";
import type { Repositories } from "../db";
import { emitAuditEvent } from "../lib/audit-log";
import { authenticateSession } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
  createRateLimitMiddleware,
  resolveClientIp,
} from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import {
  type ShareAccessContext,
  type ShareService,
  shareUnlockCookieName,
} from "../services/share.service";
import type { UploadService } from "../services/upload.service";
import type { HonoAppBindings } from "../types/context";

export interface UploadsRouteDeps {
  readonly env: AppEnv;
  readonly repos: Repositories;
  readonly uploadService: UploadService;
  readonly shareService: ShareService;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly logger?: Logger | undefined;
}

const UploadIdParamSchema = z.object({
  uploadId: z.string().regex(UUID_V7_REGEX, "Invalid upload session ID."),
});
const PartParamSchema = z.object({
  uploadId: z.string().regex(UUID_V7_REGEX, "Invalid upload session ID."),
  partNumber: z.coerce.number().int().min(1).max(10000),
});

interface UploadActor {
  readonly ownerId: string;
  readonly shareCtx: ShareAccessContext | null;
}

export function createUploadsRoutes(deps: UploadsRouteDeps) {
  const { env, repos, uploadService, shareService, rateLimiter } = deps;

  const uploadInitRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    env,
    keyPrefix: "upload-init",
    maxRequests: 240,
    windowMs: 5 * 60 * 1000,
  });

  /**
   * Resolves upload caller via either `requireShareAccess('EDITOR')` (when `shareToken` is supplied)
   * or standard authenticated user session (`vexel_session` cookie).
   */
  async function resolveUploadActor(
    c: Context<HonoAppBindings>,
    shareToken: string | undefined,
  ): Promise<UploadActor> {
    if (shareToken) {
      const shareCtx = await shareService.resolveShareAccess({
        token: shareToken,
        requiredPermission: "EDITOR",
        getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
      });
      return { ownerId: shareCtx.rootNode.ownerId, shareCtx };
    }

    const { user } = await authenticateSession(c, repos);
    return { ownerId: user.id, shareCtx: null };
  }

  return (
    new Hono<HonoAppBindings>()
      // POST /api/uploads/init
      .post(
        "/init",
        uploadInitRateLimit,
        zValidator("json", InitUploadSchema, zodHook),
        async (c) => {
          const input = c.req.valid("json");
          const actor = await resolveUploadActor(c, input.shareToken);
          const settings = await repos.settings.getAll();

          const result = await uploadService.initUpload({
            ownerId: actor.ownerId,
            input,
            shareCtx: actor.shareCtx,
            chunkSize: env.UPLOAD_CHUNK_SIZE_BYTES,
            maxFileSizeBytes: settings.max_file_size_bytes,
          });

          return c.json(result, 201);
        },
      )
      // GET /api/uploads/:uploadId/part-url/:partNumber
      .get(
        "/:uploadId/part-url/:partNumber",
        zValidator("param", PartParamSchema, zodHook),
        async (c) => {
          const { uploadId, partNumber } = c.req.valid("param");
          const actor = await resolveUploadActor(c, c.req.header("x-share-token") ?? undefined);

          const result = await uploadService.getPartUrl({
            uploadId,
            ownerId: actor.ownerId,
            shareId: actor.shareCtx?.share.id ?? null,
            partNumber,
          });
          return c.json(result, 200);
        },
      )
      // PUT /api/uploads/:uploadId/part/:partNumber - stream binary chunk
      .put(
        "/:uploadId/part/:partNumber",
        zValidator("param", PartParamSchema, zodHook),
        async (c) => {
          const { uploadId, partNumber } = c.req.valid("param");
          const actor = await resolveUploadActor(c, c.req.header("x-share-token") ?? undefined);

          if (!c.req.raw.body) {
            return c.json(
              {
                error: {
                  code: "VALIDATION_ERROR" as const,
                  message: "Request body is required.",
                },
              },
              400,
            );
          }

          const rawContentLength = c.req.header("content-length");
          const contentLength =
            rawContentLength !== undefined ? Number.parseInt(rawContentLength, 10) : undefined;

          const result = await uploadService.uploadPart({
            uploadId,
            ownerId: actor.ownerId,
            shareId: actor.shareCtx?.share.id ?? null,
            partNumber,
            stream: c.req.raw.body as ReadableStream<Uint8Array>,
            contentLength,
          });

          return c.json(result, 200);
        },
      )
      // POST /api/uploads/:uploadId/complete
      .post(
        "/:uploadId/complete",
        zValidator("param", UploadIdParamSchema, zodHook),
        zValidator("json", CompleteUploadSchema, zodHook),
        async (c) => {
          const { uploadId } = c.req.valid("param");
          const input = c.req.valid("json");
          const actor = await resolveUploadActor(c, c.req.header("x-share-token") ?? undefined);
          const settings = await repos.settings.getAll();

          const node = await uploadService.completeUpload({
            uploadId,
            ownerId: actor.ownerId,
            shareCtx: actor.shareCtx,
            input,
            maxFileSizeBytes: settings.max_file_size_bytes,
          });

          if (actor.shareCtx) {
            emitAuditEvent(deps.logger, {
              action: "share.guest.upload_completed",
              actorType: "guest",
              shareId: actor.shareCtx.share.id,
              targetId: node.id,
              ip: resolveClientIp(c, env),
              requestId: c.get("requestId"),
              meta: { ownerId: actor.ownerId, size: node.size },
            });
          }

          return c.json({ node }, 201);
        },
      )
      // DELETE /api/uploads/:uploadId - abort
      .delete("/:uploadId", zValidator("param", UploadIdParamSchema, zodHook), async (c) => {
        const { uploadId } = c.req.valid("param");
        const actor = await resolveUploadActor(c, c.req.header("x-share-token") ?? undefined);

        await uploadService.abortUpload({
          uploadId,
          ownerId: actor.ownerId,
          shareId: actor.shareCtx?.share.id ?? null,
        });
        return c.json({ success: true as const }, 200);
      })
  );
}

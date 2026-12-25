import { zValidator } from "@hono/zod-validator";
import {
  ArchiveExtractQuerySchema,
  ContentDownloadQuerySchema,
  CreateShareFolderSchema,
  CreateShareSchema,
  ListSharesQuerySchema,
  RenameNodeRequestSchema,
  ShareArchiveRequestSchema,
  UUID_V7_REGEX,
  UnlockShareSchema,
  UpdateShareSchema,
} from "@vexel/shared";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Logger } from "pino";
import { z } from "zod";
import { type AppEnv, resolveCookieSecure } from "../config/env";
import type { Repositories } from "../db";
import { AppError } from "../errors/app-error";
import { emitAuditEvent } from "../lib/audit-log";
import { createRequireAuth } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
  createRateLimitMiddleware,
  resolveClientIp,
} from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import { hashOpaqueToken } from "../services/auth.service";
import {
  type ShareService,
  shareSeekCookieName,
  shareUnlockCookieName,
} from "../services/share.service";
import type { HonoAppBindings } from "../types/context";
import {
  createArchiveExtractHeadResponse,
  createArchiveExtractResponse,
  createZipArchiveResponse,
  sendStreamOutcome,
} from "./stream-response";

export interface SharesRouteDeps {
  readonly env: AppEnv;
  readonly repos: Repositories;
  readonly shareService: ShareService;
  readonly rateLimiter: SlidingWindowRateLimiter;
  readonly unlockRateLimiter?: SlidingWindowRateLimiter | undefined;
  readonly logger?: Logger | undefined;
}

const ShareIdParamSchema = z.object({ id: z.string().regex(UUID_V7_REGEX, "Invalid share ID.") });
const TokenParamSchema = z.object({ token: z.string().min(1).max(128) });
const TokenNodeParamSchema = z.object({
  token: z.string().min(1).max(128),
  nodeId: z.string().regex(UUID_V7_REGEX, "Invalid item ID."),
});
const ParentIdQuerySchema = z.object({
  parentId: z.string().regex(UUID_V7_REGEX, "Invalid folder ID.").optional(),
});

export function createSharesRoutes(deps: SharesRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);
  const { env, shareService, rateLimiter } = deps;
  const unlockLimiter = deps.unlockRateLimiter ?? rateLimiter;

  // Coarse per-IP cap across all share tokens prevents single-IP token spraying
  // from filling the share-unlock limiter's bucket map.
  const unlockIpRateLimit = createRateLimitMiddleware({
    limiter: unlockLimiter,
    persistentStore: deps.repos.rateLimits,
    env,
    keyPrefix: "share-unlock-ip",
    maxRequests: 30,
    windowMs: 5 * 60 * 1000,
  });

  const unlockRateLimit = createRateLimitMiddleware({
    limiter: unlockLimiter,
    persistentStore: deps.repos.rateLimits,
    env,
    keyPrefix: "share-unlock",
    maxRequests: 5,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => hashOpaqueToken(c.req.param("token") ?? ""),
  });

  // Coarse per-IP cap across all share archive endpoints prevents single-IP random-token
  // spraying from flooding the share archive bucket map.
  const shareArchiveIpRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    env,
    keyPrefix: "share-archive-ip",
    maxRequests: 120,
    windowMs: 5 * 60 * 1000,
  });

  const shareArchiveRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    env,
    keyPrefix: "share-archive",
    maxRequests: 15,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.req.param("token") ?? "",
  });

  const shareArchivePreviewRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    env,
    keyPrefix: "share-archive-preview",
    maxRequests: 40,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.req.param("token") ?? "",
  });

  const shareArchiveExtractRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    env,
    keyPrefix: "share-archive-extract",
    maxRequests: 30,
    windowMs: 5 * 60 * 1000,
    extraKey: (c) => c.req.param("token") ?? "",
  });

  // Per-IP cap for guest EDITOR mutations (folder create, rename, delete) to prevent share spam.
  const shareGuestMutationRateLimit = createRateLimitMiddleware({
    limiter: rateLimiter,
    env,
    keyPrefix: "share-guest-mutate",
    maxRequests: 60,
    windowMs: 5 * 60 * 1000,
  });

  // ---------------------------------------------------------------------------
  // Owner endpoints: /api/shares  (requireAuth)
  // ---------------------------------------------------------------------------
  const ownerRoutes = new Hono<HonoAppBindings>()
    .use("*", requireAuth)
    .get("/", zValidator("query", ListSharesQuerySchema, zodHook), async (c) => {
      const user = c.get("user");
      const { nodeId } = c.req.valid("query");
      const shares = await shareService.listShares(user.id, nodeId);
      return c.json({ shares }, 200);
    })
    .post("/", zValidator("json", CreateShareSchema, zodHook), async (c) => {
      const user = c.get("user");
      const input = c.req.valid("json");
      const share = await shareService.createShare(user.id, input);
      emitAuditEvent(deps.logger, {
        action: "share.created",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        shareId: share.id,
        targetId: share.nodeId,
        ip: resolveClientIp(c, env),
        requestId: c.get("requestId"),
        meta: {
          permission: share.permission,
          allowDownload: share.allowDownload,
          requiresPassword: share.requiresPassword,
        },
      });
      return c.json({ share }, 201);
    })
    .patch(
      "/:id",
      zValidator("param", ShareIdParamSchema, zodHook),
      zValidator("json", UpdateShareSchema, zodHook),
      async (c) => {
        const user = c.get("user");
        const { id } = c.req.valid("param");
        const input = c.req.valid("json");
        const share = await shareService.updateShare(id, user.id, input);
        emitAuditEvent(deps.logger, {
          action: "share.updated",
          actorType: user.role === "ADMIN" ? "admin" : "user",
          actorId: user.id,
          shareId: share.id,
          targetId: share.nodeId,
          ip: resolveClientIp(c, env),
          requestId: c.get("requestId"),
          meta: {
            permission: share.permission,
            allowDownload: share.allowDownload,
            requiresPassword: share.requiresPassword,
          },
        });
        return c.json({ share }, 200);
      },
    )
    .delete("/:id", zValidator("param", ShareIdParamSchema, zodHook), async (c) => {
      const user = c.get("user");
      const { id } = c.req.valid("param");
      await shareService.revokeShare(id, user.id);
      emitAuditEvent(deps.logger, {
        action: "share.revoked",
        actorType: user.role === "ADMIN" ? "admin" : "user",
        actorId: user.id,
        shareId: id,
        targetId: id,
        ip: resolveClientIp(c, env),
        requestId: c.get("requestId"),
      });
      return c.json({ success: true as const }, 200);
    });

  // ---------------------------------------------------------------------------
  // Public capability endpoints: /api/s/:token  (no session required)
  // ---------------------------------------------------------------------------
  const publicRoutes = new Hono<HonoAppBindings>()
    // GET /api/s/:token/info - public metadata
    .get("/:token/info", zValidator("param", TokenParamSchema, zodHook), async (c) => {
      const { token } = c.req.valid("param");
      const info = await shareService.getPublicInfo(token, (shareId) =>
        getCookie(c, shareUnlockCookieName(shareId)),
      );
      return c.json({ info }, 200);
    })
    // POST /api/s/:token/unlock - rate-limited (30 / 5m / IP + 5 / 5m / IP+token) password verification
    .post(
      "/:token/unlock",
      unlockIpRateLimit,
      unlockRateLimit,
      zValidator("param", TokenParamSchema, zodHook),
      zValidator("json", UnlockShareSchema, zodHook),
      async (c) => {
        const { token } = c.req.valid("param");
        const { password } = c.req.valid("json");
        // Secondary DB-backed per-token bucket defends against distributed multi-IP brute-force
        // across all container replicas (capability tokens are 192-bit secrets, not public emails).
        const tokenLimit = await deps.repos.rateLimits.consume({
          key: `share-unlock-token:${hashOpaqueToken(token)}`,
          maxRequests: 20,
          windowMs: 15 * 60 * 1000,
        });
        if (!tokenLimit.allowed) {
          c.header("Retry-After", tokenLimit.retryAfterSec.toString());
          throw new AppError(
            "RATE_LIMITED",
            429,
            "Too many unlock attempts for this share link. Please wait a moment before trying again.",
            { retryAfterSec: tokenLimit.retryAfterSec },
          );
        }

        let shareId: string;
        let cookieValue: string;
        try {
          const unlocked = await shareService.unlockShare(token, password);
          shareId = unlocked.shareId;
          cookieValue = unlocked.cookieValue;
        } catch (err) {
          emitAuditEvent(deps.logger, {
            action: "share.unlock.failed",
            actorType: "guest",
            ip: resolveClientIp(c, env),
            requestId: c.get("requestId"),
            meta: { tokenHash: hashOpaqueToken(token).slice(0, 12) },
          });
          throw err;
        }

        const isSecure = resolveCookieSecure({
          cookieSecureEnv: env.COOKIE_SECURE,
          appUrl: env.APP_URL,
          trustProxy: env.TRUST_PROXY,
          forwardedProtoHeader: c.req.header("x-forwarded-proto"),
        });

        // Scope cookie to `/api` so both `/api/s/:token/*` AND guest `/api/uploads/*` receive it.
        // Cookie isolation across shares is guaranteed by unique name `vexel_share_<shareId>` + HMAC binding.
        setCookie(c, shareUnlockCookieName(shareId), cookieValue, {
          httpOnly: true,
          sameSite: "Lax",
          secure: isSecure,
          maxAge: 7 * 24 * 60 * 60,
          path: "/api",
        });

        return c.json({ success: true as const }, 200);
      },
    )
    // GET /api/s/:token/nodes - list children within ShareScope
    .get(
      "/:token/nodes",
      zValidator("param", TokenParamSchema, zodHook),
      zValidator("query", ParentIdQuerySchema, zodHook),
      async (c) => {
        const { token } = c.req.valid("param");
        const { parentId } = c.req.valid("query");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "VIEWER",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
        });
        const result = await shareService.listShareNodes(ctx, parentId ?? null);
        return c.json(result, 200);
      },
    )
    // GET /api/s/:token/nodes/:nodeId/content - stream or presign file within ShareScope
    .get(
      "/:token/nodes/:nodeId/content",
      zValidator("param", TokenNodeParamSchema, zodHook),
      zValidator("query", ContentDownloadQuerySchema, zodHook),
      async (c) => {
        const { token, nodeId } = c.req.valid("param");
        const { download, proxy } = c.req.valid("query");
        const forceDownload = download === "1" || download === "true";
        const forceProxy = proxy === "1" || proxy === "true";

        // Download-limit enforcement runs inside `streamShareFile` so valid HMAC-signed
        // mid-stream Range seeks (`start > 0`) for an already-counted stream succeed even at cap.
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "VIEWER",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
          checkDownloadLimit: false,
        });
        const { outcome, seekCookieValue } = await shareService.streamShareFile(ctx, nodeId, {
          forceDownload,
          forceProxy,
          rangeHeader: c.req.header("range"),
          seekCookieValue: getCookie(c, shareSeekCookieName(ctx.share.id)),
          headOnly: c.req.method === "HEAD",
        });

        if (seekCookieValue) {
          const isSecure = resolveCookieSecure({
            cookieSecureEnv: env.COOKIE_SECURE,
            appUrl: env.APP_URL,
            trustProxy: env.TRUST_PROXY,
            forwardedProtoHeader: c.req.header("x-forwarded-proto"),
          });
          setCookie(c, shareSeekCookieName(ctx.share.id), seekCookieValue, {
            httpOnly: true,
            sameSite: "Lax",
            secure: isSecure,
            maxAge: 2 * 60 * 60,
            path: "/api/s",
          });
          const response = sendStreamOutcome(c, outcome);
          // Attach Set-Cookie when sendStreamOutcome returns a raw Response (stream mode)
          const setCookieVal = c.res.headers.get("Set-Cookie");
          if (setCookieVal && !response.headers.has("Set-Cookie")) {
            response.headers.append("Set-Cookie", setCookieVal);
          }
          return response;
        }

        return sendStreamOutcome(c, outcome);
      },
    )
    // GET /api/s/:token/nodes/:nodeId/thumbnail
    .get(
      "/:token/nodes/:nodeId/thumbnail",
      zValidator("param", TokenNodeParamSchema, zodHook),
      async (c) => {
        const { token, nodeId } = c.req.valid("param");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "VIEWER",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
        });
        const outcome = await shareService.streamShareThumbnail(
          ctx,
          nodeId,
          c.req.header("if-none-match"),
          c.req.query("v"),
          c.req.method === "HEAD",
        );

        return sendStreamOutcome(c, outcome);
      },
    )
    // GET /api/s/:token/nodes/:nodeId/archive-preview - inspect archive manifest within ShareScope
    .get(
      "/:token/nodes/:nodeId/archive-preview",
      shareArchiveIpRateLimit,
      shareArchivePreviewRateLimit,
      zValidator("param", TokenNodeParamSchema, zodHook),
      async (c) => {
        const { token, nodeId } = c.req.valid("param");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "VIEWER",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
        });
        const result = await shareService.inspectShareArchive(ctx, nodeId, c.req.raw.signal);
        return c.json(result, 200);
      },
    )
    // GET /api/s/:token/nodes/:nodeId/archive-extract - stream a single entry within ShareScope
    .get(
      "/:token/nodes/:nodeId/archive-extract",
      shareArchiveIpRateLimit,
      shareArchiveExtractRateLimit,
      zValidator("param", TokenNodeParamSchema, zodHook),
      zValidator("query", ArchiveExtractQuerySchema, zodHook),
      async (c) => {
        const { token, nodeId } = c.req.valid("param");
        const { entryPath } = c.req.valid("query");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "VIEWER",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
          checkDownloadLimit: true,
        });
        if (c.req.method === "HEAD") {
          const meta = await shareService.headShareArchiveEntry(
            ctx,
            nodeId,
            entryPath,
            c.req.raw.signal,
          );
          return createArchiveExtractHeadResponse(meta.fileName, meta.declaredSize);
        }
        const extracted = await shareService.extractShareArchiveEntry(
          ctx,
          nodeId,
          entryPath,
          c.req.raw.signal,
        );
        return createArchiveExtractResponse(extracted.stream, extracted.fileName);
      },
    )
    // POST /api/s/:token/archive - rate-limited streaming ZIP archive of shared folder or selected descendants
    .post(
      "/:token/archive",
      shareArchiveIpRateLimit,
      shareArchiveRateLimit,
      zValidator("param", TokenParamSchema, zodHook),
      zValidator("json", ShareArchiveRequestSchema, zodHook),
      async (c) => {
        const { token } = c.req.valid("param");
        const { nodeIds } = c.req.valid("json");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "VIEWER",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
          checkDownloadLimit: true,
        });
        const { stream, archiveFileName, estimatedBytes, fileCount } =
          await shareService.createShareArchiveZipStream(ctx, nodeIds, c.req.raw.signal);

        return createZipArchiveResponse(stream, archiveFileName, {
          estimatedBytes,
          fileCount,
        });
      },
    )
    // POST /api/s/:token/folder - create subfolder (EDITOR only)
    .post(
      "/:token/folder",
      shareGuestMutationRateLimit,
      zValidator("param", TokenParamSchema, zodHook),
      zValidator("json", CreateShareFolderSchema, zodHook),
      async (c) => {
        const { token } = c.req.valid("param");
        const { name, parentId } = c.req.valid("json");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "EDITOR",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
        });
        const node = await shareService.createGuestFolder(ctx, name, parentId ?? null);
        emitAuditEvent(deps.logger, {
          action: "share.guest.folder_created",
          actorType: "guest",
          shareId: ctx.share.id,
          targetId: node.id,
          ip: resolveClientIp(c, env),
          requestId: c.get("requestId"),
          meta: { ownerId: ctx.rootNode.ownerId },
        });
        return c.json({ node }, 201);
      },
    )
    // PATCH /api/s/:token/nodes/:nodeId/rename - rename descendant (EDITOR only, not root)
    .patch(
      "/:token/nodes/:nodeId/rename",
      shareGuestMutationRateLimit,
      zValidator("param", TokenNodeParamSchema, zodHook),
      zValidator("json", RenameNodeRequestSchema, zodHook),
      async (c) => {
        const { token, nodeId } = c.req.valid("param");
        const { name } = c.req.valid("json");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "EDITOR",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
        });
        const node = await shareService.renameGuestNode(ctx, nodeId, name);
        emitAuditEvent(deps.logger, {
          action: "share.guest.node_renamed",
          actorType: "guest",
          shareId: ctx.share.id,
          targetId: node.id,
          ip: resolveClientIp(c, env),
          requestId: c.get("requestId"),
          meta: { ownerId: ctx.rootNode.ownerId },
        });
        return c.json({ node }, 200);
      },
    )
    // DELETE /api/s/:token/nodes/:nodeId - soft-delete descendant (EDITOR only, not root)
    .delete(
      "/:token/nodes/:nodeId",
      shareGuestMutationRateLimit,
      zValidator("param", TokenNodeParamSchema, zodHook),
      async (c) => {
        const { token, nodeId } = c.req.valid("param");
        const ctx = await shareService.resolveShareAccess({
          token,
          requiredPermission: "EDITOR",
          getUnlockCookie: (shareId) => getCookie(c, shareUnlockCookieName(shareId)),
        });
        await shareService.deleteGuestNode(ctx, nodeId);
        emitAuditEvent(deps.logger, {
          action: "share.guest.node_deleted",
          actorType: "guest",
          shareId: ctx.share.id,
          targetId: nodeId,
          ip: resolveClientIp(c, env),
          requestId: c.get("requestId"),
          meta: { ownerId: ctx.rootNode.ownerId },
        });
        return c.json({ success: true as const }, 200);
      },
    );

  return { ownerRoutes, publicRoutes };
}

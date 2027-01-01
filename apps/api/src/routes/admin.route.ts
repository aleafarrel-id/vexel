import { zValidator } from "@hono/zod-validator";
import {
  AdminBackupNameParamSchema,
  AdminUserIdParamSchema,
  CreateInviteSchema,
  DeleteAdminUserRequestSchema,
  InviteIdParamSchema,
  ListAdminUsersQuerySchema,
  RestoreAdminBackupRequestSchema,
  UpdateAdminSettingsSchema,
  UpdateAdminUserSchema,
  resolveContentDisposition,
} from "@vexel/shared";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { AppEnv } from "../config/env";
import type { Repositories } from "../db";
import { AppError } from "../errors/app-error";
import { emitAuditEvent } from "../lib/audit-log";
import { createRequireAuth, requireAdmin } from "../middleware/auth.middleware";
import {
  type SlidingWindowRateLimiter,
  createRateLimitMiddleware,
  resolveClientIp,
} from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import type { AdminService } from "../services/admin.service";
import type { HonoAppBindings } from "../types/context";

export interface AdminRouteDeps {
  readonly env?: AppEnv | undefined;
  readonly repos: Repositories;
  readonly adminService: AdminService;
  readonly rateLimiter?: SlidingWindowRateLimiter | undefined;
  readonly markDraining?: (() => void) | undefined;
  readonly onRestoreRestart?: (() => void) | undefined;
  readonly logger?: Logger | undefined;
}

export function createAdminRoutes(deps: AdminRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);
  const { adminService } = deps;

  const makeBackupRateLimit = (prefix: string, maxRequests: number) =>
    deps.env && deps.rateLimiter
      ? createRateLimitMiddleware({
          env: deps.env,
          limiter: deps.rateLimiter,
          persistentStore: deps.repos.rateLimits,
          keyPrefix: prefix,
          maxRequests,
          windowMs: 15 * 60 * 1000,
          extraKey: (c) => c.get("user")?.id ?? "",
        })
      : async (_c: unknown, next: () => Promise<void>) => next();

  const backupRunRateLimit = makeBackupRateLimit("admin-backup-run", 5);
  const backupUploadRateLimit = makeBackupRateLimit("admin-backup-upload", 5);
  const backupDeleteRateLimit = makeBackupRateLimit("admin-backup-delete", 10);
  const backupRestoreRateLimit = makeBackupRateLimit("admin-backup-restore", 5);

  return (
    new Hono<HonoAppBindings>()
      .use("*", requireAuth, requireAdmin)
      .get("/overview", async (c) => {
        const overview = await adminService.getOverview();
        return c.json(overview, 200);
      })
      .get("/users", zValidator("query", ListAdminUsersQuerySchema, zodHook), async (c) => {
        const query = c.req.valid("query");
        const result = await adminService.listUsers(query);
        return c.json(result, 200);
      })
      .patch(
        "/users/:id",
        zValidator("param", AdminUserIdParamSchema, zodHook),
        zValidator("json", UpdateAdminUserSchema, zodHook),
        async (c) => {
          const actor = c.get("user");
          const { id } = c.req.valid("param");
          const input = c.req.valid("json");
          const user = await adminService.updateUser({
            actorUserId: actor.id,
            targetUserId: id,
            input,
          });
          emitAuditEvent(deps.logger, {
            action: "admin.user.updated",
            actorType: "admin",
            actorId: actor.id,
            targetId: id,
            ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
            requestId: c.get("requestId"),
            meta: {
              ...(input.role !== undefined ? { role: input.role } : {}),
              ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
              ...(input.storageQuota !== undefined ? { storageQuota: input.storageQuota } : {}),
            },
          });
          return c.json({ user }, 200);
        },
      )
      .delete(
        "/users/:id",
        zValidator("param", AdminUserIdParamSchema, zodHook),
        zValidator("json", DeleteAdminUserRequestSchema, zodHook),
        async (c) => {
          const actor = c.get("user");
          const { id } = c.req.valid("param");
          const input = c.req.valid("json");
          await adminService.deleteUser({
            actorUserId: actor.id,
            targetUserId: id,
            input,
          });
          emitAuditEvent(deps.logger, {
            action: "admin.user.deleted",
            actorType: "admin",
            actorId: actor.id,
            targetId: id,
            ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
            requestId: c.get("requestId"),
          });
          return c.json({ success: true as const }, 200);
        },
      )
      .post(
        "/users/:id/reset-link",
        zValidator("param", AdminUserIdParamSchema, zodHook),
        async (c) => {
          const actor = c.get("user");
          const { id } = c.req.valid("param");
          const result = await adminService.createPasswordResetLink({
            actorUserId: actor.id,
            targetUserId: id,
          });
          emitAuditEvent(deps.logger, {
            action: "admin.password_reset_issued",
            actorType: "admin",
            actorId: actor.id,
            targetId: id,
            ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
            requestId: c.get("requestId"),
          });
          return c.json(result, 201);
        },
      )
      .get("/settings", async (c) => {
        const settings = await adminService.getSettings();
        return c.json({ settings }, 200);
      })
      .patch("/settings", zValidator("json", UpdateAdminSettingsSchema, zodHook), async (c) => {
        const actor = c.get("user");
        const input = c.req.valid("json");
        const settings = await adminService.updateSettings(input);
        emitAuditEvent(deps.logger, {
          action: "admin.settings.updated",
          actorType: "admin",
          actorId: actor.id,
          ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
          requestId: c.get("requestId"),
          meta: { updatedKeys: Object.keys(input).sort().join(",") },
        });
        return c.json({ settings }, 200);
      })
      .get("/invites", async (c) => {
        const invites = await adminService.listInvites();
        return c.json({ invites }, 200);
      })
      .post("/invites", zValidator("json", CreateInviteSchema, zodHook), async (c) => {
        const actor = c.get("user");
        const input = c.req.valid("json");
        const result = await adminService.createInvite(actor.id, input);
        emitAuditEvent(deps.logger, {
          action: "admin.invite.created",
          actorType: "admin",
          actorId: actor.id,
          targetId: result.invite.id,
          ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
          requestId: c.get("requestId"),
          meta: { maxUses: result.invite.maxUses },
        });
        return c.json(result, 201);
      })
      .delete("/invites/:id", zValidator("param", InviteIdParamSchema, zodHook), async (c) => {
        const actor = c.get("user");
        const { id } = c.req.valid("param");
        await adminService.deleteInvite(id);
        emitAuditEvent(deps.logger, {
          action: "admin.invite.revoked",
          actorType: "admin",
          actorId: actor.id,
          targetId: id,
          ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
          requestId: c.get("requestId"),
        });
        return c.json({ success: true as const }, 200);
      })
      // ---- Backups & Staged SQLite Restore -----------------------------------
      .get("/backups", async (c) => {
        const result = adminService.listBackups();
        return c.json(result, 200);
      })
      .post("/backups", backupRunRateLimit, async (c) => {
        const actor = c.get("user");
        const snapshot = await adminService.createBackup();
        emitAuditEvent(deps.logger, {
          action: "admin.backup.created",
          actorType: "admin",
          actorId: actor.id,
          ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
          requestId: c.get("requestId"),
          meta: {
            name: snapshot.name,
            sizeBytes: snapshot.sizeBytes,
            origin: snapshot.origin,
          },
        });
        return c.json({ snapshot }, 201);
      })
      .post("/backups/upload", backupUploadRateLimit, async (c) => {
        const actor = c.get("user");
        const rawBody = c.req.raw.body;
        if (!rawBody) {
          throw new AppError("VALIDATION_ERROR", 400, "Backup upload body cannot be empty.");
        }
        const rawContentLength = c.req.header("content-length");
        const parsedLength =
          rawContentLength !== undefined && /^\d+$/.test(rawContentLength)
            ? Number.parseInt(rawContentLength, 10)
            : undefined;
        const snapshot = await adminService.uploadBackup({
          stream: rawBody,
          contentLength: parsedLength,
        });
        emitAuditEvent(deps.logger, {
          action: "admin.backup.uploaded",
          actorType: "admin",
          actorId: actor.id,
          ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
          requestId: c.get("requestId"),
          meta: {
            name: snapshot.name,
            sizeBytes: snapshot.sizeBytes,
          },
        });
        return c.json({ snapshot }, 201);
      })
      .get(
        "/backups/:name",
        zValidator("param", AdminBackupNameParamSchema, zodHook),
        async (c) => {
          const actor = c.get("user");
          const { name } = c.req.valid("param");
          if (c.req.method === "HEAD") {
            const stat = adminService.statBackupDownload(name);
            const disposition = resolveContentDisposition({
              mimeType: "application/octet-stream",
              fileName: stat.fileName,
              forceDownload: true,
            });
            return new Response(null, {
              status: 200,
              headers: {
                "Content-Type": disposition.safeContentType,
                "Content-Disposition": disposition.contentDispositionHeader,
                "Content-Length": String(stat.sizeBytes),
                "Cache-Control": "private, no-store",
                ...disposition.securityHeaders,
              },
            });
          }
          const download = adminService.openBackupDownload(name);
          const disposition = resolveContentDisposition({
            mimeType: "application/octet-stream",
            fileName: download.fileName,
            forceDownload: true,
          });
          emitAuditEvent(deps.logger, {
            action: "admin.backup.downloaded",
            actorType: "admin",
            actorId: actor.id,
            ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
            requestId: c.get("requestId"),
            meta: {
              name: download.fileName,
              sizeBytes: download.sizeBytes,
            },
          });
          return new Response(download.stream, {
            status: 200,
            headers: {
              "Content-Type": disposition.safeContentType,
              "Content-Disposition": disposition.contentDispositionHeader,
              "Content-Length": String(download.sizeBytes),
              "Cache-Control": "private, no-store",
              ...disposition.securityHeaders,
            },
          });
        },
      )
      .delete(
        "/backups/:name",
        backupDeleteRateLimit,
        zValidator("param", AdminBackupNameParamSchema, zodHook),
        async (c) => {
          const actor = c.get("user");
          const { name } = c.req.valid("param");
          await adminService.deleteBackup(name);
          emitAuditEvent(deps.logger, {
            action: "admin.backup.deleted",
            actorType: "admin",
            actorId: actor.id,
            ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
            requestId: c.get("requestId"),
            meta: { name },
          });
          return c.json({ success: true as const }, 200);
        },
      )
      .post(
        "/backups/:name/restore",
        backupRestoreRateLimit,
        zValidator("param", AdminBackupNameParamSchema, zodHook),
        zValidator("json", RestoreAdminBackupRequestSchema, zodHook),
        async (c) => {
          const actor = c.get("user");
          const { name } = c.req.valid("param");
          const { currentPassword } = c.req.valid("json");
          const result = await adminService.scheduleBackupRestore({
            actorUserId: actor.id,
            name,
            currentPassword,
          });
          deps.markDraining?.();
          emitAuditEvent(deps.logger, {
            action: "admin.backup.restore_scheduled",
            actorType: "admin",
            actorId: actor.id,
            ip: deps.env ? resolveClientIp(c, deps.env) : undefined,
            requestId: c.get("requestId"),
            meta: {
              name,
              preRestoreBackupName: result.preRestoreBackupName,
            },
          });
          deps.onRestoreRestart?.();
          return c.json(result, 202, { Connection: "close" });
        },
      )
  );
}

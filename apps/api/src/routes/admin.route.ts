import { zValidator } from "@hono/zod-validator";
import {
  AdminUserIdParamSchema,
  CreateInviteSchema,
  DeleteAdminUserRequestSchema,
  InviteIdParamSchema,
  ListAdminUsersQuerySchema,
  UpdateAdminSettingsSchema,
  UpdateAdminUserSchema,
} from "@vexel/shared";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { AppEnv } from "../config/env";
import type { Repositories } from "../db";
import { emitAuditEvent } from "../lib/audit-log";
import { createRequireAuth, requireAdmin } from "../middleware/auth.middleware";
import { resolveClientIp } from "../middleware/rate-limit.middleware";
import { zodHook } from "../middleware/validate";
import type { AdminService } from "../services/admin.service";
import type { HonoAppBindings } from "../types/context";

export interface AdminRouteDeps {
  readonly env?: AppEnv | undefined;
  readonly repos: Repositories;
  readonly adminService: AdminService;
  readonly logger?: Logger | undefined;
}

export function createAdminRoutes(deps: AdminRouteDeps) {
  const requireAuth = createRequireAuth(deps.repos);
  const { adminService } = deps;

  return new Hono<HonoAppBindings>()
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
    });
}

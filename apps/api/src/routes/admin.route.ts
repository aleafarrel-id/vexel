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
import type { Repositories } from "../db";
import { createRequireAuth, requireAdmin } from "../middleware/auth.middleware";
import { zodHook } from "../middleware/validate";
import type { AdminService } from "../services/admin.service";
import type { HonoAppBindings } from "../types/context";

export interface AdminRouteDeps {
  readonly repos: Repositories;
  readonly adminService: AdminService;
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
        return c.json(result, 201);
      },
    )
    .get("/settings", async (c) => {
      const settings = await adminService.getSettings();
      return c.json({ settings }, 200);
    })
    .patch("/settings", zValidator("json", UpdateAdminSettingsSchema, zodHook), async (c) => {
      const input = c.req.valid("json");
      const settings = await adminService.updateSettings(input);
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
      return c.json(result, 201);
    })
    .delete("/invites/:id", zValidator("param", InviteIdParamSchema, zodHook), async (c) => {
      const { id } = c.req.valid("param");
      await adminService.deleteInvite(id);
      return c.json({ success: true as const }, 200);
    });
}

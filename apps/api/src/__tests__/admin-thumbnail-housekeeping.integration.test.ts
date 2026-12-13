import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AdminInviteDtoSchema,
  AdminOverviewDtoSchema,
  AdminSettingsDtoSchema,
  AdminUserDtoSchema,
  CreateInviteResponseDtoSchema,
  ErrorEnvelopeSchema,
  NodeDtoSchema,
  PublicUserSchema,
  ResetLinkResponseDtoSchema,
  ShareDtoSchema,
  SystemStatusSchema,
  SystemStorageStatusSchema,
  UploadSessionDtoSchema,
  UploadedPartDtoSchema,
} from "@vexel/shared";
import sharp from "sharp";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import type { HousekeepingJob } from "../jobs/housekeeping.job";
import type { ThumbnailService } from "../services/thumbnail.service";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";

const AuthUserEnvelopeSchema = z.object({ user: PublicUserSchema });
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });
const ShareEnvelopeSchema = z.object({ share: ShareDtoSchema });
const AdminUsersListEnvelopeSchema = z.object({
  users: z.array(AdminUserDtoSchema),
  total: z.number(),
});
const AdminUserEnvelopeSchema = z.object({ user: AdminUserDtoSchema });
const AdminSettingsEnvelopeSchema = z.object({ settings: AdminSettingsDtoSchema });
const AdminInvitesEnvelopeSchema = z.object({ invites: z.array(AdminInviteDtoSchema) });

async function removeWithRetry(path: string, attempts = 10, delayMs = 150): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      for (const ext of ["-wal", "-shm"]) {
        try {
          rmSync(`${path}/db/vexel.sqlite${ext}`, { force: true });
        } catch {
          // ignore
        }
      }
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      if (i === attempts - 1) return;
      await Bun.sleep(delayMs);
    }
  }
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  const pair = setCookieHeader.split(";")[0];
  if (!pair) throw new Error("Malformed Set-Cookie header");
  return pair;
}

describe("Admin Console, Bounded Sharp ThumbnailService & HousekeepingJob Integration", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;
  let app: ReturnType<typeof createApp>["app"];
  let thumbnailService: ThumbnailService;
  let housekeepingJob: HousekeepingJob;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-admin-thumb-hk-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      MAX_THUMBNAIL_CONCURRENCY: "2",
      TRASH_RETENTION_DAYS: "30",
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(tempDir);
    const created = createApp({ env, db, storage });
    app = created.app;
    thumbnailService = created.thumbnailService;
    housekeepingJob = created.housekeepingJob;
  });

  afterEach(async () => {
    housekeepingJob.stop();
    await thumbnailService.stop();
    await db.close();
    Bun.gc(true);
    await removeWithRetry(tempDir);
  });

  async function seedAdminAndMember() {
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice Admin",
        email: "alice@vexel.local",
        password: "alice-admin-password",
      }),
    });
    expect(setupRes.status).toBe(201);
    const adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const admin = AuthUserEnvelopeSchema.parse(await setupRes.json()).user;

    await db.repos.settings.set("registration_mode", "OPEN");

    const bobRes = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Bob Member",
        email: "bob@vexel.local",
        password: "bob-member-password",
      }),
    });
    expect(bobRes.status).toBe(201);
    const bobCookie = extractCookiePair(bobRes.headers.get("set-cookie"));
    const bob = AuthUserEnvelopeSchema.parse(await bobRes.json()).user;

    return { admin, adminCookie, bob, bobCookie };
  }

  it("enforces Admin RBAC, anti-lockout, session revocation on suspend, SMTP-free password reset links, settings, and invites", async () => {
    const { admin, adminCookie, bob, bobCookie } = await seedAdminAndMember();

    // Unauthenticated & non-admin requests are rejected
    expect((await app.request(`${APP_ORIGIN}/api/admin/overview`)).status).toBe(401);
    const bobAdminAttempt = await app.request(`${APP_ORIGIN}/api/admin/overview`, {
      headers: { Cookie: bobCookie },
    });
    expect(bobAdminAttempt.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await bobAdminAttempt.json()).error.code).toBe("FORBIDDEN");

    // Overview returns live metrics
    const overview = AdminOverviewDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/admin/overview`, {
          headers: { Cookie: adminCookie },
        })
      ).json(),
    );
    expect(overview).toMatchObject({
      totalUsers: 2,
      activeUsers: 2,
      totalFiles: 0,
      totalFolders: 0,
      totalStorageUsed: 0,
      storagePlanBytes: -1,
      dbDriver: "sqlite",
      storageDriver: "local",
      thumbnailQueueDepth: 0,
    });
    expect(overview.activity).toHaveLength(30);
    expect(
      overview.activity.every((point) => point.filesAdded === 0 && point.bytesAdded === 0),
    ).toBe(true);

    // Users list never leaks passwordHash and supports search
    const rawUsersJson = await (
      await app.request(`${APP_ORIGIN}/api/admin/users?q=bob`, {
        headers: { Cookie: adminCookie },
      })
    ).json();
    expect(JSON.stringify(rawUsersJson)).not.toContain("passwordHash");
    const usersList = AdminUsersListEnvelopeSchema.parse(rawUsersJson);
    expect(usersList.total).toBe(1);
    expect(usersList.users[0]?.id).toBe(bob.id);

    // Anti-lockout: Admin cannot suspend or demote themselves
    const selfSuspend = await app.request(`${APP_ORIGIN}/api/admin/users/${admin.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ isActive: false }),
    });
    expect(selfSuspend.status).toBe(400);

    const selfDemote = await app.request(`${APP_ORIGIN}/api/admin/users/${admin.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ role: "USER" }),
    });
    expect(selfDemote.status).toBe(400);

    // Suspending Bob updates quota and immediately invalidates Bob's existing session
    const suspendBob = await app.request(`${APP_ORIGIN}/api/admin/users/${bob.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ isActive: false, storageQuota: 50_000 }),
    });
    expect(suspendBob.status).toBe(200);
    const updatedBob = AdminUserEnvelopeSchema.parse(await suspendBob.json()).user;
    expect(updatedBob.isActive).toBe(false);
    expect(updatedBob.storageQuota).toBe(50_000);

    expect(
      (await app.request(`${APP_ORIGIN}/api/auth/me`, { headers: { Cookie: bobCookie } })).status,
    ).toBe(401);

    const suspendedLogin = await app.request(`${APP_ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ email: "bob@vexel.local", password: "bob-member-password" }),
    });
    expect(suspendedLogin.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await suspendedLogin.json()).error.code).toBe(
      "ACCOUNT_SUSPENDED",
    );

    // Re-activate Bob and issue a one-time SMTP-free password reset link
    await app.request(`${APP_ORIGIN}/api/admin/users/${bob.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ isActive: true }),
    });

    const resetLinkRes = await app.request(`${APP_ORIGIN}/api/admin/users/${bob.id}/reset-link`, {
      method: "POST",
      headers: { Cookie: adminCookie, Origin: APP_ORIGIN },
    });
    expect(resetLinkRes.status).toBe(201);
    const resetLink = ResetLinkResponseDtoSchema.parse(await resetLinkRes.json());
    const resetToken = new URL(resetLink.resetUrl).searchParams.get("token");
    expect(resetToken).toBeTruthy();

    // Consume reset token once -> succeeds; second use fails
    const consumeReset = await app.request(`${APP_ORIGIN}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ token: resetToken, newPassword: "bob-brand-new-password" }),
    });
    expect(consumeReset.status).toBe(200);

    const replayReset = await app.request(`${APP_ORIGIN}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ token: resetToken, newPassword: "attacker-password" }),
    });
    expect(replayReset.status).toBe(400);

    const loginNewPwd = await app.request(`${APP_ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ email: "bob@vexel.local", password: "bob-brand-new-password" }),
    });
    expect(loginNewPwd.status).toBe(200);

    // Admin settings update reflects on GET /api/system/status
    const patchSettings = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        instanceName: "Acme Vault",
        registrationMode: "INVITE_ONLY",
        defaultQuotaBytes: 2_000_000,
        maxFileSizeBytes: 1_000_000,
        storagePlanBytes: 10_737_418_240,
      }),
    });
    expect(patchSettings.status).toBe(200);
    const savedSettings = AdminSettingsEnvelopeSchema.parse(await patchSettings.json()).settings;
    expect(savedSettings.instanceName).toBe("Acme Vault");
    expect(savedSettings.registrationMode).toBe("INVITE_ONLY");
    expect(savedSettings.storagePlanBytes).toBe(10_737_418_240);
    expect(savedSettings.storageDriver).toBe("local");

    const updatedOverview = AdminOverviewDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/admin/overview`, {
          headers: { Cookie: adminCookie },
        })
      ).json(),
    );
    expect(updatedOverview.storagePlanBytes).toBe(10_737_418_240);

    // Local disk with an explicit workspace storage limit returns planCapacityBytes and enforces it on uploads
    const localStorageWithCap = SystemStorageStatusSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/system/storage`, {
          headers: { Cookie: adminCookie },
        })
      ).json(),
    );
    expect(localStorageWithCap.driver).toBe("local");
    expect(localStorageWithCap.planCapacityBytes).toBe(10_737_418_240);
    expect(localStorageWithCap.workspaceStorageUsed).toBe(0);

    // Tightening the workspace limit below a file's size blocks uploads with 413 QUOTA_EXCEEDED
    await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ storagePlanBytes: 64 }),
    });
    const overCapInit = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "too-big-for-workspace-cap.txt",
        mimeType: "text/plain",
        totalSize: 128,
      }),
    });
    expect(overCapInit.status).toBe(413);
    expect(ErrorEnvelopeSchema.parse(await overCapInit.json()).error.code).toBe("QUOTA_EXCEEDED");

    // Reset workspace limit back to Auto (-1)
    await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ storagePlanBytes: -1 }),
    });

    const systemStatus = SystemStatusSchema.parse(
      await (await app.request(`${APP_ORIGIN}/api/system/status`)).json(),
    );
    expect(systemStatus.instanceName).toBe("Acme Vault");
    expect(systemStatus.registrationMode).toBe("INVITE_ONLY");
    expect(systemStatus.maxUploadSizeBytes).toBe(1_000_000);

    // Admin invites: create, list (no tokenHash leak), redeem, and delete
    const createdInvite = CreateInviteResponseDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/admin/invites`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({ maxUses: 1, expiresInHours: 24 }),
        })
      ).json(),
    );
    const inviteCode = new URL(createdInvite.inviteUrl).searchParams.get("invite");
    expect(inviteCode).toBeTruthy();

    const rawInvitesJson = await (
      await app.request(`${APP_ORIGIN}/api/admin/invites`, {
        headers: { Cookie: adminCookie },
      })
    ).json();
    expect(JSON.stringify(rawInvitesJson)).not.toContain("tokenHash");
    const invitesList = AdminInvitesEnvelopeSchema.parse(rawInvitesJson).invites;
    expect(invitesList).toHaveLength(1);

    const charlieReg = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Charlie",
        email: "charlie@vexel.local",
        password: "charlie-secure-password",
        inviteToken: inviteCode,
      }),
    });
    expect(charlieReg.status).toBe(201);

    const deleteInvite = await app.request(
      `${APP_ORIGIN}/api/admin/invites/${createdInvite.invite.id}`,
      {
        method: "DELETE",
        headers: { Cookie: adminCookie, Origin: APP_ORIGIN },
      },
    );
    expect(deleteInvite.status).toBe(200);
  });

  it("generates 400x400 WebP thumbnails on image upload, serves private & shared thumbnails, skips SVGs, and fails gracefully on corrupt images", async () => {
    const { adminCookie, bobCookie } = await seedAdminAndMember();

    // Helper to upload a single-part file via /api/uploads
    async function uploadSinglePart(fileName: string, mimeType: string, bytes: Uint8Array) {
      const init = UploadSessionDtoSchema.parse(
        await (
          await app.request(`${APP_ORIGIN}/api/uploads/init`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: adminCookie,
              Origin: APP_ORIGIN,
            },
            body: JSON.stringify({
              parentId: null,
              fileName,
              mimeType,
              totalSize: bytes.byteLength,
            }),
          })
        ).json(),
      );
      const part = UploadedPartDtoSchema.parse(
        await (
          await app.request(`${APP_ORIGIN}/api/uploads/${init.uploadId}/part/1`, {
            method: "PUT",
            headers: { Cookie: adminCookie, Origin: APP_ORIGIN },
            body: bytes,
          })
        ).json(),
      );
      const completeRes = await app.request(`${APP_ORIGIN}/api/uploads/${init.uploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({ parts: [part] }),
      });
      expect(completeRes.status).toBe(201);
      return NodeEnvelopeSchema.parse(await completeRes.json()).node;
    }

    // 1. Real 800x600 PNG -> auto-enqueues WebP thumbnail resized proportionally to 400x300
    const pngBuf = await sharp({
      create: { width: 800, height: 600, channels: 3, background: { r: 24, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();
    const photoNode = await uploadSinglePart("landscape.png", "image/png", new Uint8Array(pngBuf));
    expect(photoNode.thumbnailStatus).toBe("PENDING");

    await thumbnailService.waitForIdle();

    const thumbRes = await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/thumbnail`, {
      headers: { Cookie: adminCookie },
    });
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get("content-type")).toBe("image/webp");
    expect(thumbRes.headers.get("cache-control")).toBe("private, no-cache");
    expect(thumbRes.headers.get("x-content-type-options")).toBe("nosniff");

    const thumbMeta = await sharp(Buffer.from(await thumbRes.arrayBuffer())).metadata();
    expect(thumbMeta.format).toBe("webp");
    expect(thumbMeta.width).toBe(400);
    expect(thumbMeta.height).toBe(300);

    // Cross-user anti-IDOR: Bob cannot fetch Alice's thumbnail
    expect(
      (
        await app.request(`${APP_ORIGIN}/api/nodes/${photoNode.id}/thumbnail`, {
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);

    // Shared thumbnail works on public share route
    const share = ShareEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/shares`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: adminCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({ nodeId: photoNode.id, permission: "VIEWER" }),
        })
      ).json(),
    ).share;
    const sharedThumb = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${photoNode.id}/thumbnail`,
    );
    expect(sharedThumb.status).toBe(200);
    expect(sharedThumb.headers.get("content-type")).toBe("image/webp");

    // 2. SVG upload MUST NOT trigger sharp thumbnailing (anti-SSRF/DoS)
    const svgNode = await uploadSinglePart(
      "icon.svg",
      "image/svg+xml",
      new TextEncoder().encode("<svg><script>alert(1)</script></svg>"),
    );
    expect(svgNode.thumbnailStatus).toBe("NONE");

    // 3. Corrupt PNG bytes fail gracefully without crashing worker and mark FAILED
    const corruptNode = await uploadSinglePart(
      "corrupt.png",
      "image/png",
      new TextEncoder().encode("this-is-not-a-real-png-binary"),
    );
    await thumbnailService.waitForIdle();
    const failedRow = await db.repos.nodes.findById(corruptNode.id);
    expect(failedRow?.thumbnailStatus).toBe("FAILED");
    expect(
      (
        await app.request(`${APP_ORIGIN}/api/nodes/${corruptNode.id}/thumbnail`, {
          headers: { Cookie: adminCookie },
        })
      ).status,
    ).toBe(404);

    // 4. Client-extracted video poster upload (PUT /api/nodes/:id/thumbnail) sanitizes through sharp
    const videoNode = await uploadSinglePart(
      "clip.mp4",
      "video/mp4",
      new TextEncoder().encode("placeholder-video-bytes"),
    );
    expect(videoNode.thumbnailStatus).toBe("NONE");

    // Reject non-image bytes on video thumbnail upload
    const badPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Cookie: adminCookie, Origin: APP_ORIGIN, "Content-Type": "image/webp" },
      body: new TextEncoder().encode("not-an-image"),
    });
    expect(badPosterRes.status).toBe(400);

    // Reject client thumbnail uploads for non-video files (e.g. SVG)
    const nonVideoPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${svgNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Cookie: adminCookie, Origin: APP_ORIGIN, "Content-Type": "image/png" },
      body: pngBuf,
    });
    expect(nonVideoPosterRes.status).toBe(400);

    // Reject cross-user video thumbnail upload
    const bobPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Cookie: bobCookie, Origin: APP_ORIGIN, "Content-Type": "image/png" },
      body: pngBuf,
    });
    expect(bobPosterRes.status).toBe(404);

    // Valid poster upload re-encodes to 400x400 WebP, marks READY, and serves via GET /thumbnail
    const okPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Cookie: adminCookie, Origin: APP_ORIGIN, "Content-Type": "image/png" },
      body: pngBuf,
    });
    expect(okPosterRes.status).toBe(200);
    const savedVideoThumb = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      headers: { Cookie: adminCookie },
    });
    expect(savedVideoThumb.status).toBe(200);
    expect(savedVideoThumb.headers.get("content-type")).toBe("image/webp");
    const savedVideoThumbMeta = await sharp(
      new Uint8Array(await savedVideoThumb.arrayBuffer()),
    ).metadata();
    expect(savedVideoThumbMeta.format).toBe("webp");
    expect(savedVideoThumbMeta.width).toBe(400);

    // 5. Client-extracted document thumbnails (PDF, DOCX, PPTX, XLSX) sanitize & persist READY,
    //    while plain text files are rejected and unavailable endpoint marks NONE -> FAILED.
    const pdfNode = await uploadSinglePart(
      "report.pdf",
      "application/pdf",
      new TextEncoder().encode("%PDF-1.4\n"),
    );
    const pdfPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${pdfNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Cookie: adminCookie, Origin: APP_ORIGIN, "Content-Type": "image/webp" },
      body: pngBuf,
    });
    expect(pdfPosterRes.status).toBe(200);
    const pdfPosterJson = (await pdfPosterRes.json()) as {
      thumbnailStatus: string;
      thumbnailVersion: string | null;
    };
    expect(pdfPosterJson.thumbnailStatus).toBe("READY");
    expect(typeof pdfPosterJson.thumbnailVersion).toBe("string");

    const txtNode = await uploadSinglePart(
      "notes.txt",
      "text/plain",
      new TextEncoder().encode("plain text should keep icon"),
    );
    const txtPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${txtNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Cookie: adminCookie, Origin: APP_ORIGIN, "Content-Type": "image/webp" },
      body: pngBuf,
    });
    expect(txtPosterRes.status).toBe(400);

    const encryptedDocx = await uploadSinglePart(
      "locked.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      new TextEncoder().encode("encrypted-placeholder"),
    );
    const unavailableRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${encryptedDocx.id}/thumbnail/unavailable`,
      {
        method: "POST",
        headers: { Cookie: adminCookie, Origin: APP_ORIGIN },
      },
    );
    expect(unavailableRes.status).toBe(200);
    expect((await unavailableRes.json()) as { thumbnailStatus: string }).toEqual({
      thumbnailStatus: "FAILED",
    });

    // Calling unavailable on an already READY document must never downgrade it to FAILED
    const readyUnavailableRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${pdfNode.id}/thumbnail/unavailable`,
      {
        method: "POST",
        headers: { Cookie: adminCookie, Origin: APP_ORIGIN },
      },
    );
    expect(readyUnavailableRes.status).toBe(200);
    expect((await readyUnavailableRes.json()) as { thumbnailStatus: string }).toEqual({
      thumbnailStatus: "READY",
    });
  });

  it("HousekeepingJob purges expired sessions, invites, stale uploads, and expired Trash with blob cleanup & quota refund", async () => {
    const { admin, bob } = await seedAdminAndMember();
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    // 1. Expired session + expired invite
    await db.repos.sessions.create({
      userId: bob.id,
      tokenHash: "expired-sess-hash",
      expiresAt: now - 5_000,
    });
    await db.repos.invites.create({
      tokenHash: "expired-invite-hash",
      type: "REGISTRATION_INVITE",
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: now - 5_000,
    });

    // 2. Stale ACTIVE upload session with a real temp part written to disk
    const staleKey = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId } = await storage.initMultipartUpload({
      key: staleKey,
      mimeType: "application/octet-stream",
    });
    await storage.uploadPart({
      key: staleKey,
      providerUploadId,
      partNumber: 1,
      data: new Uint8Array([1, 2, 3, 4]),
    });
    const staleSession = await db.repos.uploadSessions.create({
      ownerId: bob.id,
      parentId: null,
      shareId: null,
      fileName: "abandoned.bin",
      mimeType: "application/octet-stream",
      totalSize: 4,
      chunkSize: 5 * 1024 * 1024,
      totalParts: 1,
      storageKey: staleKey,
      providerUploadId,
      expiresAt: now - 10_000,
    });

    // 3. Expired Trash subtree (35 days old, with blob + thumbnail) vs fresh Trash file (5 days old)
    const oldFolderId = Bun.randomUUIDv7();
    await db.repos.nodes.createFolderNode({
      id: oldFolderId,
      ownerId: bob.id,
      parentId: null,
      type: "FOLDER",
      name: "OldFolder",
      path: `/${oldFolderId}/`,
    });

    const oldFileId = Bun.randomUUIDv7();
    const oldBlobKey = `blobs/${oldFileId}`;
    const oldThumbKey = `thumbs/${oldFileId}.webp`;
    const oldBytes = new Uint8Array(600).fill(0x33);
    await storage.putStream({
      key: oldBlobKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(oldBytes);
          c.close();
        },
      }),
    });
    await storage.putStream({
      key: oldThumbKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(50).fill(0x44));
          c.close();
        },
      }),
    });
    await db.repos.nodes.insertFileNodeWithQuota({
      id: oldFileId,
      ownerId: bob.id,
      parentId: oldFolderId,
      type: "FILE",
      name: "old.png",
      path: `/${oldFolderId}/${oldFileId}/`,
      size: 600,
      mimeType: "image/png",
      storageKey: oldBlobKey,
      thumbnailKey: oldThumbKey,
      thumbnailStatus: "READY",
    });

    const freshFileId = Bun.randomUUIDv7();
    const freshBlobKey = `blobs/${freshFileId}`;
    await storage.putStream({
      key: freshBlobKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(250).fill(0x55));
          c.close();
        },
      }),
    });
    await db.repos.nodes.insertFileNodeWithQuota({
      id: freshFileId,
      ownerId: bob.id,
      parentId: null,
      type: "FILE",
      name: "recent-trash.bin",
      path: `/${freshFileId}/`,
      size: 250,
      mimeType: "application/octet-stream",
      storageKey: freshBlobKey,
    });

    await db.repos.nodes.trashSubtrees({
      ownerId: bob.id,
      rootPaths: [`/${oldFolderId}/`],
      now: now - 35 * dayMs,
    });
    await db.repos.nodes.trashSubtrees({
      ownerId: bob.id,
      rootPaths: [`/${freshFileId}/`],
      now: now - 5 * dayMs,
    });

    expect((await db.repos.users.findById(bob.id))?.storageUsed).toBe(850);

    // Run housekeeping cycle
    const summary = await housekeepingJob.runOnce(now);
    expect(summary).toMatchObject({
      skipped: false,
      expiredSessionsDeleted: 1,
      expiredInvitesDeleted: 1,
      staleUploadsPurged: 1,
      trashedNodesPurged: 2, // OldFolder + old.png
      freedBytes: 600,
    });
    expect(summary.backupCreatedPath).toBeString();

    // Verify storage blobs & thumbnails purged, stale upload removed, quota refunded, fresh trash preserved
    expect(await storage.stat(oldBlobKey)).toBeNull();
    expect(await storage.stat(oldThumbKey)).toBeNull();
    expect(await storage.stat(freshBlobKey)).not.toBeNull();
    expect(await db.repos.uploadSessions.findActive(staleSession.id)).toBeNull();
    expect(await db.repos.nodes.findById(oldFileId)).toBeNull();
    expect(await db.repos.nodes.findById(freshFileId)).not.toBeNull();
    expect((await db.repos.users.findById(bob.id))?.storageUsed).toBe(250);
  });
});

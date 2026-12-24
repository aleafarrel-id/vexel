import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BreadcrumbItemSchema,
  ErrorEnvelopeSchema,
  NodeDtoSchema,
  PublicUserSchema,
  ShareDtoSchema,
  SharePublicInfoDtoSchema,
  UploadPartUrlDtoSchema,
  UploadSessionDtoSchema,
  UploadedPartDtoSchema,
} from "@vexel/shared";
import { unzipSync } from "fflate";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import type { StorageAdapter } from "../storage/adapter";
import { LocalDiskAdapter } from "../storage/local.adapter";
import { S3CompatibleAdapter } from "../storage/s3.adapter";

const APP_ORIGIN = "http://localhost:8080";

const AuthUserEnvelopeSchema = z.object({ user: PublicUserSchema });
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });
const ShareEnvelopeSchema = z.object({ share: ShareDtoSchema });
const ShareListEnvelopeSchema = z.object({ shares: z.array(ShareDtoSchema) });
const ShareInfoEnvelopeSchema = z.object({ info: SharePublicInfoDtoSchema });
const ShareNodesEnvelopeSchema = z.object({
  items: z.array(NodeDtoSchema),
  breadcrumbs: z.array(BreadcrumbItemSchema),
});

async function removeWithRetry(path: string, attempts = 10, delayMs = 150): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      for (const ext of ["-wal", "-shm"]) {
        try {
          rmSync(`${path}/db/vexel.sqlite${ext}`, { force: true });
        } catch {
          // ignore - sidecar may not exist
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

describe("Share Capability Links, Anti-IDOR Penetration & Resumable Multipart Uploads", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;
  let app: ReturnType<typeof createApp>["app"];

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-share-upload-api-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      UPLOAD_CHUNK_SIZE_BYTES: String(5 * 1024 * 1024),
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(tempDir);
    app = createApp({ env, db, storage }).app;
  });

  afterEach(async () => {
    await db.close();
    Bun.gc(true);
    await removeWithRetry(tempDir);
  });

  async function seedAliceAndBob() {
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@vexel.local",
        password: "alice-strong-password",
      }),
    });
    expect(setupRes.status).toBe(201);
    const aliceCookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const alice = AuthUserEnvelopeSchema.parse(await setupRes.json()).user;

    await db.repos.settings.set("registration_mode", "OPEN");

    const bobRes = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Bob",
        email: "bob@vexel.local",
        password: "bob-strong-password",
      }),
    });
    expect(bobRes.status).toBe(201);
    const bobCookie = extractCookiePair(bobRes.headers.get("set-cookie"));
    const bob = AuthUserEnvelopeSchema.parse(await bobRes.json()).user;

    return { alice, aliceCookie, bob, bobCookie };
  }

  async function createFolder(cookie: string, name: string, parentId: string | null = null) {
    const res = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ parentId, name }),
    });
    expect(res.status).toBe(201);
    return NodeEnvelopeSchema.parse(await res.json()).node;
  }

  async function seedFile(params: {
    ownerId: string;
    parentId: string | null;
    parentPath: string;
    name: string;
    mimeType: string;
    content: string;
  }) {
    const id = Bun.randomUUIDv7();
    const key = `blobs/${id}`;
    const bytes = new TextEncoder().encode(params.content);
    await storage.putStream({
      key,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
    });
    const inserted = await db.repos.nodes.insertFileNodeWithQuota({
      id,
      ownerId: params.ownerId,
      parentId: params.parentId,
      type: "FILE",
      name: params.name,
      path: `${params.parentPath}${id}/`,
      size: bytes.byteLength,
      mimeType: params.mimeType,
      storageKey: key,
    });
    if (!inserted.ok) throw new Error(`Failed to seed file: ${inserted.reason}`);
    return inserted.node;
  }

  it("enforces owner CRUD, password unlock cookies with Path=/api, password-change invalidation, and unlock rate limiting", async () => {
    const { alice, aliceCookie, bobCookie } = await seedAliceAndBob();
    const sharedFolder = await createFolder(aliceCookie, "ClientDeliverables");
    const doc = await seedFile({
      ownerId: alice.id,
      parentId: sharedFolder.id,
      parentPath: `/${sharedFolder.id}/`,
      name: "readme.txt",
      mimeType: "text/plain",
      content: "Hello client!",
    });

    // Cross-user anti-IDOR: Bob cannot create a share for Alice's folder
    const bobCreate = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeId: sharedFolder.id, permission: "VIEWER" }),
    });
    expect(bobCreate.status).toBe(404);

    // Alice creates a password-protected VIEWER share
    const createRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        nodeId: sharedFolder.id,
        permission: "VIEWER",
        password: "secret-passphrase",
      }),
    });
    expect(createRes.status).toBe(201);
    const share = ShareEnvelopeSchema.parse(await createRes.json()).share;
    expect(share.requiresPassword).toBe(true);
    expect(share.permission).toBe("VIEWER");
    expect(share.node?.name).toBe("ClientDeliverables");
    expect(share.node?.type).toBe("FOLDER");
    expect(share.node?.deletedAt).toBeNull();

    // List shares returns Alice's share only, enriched with target node metadata
    const listRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      headers: { Cookie: aliceCookie },
    });
    const listedShares = ShareListEnvelopeSchema.parse(await listRes.json()).shares;
    expect(listedShares).toHaveLength(1);
    expect(listedShares[0]?.node?.id).toBe(sharedFolder.id);
    expect(listedShares[0]?.node?.name).toBe("ClientDeliverables");

    // Public info without auth or Origin works and shows isUnlocked: false
    const infoLockedRes = await app.request(`${APP_ORIGIN}/api/s/${share.token}/info`);
    expect(infoLockedRes.status).toBe(200);
    const infoLocked = ShareInfoEnvelopeSchema.parse(await infoLockedRes.json()).info;
    expect(infoLocked.requiresPassword).toBe(true);
    expect(infoLocked.isUnlocked).toBe(false);
    expect(infoLocked.name).toBe("ClientDeliverables");

    // Listing nodes before unlock fails with 401 SHARE_PASSWORD_REQUIRED
    const blockedNodes = await app.request(`${APP_ORIGIN}/api/s/${share.token}/nodes`);
    expect(blockedNodes.status).toBe(401);
    expect(ErrorEnvelopeSchema.parse(await blockedNodes.json()).error.code).toBe(
      "SHARE_PASSWORD_REQUIRED",
    );

    // Forged cookie is rejected
    const forgedRes = await app.request(`${APP_ORIGIN}/api/s/${share.token}/nodes`, {
      headers: { Cookie: `vexel_share_${share.id}=${share.id}.forged00.9999999999999.invalidsig` },
    });
    expect(forgedRes.status).toBe(401);

    // Unlock with valid password sets vexel_share_<shareId> HttpOnly cookie scoped to Path=/api
    const unlockRes = await app.request(`${APP_ORIGIN}/api/s/${share.token}/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ password: "secret-passphrase" }),
    });
    expect(unlockRes.status).toBe(200);
    const rawSetCookie = unlockRes.headers.get("set-cookie") ?? "";
    expect(rawSetCookie).toContain(`vexel_share_${share.id}=`);
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("Path=/api");
    const unlockCookie = extractCookiePair(rawSetCookie);

    // Info now reports isUnlocked: true and nodes + file content work
    const infoUnlocked = ShareInfoEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/s/${share.token}/info`, {
          headers: { Cookie: unlockCookie },
        })
      ).json(),
    ).info;
    expect(infoUnlocked.isUnlocked).toBe(true);

    const nodesRes = await app.request(`${APP_ORIGIN}/api/s/${share.token}/nodes`, {
      headers: { Cookie: unlockCookie },
    });
    expect(nodesRes.status).toBe(200);
    expect(ShareNodesEnvelopeSchema.parse(await nodesRes.json()).items.map((i) => i.id)).toEqual([
      doc.id,
    ]);

    // Changing share password immediately invalidates existing unlock cookie (pwdHashPrefix8 binding)
    const rotatePwd = await app.request(`${APP_ORIGIN}/api/shares/${share.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ password: "rotated-password" }),
    });
    expect(rotatePwd.status).toBe(200);

    const staleCookieRes = await app.request(`${APP_ORIGIN}/api/s/${share.token}/nodes`, {
      headers: { Cookie: unlockCookie },
    });
    expect(staleCookieRes.status).toBe(401);
    expect(ErrorEnvelopeSchema.parse(await staleCookieRes.json()).error.code).toBe(
      "SHARE_PASSWORD_REQUIRED",
    );

    // Brute-force unlock rate limit: 5 attempts / 5m even when attacker spoofs X-Forwarded-For (TRUST_PROXY=false)
    for (let i = 1; i <= 5; i += 1) {
      const bad = await app.request(`${APP_ORIGIN}/api/s/${share.token}/unlock`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Forwarded-For": `203.0.113.${i}`,
        },
        body: JSON.stringify({ password: "wrong-guess" }),
      });
      // Remember 1 valid attempt already consumed bucket slot #1 above, so slot #5 triggers on i=4, #6 on i=5
      if (i <= 4) {
        expect(bad.status).toBe(401);
      } else {
        expect(bad.status).toBe(429);
        expect(bad.headers.get("retry-after")).toBeTruthy();
        expect(ErrorEnvelopeSchema.parse(await bad.json()).error.code).toBe("RATE_LIMITED");
      }
    }

    // Bob cannot revoke Alice's share; Alice can
    const bobRevoke = await app.request(`${APP_ORIGIN}/api/shares/${share.id}`, {
      method: "DELETE",
      headers: { Cookie: bobCookie, Origin: APP_ORIGIN },
    });
    expect(bobRevoke.status).toBe(404);

    const aliceRevoke = await app.request(`${APP_ORIGIN}/api/shares/${share.id}`, {
      method: "DELETE",
      headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
    });
    expect(aliceRevoke.status).toBe(200);
    expect((await app.request(`${APP_ORIGIN}/api/s/${share.token}/info`)).status).toBe(404);

    // Hardening checks: single-file EDITOR rejected, past expiresAt rejected, and isShared reflects direct + inherited shares
    const singleFileEditor = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeId: doc.id, permission: "EDITOR" }),
    });
    expect(singleFileEditor.status).toBe(400);

    const pastExpiry = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeId: sharedFolder.id, permission: "VIEWER", expiresAt: 1000 }),
    });
    expect(pastExpiry.status).toBe(400);

    // Before creating a share, root folder and child file both report isShared: false
    const rootBefore = (await (
      await app.request(`${APP_ORIGIN}/api/nodes`, { headers: { Cookie: aliceCookie } })
    ).json()) as { items: Array<{ id: string; isShared: boolean }> };
    expect(rootBefore.items.find((n) => n.id === sharedFolder.id)?.isShared).toBe(false);

    // Create folder share -> folder AND nested child file both report isShared: true, and ?nodeId filters cleanly
    const folderShare = ShareEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/shares`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({ nodeId: sharedFolder.id, permission: "VIEWER" }),
        })
      ).json(),
    ).share;

    const filteredShares = (await (
      await app.request(`${APP_ORIGIN}/api/shares?nodeId=${sharedFolder.id}`, {
        headers: { Cookie: aliceCookie },
      })
    ).json()) as { shares: Array<{ id: string }> };
    expect(filteredShares.shares.map((s) => s.id)).toEqual([folderShare.id]);

    const rootShared = (await (
      await app.request(`${APP_ORIGIN}/api/nodes`, { headers: { Cookie: aliceCookie } })
    ).json()) as { items: Array<{ id: string; isShared: boolean }> };
    expect(rootShared.items.find((n) => n.id === sharedFolder.id)?.isShared).toBe(true);

    const childrenShared = (await (
      await app.request(`${APP_ORIGIN}/api/nodes?parentId=${sharedFolder.id}`, {
        headers: { Cookie: aliceCookie },
      })
    ).json()) as { items: Array<{ id: string; isShared: boolean }> };
    expect(childrenShared.items.find((n) => n.id === doc.id)?.isShared).toBe(true);

    // Revoking the folder share reverts isShared back to false
    await app.request(`${APP_ORIGIN}/api/shares/${folderShare.id}`, {
      method: "DELETE",
      headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
    });
    const childrenAfterRevoke = (await (
      await app.request(`${APP_ORIGIN}/api/nodes?parentId=${sharedFolder.id}`, {
        headers: { Cookie: aliceCookie },
      })
    ).json()) as { items: Array<{ id: string; isShared: boolean }> };
    expect(childrenAfterRevoke.items.find((n) => n.id === doc.id)?.isShared).toBe(false);
  });

  it("blocks ShareScope IDOR escape, root immutability, SVG XSS, allowDownload=false bypass, and maxDownloads overflow", async () => {
    const { alice, aliceCookie } = await seedAliceAndBob();
    const privateVault = await createFolder(aliceCookie, "PrivateVault");
    const secretFile = await seedFile({
      ownerId: alice.id,
      parentId: privateVault.id,
      parentPath: `/${privateVault.id}/`,
      name: "secrets.txt",
      mimeType: "text/plain",
      content: "TOP SECRET",
    });

    const parentFolder = await createFolder(aliceCookie, "Workspace");
    const sharedRoot = await createFolder(aliceCookie, "PublicSubfolder", parentFolder.id);
    const nestedChild = await seedFile({
      ownerId: alice.id,
      parentId: sharedRoot.id,
      parentPath: `/${parentFolder.id}/${sharedRoot.id}/`,
      name: "vector.svg",
      mimeType: "image/svg+xml",
      content: "<svg><script>alert(1)</script></svg>",
    });
    const mediaChild = await seedFile({
      ownerId: alice.id,
      parentId: sharedRoot.id,
      parentPath: `/${parentFolder.id}/${sharedRoot.id}/`,
      name: "clip.mp4",
      mimeType: "video/mp4",
      content: "0123456789ABCDEFGHIJ",
    });

    // EDITOR share on PublicSubfolder with maxDownloads = 2
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        nodeId: sharedRoot.id,
        permission: "EDITOR",
        allowDownload: true,
        maxDownloads: 2,
      }),
    });
    const share = ShareEnvelopeSchema.parse(await shareRes.json()).share;

    // Anti-IDOR: cannot list parent folder or sibling PrivateVault
    const escapeParent = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes?parentId=${parentFolder.id}`,
    );
    expect(escapeParent.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await escapeParent.json()).error.code).toBe(
      "NODE_OUT_OF_SHARE_SCOPE",
    );

    const escapeSiblingFile = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${secretFile.id}/content`,
    );
    expect(escapeSiblingFile.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await escapeSiblingFile.json()).error.code).toBe(
      "NODE_OUT_OF_SHARE_SCOPE",
    );

    // Root immutability: EDITOR cannot rename or delete rootSharedNode
    const renameRoot = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${sharedRoot.id}/rename`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({ name: "HijackedRoot" }),
      },
    );
    expect(renameRoot.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await renameRoot.json()).error.code).toBe(
      "SHARE_ROOT_IMMUTABLE",
    );

    const deleteRoot = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${sharedRoot.id}`,
      {
        method: "DELETE",
        headers: { Origin: APP_ORIGIN },
      },
    );
    expect(deleteRoot.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await deleteRoot.json()).error.code).toBe(
      "SHARE_ROOT_IMMUTABLE",
    );

    // Anti-XSS: SVG inside share is forced attachment + sandbox CSP (download #1)
    const svgRes = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${nestedChild.id}/content`,
    );
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-disposition")).toStartWith("attachment;");
    expect(svgRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    // Download #2 succeeds and issues a signed mid-stream seek cookie for this file
    const dl2 = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${mediaChild.id}/content?download=1`,
    );
    expect(dl2.status).toBe(200);
    const seekCookie = extractCookiePair(dl2.headers.get("set-cookie"));

    // Authorized mid-stream Range seek (start > 0) with seek cookie succeeds without burning extra quota
    const rangeMid = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${mediaChild.id}/content`,
      { headers: { Range: "bytes=5-9", Cookie: seekCookie } },
    );
    expect(rangeMid.status).toBe(206);
    expect(await rangeMid.text()).toBe("56789");

    // Download #3 exceeds maxDownloads=2 -> 410 SHARE_DOWNLOAD_LIMIT_REACHED
    const dl3 = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${mediaChild.id}/content`,
    );
    expect(dl3.status).toBe(410);
    expect(ErrorEnvelopeSchema.parse(await dl3.json()).error.code).toBe(
      "SHARE_DOWNLOAD_LIMIT_REACHED",
    );

    // EDITOR can create nested subfolder, rename descendant, and soft-delete descendant to owner's Trash
    const createdSub = await app.request(`${APP_ORIGIN}/api/s/${share.token}/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ name: "GuestNotes" }),
    });
    expect(createdSub.status).toBe(201);
    const guestFolder = NodeEnvelopeSchema.parse(await createdSub.json()).node;
    expect(guestFolder.parentId).toBe(sharedRoot.id);

    const renamedRes = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${guestFolder.id}/rename`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({ name: "GuestNotesRenamed" }),
      },
    );
    expect(renamedRes.status).toBe(200);
    expect(NodeEnvelopeSchema.parse(await renamedRes.json()).node.name).toBe("GuestNotesRenamed");

    const delChild = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${guestFolder.id}`,
      { method: "DELETE", headers: { Origin: APP_ORIGIN } },
    );
    expect(delChild.status).toBe(200);
    const trashedRow = await db.repos.nodes.findById(guestFolder.id);
    expect(trashedRow?.deletedAt).not.toBeNull();

    // allowDownload: false blocks ?download=1 and attachment-only files, while allowing safe inline preview
    const viewOnlyShare = ShareEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/shares`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({
            nodeId: sharedRoot.id,
            permission: "VIEWER",
            allowDownload: false,
          }),
        })
      ).json(),
    ).share;

    expect(
      (
        await app.request(
          `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/nodes/${mediaChild.id}/content`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/nodes/${mediaChild.id}/content?download=1`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/nodes/${nestedChild.id}/content`,
        )
      ).status,
    ).toBe(403);

    // VIEWER cannot mutate
    const viewerFolderAttempt = await app.request(
      `${APP_ORIGIN}/api/s/${viewOnlyShare.token}/folder`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({ name: "ShouldFail" }),
      },
    );
    expect(viewerFolderAttempt.status).toBe(403);

    // VIEWER cannot archive when allowDownload=false
    const blockedArchive = await app.request(`${APP_ORIGIN}/api/s/${viewOnlyShare.token}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({}),
    });
    expect(blockedArchive.status).toBe(403);

    // Scoped breadcrumbs & public folder ZIP archive on nested share
    const innerFolder = await createFolder(aliceCookie, "InnerReports", sharedRoot.id);
    await seedFile({
      ownerId: alice.id,
      parentId: innerFolder.id,
      parentPath: `/${parentFolder.id}/${sharedRoot.id}/${innerFolder.id}/`,
      name: "summary.txt",
      mimeType: "text/plain",
      content: "Q4 Report",
    });

    const dlShare = ShareEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/shares`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({
            nodeId: sharedRoot.id,
            permission: "VIEWER",
            allowDownload: true,
            maxDownloads: 1,
          }),
        })
      ).json(),
    ).share;

    // Nested breadcrumbs MUST stop at rootSharedNode (PublicSubfolder) and NEVER leak Workspace
    const nestedList = ShareNodesEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/s/${dlShare.token}/nodes?parentId=${innerFolder.id}`)
      ).json(),
    );
    expect(nestedList.breadcrumbs.map((b) => b.name)).toEqual(["PublicSubfolder", "InnerReports"]);

    // Archive rejecting out-of-scope secretFile
    const escapeArchive = await app.request(`${APP_ORIGIN}/api/s/${dlShare.token}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeIds: [secretFile.id] }),
    });
    expect(escapeArchive.status).toBe(403);

    // Valid full shared folder ZIP download consumes 1 download count
    const okArchive = await app.request(`${APP_ORIGIN}/api/s/${dlShare.token}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({}),
    });
    expect(okArchive.status).toBe(200);
    expect(okArchive.headers.get("content-type")).toBe("application/zip");
    const zipEntries = unzipSync(new Uint8Array(await okArchive.arrayBuffer()));
    expect(new TextDecoder().decode(zipEntries["PublicSubfolder/InnerReports/summary.txt"])).toBe(
      "Q4 Report",
    );

    // Second archive download hits maxDownloads=1 -> 410 SHARE_DOWNLOAD_LIMIT_REACHED
    const exhaustedArchive = await app.request(`${APP_ORIGIN}/api/s/${dlShare.token}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({}),
    });
    expect(exhaustedArchive.status).toBe(410);
  });

  it("completes multi-chunk owner uploads, enforces quota/part-size guards, and supports guest EDITOR uploads with parentId coercion", async () => {
    const { alice, aliceCookie, bobCookie } = await seedAliceAndBob();

    // 1. Owner multi-chunk upload (2 parts) using custom 6 MiB total size -> 5 MiB + 1 MiB
    const chunk1 = new Uint8Array(5 * 1024 * 1024).fill(0x41); // 'A'
    const chunk2 = new Uint8Array(1024).fill(0x42); // 'B'
    const totalSize = chunk1.byteLength + chunk2.byteLength;

    const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "big-blob.bin",
        mimeType: "application/octet-stream",
        totalSize,
      }),
    });
    expect(initRes.status).toBe(201);
    const session = UploadSessionDtoSchema.parse(await initRes.json());
    expect(session.totalParts).toBe(2);
    expect(session.directUpload).toBe(false);

    // Anti-IDOR: Bob cannot upload a part to Alice's upload session
    const bobHijack = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
      method: "PUT",
      headers: { Cookie: bobCookie, Origin: APP_ORIGIN },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(bobHijack.status).toBe(404);

    // Anti-OOM: part larger than chunkSize is rejected with 413 FILE_TOO_LARGE
    const oversizedPart = await app.request(
      `${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`,
      {
        method: "PUT",
        headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
        body: new Uint8Array(5 * 1024 * 1024 + 10),
      },
    );
    expect(oversizedPart.status).toBe(413);
    expect(ErrorEnvelopeSchema.parse(await oversizedPart.json()).error.code).toBe("FILE_TOO_LARGE");

    // Upload both valid parts
    const part1 = UploadedPartDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
          method: "PUT",
          headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: chunk1,
        })
      ).json(),
    );
    const part2 = UploadedPartDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/2`, {
          method: "PUT",
          headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: chunk2,
        })
      ).json(),
    );

    // Duplicate part numbers rejected with 400 UPLOAD_PART_MISMATCH
    const dupComplete = await app.request(
      `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({
          parts: [
            { partNumber: 1, etag: part1.etag },
            { partNumber: 1, etag: part1.etag },
          ],
        }),
      },
    );
    expect(dupComplete.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await dupComplete.json()).error.code).toBe(
      "UPLOAD_PART_MISMATCH",
    );

    // Complete upload atomically
    const completeRes = await app.request(
      `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({ parts: [part1, part2] }),
      },
    );
    expect(completeRes.status).toBe(201);
    const uploadedNode = NodeEnvelopeSchema.parse(await completeRes.json()).node;
    expect(uploadedNode.size).toBe(totalSize);
    expect(uploadedNode.name).toBe("big-blob.bin");

    // Verify Alice's storageUsed incremented atomically
    const updatedAlice = await db.repos.users.findById(alice.id);
    expect(updatedAlice?.storageUsed).toBe(totalSize);

    // Verify assembled bytes via Range at boundary between part 1 and part 2
    const boundaryRange = await app.request(`${APP_ORIGIN}/api/nodes/${uploadedNode.id}/content`, {
      headers: {
        Cookie: aliceCookie,
        Range: `bytes=${chunk1.byteLength - 2}-${chunk1.byteLength + 1}`,
      },
    });
    expect(boundaryRange.status).toBe(206);
    expect(await boundaryRange.text()).toBe("AABB");

    // 2. Guest EDITOR upload via password-protected share (no vexel_session cookie!)
    const sharedFolder = await createFolder(aliceCookie, "DropBox");
    const privateOtherFolder = await createFolder(aliceCookie, "NotShared");
    const editorShare = ShareEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/shares`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({
            nodeId: sharedFolder.id,
            permission: "EDITOR",
            password: "upload-pass",
          }),
        })
      ).json(),
    ).share;

    // Guest cannot init upload before unlocking password
    const lockedUploadInit = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "from-guest.txt",
        mimeType: "text/plain",
        totalSize: 12,
        shareToken: editorShare.token,
      }),
    });
    expect(lockedUploadInit.status).toBe(401);

    // Unlock share -> cookie Path=/api works for /api/uploads/*
    const unlockCookie = extractCookiePair(
      (
        await app.request(`${APP_ORIGIN}/api/s/${editorShare.token}/unlock`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
          body: JSON.stringify({ password: "upload-pass" }),
        })
      ).headers.get("set-cookie"),
    );

    // Guest attempting to escape ShareScope by passing privateOtherFolder.id is blocked (403)
    const escapeUpload = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: unlockCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: privateOtherFolder.id,
        fileName: "escape.txt",
        mimeType: "text/plain",
        totalSize: 12,
        shareToken: editorShare.token,
      }),
    });
    expect(escapeUpload.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await escapeUpload.json()).error.code).toBe(
      "NODE_OUT_OF_SHARE_SCOPE",
    );

    // Guest init with parentId: null coerces parentId -> sharedFolder.id
    const guestInitRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: unlockCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "from-guest.txt",
        mimeType: "text/plain",
        totalSize: 12,
        shareToken: editorShare.token,
      }),
    });
    expect(guestInitRes.status).toBe(201);
    const guestSession = UploadSessionDtoSchema.parse(await guestInitRes.json());

    const guestPart = UploadedPartDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/uploads/${guestSession.uploadId}/part/1`, {
          method: "PUT",
          headers: {
            Cookie: unlockCookie,
            Origin: APP_ORIGIN,
            "X-Share-Token": editorShare.token,
          },
          body: new TextEncoder().encode("hello world!"),
        })
      ).json(),
    );

    const guestComplete = await app.request(
      `${APP_ORIGIN}/api/uploads/${guestSession.uploadId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: unlockCookie,
          Origin: APP_ORIGIN,
          "X-Share-Token": editorShare.token,
        },
        body: JSON.stringify({ parts: [guestPart] }),
      },
    );
    expect(guestComplete.status).toBe(201);
    const guestNode = NodeEnvelopeSchema.parse(await guestComplete.json()).node;
    expect(guestNode.parentId).toBe(sharedFolder.id);
    expect(guestNode.size).toBe(12);

    // Owner's storageUsed reflects guest upload too
    expect((await db.repos.users.findById(alice.id))?.storageUsed).toBe(totalSize + 12);

    // 3. Abort upload cleans up session & prevents subsequent use
    const abortInit = UploadSessionDtoSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/uploads/init`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({
            parentId: null,
            fileName: "cancelled.bin",
            mimeType: "application/octet-stream",
            totalSize: 100,
          }),
        })
      ).json(),
    );
    const abortRes = await app.request(`${APP_ORIGIN}/api/uploads/${abortInit.uploadId}`, {
      method: "DELETE",
      headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
    });
    expect(abortRes.status).toBe(200);

    const afterAbort = await app.request(`${APP_ORIGIN}/api/uploads/${abortInit.uploadId}/part/1`, {
      method: "PUT",
      headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(afterAbort.status).toBe(404);
  });

  it("enforces post-completion S3 actual-size verification & deletes oversized blobs when S3_DIRECT_TRANSFER=true", async () => {
    const deletedKeys: string[] = [];
    const s3Adapter = new S3CompatibleAdapter({
      bucket: "vexel-cloud",
      region: "auto",
      endpoint: "http://minio:9000",
      publicEndpoint: "https://s3.vexel.example",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      forcePathStyle: true,
      directTransfer: true,
    });

    // Stub network-bound S3 commands while exercising real presigning + UploadService anti-bypass logic
    const stubbedStorage: StorageAdapter = {
      driverName: "s3",
      supportsPresignedUrls: true,
      ping: async () => true,
      getDiskSpace: async () => null,
      putStream: (p) => s3Adapter.putStream(p),
      getStream: (p) => s3Adapter.getStream(p),
      readRange: (p) => s3Adapter.readRange(p),
      stat: async () => ({ size: 999_999 }),
      delete: async (key) => {
        deletedKeys.push(key);
      },
      deleteMany: async (keys) => {
        deletedKeys.push(...keys);
      },
      initMultipartUpload: async () => ({ providerUploadId: "s3-upload-id-1" }),
      uploadPart: (p) => s3Adapter.uploadPart(p),
      // Simulate attacker who declared 100 bytes at /init but uploaded 5000 bytes directly to S3
      completeMultipartUpload: async () => ({ size: 5000 }),
      abortMultipartUpload: async () => undefined,
      getPresignedDownloadUrl: (p) => s3Adapter.getPresignedDownloadUrl(p),
      getPresignedPartUploadUrl: (p) => s3Adapter.getPresignedPartUploadUrl(p),
    };

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "s3",
      S3_BUCKET: "vexel-cloud",
      S3_ENDPOINT: "http://minio:9000",
      S3_PUBLIC_ENDPOINT: "https://s3.vexel.example",
      S3_ACCESS_KEY_ID: "test-key",
      S3_SECRET_ACCESS_KEY: "test-secret",
      S3_DIRECT_TRANSFER: "true",
    });

    const cloudApp = createApp({ env, db, storage: stubbedStorage }).app;
    await db.repos.settings.set("max_file_size_bytes", 1000);

    const setupRes = await cloudApp.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Cloud Admin",
        email: "cloud@vexel.local",
        password: "cloud-strong-password",
      }),
    });
    const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    const init = UploadSessionDtoSchema.parse(
      await (
        await cloudApp.request(`${APP_ORIGIN}/api/uploads/init`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
          body: JSON.stringify({
            parentId: null,
            fileName: "spoofed.bin",
            mimeType: "application/octet-stream",
            totalSize: 100,
          }),
        })
      ).json(),
    );
    expect(init.directUpload).toBe(true);

    // Presigned part URL signs against S3_PUBLIC_ENDPOINT
    const partUrl = UploadPartUrlDtoSchema.parse(
      await (
        await cloudApp.request(`${APP_ORIGIN}/api/uploads/${init.uploadId}/part-url/1`, {
          headers: { Cookie: cookie },
        })
      ).json(),
    );
    expect(new URL(partUrl.url).origin).toBe("https://s3.vexel.example");

    // Complete sees HeadObject actualSize=5000 > maxFileSizeBytes=1000 -> deletes S3 object & rejects 413
    const spoofComplete = await cloudApp.request(
      `${APP_ORIGIN}/api/uploads/${init.uploadId}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag: '"etag-spoof"' }] }),
      },
    );
    expect(spoofComplete.status).toBe(413);
    expect(ErrorEnvelopeSchema.parse(await spoofComplete.json()).error.code).toBe("FILE_TOO_LARGE");
    expect(deletedKeys).toHaveLength(1);
    expect(deletedKeys[0]).toStartWith("blobs/");
  });

  it("prevents concurrent upload init and completion TOCTOU quota races and cleans up rejected orphaned blob", async () => {
    await db.repos.settings.set("default_quota_bytes", 1000);
    const { bob, bobCookie } = await seedAliceAndBob();
    expect(bob.storageQuota).toBe(1000);

    // 1. Atomic /init reservation blocks two simultaneous 700-byte inits on a 1000-byte quota
    const [raceInit1, raceInit2] = await Promise.all([
      app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({
          parentId: null,
          fileName: "init-race-a.bin",
          mimeType: "application/octet-stream",
          totalSize: 700,
        }),
      }),
      app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({
          parentId: null,
          fileName: "init-race-b.bin",
          mimeType: "application/octet-stream",
          totalSize: 700,
        }),
      }),
    ]);
    expect([raceInit1.status, raceInit2.status].sort((a, b) => a - b)).toEqual([201, 413]);
    const winnerRes = raceInit1.status === 201 ? raceInit1 : raceInit2;
    const winnerSession = UploadSessionDtoSchema.parse(await winnerRes.json());
    await app.request(`${APP_ORIGIN}/api/uploads/${winnerSession.uploadId}`, {
      method: "DELETE",
      headers: { Cookie: bobCookie, Origin: APP_ORIGIN },
    });

    // 2. Initialize two 500-byte uploads (500 + 500 <= 1000), then lower quota to 700 mid-flight
    //    to exercise the atomic /complete quota race and orphan blob cleanup.
    const [init1, init2] = await Promise.all([
      app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({
          parentId: null,
          fileName: "race-a.bin",
          mimeType: "application/octet-stream",
          totalSize: 500,
        }),
      }),
      app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({
          parentId: null,
          fileName: "race-b.bin",
          mimeType: "application/octet-stream",
          totalSize: 500,
        }),
      }),
    ]);
    expect(init1.status).toBe(201);
    expect(init2.status).toBe(201);
    const s1 = UploadSessionDtoSchema.parse(await init1.json());
    const s2 = UploadSessionDtoSchema.parse(await init2.json());

    await db.repos.users.updateUserAdmin({ userId: bob.id, storageQuota: 700 });

    const payload = new Uint8Array(500).fill(0x5a);
    const [p1Res, p2Res] = await Promise.all([
      app.request(`${APP_ORIGIN}/api/uploads/${s1.uploadId}/part/1`, {
        method: "PUT",
        headers: { Cookie: bobCookie, Origin: APP_ORIGIN },
        body: payload,
      }),
      app.request(`${APP_ORIGIN}/api/uploads/${s2.uploadId}/part/1`, {
        method: "PUT",
        headers: { Cookie: bobCookie, Origin: APP_ORIGIN },
        body: payload,
      }),
    ]);
    const p1 = UploadedPartDtoSchema.parse(await p1Res.json());
    const p2 = UploadedPartDtoSchema.parse(await p2Res.json());

    const row1Before = await db.repos.uploadSessions.findActive(s1.uploadId);
    const row2Before = await db.repos.uploadSessions.findActive(s2.uploadId);
    if (!row1Before || !row2Before) throw new Error("Expected active upload sessions");

    // Fire both /complete calls concurrently
    const [comp1, comp2] = await Promise.all([
      app.request(`${APP_ORIGIN}/api/uploads/${s1.uploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({ parts: [p1] }),
      }),
      app.request(`${APP_ORIGIN}/api/uploads/${s2.uploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
        body: JSON.stringify({ parts: [p2] }),
      }),
    ]);

    const statuses = [comp1.status, comp2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 413]);

    // Exactly one blob exists on disk; the rejected one was immediately deleted
    const [stat1, stat2] = await Promise.all([
      storage.stat(row1Before.storageKey),
      storage.stat(row2Before.storageKey),
    ]);
    expect([stat1 !== null, stat2 !== null].filter(Boolean)).toHaveLength(1);
    expect((await db.repos.users.findById(bob.id))?.storageUsed).toBe(500);
  });

  it("accounts for pending active upload bytes in quota, isolates guest session cap from owner, and aborts share uploads on revoke (Plan 012)", async () => {
    await db.repos.settings.set("default_quota_bytes", 1000);
    const { aliceCookie, bobCookie } = await seedAliceAndBob();

    // 1. Quota-capped user (1000 B): init 700 B -> second 500 B while first is ACTIVE rejected with 413
    const firstInit = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "pending-1.bin",
        mimeType: "application/octet-stream",
        totalSize: 700,
      }),
    });
    expect(firstInit.status).toBe(201);

    const secondInit = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: bobCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "pending-2.bin",
        mimeType: "application/octet-stream",
        totalSize: 500,
      }),
    });
    expect(secondInit.status).toBe(413);
    expect(ErrorEnvelopeSchema.parse(await secondInit.json()).error.code).toBe("QUOTA_EXCEEDED");

    // 2. Guest EDITOR opens 8 active sessions -> 9th guest session gets 429, but owner's private upload still succeeds (201)
    const sharedFolder = await createFolder(aliceCookie, "GuestDrop");
    const editorShare = ShareEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/shares`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
          body: JSON.stringify({
            nodeId: sharedFolder.id,
            permission: "EDITOR",
          }),
        })
      ).json(),
    ).share;

    const guestUploadIds: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const res = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          parentId: null,
          fileName: `guest-${i}.bin`,
          mimeType: "application/octet-stream",
          totalSize: 64,
          shareToken: editorShare.token,
        }),
      });
      expect(res.status).toBe(201);
      guestUploadIds.push(UploadSessionDtoSchema.parse(await res.json()).uploadId);
    }

    const ninthGuest = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "guest-overflow.bin",
        mimeType: "application/octet-stream",
        totalSize: 64,
        shareToken: editorShare.token,
      }),
    });
    expect(ninthGuest.status).toBe(429);

    // Owner's own private upload MUST remain unaffected by guest saturation
    const ownerPrivate = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "owner-private.bin",
        mimeType: "application/octet-stream",
        totalSize: 64,
      }),
    });
    expect(ownerPrivate.status).toBe(201);

    // 3. Revoking the share aborts & removes local tmp/uploads/<providerUploadId> dirs for its active guest uploads
    const firstGuestId = guestUploadIds[0];
    if (!firstGuestId) throw new Error("Expected guest upload ID");
    const guestRow = await db.repos.uploadSessions.findActive(firstGuestId);
    expect(guestRow?.providerUploadId).toBeTruthy();

    const { existsSync } = await import("node:fs");
    const uploadTempDir = join(tempDir, "tmp", "uploads", guestRow?.providerUploadId ?? "");
    expect(existsSync(uploadTempDir)).toBe(true);

    const revokeRes = await app.request(`${APP_ORIGIN}/api/shares/${editorShare.id}`, {
      method: "DELETE",
      headers: { Cookie: aliceCookie, Origin: APP_ORIGIN },
    });
    expect(revokeRes.status).toBe(200);
    expect(existsSync(uploadTempDir)).toBe(false);
  });
});

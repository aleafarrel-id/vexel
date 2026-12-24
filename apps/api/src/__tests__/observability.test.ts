import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import { sanitizeLogPath } from "../middleware/observability.middleware";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  return setCookieHeader.split(";")[0] ?? "";
}

async function removeWithRetry(path: string, attempts = 10, delayMs = 200): Promise<void> {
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

describe("Lightweight Observability (X-Request-Id, Access Logging & /api/metrics)", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-obs-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(join(tempDir, "blobs"));
  });

  afterEach(async () => {
    await db.close();
    Bun.gc(true);
    await removeWithRetry(tempDir);
  });

  it("propagates valid X-Request-Id, rejects unsafe header values, and redacts /api/s/:token in logs", async () => {
    expect(sanitizeLogPath("/api/s/secretToken123456789/nodes/abc/content")).toBe(
      "/api/s/:token/nodes/abc/content",
    );
    expect(sanitizeLogPath("/api/nodes/123")).toBe("/api/nodes/123");

    const capturedLogs: Array<Record<string, unknown>> = [];
    const memoryStream = {
      write(chunk: string) {
        capturedLogs.push(JSON.parse(chunk) as Record<string, unknown>);
      },
    };
    const logger = pino({ level: "info" }, memoryStream);

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
      ACCESS_LOG_MODE: "errors-and-slow",
    });
    const { app, thumbnailService } = createApp({ env, db, storage, logger });

    try {
      // 1. Valid X-Request-Id echoed back; normal 200 OK emits ZERO access logs in default errors-and-slow mode
      const okRes = await app.request(`${APP_ORIGIN}/api/system/status`, {
        headers: { "X-Request-Id": "req-abc_12345678" },
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("x-request-id")).toBe("req-abc_12345678");
      expect(capturedLogs).toHaveLength(0);

      // 2. Malicious X-Request-Id (spaces/injection) is replaced with a fresh UUIDv7
      const badIdRes = await app.request(`${APP_ORIGIN}/api/system/status`, {
        headers: { "X-Request-Id": "bad id; injected=1" },
      });
      const generatedId = badIdRes.headers.get("x-request-id");
      expect(generatedId).toBeTruthy();
      expect(generatedId).not.toBe("bad id; injected=1");

      // 3. 404 on public share logs warning with redacted /api/s/:token (never leaks raw token!)
      const secretToken = "SuperSecretShareToken999999";
      const errRes = await app.request(`${APP_ORIGIN}/api/s/${secretToken}`, {
        headers: { "X-Request-Id": "req-share-404-check" },
      });
      expect(errRes.status).toBe(404);
      expect(errRes.headers.get("x-request-id")).toBe("req-share-404-check");
      expect(capturedLogs).toHaveLength(1);
      expect(capturedLogs[0]?.requestId).toBe("req-share-404-check");
      expect(capturedLogs[0]?.path).toBe("/api/s/:token");
      expect(JSON.stringify(capturedLogs[0])).not.toContain(secretToken);
    } finally {
      await thumbnailService.stop();
    }
  });

  it("secures GET /api/metrics behind ADMIN session or METRICS_TOKEN bearer and emits Prometheus counters", async () => {
    const metricsToken = "prom-secret-scrape-token-123456";
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
      METRICS_TOKEN: metricsToken,
    });
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      // Unauthenticated -> 401
      const unauth = await app.request(`${APP_ORIGIN}/api/metrics`);
      expect(unauth.status).toBe(401);

      // Wrong bearer token -> 401
      const wrongBearer = await app.request(`${APP_ORIGIN}/api/metrics`, {
        headers: { Authorization: "Bearer wrong-token-value-1234" },
      });
      expect(wrongBearer.status).toBe(401);

      // Setup Admin + create regular USER
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-password-123",
        }),
      });
      expect(setupRes.status).toBe(201);
      const adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      // Open registration to register a regular USER
      await app.request(`${APP_ORIGIN}/api/admin/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
        body: JSON.stringify({ registrationMode: "OPEN" }),
      });
      const regRes = await app.request(`${APP_ORIGIN}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Regular User",
          email: "user@vexel.local",
          password: "user-password-123",
        }),
      });
      expect(regRes.status).toBe(201);
      const userCookie = extractCookiePair(regRes.headers.get("set-cookie"));

      // Regular USER -> 403 FORBIDDEN
      const userMetrics = await app.request(`${APP_ORIGIN}/api/metrics`, {
        headers: { Cookie: userCookie },
      });
      expect(userMetrics.status).toBe(403);

      // Admin session -> 200 OK with Prometheus format
      const adminMetrics = await app.request(`${APP_ORIGIN}/api/metrics`, {
        headers: { Cookie: adminCookie },
      });
      expect(adminMetrics.status).toBe(200);
      expect(adminMetrics.headers.get("content-type")).toContain("text/plain");
      expect(adminMetrics.headers.get("cache-control")).toBe("no-store");
      const text = await adminMetrics.text();
      expect(text).toContain('vexel_http_requests_total{class="2xx"}');
      expect(text).toContain('vexel_http_requests_total{class="4xx"}');
      expect(text).toContain("vexel_http_request_duration_ms_bucket");
      expect(text).toContain("vexel_process_resident_memory_bytes");
      expect(text).toContain("vexel_thumbnail_cache_bytes");

      // Valid METRICS_TOKEN bearer -> 200 OK without session cookie
      const bearerMetrics = await app.request(`${APP_ORIGIN}/api/metrics`, {
        headers: { Authorization: `Bearer ${metricsToken}` },
      });
      expect(bearerMetrics.status).toBe(200);
      expect(await bearerMetrics.text()).toContain("vexel_http_requests_total");
    } finally {
      await thumbnailService.stop();
    }
  });
});

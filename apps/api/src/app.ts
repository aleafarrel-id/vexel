import { DEFAULT_MAX_FILE_SIZE_BYTES } from "@vexel/shared";
import { Hono } from "hono";
import { type AppEnv, parseEnv } from "./config/env";

export function createApp(env: AppEnv = parseEnv()) {
  const app = new Hono()
    .get("/api/health", (c) => {
      return c.json({
        status: "ok" as const,
        db: env.DB_DRIVER,
        storage: env.STORAGE_DRIVER,
      });
    })
    .get("/api/system/status", (c) => {
      return c.json({
        needsSetup: true,
        instanceName: "Vexel",
        registrationMode: "INVITE_ONLY" as const,
        maxUploadSizeBytes: DEFAULT_MAX_FILE_SIZE_BYTES,
      });
    });

  return app;
}

export type AppType = ReturnType<typeof createApp>;

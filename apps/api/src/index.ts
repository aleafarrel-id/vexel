import pino from "pino";
import { createApp } from "./app";
import { parseEnv } from "./config/env";

const env = parseEnv();
const logger = pino({
  level: env.NODE_ENV === "production" ? "info" : "debug",
});

const app = createApp(env);

const server = Bun.serve({
  hostname: env.HOST,
  port: env.PORT,
  fetch: app.fetch,
});

logger.info(
  {
    host: env.HOST,
    port: server.port,
    dbDriver: env.DB_DRIVER,
    storageDriver: env.STORAGE_DRIVER,
  },
  "Vexel API server listening",
);

function shutdown(signal: string): void {
  logger.info({ signal }, "Shutting down Vexel server gracefully");
  void server.stop();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

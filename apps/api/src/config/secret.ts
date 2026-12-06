import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AppEnv } from "./env";

const MIN_SECRET_LENGTH = 32;

/**
 * Returns `true` when `APP_SECRET` is explicitly configured via environment variable
 * with at least 32 characters (required for stateless multi-container deployments).
 */
export function hasExplicitAppSecret(env: AppEnv): boolean {
  return typeof env.APP_SECRET === "string" && env.APP_SECRET.length >= MIN_SECRET_LENGTH;
}

/**
 * Resolves APP_SECRET from environment or persists a CSPRNG secret in `<DATA_DIR>/config/secret.key`
 * so zero-config homelab containers preserve HMAC cookie signatures across restarts.
 */
export function resolveAppSecret(env: AppEnv): string {
  if (env.APP_SECRET && env.APP_SECRET.length >= MIN_SECRET_LENGTH) {
    return env.APP_SECRET;
  }

  const secretFilePath = resolve(env.DATA_DIR, "config", "secret.key");
  if (existsSync(secretFilePath)) {
    const existing = readFileSync(secretFilePath, "utf8").trim();
    if (existing.length >= MIN_SECRET_LENGTH) {
      return existing;
    }
  }

  mkdirSync(dirname(secretFilePath), { recursive: true });
  const generated = randomBytes(32).toString("hex");
  writeFileSync(secretFilePath, generated, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(secretFilePath, 0o600);
  } catch {
    // Windows ACLs ignore POSIX chmod bits; safe to ignore on local Windows dev.
  }
  return generated;
}

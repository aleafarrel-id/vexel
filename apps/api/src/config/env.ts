import { MIN_S3_PART_SIZE_BYTES } from "@vexel/shared";
import { z } from "zod";

const BooleanStringSchema = z.enum(["true", "false"]).transform((val) => val === "true");

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    HOST: z.string().min(1).default("0.0.0.0"),
    APP_URL: z.string().url().default("http://localhost:8080"),
    FRONTEND_URL: z.string().url().optional(),
    /** Optional comma-separated list of additional trusted origins (e.g. custom proxy domains). */
    ALLOWED_ORIGINS: z.string().optional(),
    /** Optional static frontend build directory (defaults to `./public` inside containers). */
    STATIC_DIR: z.string().min(1).optional(),
    APP_SECRET: z.string().optional(),
    COOKIE_SECURE: z.enum(["auto", "true", "false"]).default("auto"),
    TRUST_PROXY: BooleanStringSchema.default(false),
    /** Set true only when traffic passes exclusively through Cloudflare (trusts CF-Connecting-IP). */
    TRUST_CLOUDFLARE: BooleanStringSchema.default(false),
    /** Structured logger verbosity (overridden to silent under NODE_ENV=test unless explicitly set). */
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "silent"]).default("info"),
    /**
     * Controls HTTP access logging overhead:
     * - `errors-and-slow` (default): logs only 4xx/5xx responses and requests >= 1000ms (zero noise on normal traffic)
     * - `all`: logs all API requests (excluding `/api/health*`)
     * - `off`: disables HTTP access logs completely
     */
    ACCESS_LOG_MODE: z.enum(["errors-and-slow", "all", "off"]).default("errors-and-slow"),
    /** Optional bearer token (>=16 chars) allowing Prometheus scrapers to fetch GET /api/metrics without an admin session. */
    METRICS_TOKEN: z.string().min(16).optional(),

    DB_DRIVER: z.enum(["sqlite", "postgres"]).default("sqlite"),
    SQLITE_PATH: z.string().min(1).default("./data/db/vexel.sqlite"),
    DATABASE_URL: z.string().optional(),
    /** Optional direct Session-mode PostgreSQL URL for migrations when DATABASE_URL uses Transaction Pooler (Supavisor/PgBouncer). */
    DIRECT_DATABASE_URL: z.string().optional(),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DB_SSL: z.enum(["auto", "require", "verify-full", "disable"]).default("auto"),
    /** Optional path to a PEM CA certificate bundle for strict PostgreSQL TLS verification (e.g. Supabase prod-ca-2021.crt). */
    DB_SSL_CA_PATH: z.string().min(1).optional(),

    STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
    DATA_DIR: z.string().min(1).default("./data"),

    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default("auto"),
    S3_ENDPOINT: z.string().optional(),
    /** Optional public endpoint for browser presigned URLs when S3_ENDPOINT is internal (e.g. http://minio:9000). */
    S3_PUBLIC_ENDPOINT: z.string().url().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: BooleanStringSchema.default(false),
    S3_DIRECT_TRANSFER: BooleanStringSchema.default(true),
    S3_KEY_PREFIX: z.string().max(128).optional(),

    UPLOAD_CHUNK_SIZE_BYTES: z.coerce
      .number()
      .int()
      .min(MIN_S3_PART_SIZE_BYTES)
      .default(MIN_S3_PART_SIZE_BYTES),
    MAX_THUMBNAIL_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    THUMBNAIL_CACHE_MAX_MB: z.coerce.number().int().min(1).max(1024).default(48),
    ARCHIVE_MAX_CENTRAL_DIR_BYTES: z.coerce
      .number()
      .int()
      .min(64 * 1024)
      .max(64 * 1024 * 1024)
      .default(8 * 1024 * 1024),
    ARCHIVE_MAX_ENTRIES: z.coerce.number().int().min(100).max(50_000).default(5_000),
    ARCHIVE_MAX_EXTRACT_BYTES: z.coerce
      .number()
      .int()
      .min(1024 * 1024)
      .max(4 * 1024 * 1024 * 1024)
      .default(256 * 1024 * 1024),
    ARCHIVE_MAX_COMPRESSION_RATIO: z.coerce.number().int().min(10).max(1000).default(100),
    ARCHIVE_ZIP_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(6),
    ARCHIVE_ZIP_MAX_QUEUE: z.coerce.number().int().min(0).max(128).default(12),
    ARCHIVE_CACHE_MAX_MB: z.coerce.number().int().min(1).max(256).default(16),
    ARCHIVE_RAR_ENABLED: BooleanStringSchema.default(true),
    ARCHIVE_RAR_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(1024 * 1024)
      .max(1024 * 1024 * 1024)
      .default(100 * 1024 * 1024),
    ARCHIVE_RAR_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
    ARCHIVE_RAR_MAX_QUEUE: z.coerce.number().int().min(0).max(32).default(4),
    ARCHIVE_TEMP_TOTAL_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(16 * 1024 * 1024)
      .max(2 * 1024 * 1024 * 1024)
      .default(200 * 1024 * 1024),
    ARCHIVE_TEMP_DIR: z.string().min(1).optional(),
    ARCHIVE_RAR_BIN: z.string().min(1).optional(),
    ARCHIVE_LIST_TIMEOUT_MS: z.coerce.number().int().min(2_000).max(60_000).default(15_000),
    ARCHIVE_EXTRACT_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(120_000),
    ENABLE_WORKERS: BooleanStringSchema.default(true),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
    TRASH_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    SQLITE_BACKUP_ENABLED: BooleanStringSchema.default(true),
    SQLITE_BACKUP_RETENTION_COUNT: z.coerce.number().int().min(1).max(90).default(7),
    SQLITE_BACKUP_INTERVAL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  })
  .superRefine((env, ctx) => {
    if (env.DB_DRIVER === "postgres" && !env.DATABASE_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required when DB_DRIVER=postgres.",
      });
    }
    if (env.STORAGE_DRIVER === "s3") {
      for (const field of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const) {
        if (!env[field]) {
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: `${field} is required when STORAGE_DRIVER=s3.`,
          });
        }
      }
    }
    if (
      env.NODE_ENV === "production" &&
      env.DB_DRIVER === "postgres" &&
      env.STORAGE_DRIVER === "s3" &&
      (!env.APP_SECRET || env.APP_SECRET.length < 32)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_SECRET"],
        message:
          "APP_SECRET (>= 32 characters) is required for stateless production deployments (DB_DRIVER=postgres + STORAGE_DRIVER=s3).",
      });
    }
  });

export type AppEnv = z.infer<typeof EnvSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined> = process.env): AppEnv {
  const cleaned = Object.fromEntries(
    Object.entries(rawEnv).map(([k, v]) => [k, v === "" ? undefined : v]),
  );
  return EnvSchema.parse(cleaned);
}

/**
 * Extracts the rightmost non-empty value from a comma-separated proxy header
 * (`X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`) appended by
 * the trusted edge reverse proxy, preventing client-spoofed leftmost entries.
 */
export function extractRightmostHeaderValue(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const entries = header
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return entries[entries.length - 1];
}

/**
 * Dynamically determines Cookie Secure flag so plain HTTP LAN (CasaOS/ZimaOS) works
 * without infinite login loops while HTTPS deployments stay hardened.
 */
export function resolveCookieSecure(params: {
  cookieSecureEnv: AppEnv["COOKIE_SECURE"];
  appUrl: string;
  trustProxy: boolean;
  forwardedProtoHeader?: string | undefined;
}): boolean {
  if (params.cookieSecureEnv === "true") return true;
  if (params.cookieSecureEnv === "false") return false;
  if (params.appUrl.startsWith("https://")) return true;
  if (params.trustProxy) {
    const rightmostProto = extractRightmostHeaderValue(params.forwardedProtoHeader)?.toLowerCase();
    if (rightmostProto === "https") return true;
  }
  return false;
}

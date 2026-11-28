import type { AppEnv } from "../config/env";
import type { StorageAdapter } from "./adapter";
import { LocalDiskAdapter } from "./local.adapter";

export function createStorageAdapter(env: AppEnv): StorageAdapter {
  if (env.STORAGE_DRIVER === "local") {
    return new LocalDiskAdapter(env.DATA_DIR);
  }
  // Phase 3 delivers S3CompatibleAdapter (R2 / AWS S3 / Supabase Storage / MinIO)
  throw new Error(
    "STORAGE_DRIVER=s3 is scheduled for Phase 3. Use STORAGE_DRIVER=local during Phase 1.",
  );
}

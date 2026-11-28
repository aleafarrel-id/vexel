import type { AppEnv } from "../config/env";
import type { StorageAdapter } from "./adapter";
import { LocalDiskAdapter } from "./local.adapter";
import { S3CompatibleAdapter } from "./s3.adapter";

export function createStorageAdapter(env: AppEnv): StorageAdapter {
  if (env.STORAGE_DRIVER === "local") {
    return new LocalDiskAdapter(env.DATA_DIR);
  }

  if (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    throw new Error(
      "S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3.",
    );
  }

  return new S3CompatibleAdapter({
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    publicEndpoint: env.S3_PUBLIC_ENDPOINT,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    directTransfer: env.S3_DIRECT_TRANSFER,
    keyPrefix: env.S3_KEY_PREFIX,
  });
}

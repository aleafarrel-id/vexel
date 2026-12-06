import { type DiskSpace, formatBytes } from "@vexel/shared/core";

export interface StorageMeterState {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly hasCapacity: boolean;
}

/**
 * Resolves the sidebar storage meter from:
 * 1. A user's personal finite quota (`storageQuota >= 0`),
 * 2. An admin-configured workspace storage limit / cloud plan (`planCapacityBytes > 0`),
 * 3. Auto-detected physical host disk space (`disk`), or
 * 4. Usage-only fallback when neither is bounded.
 */
export function resolveStorageMeter(params: {
  readonly storageUsed: number;
  readonly storageQuota: number;
  readonly disk: DiskSpace | null;
  readonly planCapacityBytes?: number | null;
  readonly workspaceStorageUsed?: number | null;
}): StorageMeterState {
  const safeUsed = Math.max(0, params.storageUsed);

  if (params.storageQuota >= 0) {
    const quota = Math.max(0, params.storageQuota);
    return {
      label: `${formatBytes(safeUsed)} / ${formatBytes(quota)}`,
      value: Math.min(safeUsed, quota),
      max: Math.max(quota, 1),
      hasCapacity: true,
    };
  }

  if (params.planCapacityBytes != null && params.planCapacityBytes > 0) {
    const planUsed = Math.max(0, params.workspaceStorageUsed ?? safeUsed);
    return {
      label: `${formatBytes(planUsed)} / ${formatBytes(params.planCapacityBytes)}`,
      value: Math.min(planUsed, params.planCapacityBytes),
      max: params.planCapacityBytes,
      hasCapacity: true,
    };
  }

  if (params.disk && params.disk.totalBytes > 0) {
    const diskUsed = Math.min(Math.max(0, params.disk.usedBytes), params.disk.totalBytes);
    return {
      label: `${formatBytes(diskUsed)} / ${formatBytes(params.disk.totalBytes)}`,
      value: diskUsed,
      max: params.disk.totalBytes,
      hasCapacity: true,
    };
  }

  return {
    label: `${formatBytes(safeUsed)} used`,
    value: 0,
    max: 100,
    hasCapacity: false,
  };
}

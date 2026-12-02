import { type DiskSpace, formatBytes } from "@vexel/shared";

export interface StorageMeterState {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly hasCapacity: boolean;
}

/**
 * Resolves the sidebar storage meter from a user's personal quota or, when
 * quota is unlimited (-1), from the local storage volume's detected capacity.
 */
export function resolveStorageMeter(params: {
  readonly storageUsed: number;
  readonly storageQuota: number;
  readonly disk: DiskSpace | null;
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

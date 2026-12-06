import { queryOptions, useQuery } from "@tanstack/react-query";
import type { SystemStatus, SystemStorageStatus } from "@vexel/shared/core";
import { apiClient, parseApiError } from "../api-client";

export const systemKeys = {
  all: ["system"] as const,
  status: () => [...systemKeys.all, "status"] as const,
  storage: () => [...systemKeys.all, "storage"] as const,
};

async function fetchSystemStatus(): Promise<SystemStatus> {
  const res = await apiClient.api.system.status.$get();
  if (!res.ok) {
    throw await parseApiError(res, "Unable to reach the workspace server.");
  }
  return (await res.json()) as SystemStatus;
}

async function fetchSystemStorage(): Promise<SystemStorageStatus> {
  const res = await apiClient.api.system.storage.$get();
  if (!res.ok) {
    throw await parseApiError(res, "Unable to load storage capacity.");
  }
  return (await res.json()) as SystemStorageStatus;
}

export const systemStatusOptions = queryOptions({
  queryKey: systemKeys.status(),
  queryFn: fetchSystemStatus,
  staleTime: 60_000,
  retry: 1,
});

export const systemStorageOptions = queryOptions({
  queryKey: systemKeys.storage(),
  queryFn: fetchSystemStorage,
  staleTime: 30_000,
  retry: 1,
});

export function useSystemStatus() {
  return useQuery(systemStatusOptions);
}

export function useSystemStorage(enabled = true) {
  return useQuery({
    ...systemStorageOptions,
    enabled,
  });
}

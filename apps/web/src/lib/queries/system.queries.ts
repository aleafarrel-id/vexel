import { queryOptions, useQuery } from "@tanstack/react-query";
import type { SystemStatus } from "@vexel/shared";
import { apiClient, parseApiError } from "../api-client";

export const systemKeys = {
  all: ["system"] as const,
  status: () => [...systemKeys.all, "status"] as const,
};

async function fetchSystemStatus(): Promise<SystemStatus> {
  const res = await apiClient.api.system.status.$get();
  if (!res.ok) {
    throw await parseApiError(res, "Unable to reach the workspace server.");
  }
  return (await res.json()) as SystemStatus;
}

export const systemStatusOptions = queryOptions({
  queryKey: systemKeys.status(),
  queryFn: fetchSystemStatus,
  staleTime: 60_000,
  retry: 1,
});

export function useSystemStatus() {
  return useQuery(systemStatusOptions);
}

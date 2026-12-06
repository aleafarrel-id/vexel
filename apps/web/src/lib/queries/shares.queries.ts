import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { CreateShareRequest, ShareDto, UpdateShareRequest } from "@vexel/shared/core";
import { apiClient, parseApiError } from "../api-client";
import {
  type NodeCacheSnapshot,
  applyShareStatusToInfiniteList,
  applyShareStatusToSearch,
  patchAllNodeCaches,
  prepareOptimisticNodeMutation,
  restoreNodeCacheSnapshot,
} from "./nodes-cache";
import { nodeKeys } from "./nodes.queries";

export const shareKeys = {
  all: ["shares"] as const,
  ownerList: () => [...shareKeys.all, "owner"] as const,
  byNode: (nodeId: string) => [...shareKeys.all, "node", nodeId] as const,
};

interface SharesListResponse {
  readonly shares: ShareDto[];
}

interface ShareEnvelopeResponse {
  readonly share: ShareDto;
}

interface ShareCacheSnapshot {
  readonly shares: readonly (readonly [QueryKey, ShareDto[] | undefined])[];
  readonly nodes?: NodeCacheSnapshot;
}

function restoreShareSnapshot(
  queryClient: QueryClient,
  snapshot: ShareCacheSnapshot | undefined,
): void {
  if (!snapshot) return;
  for (const [key, data] of snapshot.shares) {
    queryClient.setQueryData(key, data);
  }
  restoreNodeCacheSnapshot(queryClient, snapshot.nodes);
}

function patchShareCaches(
  queryClient: QueryClient,
  updater: (shares: ShareDto[], queryKey: QueryKey) => ShareDto[],
): void {
  const entries = queryClient.getQueriesData<ShareDto[]>({ queryKey: shareKeys.all });
  for (const [key, data] of entries) {
    if (!Array.isArray(data)) continue;
    const next = updater(data, key);
    if (next !== data) {
      queryClient.setQueryData(key, next);
    }
  }
}

async function prepareOptimisticShareRevoke(
  queryClient: QueryClient,
  shareIds: readonly string[],
): Promise<ShareCacheSnapshot> {
  const [, nodeSnapshot] = await Promise.all([
    queryClient.cancelQueries({ queryKey: shareKeys.all }),
    prepareOptimisticNodeMutation(queryClient),
  ]);

  const shareEntries = queryClient.getQueriesData<ShareDto[]>({ queryKey: shareKeys.all });
  const idsSet = new Set(shareIds);

  // Determine which nodes are losing shares and whether any other share still covers them.
  const revokedNodeIds = new Set<string>();
  const remainingNodeIds = new Set<string>();
  for (const [, shares] of shareEntries) {
    if (!Array.isArray(shares)) continue;
    for (const share of shares) {
      if (idsSet.has(share.id)) {
        revokedNodeIds.add(share.nodeId);
      } else {
        remainingNodeIds.add(share.nodeId);
      }
    }
  }

  patchShareCaches(queryClient, (shares) => {
    const filtered = shares.filter((share) => !idsSet.has(share.id));
    return filtered.length === shares.length ? shares : filtered;
  });

  for (const nodeId of revokedNodeIds) {
    if (remainingNodeIds.has(nodeId)) continue;
    patchAllNodeCaches(queryClient, {
      updateList: (data) => applyShareStatusToInfiniteList(data, { nodeId, isShared: false }),
      updateSearch: (data) => applyShareStatusToSearch(data, { nodeId, isShared: false }),
    });
  }

  return { shares: shareEntries, nodes: nodeSnapshot };
}

async function fetchOwnerShares(): Promise<ShareDto[]> {
  const res = await apiClient.api.shares.$get({ query: {} });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to load shared links.");
  }
  const data = (await res.json()) as SharesListResponse;
  return data.shares;
}

async function fetchSharesForNode(nodeId: string): Promise<ShareDto[]> {
  const res = await apiClient.api.shares.$get({ query: { nodeId } });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to load sharing settings.");
  }
  const data = (await res.json()) as SharesListResponse;
  return data.shares;
}

export function useOwnerShares(enabled = true) {
  return useQuery({
    queryKey: shareKeys.ownerList(),
    queryFn: fetchOwnerShares,
    enabled,
    staleTime: 10_000,
  });
}

export function useNodeShares(nodeId: string | null, enabled = true) {
  return useQuery({
    queryKey: nodeId ? shareKeys.byNode(nodeId) : shareKeys.all,
    queryFn: () => {
      if (!nodeId) return Promise.resolve<ShareDto[]>([]);
      return fetchSharesForNode(nodeId);
    },
    enabled: enabled && Boolean(nodeId),
    staleTime: 10_000,
  });
}

export function useCreateShare() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: CreateShareRequest): Promise<ShareDto> => {
      const res = await apiClient.api.shares.$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create share link.");
      }
      const data = (await res.json()) as ShareEnvelopeResponse;
      return data.share;
    },
    onSuccess: (created) => {
      queryClient.setQueryData<ShareDto[]>(shareKeys.byNode(created.nodeId), (prev) => {
        if (!prev) return [created];
        return prev.some((item) => item.id === created.id) ? prev : [created, ...prev];
      });
      queryClient.setQueryData<ShareDto[]>(shareKeys.ownerList(), (prev) => {
        if (!prev) return prev;
        return prev.some((item) => item.id === created.id) ? prev : [created, ...prev];
      });
      patchAllNodeCaches(queryClient, {
        updateList: (data) =>
          applyShareStatusToInfiniteList(data, { nodeId: created.nodeId, isShared: true }),
        updateSearch: (data) =>
          applyShareStatusToSearch(data, { nodeId: created.nodeId, isShared: true }),
      });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: shareKeys.all }),
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
      ]);
    },
  });
}

export function useUpdateShare() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly id: string;
      readonly input: UpdateShareRequest;
    }): Promise<ShareDto> => {
      const res = await apiClient.api.shares[":id"].$patch({
        param: { id: params.id },
        json: params.input,
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to update share link.");
      }
      const data = (await res.json()) as ShareEnvelopeResponse;
      return data.share;
    },
    onMutate: async ({ id, input }): Promise<ShareCacheSnapshot> => {
      await queryClient.cancelQueries({ queryKey: shareKeys.all });
      const shareEntries = queryClient.getQueriesData<ShareDto[]>({ queryKey: shareKeys.all });

      patchShareCaches(queryClient, (shares) => {
        let changed = false;
        const next = shares.map((share) => {
          if (share.id !== id) return share;
          changed = true;
          return {
            ...share,
            ...(input.permission !== undefined ? { permission: input.permission } : {}),
            ...(input.allowDownload !== undefined ? { allowDownload: input.allowDownload } : {}),
            ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
            ...(input.maxDownloads !== undefined ? { maxDownloads: input.maxDownloads } : {}),
            ...(input.password !== undefined
              ? { requiresPassword: input.password !== null && input.password.length > 0 }
              : {}),
          };
        });
        return changed ? next : shares;
      });

      return { shares: shareEntries };
    },
    onError: (_err, _vars, context) => {
      restoreShareSnapshot(queryClient, context);
    },
    onSuccess: (updated) => {
      patchShareCaches(queryClient, (shares) => {
        let changed = false;
        const next = shares.map((share) => {
          if (share.id !== updated.id) return share;
          changed = true;
          return updated;
        });
        return changed ? next : shares;
      });
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: shareKeys.all }),
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
      ]);
    },
  });
}

export function useRevokeShare() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (shareId: string): Promise<void> => {
      const res = await apiClient.api.shares[":id"].$delete({
        param: { id: shareId },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to stop sharing.");
      }
    },
    onMutate: async (shareId): Promise<ShareCacheSnapshot> =>
      prepareOptimisticShareRevoke(queryClient, [shareId]),
    onError: (_err, _shareId, context) => {
      restoreShareSnapshot(queryClient, context);
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: shareKeys.all }),
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
      ]);
    },
  });
}

export function useRevokeShares() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (shareIds: readonly string[]): Promise<void> => {
      await Promise.all(
        shareIds.map(async (shareId) => {
          const res = await apiClient.api.shares[":id"].$delete({
            param: { id: shareId },
          });
          if (!res.ok) {
            throw await parseApiError(res, "Unable to stop sharing.");
          }
        }),
      );
    },
    onMutate: async (shareIds): Promise<ShareCacheSnapshot> =>
      prepareOptimisticShareRevoke(queryClient, shareIds),
    onError: (_err, _shareIds, context) => {
      restoreShareSnapshot(queryClient, context);
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: shareKeys.all }),
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
      ]);
    },
  });
}

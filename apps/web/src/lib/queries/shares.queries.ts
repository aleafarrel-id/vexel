import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateShareRequest, ShareDto, UpdateShareRequest } from "@vexel/shared";
import { apiClient, parseApiError } from "../api-client";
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
    onSuccess: async () => {
      await Promise.all([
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
    onSuccess: async () => {
      await Promise.all([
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
    onSuccess: async () => {
      await Promise.all([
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
      for (const shareId of shareIds) {
        const res = await apiClient.api.shares[":id"].$delete({
          param: { id: shareId },
        });
        if (!res.ok) {
          throw await parseApiError(res, "Unable to stop sharing.");
        }
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: shareKeys.all }),
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
      ]);
    },
  });
}

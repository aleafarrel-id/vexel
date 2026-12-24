import { type QueryKey, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BreadcrumbItem, NodeDto, SharePublicInfoDto } from "@vexel/shared/core";
import { apiClient, parseApiError } from "../api-client";

export const publicShareKeys = {
  all: ["public-share"] as const,
  byToken: (token: string) => [...publicShareKeys.all, token] as const,
  info: (token: string) => [...publicShareKeys.byToken(token), "info"] as const,
  nodesRoot: (token: string) => [...publicShareKeys.byToken(token), "nodes"] as const,
  nodes: (token: string, parentId: string | null) =>
    [...publicShareKeys.byToken(token), "nodes", parentId ?? "root"] as const,
};

export interface PublicShareNodesResponse {
  readonly items: NodeDto[];
  readonly breadcrumbs: BreadcrumbItem[];
}

interface PublicShareNodesSnapshot {
  readonly generation: number;
  readonly nodes: readonly (readonly [QueryKey, PublicShareNodesResponse | undefined])[];
}

let publicShareMutationGeneration = 0;

export function getPublicShareContentUrl(
  token: string,
  nodeId: string,
  options?: { readonly proxy?: boolean },
): string {
  const base = `/api/s/${encodeURIComponent(token)}/nodes/${encodeURIComponent(nodeId)}/content`;
  return options?.proxy ? `${base}?proxy=1` : base;
}

export function getPublicShareDownloadUrl(token: string, nodeId: string): string {
  return `/api/s/${encodeURIComponent(token)}/nodes/${encodeURIComponent(nodeId)}/content?download=1`;
}

export function getPublicShareThumbnailUrl(
  token: string,
  nodeId: string,
  version?: string | number,
): string {
  const base = `/api/s/${encodeURIComponent(token)}/nodes/${encodeURIComponent(nodeId)}/thumbnail`;
  return version !== undefined ? `${base}?v=${encodeURIComponent(String(version))}` : base;
}

export function getPublicShareArchivePreviewUrl(token: string, nodeId: string): string {
  return `/api/s/${encodeURIComponent(token)}/nodes/${encodeURIComponent(nodeId)}/archive-preview`;
}

export function getPublicShareArchiveExtractUrl(
  token: string,
  nodeId: string,
  entryPath: string,
): string {
  return `/api/s/${encodeURIComponent(token)}/nodes/${encodeURIComponent(nodeId)}/archive-extract?entryPath=${encodeURIComponent(entryPath)}`;
}

export async function downloadPublicShareArchive(
  token: string,
  nodeIds?: readonly string[],
  displayLabel?: string,
): Promise<void> {
  const { startArchiveDownload } = await import("../../features/drive/downloads/download-engine");
  await startArchiveDownload({
    url: `/api/s/${encodeURIComponent(token)}/archive`,
    body: nodeIds && nodeIds.length > 0 ? { nodeIds } : {},
    displayLabel: displayLabel ?? "vexel-share.zip",
    fallbackFileName: "vexel-share.zip",
  });
}

export function usePublicShareInfo(token: string) {
  return useQuery({
    queryKey: publicShareKeys.info(token),
    queryFn: async (): Promise<SharePublicInfoDto> => {
      const res = await apiClient.api.s[":token"].info.$get({ param: { token } });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to open this share link.");
      }
      const data = (await res.json()) as { readonly info: SharePublicInfoDto };
      return data.info;
    },
    retry: false,
    staleTime: 15_000,
  });
}

export function useUnlockPublicShare(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (password: string): Promise<void> => {
      const res = await apiClient.api.s[":token"].unlock.$post({
        param: { token },
        json: { password },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Incorrect password.");
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

export function usePublicShareNodes(token: string, parentId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: publicShareKeys.nodes(token, parentId),
    queryFn: async (): Promise<PublicShareNodesResponse> => {
      const res = await apiClient.api.s[":token"].nodes.$get({
        param: { token },
        query: parentId ? { parentId } : {},
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to load shared items.");
      }
      return (await res.json()) as PublicShareNodesResponse;
    },
    enabled,
    retry: false,
    staleTime: 10_000,
  });
}

export function useCreatePublicShareFolder(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly name: string;
      readonly parentId: string | null;
    }): Promise<NodeDto> => {
      const res = await apiClient.api.s[":token"].folder.$post({
        param: { token },
        json: {
          name: params.name,
          ...(params.parentId ? { parentId: params.parentId } : {}),
        },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create folder.");
      }
      const data = (await res.json()) as { readonly node: NodeDto };
      return data.node;
    },
    onSuccess: (created, params) => {
      queryClient.setQueryData<PublicShareNodesResponse>(
        publicShareKeys.nodes(token, params.parentId),
        (prev) => {
          if (!prev) return prev;
          if (prev.items.some((item) => item.id === created.id)) return prev;
          return {
            ...prev,
            items: [created, ...prev.items],
          };
        },
      );
      void queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

export function useRenamePublicShareNode(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly nodeId: string;
      readonly name: string;
      readonly skipOptimistic?: boolean;
    }): Promise<NodeDto> => {
      const res = await apiClient.api.s[":token"].nodes[":nodeId"].rename.$patch({
        param: { token, nodeId: params.nodeId },
        json: { name: params.name },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to rename item.");
      }
      const data = (await res.json()) as { readonly node: NodeDto };
      return data.node;
    },
    onMutate: async ({
      nodeId,
      name,
      skipOptimistic,
    }): Promise<PublicShareNodesSnapshot | undefined> => {
      if (skipOptimistic) return undefined;
      publicShareMutationGeneration += 1;
      const generation = publicShareMutationGeneration;
      await queryClient.cancelQueries({ queryKey: publicShareKeys.nodesRoot(token) });
      const snapshot = queryClient.getQueriesData<PublicShareNodesResponse>({
        queryKey: publicShareKeys.nodesRoot(token),
      });
      const now = Date.now();
      for (const [key, data] of snapshot) {
        if (!data) continue;
        let itemsChanged = false;
        const nextItems = data.items.map((item) => {
          if (item.id !== nodeId) return item;
          itemsChanged = true;
          return { ...item, name, updatedAt: now };
        });
        let crumbsChanged = false;
        const nextCrumbs = data.breadcrumbs.map((crumb) => {
          if (crumb.id !== nodeId) return crumb;
          crumbsChanged = true;
          return { ...crumb, name };
        });
        if (itemsChanged || crumbsChanged) {
          queryClient.setQueryData<PublicShareNodesResponse>(key, {
            items: itemsChanged ? nextItems : data.items,
            breadcrumbs: crumbsChanged ? nextCrumbs : data.breadcrumbs,
          });
        }
      }
      return { generation, nodes: snapshot };
    },
    onError: (_err, _vars, context) => {
      if (!context || context.generation !== publicShareMutationGeneration) return;
      for (const [key, data] of context.nodes) {
        queryClient.setQueryData(key, data);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

export function useDeletePublicShareNode(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      input:
        | readonly string[]
        | { readonly nodeIds: readonly string[]; readonly skipOptimistic?: boolean },
    ): Promise<void> => {
      const nodeIds = "nodeIds" in input ? input.nodeIds : input;
      await Promise.all(
        nodeIds.map(async (nodeId) => {
          const res = await apiClient.api.s[":token"].nodes[":nodeId"].$delete({
            param: { token, nodeId },
          });
          if (!res.ok) {
            throw await parseApiError(res, "Unable to delete item.");
          }
        }),
      );
    },
    onMutate: async (input): Promise<PublicShareNodesSnapshot | undefined> => {
      if ("nodeIds" in input && input.skipOptimistic) return undefined;
      const nodeIds = "nodeIds" in input ? input.nodeIds : input;
      publicShareMutationGeneration += 1;
      const generation = publicShareMutationGeneration;
      await queryClient.cancelQueries({ queryKey: publicShareKeys.nodesRoot(token) });
      const snapshot = queryClient.getQueriesData<PublicShareNodesResponse>({
        queryKey: publicShareKeys.nodesRoot(token),
      });
      const idsSet = new Set(nodeIds);
      for (const [key, data] of snapshot) {
        if (!data) continue;
        const nextItems = data.items.filter((item) => !idsSet.has(item.id));
        if (nextItems.length !== data.items.length) {
          queryClient.setQueryData<PublicShareNodesResponse>(key, {
            ...data,
            items: nextItems,
          });
        }
      }
      return { generation, nodes: snapshot };
    },
    onError: (_err, _vars, context) => {
      if (!context || context.generation !== publicShareMutationGeneration) return;
      for (const [key, data] of context.nodes) {
        queryClient.setQueryData(key, data);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

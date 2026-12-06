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
  readonly nodes: readonly (readonly [QueryKey, PublicShareNodesResponse | undefined])[];
}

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

export async function downloadPublicShareArchive(
  token: string,
  nodeIds?: readonly string[],
): Promise<void> {
  const res = await fetch(`/api/s/${encodeURIComponent(token)}/archive`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(nodeIds && nodeIds.length > 0 ? { nodeIds } : {}),
  });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to download archive.");
  }

  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)|filename="([^"]+)"/i.exec(disposition);
  let rawName = match?.[2];
  if (match?.[1]) {
    try {
      rawName = decodeURIComponent(match[1]);
    } catch {
      rawName = match[2];
    }
  }
  const fileName = (rawName ?? "vexel-share.zip").replace(/[/\\]/g, "_");

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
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
    onMutate: async ({ nodeId, name }): Promise<PublicShareNodesSnapshot> => {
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
      return { nodes: snapshot };
    },
    onError: (_err, _vars, context) => {
      if (!context) return;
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
    mutationFn: async (nodeIds: readonly string[]): Promise<void> => {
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
    onMutate: async (nodeIds): Promise<PublicShareNodesSnapshot> => {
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
      return { nodes: snapshot };
    },
    onError: (_err, _vars, context) => {
      if (!context) return;
      for (const [key, data] of context.nodes) {
        queryClient.setQueryData(key, data);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

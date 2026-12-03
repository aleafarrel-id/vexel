import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BreadcrumbItem, NodeDto, SharePublicInfoDto } from "@vexel/shared";
import { apiClient, parseApiError } from "../api-client";

export const publicShareKeys = {
  all: ["public-share"] as const,
  byToken: (token: string) => [...publicShareKeys.all, token] as const,
  info: (token: string) => [...publicShareKeys.byToken(token), "info"] as const,
  nodes: (token: string, parentId: string | null) =>
    [...publicShareKeys.byToken(token), "nodes", parentId ?? "root"] as const,
};

export interface PublicShareNodesResponse {
  readonly items: NodeDto[];
  readonly breadcrumbs: BreadcrumbItem[];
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

export function getPublicShareThumbnailUrl(token: string, nodeId: string): string {
  return `/api/s/${encodeURIComponent(token)}/nodes/${encodeURIComponent(nodeId)}/thumbnail`;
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
  const rawName = match?.[1] ? decodeURIComponent(match[1]) : match?.[2];
  const fileName = rawName || "vexel-share.zip";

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
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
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
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

export function useDeletePublicShareNode(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (nodeIds: readonly string[]): Promise<void> => {
      for (const nodeId of nodeIds) {
        const res = await apiClient.api.s[":token"].nodes[":nodeId"].$delete({
          param: { token, nodeId },
        });
        if (!res.ok) {
          throw await parseApiError(res, "Unable to delete item.");
        }
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: publicShareKeys.byToken(token) });
    },
  });
}

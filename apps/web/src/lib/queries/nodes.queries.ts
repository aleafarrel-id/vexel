import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BreadcrumbItem,
  CreateFolderRequest,
  NodeDto,
  NodeSortField,
  SortDirection,
} from "@vexel/shared";
import { apiClient, parseApiError } from "../api-client";
import { authKeys } from "./auth.queries";
import { systemKeys } from "./system.queries";

export interface ListNodesParams {
  readonly parentId?: string | undefined;
  readonly sortBy?: NodeSortField | undefined;
  readonly sortDir?: SortDirection | undefined;
  readonly starred?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface ListNodesResponse {
  readonly items: NodeDto[];
  readonly breadcrumbs: BreadcrumbItem[];
  readonly nextCursor: string | null;
}

export interface SearchNodesResponse {
  readonly items: NodeDto[];
}

export const nodeKeys = {
  all: ["nodes"] as const,
  lists: () => [...nodeKeys.all, "list"] as const,
  list: (params: ListNodesParams) => [...nodeKeys.lists(), params] as const,
  searches: () => [...nodeKeys.all, "search"] as const,
  search: (query: string) => [...nodeKeys.searches(), query] as const,
};

async function fetchNodesList(
  params: ListNodesParams,
  cursor?: string,
): Promise<ListNodesResponse> {
  const query: Record<string, string> = {};
  if (params.parentId) query.parentId = params.parentId;
  if (params.sortBy) query.sortBy = params.sortBy;
  if (params.sortDir) query.sortDir = params.sortDir;
  if (params.starred) query.starred = "true";
  if (params.trashed) query.trashed = "true";
  if (cursor) query.cursor = cursor;

  const res = await apiClient.api.nodes.$get({ query });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to load files.");
  }
  return (await res.json()) as ListNodesResponse;
}

async function fetchNodesSearch(q: string): Promise<SearchNodesResponse> {
  const res = await apiClient.api.nodes.search.$get({ query: { q } });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to search files.");
  }
  return (await res.json()) as SearchNodesResponse;
}

export function useInfiniteNodesList(params: ListNodesParams, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...nodeKeys.list(params), "infinite"] as const,
    queryFn: ({ pageParam }) => fetchNodesList(params, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
    staleTime: 15_000,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.items.some((item) => item.thumbnailStatus === "PENDING"),
      )
        ? 1500
        : false,
  });
}

export function useNodesSearch(query: string, enabled = true) {
  const trimmed = query.trim();
  return useQuery({
    queryKey: nodeKeys.search(trimmed),
    queryFn: () => fetchNodesSearch(trimmed),
    enabled: enabled && trimmed.length > 0,
    staleTime: 10_000,
    refetchInterval: (q) =>
      q.state.data?.items.some((item) => item.thumbnailStatus === "PENDING") ? 1500 : false,
  });
}

export function getNodeContentUrl(nodeId: string, options?: { readonly proxy?: boolean }): string {
  const base = `/api/nodes/${encodeURIComponent(nodeId)}/content`;
  return options?.proxy ? `${base}?proxy=1` : base;
}

export function getNodeDownloadUrl(nodeId: string): string {
  return `/api/nodes/${encodeURIComponent(nodeId)}/content?download=1`;
}

export function getNodeThumbnailUrl(nodeId: string): string {
  return `/api/nodes/${encodeURIComponent(nodeId)}/thumbnail`;
}

export async function downloadNodesArchive(nodeIds: string[]): Promise<void> {
  const res = await apiClient.api.nodes.archive.$post({ json: { nodeIds } });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to download archive.");
  }
  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") ?? "";
  const match = /filename="([^"]+)"/i.exec(disposition);
  const fileName = match?.[1] ?? "vexel-download.zip";

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export function useCreateFolder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: CreateFolderRequest): Promise<NodeDto> => {
      const res = await apiClient.api.nodes.folder.$post({ json: payload });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to create folder.");
      }
      const data = (await res.json()) as { node: NodeDto };
      return data.node;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useRenameNode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly id: string;
      readonly name: string;
    }): Promise<NodeDto> => {
      const res = await apiClient.api.nodes[":id"].rename.$patch({
        param: { id: params.id },
        json: { name: params.name },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to rename item.");
      }
      const data = (await res.json()) as { node: NodeDto };
      return data.node;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useMoveNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly nodeIds: string[];
      readonly targetParentId: string | null;
    }): Promise<{ movedCount: number }> => {
      const res = await apiClient.api.nodes.move.$patch({
        json: { nodeIds: params.nodeIds, targetParentId: params.targetParentId },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to move selected items.");
      }
      return (await res.json()) as { movedCount: number };
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useCopyNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly nodeIds: string[];
      readonly targetParentId: string | null;
    }): Promise<{ copiedCount: number; nodes: NodeDto[] }> => {
      const res = await apiClient.api.nodes.copy.$post({
        json: { nodeIds: params.nodeIds, targetParentId: params.targetParentId },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to copy selected items.");
      }
      return (await res.json()) as { copiedCount: number; nodes: NodeDto[] };
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    },
  });
}

export function useToggleStarNode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly id: string;
      readonly isStarred: boolean;
    }): Promise<NodeDto> => {
      const res = await apiClient.api.nodes[":id"].star.$patch({
        param: { id: params.id },
        json: { isStarred: params.isStarred },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to update starred status.");
      }
      const data = (await res.json()) as { node: NodeDto };
      return data.node;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useTrashNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (nodeIds: string[]): Promise<void> => {
      const res = await apiClient.api.nodes.trash.$post({ json: { nodeIds } });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to move item to Trash.");
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useRestoreNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (nodeIds: string[]): Promise<void> => {
      const res = await apiClient.api.nodes.restore.$post({ json: { nodeIds } });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to restore item.");
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function usePermanentlyDeleteNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (nodeIds: string[]): Promise<void> => {
      const res = await apiClient.api.nodes.permanent.$delete({ json: { nodeIds } });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to permanently delete item.");
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    },
  });
}

export function useEmptyTrash() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<{ deletedCount: number; freedBytes: number }> => {
      const res = await apiClient.api.nodes.trash.empty.$delete();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to empty Trash.");
      }
      return (await res.json()) as { deletedCount: number; freedBytes: number };
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    },
  });
}

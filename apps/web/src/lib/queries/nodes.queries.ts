import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  BreadcrumbItem,
  CreateFolderRequest,
  NodeDto,
  NodeSortField,
  SortDirection,
} from "@vexel/shared/core";
import { apiClient, parseApiError } from "../api-client";
import { queryClient } from "../query-client";
import { authKeys } from "./auth.queries";
import {
  type NodeThumbnailStatePatch,
  applyEmptyTrashToInfiniteList,
  applyInsertNodesToFolderList,
  applyMoveToInfiniteList,
  applyMoveToSearch,
  applyRemoveIdsFromSearch,
  applyRemoveIdsFromTrashedList,
  applyRenameToInfiniteList,
  applyRenameToSearch,
  applyStarToInfiniteList,
  applyStarToSearch,
  applyThumbnailStateToInfiniteList,
  applyThumbnailStateToSearch,
  applyTrashToInfiniteList,
  collectCachedNodesByIds,
  patchAllNodeCaches,
  prepareOptimisticNodeMutation,
  restoreNodeCacheSnapshot,
} from "./nodes-cache";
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

const THUMBNAIL_POLL_MAX_DURATION_MS = 2 * 60 * 1000; // 2 minutes hard cap
const thumbnailPollStartByKey = new Map<string, number>();

/**
 * Computes bounded exponential backoff polling (`2.5s -> 5s -> 10s`, capped at 2 min)
 * while thumbnails are `PENDING` or `PROCESSING`, preventing indefinite background polling
 * when workers are paused or stalled.
 */
export function resolveThumbnailPollInterval(
  queryKeyHash: string,
  hasPendingThumbnails: boolean,
  now = Date.now(),
): number | false {
  if (!hasPendingThumbnails) {
    thumbnailPollStartByKey.delete(queryKeyHash);
    return false;
  }
  const startedAt = thumbnailPollStartByKey.get(queryKeyHash);
  if (startedAt === undefined) {
    if (thumbnailPollStartByKey.size > 100) {
      thumbnailPollStartByKey.clear();
    }
    thumbnailPollStartByKey.set(queryKeyHash, now);
    return 2_500;
  }
  const elapsed = now - startedAt;
  if (elapsed >= THUMBNAIL_POLL_MAX_DURATION_MS) {
    return false;
  }
  if (elapsed >= 45_000) return 10_000;
  if (elapsed >= 15_000) return 5_000;
  return 2_500;
}

export function infiniteNodesListOptions(params: ListNodesParams) {
  return infiniteQueryOptions({
    queryKey: [...nodeKeys.list(params), "infinite"] as const,
    queryFn: ({ pageParam }) => fetchNodesList(params, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 15_000,
    refetchInterval: (query) => {
      const hasPending = Boolean(
        query.state.data?.pages.some((page) =>
          page.items.some(
            (item) => item.thumbnailStatus === "PENDING" || item.thumbnailStatus === "PROCESSING",
          ),
        ),
      );
      return resolveThumbnailPollInterval(query.queryHash, hasPending);
    },
  });
}

export function useInfiniteNodesList(params: ListNodesParams, enabled = true) {
  return useInfiniteQuery({
    ...infiniteNodesListOptions(params),
    enabled,
  });
}

export function useNodesSearch(query: string, enabled = true) {
  const trimmed = query.trim();
  return useQuery({
    queryKey: nodeKeys.search(trimmed),
    queryFn: () => fetchNodesSearch(trimmed),
    enabled: enabled && trimmed.length > 0,
    staleTime: 10_000,
    refetchInterval: (q) => {
      const hasPending = Boolean(
        q.state.data?.items.some(
          (item) => item.thumbnailStatus === "PENDING" || item.thumbnailStatus === "PROCESSING",
        ),
      );
      return resolveThumbnailPollInterval(q.queryHash, hasPending);
    },
  });
}

export function getNodeContentUrl(nodeId: string, options?: { readonly proxy?: boolean }): string {
  const base = `/api/nodes/${encodeURIComponent(nodeId)}/content`;
  return options?.proxy ? `${base}?proxy=1` : base;
}

export function getNodeDownloadUrl(nodeId: string): string {
  return `/api/nodes/${encodeURIComponent(nodeId)}/content?download=1`;
}

export function getNodeArchivePreviewUrl(nodeId: string): string {
  return `/api/nodes/${encodeURIComponent(nodeId)}/archive-preview`;
}

export function getNodeArchiveExtractUrl(nodeId: string, entryPath: string): string {
  return `/api/nodes/${encodeURIComponent(nodeId)}/archive-extract?entryPath=${encodeURIComponent(entryPath)}`;
}

export function getNodeThumbnailUrl(nodeId: string, version?: string | number): string {
  const base = `/api/nodes/${encodeURIComponent(nodeId)}/thumbnail`;
  return version !== undefined ? `${base}?v=${encodeURIComponent(String(version))}` : base;
}

export function patchNodeThumbnailCache(patch: NodeThumbnailStatePatch): void {
  patchAllNodeCaches(queryClient, {
    updateList: (data) => applyThumbnailStateToInfiniteList(data, patch),
    updateSearch: (data) => applyThumbnailStateToSearch(data, patch),
  });
}

export async function downloadNodesArchive(
  nodeIds: string[],
  displayLabel?: string,
): Promise<void> {
  const { startArchiveDownload } = await import("../../features/drive/downloads/download-engine");
  await startArchiveDownload({
    url: "/api/nodes/archive",
    body: { nodeIds },
    displayLabel: displayLabel ?? "vexel-download.zip",
    fallbackFileName: "vexel-download.zip",
  });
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
    onSuccess: (created) => {
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) => applyInsertNodesToFolderList(data, listParams, [created]),
      });
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useRenameNode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly id: string;
      readonly name: string;
      readonly skipOptimistic?: boolean;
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
    onMutate: async (params) => {
      if (params.skipOptimistic) return { snapshot: undefined };
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const updatedAt = Date.now();
      patchAllNodeCaches(queryClient, {
        updateList: (data) => applyRenameToInfiniteList(data, { ...params, updatedAt }),
        updateSearch: (data) => applyRenameToSearch(data, { ...params, updatedAt }),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useMoveNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly nodeIds: string[];
      readonly targetParentId: string | null;
      readonly skipOptimistic?: boolean;
    }): Promise<{ movedCount: number }> => {
      const res = await apiClient.api.nodes.move.$patch({
        json: { nodeIds: params.nodeIds, targetParentId: params.targetParentId },
      });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to move selected items.");
      }
      return (await res.json()) as { movedCount: number };
    },
    onMutate: async (params) => {
      if (params.skipOptimistic) return { snapshot: undefined };
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const idsSet = new Set(params.nodeIds);
      const movedNodes = collectCachedNodesByIds(queryClient, idsSet);
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) =>
          applyMoveToInfiniteList(data, listParams, {
            idsSet,
            targetParentId: params.targetParentId,
            movedNodes,
          }),
        updateSearch: (data) =>
          applyMoveToSearch(data, { idsSet, targetParentId: params.targetParentId }),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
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
    onSuccess: (result) => {
      if (result.nodes.length > 0) {
        patchAllNodeCaches(queryClient, {
          updateList: (data, listParams) =>
            applyInsertNodesToFolderList(data, listParams, result.nodes),
        });
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    },
  });
}

async function patchStarSingle(id: string, isStarred: boolean): Promise<NodeDto> {
  const res = await apiClient.api.nodes[":id"].star.$patch({
    param: { id },
    json: { isStarred },
  });
  if (!res.ok) {
    throw await parseApiError(res, "Unable to update starred status.");
  }
  const data = (await res.json()) as { node: NodeDto };
  return data.node;
}

const BULK_STAR_CONCURRENCY = 6;

async function patchStarBatch(ids: readonly string[], isStarred: boolean): Promise<NodeDto[]> {
  if (ids.length <= BULK_STAR_CONCURRENCY) {
    return Promise.all(ids.map((id) => patchStarSingle(id, isStarred)));
  }
  const results: NodeDto[] = new Array<NodeDto>(ids.length);
  let cursor = 0;
  const workerCount = Math.min(BULK_STAR_CONCURRENCY, ids.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < ids.length) {
        const index = cursor;
        cursor += 1;
        const id = ids[index];
        if (id) {
          results[index] = await patchStarSingle(id, isStarred);
        }
      }
    }),
  );
  return results;
}

export function useToggleStarNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly ids: readonly string[];
      readonly isStarred: boolean;
    }): Promise<NodeDto[]> => patchStarBatch(params.ids, params.isStarred),
    onMutate: async (params) => {
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const idsSet = new Set(params.ids);
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) =>
          applyStarToInfiniteList(data, listParams, { idsSet, isStarred: params.isStarred }),
        updateSearch: (data) => applyStarToSearch(data, { idsSet, isStarred: params.isStarred }),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useToggleStarNode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      readonly id: string;
      readonly isStarred: boolean;
    }): Promise<NodeDto> => patchStarSingle(params.id, params.isStarred),
    onMutate: async (params) => {
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const idsSet = new Set([params.id]);
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) =>
          applyStarToInfiniteList(data, listParams, { idsSet, isStarred: params.isStarred }),
        updateSearch: (data) => applyStarToSearch(data, { idsSet, isStarred: params.isStarred }),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function useTrashNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: string[] | { readonly nodeIds: string[]; readonly skipOptimistic?: boolean },
    ): Promise<void> => {
      const nodeIds = Array.isArray(input) ? input : input.nodeIds;
      const res = await apiClient.api.nodes.trash.$post({ json: { nodeIds } });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to move item to Trash.");
      }
    },
    onMutate: async (input) => {
      if (!Array.isArray(input) && input.skipOptimistic) return { snapshot: undefined };
      const nodeIds = Array.isArray(input) ? input : input.nodeIds;
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const idsSet = new Set(nodeIds);
      const trashedNodes = collectCachedNodesByIds(queryClient, idsSet);
      const deletedAt = Date.now();
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) =>
          applyTrashToInfiniteList(data, listParams, { idsSet, trashedNodes, deletedAt }),
        updateSearch: (data) => applyRemoveIdsFromSearch(data, idsSet),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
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
    onMutate: async (nodeIds) => {
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const idsSet = new Set(nodeIds);
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) => applyRemoveIdsFromTrashedList(data, listParams, idsSet),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: nodeKeys.all });
    },
  });
}

export function usePermanentlyDeleteNodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: string[] | { readonly nodeIds: string[]; readonly skipOptimistic?: boolean },
    ): Promise<void> => {
      const nodeIds = Array.isArray(input) ? input : input.nodeIds;
      const res = await apiClient.api.nodes.permanent.$delete({ json: { nodeIds } });
      if (!res.ok) {
        throw await parseApiError(res, "Unable to permanently delete item.");
      }
    },
    onMutate: async (input) => {
      if (!Array.isArray(input) && input.skipOptimistic) return { snapshot: undefined };
      const nodeIds = Array.isArray(input) ? input : input.nodeIds;
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      const idsSet = new Set(nodeIds);
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) => applyRemoveIdsFromTrashedList(data, listParams, idsSet),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void Promise.all([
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
    mutationFn: async (
      _options?: { readonly skipOptimistic?: boolean } | undefined,
    ): Promise<{ deletedCount: number; freedBytes: number }> => {
      const res = await apiClient.api.nodes.trash.empty.$delete();
      if (!res.ok) {
        throw await parseApiError(res, "Unable to empty Trash.");
      }
      return (await res.json()) as { deletedCount: number; freedBytes: number };
    },
    onMutate: async (options) => {
      if (options?.skipOptimistic) return { snapshot: undefined };
      const snapshot = await prepareOptimisticNodeMutation(queryClient);
      patchAllNodeCaches(queryClient, {
        updateList: (data, listParams) => applyEmptyTrashToInfiniteList(data, listParams),
      });
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      restoreNodeCacheSnapshot(queryClient, context?.snapshot);
    },
    onSettled: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: nodeKeys.all }),
        queryClient.invalidateQueries({ queryKey: authKeys.me() }),
        queryClient.invalidateQueries({ queryKey: systemKeys.storage() }),
      ]);
    },
  });
}

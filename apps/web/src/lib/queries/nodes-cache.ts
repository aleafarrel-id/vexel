import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import type { NodeDto } from "@vexel/shared/core";
import {
  type ListNodesParams,
  type ListNodesResponse,
  type SearchNodesResponse,
  nodeKeys,
} from "./nodes.queries";

export type InfiniteNodesData = InfiniteData<ListNodesResponse>;

export interface NodeCacheSnapshot {
  readonly generation: number;
  readonly lists: readonly (readonly [QueryKey, InfiniteNodesData | undefined])[];
  readonly searches: readonly (readonly [QueryKey, SearchNodesResponse | undefined])[];
}

let optimisticMutationGeneration = 0;

function mapInfinitePages(
  data: InfiniteNodesData,
  transformPage: (page: ListNodesResponse, pageIndex: number) => ListNodesResponse,
): InfiniteNodesData {
  let changed = false;
  const nextPages = data.pages.map((page, index) => {
    const nextPage = transformPage(page, index);
    if (nextPage !== page) changed = true;
    return nextPage;
  });
  return changed ? { ...data, pages: nextPages } : data;
}

function getListParamsFromKey(queryKey: QueryKey): ListNodesParams | undefined {
  const candidate = queryKey[2];
  return typeof candidate === "object" && candidate !== null
    ? (candidate as ListNodesParams)
    : undefined;
}

/**
 * Finds cached `NodeDto` objects by ID across all loaded infinite lists and search caches
 * so optimistic moves/trashes can seed destination caches immediately.
 */
export function collectCachedNodesByIds(
  queryClient: QueryClient,
  idsSet: ReadonlySet<string>,
): NodeDto[] {
  const found = new Map<string, NodeDto>();

  for (const [, data] of queryClient.getQueriesData<InfiniteNodesData>({
    queryKey: nodeKeys.lists(),
  })) {
    if (!data) continue;
    for (const page of data.pages) {
      for (const item of page.items) {
        if (idsSet.has(item.id) && !found.has(item.id)) {
          found.set(item.id, item);
        }
      }
    }
  }

  for (const [, data] of queryClient.getQueriesData<SearchNodesResponse>({
    queryKey: nodeKeys.searches(),
  })) {
    if (!data) continue;
    for (const item of data.items) {
      if (idsSet.has(item.id) && !found.has(item.id)) {
        found.set(item.id, item);
      }
    }
  }

  return Array.from(found.values());
}

/**
 * Cancels outgoing node queries and captures a generation-tagged rollback snapshot.
 */
export async function prepareOptimisticNodeMutation(
  queryClient: QueryClient,
): Promise<NodeCacheSnapshot> {
  optimisticMutationGeneration += 1;
  const generation = optimisticMutationGeneration;
  await queryClient.cancelQueries({ queryKey: nodeKeys.all });
  return {
    generation,
    lists: queryClient.getQueriesData<InfiniteNodesData>({ queryKey: nodeKeys.lists() }),
    searches: queryClient.getQueriesData<SearchNodesResponse>({ queryKey: nodeKeys.searches() }),
  };
}

/**
 * Restores cached infinite node lists and search queries from a prior snapshot
 * only if no newer optimistic mutation has started since the snapshot was captured.
 * When a newer mutation overlapped, skips blanket overwrite so `onSettled`
 * invalidation reconciles authoritative server state without clobbering newer updates.
 */
export function restoreNodeCacheSnapshot(
  queryClient: QueryClient,
  snapshot: NodeCacheSnapshot | undefined,
): void {
  if (!snapshot || snapshot.generation !== optimisticMutationGeneration) return;
  for (const [key, data] of snapshot.lists) {
    queryClient.setQueryData(key, data);
  }
  for (const [key, data] of snapshot.searches) {
    queryClient.setQueryData(key, data);
  }
}

/**
 * Applies a pure transform across every cached infinite list and search cache.
 */
export function patchAllNodeCaches(
  queryClient: QueryClient,
  updaters: {
    readonly updateList: (
      data: InfiniteNodesData,
      params: ListNodesParams | undefined,
    ) => InfiniteNodesData;
    readonly updateSearch?: (data: SearchNodesResponse) => SearchNodesResponse;
  },
): void {
  const listEntries = queryClient.getQueriesData<InfiniteNodesData>({
    queryKey: nodeKeys.lists(),
  });
  for (const [key, data] of listEntries) {
    if (!data) continue;
    const next = updaters.updateList(data, getListParamsFromKey(key));
    if (next !== data) {
      queryClient.setQueryData(key, next);
    }
  }

  if (updaters.updateSearch) {
    const searchEntries = queryClient.getQueriesData<SearchNodesResponse>({
      queryKey: nodeKeys.searches(),
    });
    for (const [key, data] of searchEntries) {
      if (!data) continue;
      const next = updaters.updateSearch(data);
      if (next !== data) {
        queryClient.setQueryData(key, next);
      }
    }
  }
}

export function applyRenameToInfiniteList(
  data: InfiniteNodesData,
  params: { readonly id: string; readonly name: string; readonly updatedAt: number },
): InfiniteNodesData {
  return mapInfinitePages(data, (page) => {
    let itemsChanged = false;
    const nextItems = page.items.map((item) => {
      if (item.id !== params.id) return item;
      itemsChanged = true;
      return { ...item, name: params.name, updatedAt: params.updatedAt };
    });

    let crumbsChanged = false;
    const nextBreadcrumbs = page.breadcrumbs.map((crumb) => {
      if (crumb.id !== params.id) return crumb;
      crumbsChanged = true;
      return { ...crumb, name: params.name };
    });

    if (!itemsChanged && !crumbsChanged) return page;
    return {
      ...page,
      items: itemsChanged ? nextItems : page.items,
      breadcrumbs: crumbsChanged ? nextBreadcrumbs : page.breadcrumbs,
    };
  });
}

export function applyRenameToSearch(
  data: SearchNodesResponse,
  params: { readonly id: string; readonly name: string; readonly updatedAt: number },
): SearchNodesResponse {
  let changed = false;
  const nextItems = data.items.map((item) => {
    if (item.id !== params.id) return item;
    changed = true;
    return { ...item, name: params.name, updatedAt: params.updatedAt };
  });
  return changed ? { ...data, items: nextItems } : data;
}

export function applyStarToInfiniteList(
  data: InfiniteNodesData,
  listParams: ListNodesParams | undefined,
  params: { readonly idsSet: ReadonlySet<string>; readonly isStarred: boolean },
): InfiniteNodesData {
  if (listParams?.trashed) return data;

  return mapInfinitePages(data, (page) => {
    if (listParams?.starred && !params.isStarred) {
      const nextItems = page.items.filter((item) => !params.idsSet.has(item.id));
      return nextItems.length === page.items.length ? page : { ...page, items: nextItems };
    }

    let changed = false;
    const nextItems = page.items.map((item) => {
      if (!params.idsSet.has(item.id) || item.isStarred === params.isStarred) return item;
      changed = true;
      return { ...item, isStarred: params.isStarred };
    });
    return changed ? { ...page, items: nextItems } : page;
  });
}

export function applyStarToSearch(
  data: SearchNodesResponse,
  params: { readonly idsSet: ReadonlySet<string>; readonly isStarred: boolean },
): SearchNodesResponse {
  let changed = false;
  const nextItems = data.items.map((item) => {
    if (!params.idsSet.has(item.id) || item.isStarred === params.isStarred) return item;
    changed = true;
    return { ...item, isStarred: params.isStarred };
  });
  return changed ? { ...data, items: nextItems } : data;
}

function insertNodesMaintainingFolderGrouping(
  existing: readonly NodeDto[],
  incoming: readonly NodeDto[],
): NodeDto[] {
  const existingIds = new Set(existing.map((item) => item.id));
  const additions = incoming.filter((item) => !existingIds.has(item.id));
  if (additions.length === 0) return existing as NodeDto[];

  const incomingFolders = additions.filter((item) => item.type === "FOLDER");
  const incomingFiles = additions.filter((item) => item.type === "FILE");

  const firstFileIndex = existing.findIndex((item) => item.type === "FILE");
  if (firstFileIndex === -1) {
    return [...incomingFolders, ...existing, ...incomingFiles];
  }

  return [
    ...incomingFolders,
    ...existing.slice(0, firstFileIndex),
    ...incomingFiles,
    ...existing.slice(firstFileIndex),
  ];
}

export function applyMoveToInfiniteList(
  data: InfiniteNodesData,
  listParams: ListNodesParams | undefined,
  params: {
    readonly idsSet: ReadonlySet<string>;
    readonly targetParentId: string | null;
    readonly movedNodes: readonly NodeDto[];
  },
): InfiniteNodesData {
  if (listParams?.trashed) return data;

  if (listParams?.starred) {
    return mapInfinitePages(data, (page) => {
      let changed = false;
      const nextItems = page.items.map((item) => {
        if (!params.idsSet.has(item.id) || item.parentId === params.targetParentId) return item;
        changed = true;
        return { ...item, parentId: params.targetParentId };
      });
      return changed ? { ...page, items: nextItems } : page;
    });
  }

  const viewParentId = listParams?.parentId ?? null;
  if (viewParentId !== params.targetParentId) {
    return mapInfinitePages(data, (page) => {
      const nextItems = page.items.filter((item) => !params.idsSet.has(item.id));
      return nextItems.length === page.items.length ? page : { ...page, items: nextItems };
    });
  }

  if (params.movedNodes.length === 0) return data;
  const relocated = params.movedNodes.map((node) => ({
    ...node,
    parentId: params.targetParentId,
  }));

  return mapInfinitePages(data, (page, index) => {
    if (index !== 0) return page;
    const nextItems = insertNodesMaintainingFolderGrouping(page.items, relocated);
    return nextItems === page.items ? page : { ...page, items: nextItems };
  });
}

export function applyMoveToSearch(
  data: SearchNodesResponse,
  params: { readonly idsSet: ReadonlySet<string>; readonly targetParentId: string | null },
): SearchNodesResponse {
  let changed = false;
  const nextItems = data.items.map((item) => {
    if (!params.idsSet.has(item.id) || item.parentId === params.targetParentId) return item;
    changed = true;
    return { ...item, parentId: params.targetParentId };
  });
  return changed ? { ...data, items: nextItems } : data;
}

export function applyTrashToInfiniteList(
  data: InfiniteNodesData,
  listParams: ListNodesParams | undefined,
  params: {
    readonly idsSet: ReadonlySet<string>;
    readonly trashedNodes: readonly NodeDto[];
    readonly deletedAt: number;
  },
): InfiniteNodesData {
  if (!listParams?.trashed) {
    return mapInfinitePages(data, (page) => {
      const nextItems = page.items.filter((item) => !params.idsSet.has(item.id));
      return nextItems.length === page.items.length ? page : { ...page, items: nextItems };
    });
  }

  if (params.trashedNodes.length === 0) return data;
  const stamped = params.trashedNodes.map((node) => ({
    ...node,
    deletedAt: params.deletedAt,
    isShared: false,
  }));

  return mapInfinitePages(data, (page, index) => {
    if (index !== 0) return page;
    const nextItems = insertNodesMaintainingFolderGrouping(page.items, stamped);
    return nextItems === page.items ? page : { ...page, items: nextItems };
  });
}

export function applyRemoveIdsFromSearch(
  data: SearchNodesResponse,
  idsSet: ReadonlySet<string>,
): SearchNodesResponse {
  const nextItems = data.items.filter((item) => !idsSet.has(item.id));
  return nextItems.length === data.items.length ? data : { ...data, items: nextItems };
}

export function applyRemoveIdsFromTrashedList(
  data: InfiniteNodesData,
  listParams: ListNodesParams | undefined,
  idsSet: ReadonlySet<string>,
): InfiniteNodesData {
  if (!listParams?.trashed) return data;
  return mapInfinitePages(data, (page) => {
    const nextItems = page.items.filter((item) => !idsSet.has(item.id));
    return nextItems.length === page.items.length ? page : { ...page, items: nextItems };
  });
}

export function applyEmptyTrashToInfiniteList(
  data: InfiniteNodesData,
  listParams: ListNodesParams | undefined,
): InfiniteNodesData {
  if (!listParams?.trashed) return data;
  const firstPage = data.pages[0];
  if (!firstPage) return data;
  if (data.pages.length === 1 && firstPage.items.length === 0) return data;
  return {
    pages: [{ ...firstPage, items: [], nextCursor: null }],
    pageParams: [data.pageParams[0]],
  };
}

export function applyInsertNodesToFolderList(
  data: InfiniteNodesData,
  listParams: ListNodesParams | undefined,
  nodes: readonly NodeDto[],
): InfiniteNodesData {
  if (listParams?.trashed || listParams?.starred || nodes.length === 0) return data;
  const viewParentId = listParams?.parentId ?? null;
  const matching = nodes.filter((node) => node.parentId === viewParentId);
  if (matching.length === 0) return data;

  return mapInfinitePages(data, (page, index) => {
    if (index !== 0) return page;
    const nextItems = insertNodesMaintainingFolderGrouping(page.items, matching);
    return nextItems === page.items ? page : { ...page, items: nextItems };
  });
}

export function applyShareStatusToInfiniteList(
  data: InfiniteNodesData,
  params: { readonly nodeId: string; readonly isShared: boolean },
): InfiniteNodesData {
  return mapInfinitePages(data, (page) => {
    let changed = false;
    const nextItems = page.items.map((item) => {
      if (item.id !== params.nodeId || item.isShared === params.isShared) return item;
      changed = true;
      return { ...item, isShared: params.isShared };
    });
    return changed ? { ...page, items: nextItems } : page;
  });
}

export function applyShareStatusToSearch(
  data: SearchNodesResponse,
  params: { readonly nodeId: string; readonly isShared: boolean },
): SearchNodesResponse {
  let changed = false;
  const nextItems = data.items.map((item) => {
    if (item.id !== params.nodeId || item.isShared === params.isShared) return item;
    changed = true;
    return { ...item, isShared: params.isShared };
  });
  return changed ? { ...data, items: nextItems } : data;
}

export interface NodeThumbnailStatePatch {
  readonly nodeId: string;
  readonly thumbnailStatus: NodeDto["thumbnailStatus"];
  readonly thumbnailVersion?: string | null | undefined;
}

export function applyThumbnailStateToInfiniteList(
  data: InfiniteNodesData,
  params: NodeThumbnailStatePatch,
): InfiniteNodesData {
  return mapInfinitePages(data, (page) => {
    let changed = false;
    const nextItems = page.items.map((item) => {
      if (item.id !== params.nodeId) return item;
      const nextVersion =
        params.thumbnailVersion !== undefined ? params.thumbnailVersion : item.thumbnailVersion;
      if (
        item.thumbnailStatus === params.thumbnailStatus &&
        item.thumbnailVersion === nextVersion
      ) {
        return item;
      }
      changed = true;
      return {
        ...item,
        thumbnailStatus: params.thumbnailStatus,
        ...(params.thumbnailVersion !== undefined
          ? { thumbnailVersion: params.thumbnailVersion }
          : {}),
      };
    });
    return changed ? { ...page, items: nextItems } : page;
  });
}

export function applyThumbnailStateToSearch(
  data: SearchNodesResponse,
  params: NodeThumbnailStatePatch,
): SearchNodesResponse {
  let changed = false;
  const nextItems = data.items.map((item) => {
    if (item.id !== params.nodeId) return item;
    const nextVersion =
      params.thumbnailVersion !== undefined ? params.thumbnailVersion : item.thumbnailVersion;
    if (item.thumbnailStatus === params.thumbnailStatus && item.thumbnailVersion === nextVersion) {
      return item;
    }
    changed = true;
    return {
      ...item,
      thumbnailStatus: params.thumbnailStatus,
      ...(params.thumbnailVersion !== undefined
        ? { thumbnailVersion: params.thumbnailVersion }
        : {}),
    };
  });
  return changed ? { ...data, items: nextItems } : data;
}

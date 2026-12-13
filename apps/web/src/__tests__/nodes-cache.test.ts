import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { NodeDto } from "@vexel/shared/core";
import {
  type InfiniteNodesData,
  applyEmptyTrashToInfiniteList,
  applyInsertNodesToFolderList,
  applyMoveToInfiniteList,
  applyMoveToSearch,
  applyRemoveIdsFromSearch,
  applyRemoveIdsFromTrashedList,
  applyRenameToInfiniteList,
  applyRenameToSearch,
  applyShareStatusToInfiniteList,
  applyShareStatusToSearch,
  applyStarToInfiniteList,
  applyStarToSearch,
  applyThumbnailStateToInfiniteList,
  applyThumbnailStateToSearch,
  applyTrashToInfiniteList,
  collectCachedNodesByIds,
  patchAllNodeCaches,
  prepareOptimisticNodeMutation,
  restoreNodeCacheSnapshot,
} from "../lib/queries/nodes-cache";
import { type SearchNodesResponse, nodeKeys } from "../lib/queries/nodes.queries";

function makeNode(overrides: Partial<NodeDto> & { readonly id: string }): NodeDto {
  return {
    parentId: null,
    type: "FILE",
    name: "Document.pdf",
    size: 4096,
    mimeType: "application/pdf",
    isStarred: false,
    isShared: false,
    thumbnailStatus: "NONE",
    deletedAt: null,
    createdAt: 1_770_000_000_000,
    updatedAt: 1_770_000_000_000,
    ...overrides,
  };
}

const FOLDER_A = makeNode({
  id: "01950000-0000-7000-8000-000000000001",
  type: "FOLDER",
  name: "Projects",
  size: 0,
  mimeType: null,
});

const FILE_B = makeNode({
  id: "01950000-0000-7000-8000-000000000002",
  type: "FILE",
  name: "Report.pdf",
  isStarred: true,
});

const FILE_C = makeNode({
  id: "01950000-0000-7000-8000-000000000003",
  type: "FILE",
  name: "Notes.txt",
});

function makeInfinite(
  items: NodeDto[],
  breadcrumbs: { id: string; name: string }[] = [],
): InfiniteNodesData {
  return {
    pages: [{ items, breadcrumbs, nextCursor: null }],
    pageParams: [undefined],
  };
}

describe("nodes-cache optimistic transformers", () => {
  test("renames matching nodes across infinite pages, breadcrumbs, and search results", () => {
    const data = makeInfinite([FOLDER_A, FILE_B], [{ id: FOLDER_A.id, name: "Projects" }]);
    const renamed = applyRenameToInfiniteList(data, {
      id: FOLDER_A.id,
      name: "Workspaces",
      updatedAt: 1_770_000_009_000,
    });
    expect(renamed.pages[0]?.items[0]?.name).toBe("Workspaces");
    expect(renamed.pages[0]?.breadcrumbs[0]?.name).toBe("Workspaces");

    const searchRes = applyRenameToSearch(
      { items: [FOLDER_A, FILE_B] },
      { id: FILE_B.id, name: "Summary.pdf", updatedAt: 1_770_000_009_000 },
    );
    expect(searchRes.items[1]?.name).toBe("Summary.pdf");
  });

  test("toggles star in place for folder/search lists and removes unstarred items from Starred view", () => {
    const idsSet = new Set([FILE_B.id]);
    const folderList = makeInfinite([FOLDER_A, FILE_B]);

    const updatedFolder = applyStarToInfiniteList(folderList, {}, { idsSet, isStarred: false });
    expect(updatedFolder.pages[0]?.items[1]?.isStarred).toBe(false);

    const starredList = makeInfinite([FILE_B]);
    const updatedStarred = applyStarToInfiniteList(
      starredList,
      { starred: true },
      { idsSet, isStarred: false },
    );
    expect(updatedStarred.pages[0]?.items).toEqual([]);

    const updatedSearch = applyStarToSearch(
      { items: [FILE_B, FILE_C] },
      { idsSet, isStarred: false },
    );
    expect(updatedSearch.items[0]?.isStarred).toBe(false);
    expect(updatedSearch.items[1]?.isStarred).toBe(false);
  });

  test("moves items out of source folder, seeds cached target folder with folders-first grouping, and updates search", () => {
    const idsSet = new Set([FILE_B.id]);
    const rootList = makeInfinite([FOLDER_A, FILE_B, FILE_C]);
    const afterSource = applyMoveToInfiniteList(
      rootList,
      {},
      { idsSet, targetParentId: FOLDER_A.id, movedNodes: [FILE_B] },
    );
    expect(afterSource.pages[0]?.items.map((n) => n.id)).toEqual([FOLDER_A.id, FILE_C.id]);

    const targetSubfolder = makeInfinite([FILE_C]);
    const afterTarget = applyMoveToInfiniteList(
      targetSubfolder,
      { parentId: FOLDER_A.id },
      { idsSet, targetParentId: FOLDER_A.id, movedNodes: [FILE_B] },
    );
    expect(afterTarget.pages[0]?.items.map((n) => n.id)).toEqual([FILE_B.id, FILE_C.id]);
    expect(afterTarget.pages[0]?.items[0]?.parentId).toBe(FOLDER_A.id);

    const afterSearch = applyMoveToSearch(
      { items: [FILE_B] },
      { idsSet, targetParentId: FOLDER_A.id },
    );
    expect(afterSearch.items[0]?.parentId).toBe(FOLDER_A.id);
  });

  test("trashes items from active lists, seeds Trash cache, and removes items on restore/delete/empty", () => {
    const idsSet = new Set([FILE_B.id]);
    const deletedAt = 1_770_000_050_000;

    const activeAfterTrash = applyTrashToInfiniteList(
      makeInfinite([FOLDER_A, FILE_B]),
      {},
      { idsSet, trashedNodes: [FILE_B], deletedAt },
    );
    expect(activeAfterTrash.pages[0]?.items.map((n) => n.id)).toEqual([FOLDER_A.id]);

    const trashAfterTrash = applyTrashToInfiniteList(
      makeInfinite([]),
      { trashed: true },
      { idsSet, trashedNodes: [FILE_B], deletedAt },
    );
    expect(trashAfterTrash.pages[0]?.items[0]?.deletedAt).toBe(deletedAt);
    expect(trashAfterTrash.pages[0]?.items[0]?.isShared).toBe(false);

    const searchAfterTrash = applyRemoveIdsFromSearch({ items: [FOLDER_A, FILE_B] }, idsSet);
    expect(searchAfterTrash.items.map((n) => n.id)).toEqual([FOLDER_A.id]);

    const trashAfterRestore = applyRemoveIdsFromTrashedList(
      trashAfterTrash,
      { trashed: true },
      idsSet,
    );
    expect(trashAfterRestore.pages[0]?.items).toEqual([]);

    const trashAfterEmpty = applyEmptyTrashToInfiniteList(makeInfinite([FILE_B, FILE_C]), {
      trashed: true,
    });
    expect(trashAfterEmpty.pages).toHaveLength(1);
    expect(trashAfterEmpty.pages[0]?.items).toEqual([]);
  });

  test("inserts newly created folders before files and flips share status cleanly", () => {
    const newFolder = makeNode({
      id: "01950000-0000-7000-8000-000000000099",
      type: "FOLDER",
      name: "New Folder",
      size: 0,
      mimeType: null,
    });
    const inserted = applyInsertNodesToFolderList(makeInfinite([FILE_B]), {}, [newFolder]);
    expect(inserted.pages[0]?.items.map((n) => n.id)).toEqual([newFolder.id, FILE_B.id]);

    const shared = applyShareStatusToInfiniteList(inserted, {
      nodeId: FILE_B.id,
      isShared: true,
    });
    expect(shared.pages[0]?.items[1]?.isShared).toBe(true);
  });

  test("snapshots, patches, and rolls back multiple QueryClient caches cleanly on failure", async () => {
    const queryClient = new QueryClient();
    const rootKey = [...nodeKeys.list({ sortBy: "name", sortDir: "asc" }), "infinite"] as const;
    const targetKey = [
      ...nodeKeys.list({ parentId: FOLDER_A.id, sortBy: "name", sortDir: "asc" }),
      "infinite",
    ] as const;
    const searchKey = nodeKeys.search("report");

    queryClient.setQueryData<InfiniteNodesData>(rootKey, makeInfinite([FOLDER_A, FILE_B, FILE_C]));
    queryClient.setQueryData<InfiniteNodesData>(targetKey, makeInfinite([]));
    queryClient.setQueryData<SearchNodesResponse>(searchKey, { items: [FILE_B] });

    const snapshot = await prepareOptimisticNodeMutation(queryClient);
    const idsSet = new Set([FILE_B.id]);
    const collected = collectCachedNodesByIds(queryClient, idsSet);
    expect(collected.map((n) => n.id)).toEqual([FILE_B.id]);

    // Simulate optimistic move + share status patch
    patchAllNodeCaches(queryClient, {
      updateList: (data, params) =>
        applyMoveToInfiniteList(data, params, {
          idsSet,
          targetParentId: FOLDER_A.id,
          movedNodes: collected,
        }),
      updateSearch: (data) =>
        applyShareStatusToSearch(applyMoveToSearch(data, { idsSet, targetParentId: FOLDER_A.id }), {
          nodeId: FILE_B.id,
          isShared: true,
        }),
    });

    expect(
      queryClient.getQueryData<InfiniteNodesData>(rootKey)?.pages[0]?.items.map((n) => n.id),
    ).toEqual([FOLDER_A.id, FILE_C.id]);
    expect(
      queryClient.getQueryData<InfiniteNodesData>(targetKey)?.pages[0]?.items.map((n) => n.id),
    ).toEqual([FILE_B.id]);
    expect(queryClient.getQueryData<SearchNodesResponse>(searchKey)?.items[0]?.parentId).toBe(
      FOLDER_A.id,
    );
    expect(queryClient.getQueryData<SearchNodesResponse>(searchKey)?.items[0]?.isShared).toBe(true);

    // Simulate server failure rollback
    restoreNodeCacheSnapshot(queryClient, snapshot);

    expect(
      queryClient.getQueryData<InfiniteNodesData>(rootKey)?.pages[0]?.items.map((n) => n.id),
    ).toEqual([FOLDER_A.id, FILE_B.id, FILE_C.id]);
    expect(queryClient.getQueryData<InfiniteNodesData>(targetKey)?.pages[0]?.items).toEqual([]);
    expect(queryClient.getQueryData<SearchNodesResponse>(searchKey)?.items[0]?.parentId).toBeNull();
    expect(queryClient.getQueryData<SearchNodesResponse>(searchKey)?.items[0]?.isShared).toBe(
      false,
    );
  });

  test("patches thumbnailStatus and thumbnailVersion immutably across lists and searches", () => {
    const updatedList = applyThumbnailStateToInfiniteList(
      makeInfinite([FOLDER_A, FILE_B, FILE_C]),
      {
        nodeId: FILE_B.id,
        thumbnailStatus: "READY",
        thumbnailVersion: "abcd1234",
      },
    );
    expect(updatedList.pages[0]?.items[1]?.thumbnailStatus).toBe("READY");
    expect(updatedList.pages[0]?.items[1]?.thumbnailVersion).toBe("abcd1234");
    expect(updatedList.pages[0]?.items[2]?.thumbnailStatus).toBe("NONE");

    // Re-applying identical state preserves object identity (zero wasted re-renders)
    expect(
      applyThumbnailStateToInfiniteList(updatedList, {
        nodeId: FILE_B.id,
        thumbnailStatus: "READY",
        thumbnailVersion: "abcd1234",
      }),
    ).toBe(updatedList);

    const updatedSearch = applyThumbnailStateToSearch(
      { items: [FILE_B, FILE_C] },
      { nodeId: FILE_C.id, thumbnailStatus: "FAILED" },
    );
    expect(updatedSearch.items[1]?.thumbnailStatus).toBe("FAILED");
    expect(updatedSearch.items[0]?.thumbnailStatus).toBe("NONE");
  });
});

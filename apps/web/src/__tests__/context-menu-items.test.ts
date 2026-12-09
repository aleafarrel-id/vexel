import { describe, expect, test } from "bun:test";
import type { ContextMenuItemData, ContextMenuOption } from "@astryxdesign/core/ContextMenu";
import type { NodeDto } from "@vexel/shared/core";
import {
  buildDriveContextMenuItems,
  buildPublicShareContextMenuItems,
} from "../features/drive/browser/context-menu-items";

function makeNode(overrides: Partial<NodeDto> = {}): NodeDto {
  return {
    id: "0194f000-0000-7000-8000-000000000001",
    parentId: null,
    type: "FILE",
    name: "Report.pdf",
    size: 1024,
    mimeType: "application/pdf",
    isStarred: false,
    isShared: false,
    thumbnailStatus: "NONE",
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    deletedAt: null,
    ...overrides,
  };
}

function itemIds(options: readonly ContextMenuOption[]): string[] {
  return options
    .filter((entry): entry is ContextMenuItemData => !("type" in entry))
    .map((entry) => entry.id ?? "");
}

const noop = () => {};

describe("buildDriveContextMenuItems", () => {
  test("exposes full single-item actions in My Files", () => {
    const items = buildDriveContextMenuItems({
      targetKind: "item",
      selectedNodes: [makeNode()],
      isTrashView: false,
      isStarredView: false,
      canUploadHere: true,
      isTrashEmpty: true,
      isMutating: false,
      isRefreshing: false,
      onOpenNode: noop,
      onShare: noop,
      onDownload: noop,
      onMoveTo: noop,
      onCopyTo: noop,
      onRename: noop,
      onToggleStar: noop,
      onShowDetails: noop,
      onMoveToTrash: noop,
      onRestore: noop,
      onPermanentDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onUploadFolder: noop,
      onEmptyTrash: noop,
      onRefresh: noop,
    });

    expect(itemIds(items)).toEqual([
      "ctx-open",
      "ctx-share",
      "ctx-download",
      "ctx-move",
      "ctx-copy",
      "ctx-rename",
      "ctx-star",
      "ctx-details",
      "ctx-delete",
    ]);
  });

  test("omits single-only actions (open, share, rename) on multi-select", () => {
    const items = buildDriveContextMenuItems({
      targetKind: "item",
      selectedNodes: [
        makeNode({ id: "0194f000-0000-7000-8000-000000000001", isStarred: true }),
        makeNode({ id: "0194f000-0000-7000-8000-000000000002", isStarred: true }),
      ],
      isTrashView: false,
      isStarredView: false,
      canUploadHere: true,
      isTrashEmpty: true,
      isMutating: false,
      isRefreshing: false,
      onOpenNode: noop,
      onShare: noop,
      onDownload: noop,
      onMoveTo: noop,
      onCopyTo: noop,
      onRename: noop,
      onToggleStar: noop,
      onShowDetails: noop,
      onMoveToTrash: noop,
      onRestore: noop,
      onPermanentDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onUploadFolder: noop,
      onEmptyTrash: noop,
      onRefresh: noop,
    });

    expect(itemIds(items)).toEqual([
      "ctx-download",
      "ctx-move",
      "ctx-copy",
      "ctx-star",
      "ctx-details",
      "ctx-delete",
    ]);
    const starItem = items.find(
      (entry): entry is ContextMenuItemData => !("type" in entry) && entry.id === "ctx-star",
    );
    expect(starItem?.label).toBe("Remove star");
  });

  test("restricts Trash item actions to Restore and Delete permanently", () => {
    const items = buildDriveContextMenuItems({
      targetKind: "item",
      selectedNodes: [makeNode({ deletedAt: 1700000000000 })],
      isTrashView: true,
      isStarredView: false,
      canUploadHere: false,
      isTrashEmpty: false,
      isMutating: false,
      isRefreshing: false,
      onOpenNode: noop,
      onShare: noop,
      onDownload: noop,
      onMoveTo: noop,
      onCopyTo: noop,
      onRename: noop,
      onToggleStar: noop,
      onShowDetails: noop,
      onMoveToTrash: noop,
      onRestore: noop,
      onPermanentDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onUploadFolder: noop,
      onEmptyTrash: noop,
      onRefresh: noop,
    });

    expect(itemIds(items)).toEqual(["ctx-restore", "ctx-permanent-delete"]);
  });

  test("omits Delete in Starred view and exposes only Refresh on Starred canvas", () => {
    const itemMenu = buildDriveContextMenuItems({
      targetKind: "item",
      selectedNodes: [makeNode({ isStarred: true })],
      isTrashView: false,
      isStarredView: true,
      canUploadHere: false,
      isTrashEmpty: true,
      isMutating: false,
      isRefreshing: false,
      onOpenNode: noop,
      onShare: noop,
      onDownload: noop,
      onMoveTo: noop,
      onCopyTo: noop,
      onRename: noop,
      onToggleStar: noop,
      onShowDetails: noop,
      onMoveToTrash: noop,
      onRestore: noop,
      onPermanentDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onUploadFolder: noop,
      onEmptyTrash: noop,
      onRefresh: noop,
    });
    expect(itemIds(itemMenu)).not.toContain("ctx-delete");

    const canvasMenu = buildDriveContextMenuItems({
      targetKind: "canvas",
      selectedNodes: [],
      isTrashView: false,
      isStarredView: true,
      canUploadHere: false,
      isTrashEmpty: true,
      isMutating: false,
      isRefreshing: false,
      onOpenNode: noop,
      onShare: noop,
      onDownload: noop,
      onMoveTo: noop,
      onCopyTo: noop,
      onRename: noop,
      onToggleStar: noop,
      onShowDetails: noop,
      onMoveToTrash: noop,
      onRestore: noop,
      onPermanentDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onUploadFolder: noop,
      onEmptyTrash: noop,
      onRefresh: noop,
    });
    expect(itemIds(canvasMenu)).toEqual(["ctx-refresh"]);
  });
});

describe("buildPublicShareContextMenuItems", () => {
  test("never exposes Download or Editor mutations when allowDownload=false and isEditor=false", () => {
    const itemMenu = buildPublicShareContextMenuItems({
      targetKind: "item",
      selectedNodes: [makeNode()],
      allowDownload: false,
      isEditor: false,
      isRefreshing: false,
      onOpenNode: noop,
      onDownload: noop,
      onRename: noop,
      onDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onRefresh: noop,
    });
    expect(itemIds(itemMenu)).toEqual(["ctx-share-open"]);

    const canvasMenu = buildPublicShareContextMenuItems({
      targetKind: "canvas",
      selectedNodes: [],
      allowDownload: false,
      isEditor: false,
      isRefreshing: false,
      onOpenNode: noop,
      onDownload: noop,
      onRename: noop,
      onDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onRefresh: noop,
    });
    expect(itemIds(canvasMenu)).toEqual(["ctx-share-refresh"]);
  });

  test("exposes Download, Rename, Delete and Editor canvas actions when permitted", () => {
    const itemMenu = buildPublicShareContextMenuItems({
      targetKind: "item",
      selectedNodes: [makeNode()],
      allowDownload: true,
      isEditor: true,
      isRefreshing: false,
      onOpenNode: noop,
      onDownload: noop,
      onRename: noop,
      onDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onRefresh: noop,
    });
    expect(itemIds(itemMenu)).toEqual([
      "ctx-share-open",
      "ctx-share-download",
      "ctx-share-rename",
      "ctx-share-delete",
    ]);

    const canvasMenu = buildPublicShareContextMenuItems({
      targetKind: "canvas",
      selectedNodes: [],
      allowDownload: true,
      isEditor: true,
      isRefreshing: false,
      onOpenNode: noop,
      onDownload: noop,
      onRename: noop,
      onDelete: noop,
      onCreateFolder: noop,
      onUploadFiles: noop,
      onRefresh: noop,
    });
    expect(itemIds(canvasMenu)).toEqual([
      "ctx-share-new-folder",
      "ctx-share-upload-files",
      "ctx-share-refresh",
    ]);
  });
});

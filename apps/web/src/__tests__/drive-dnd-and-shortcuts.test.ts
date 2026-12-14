import { describe, expect, test } from "bun:test";
import type { NodeDto } from "@vexel/shared/core";
import {
  DROP_ROOT_ID,
  DROP_SIDEBAR_MY_FILES,
  DROP_SIDEBAR_STARRED,
  DROP_SIDEBAR_TRASH,
  parseDragNodeId,
  resolveDraggedNodeIds,
  resolveInternalDropTarget,
  toDragNodeId,
  toDropFolderId,
} from "../features/drive/browser/drive-dnd";
import { resolveDriveShortcutAction } from "../features/drive/browser/use-drive-keyboard-shortcuts";

function makeNode(id: string, type: "FILE" | "FOLDER", name: string): NodeDto {
  return {
    id,
    parentId: null,
    type,
    name,
    size: type === "FILE" ? 1024 : 0,
    mimeType: type === "FILE" ? "text/plain" : null,
    isStarred: false,
    isShared: false,
    thumbnailStatus: "NONE",
    deletedAt: null,
    createdAt: 1_770_000_000_000,
    updatedAt: 1_770_000_000_000,
  };
}

const FOLDER_A = makeNode("01950000-0000-7000-8000-000000000001", "FOLDER", "Projects");
const FILE_B = makeNode("01950000-0000-7000-8000-000000000002", "FILE", "Notes.txt");
const FILE_C = makeNode("01950000-0000-7000-8000-000000000003", "FILE", "Slides.pptx");
const ALL_ITEMS = [FOLDER_A, FILE_B, FILE_C] as const;

describe("drive-dnd helpers", () => {
  test("round-trips drag IDs and resolves single vs multi-selection drag sets", () => {
    expect(parseDragNodeId(toDragNodeId(FILE_B.id))).toBe(FILE_B.id);
    expect(parseDragNodeId("folder:abc")).toBeNull();

    const selected = new Set([FILE_B.id, FILE_C.id]);
    expect(resolveDraggedNodeIds(FILE_B.id, selected)).toEqual([FILE_B.id, FILE_C.id]);
    expect(resolveDraggedNodeIds(FOLDER_A.id, selected)).toEqual([FOLDER_A.id]);
  });

  test("validates folder, root, and sidebar drop targets while rejecting self-drops and no-ops", () => {
    expect(
      resolveInternalDropTarget({
        overId: toDropFolderId(FOLDER_A.id),
        draggedNodeIds: [FILE_B.id],
        currentFolderId: null,
      }),
    ).toEqual({ type: "move", targetParentId: FOLDER_A.id });

    // Dropping onto My Files root from inside a subfolder succeeds
    expect(
      resolveInternalDropTarget({
        overId: DROP_ROOT_ID,
        draggedNodeIds: [FILE_B.id],
        currentFolderId: FOLDER_A.id,
      }),
    ).toEqual({ type: "move", targetParentId: null });

    // Dropping onto My Files root while already in root is a no-op
    expect(
      resolveInternalDropTarget({
        overId: DROP_ROOT_ID,
        draggedNodeIds: [FILE_B.id],
        currentFolderId: null,
      }),
    ).toBeNull();

    // Dropping a folder onto itself is blocked
    expect(
      resolveInternalDropTarget({
        overId: toDropFolderId(FOLDER_A.id),
        draggedNodeIds: [FOLDER_A.id, FILE_B.id],
        currentFolderId: null,
      }),
    ).toBeNull();

    // Sidebar Starred / Trash / My Files actions across views
    expect(
      resolveInternalDropTarget({
        overId: DROP_SIDEBAR_STARRED,
        draggedNodeIds: [FILE_B.id],
        currentFolderId: null,
        selectedTab: "my-files",
      }),
    ).toEqual({ type: "star" });

    expect(
      resolveInternalDropTarget({
        overId: DROP_SIDEBAR_TRASH,
        draggedNodeIds: [FILE_B.id],
        currentFolderId: null,
        selectedTab: "starred",
      }),
    ).toEqual({ type: "trash" });

    expect(
      resolveInternalDropTarget({
        overId: DROP_SIDEBAR_MY_FILES,
        draggedNodeIds: [FILE_B.id],
        currentFolderId: null,
        selectedTab: "trash",
      }),
    ).toEqual({ type: "restore" });

    expect(
      resolveInternalDropTarget({
        overId: toDropFolderId(FOLDER_A.id),
        draggedNodeIds: [FILE_B.id],
        currentFolderId: null,
        selectedTab: "trash",
      }),
    ).toBeNull();
  });
});

describe("resolveDriveShortcutAction (browser-safe shortcuts)", () => {
  const baseKey = {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isInteractiveTarget: false,
  };

  const baseCtx = {
    items: ALL_ITEMS,
    selectedNodes: [FILE_B],
    isTrashView: false,
    canCreateFolder: true,
    canSearch: true,
  };

  test("resolves navigation, open, rename, trash, star, search, and Shift+N cleanly", () => {
    expect(resolveDriveShortcutAction({ ...baseKey, key: "ArrowDown" }, baseCtx)).toEqual({
      type: "navigate",
      targetIndex: 2,
      extend: false,
    });
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "ArrowUp", shiftKey: true }, baseCtx),
    ).toEqual({
      type: "navigate",
      targetIndex: 0,
      extend: true,
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "Home" }, baseCtx)).toEqual({
      type: "navigate",
      targetIndex: 0,
      extend: false,
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "End" }, baseCtx)).toEqual({
      type: "navigate",
      targetIndex: 2,
      extend: false,
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "Enter" }, baseCtx)).toEqual({
      type: "open",
      node: FILE_B,
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: " " }, baseCtx)).toEqual({
      type: "open",
      node: FILE_B,
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "F2" }, baseCtx)).toEqual({
      type: "rename",
      node: FILE_B,
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "c", ctrlKey: true }, baseCtx)).toEqual({
      type: "copy",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "C", metaKey: true }, baseCtx)).toEqual({
      type: "copy",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "x", ctrlKey: true }, baseCtx)).toEqual({
      type: "move",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "X", metaKey: true }, baseCtx)).toEqual({
      type: "move",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "Delete" }, baseCtx)).toEqual({
      type: "trash",
    });
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "Backspace" },
        { ...baseCtx, isTrashView: true },
      ),
    ).toEqual({
      type: "permanent-delete",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "/" }, baseCtx)).toEqual({
      type: "focus-search",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "s" }, baseCtx)).toEqual({
      type: "toggle-star",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "N", shiftKey: true }, baseCtx)).toEqual({
      type: "new-folder",
    });
    expect(resolveDriveShortcutAction({ ...baseKey, key: "r" }, baseCtx)).toEqual({
      type: "refresh",
    });
  });

  test("never intercepts browser-reserved Ctrl/Cmd/Alt shortcuts or interactive targets", () => {
    expect(resolveDriveShortcutAction({ ...baseKey, key: "s", ctrlKey: true }, baseCtx)).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "r", ctrlKey: true }, baseCtx)).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "R", metaKey: true }, baseCtx)).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "n", ctrlKey: true }, baseCtx)).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "w", metaKey: true }, baseCtx)).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "f", ctrlKey: true }, baseCtx)).toBeNull();
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "c", ctrlKey: true, shiftKey: true }, baseCtx),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "c", ctrlKey: true, hasTextSelection: true },
        baseCtx,
      ),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "c", ctrlKey: true },
        { ...baseCtx, isTrashView: true },
      ),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "x", ctrlKey: true },
        { ...baseCtx, selectedNodes: [] },
      ),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "ArrowLeft", altKey: true }, baseCtx),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "Enter", isInteractiveTarget: true }, baseCtx),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: " ", isCheckboxTarget: true }, baseCtx),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "Enter", isCheckboxTarget: true }, baseCtx),
    ).toEqual({ type: "open", node: FILE_B });
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "F2" }, { ...baseCtx, isTrashView: true }),
    ).toBeNull();
  });

  test("resolves smart Ctrl+Alt+D / Cmd+Option+D download shortcut while enforcing permissions", () => {
    // Downloads selected item(s) on Windows/Linux (Ctrl+Alt+D) and macOS (Cmd+Option+D, even with Option-composed `∂`)
    expect(
      resolveDriveShortcutAction({ ...baseKey, key: "d", ctrlKey: true, altKey: true }, baseCtx),
    ).toEqual({
      type: "download",
    });
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "∂", code: "KeyD", metaKey: true, altKey: true },
        baseCtx,
      ),
    ).toEqual({
      type: "download",
    });

    // Plain Ctrl/Cmd+D is left untouched so browser bookmarking is never hijacked
    expect(resolveDriveShortcutAction({ ...baseKey, key: "d", ctrlKey: true }, baseCtx)).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "d", metaKey: true }, baseCtx)).toBeNull();

    // With nothing selected inside a folder, downloads the current folder
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "d", ctrlKey: true, altKey: true },
        { ...baseCtx, selectedNodes: [], canDownloadCurrentFolder: true },
      ),
    ).toEqual({ type: "download" });

    // With nothing selected at root (no current folder), does not trigger
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "d", ctrlKey: true, altKey: true },
        { ...baseCtx, selectedNodes: [], canDownloadCurrentFolder: false },
      ),
    ).toBeNull();

    // Strictly blocked when downloads are disallowed (e.g., Public Share allowDownload=false)
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "d", ctrlKey: true, altKey: true },
        { ...baseCtx, canDownload: false, canDownloadCurrentFolder: true },
      ),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "d", ctrlKey: true, altKey: true },
        { ...baseCtx, selectedNodes: [], canDownload: false, canDownloadCurrentFolder: true },
      ),
    ).toBeNull();

    // Blocked in Trash view, plain Alt+D (address bar), and Shift-modified combos
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "d", ctrlKey: true, altKey: true },
        { ...baseCtx, isTrashView: true },
      ),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "d", ctrlKey: true, altKey: true, shiftKey: true },
        baseCtx,
      ),
    ).toBeNull();
    expect(resolveDriveShortcutAction({ ...baseKey, key: "d", altKey: true }, baseCtx)).toBeNull();

    // When item selection is disabled (e.g., view-only share with allowDownload=false),
    // arrow/Enter selection shortcuts are disabled while workspace Refresh stays active.
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "ArrowDown" },
        { ...baseCtx, canNavigateSelection: false },
      ),
    ).toBeNull();
    expect(
      resolveDriveShortcutAction(
        { ...baseKey, key: "r" },
        { ...baseCtx, canNavigateSelection: false },
      ),
    ).toEqual({ type: "refresh" });
  });
});

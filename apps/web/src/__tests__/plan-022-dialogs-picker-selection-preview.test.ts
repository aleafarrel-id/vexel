import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import type { NodeDto } from "@vexel/shared/core";
import { formatSelectionCountLabel } from "../features/drive/browser/DriveSelectionBar";
import {
  DROP_SIDEBAR_MY_FILES,
  resolveInternalDropTarget,
  toDropFolderId,
} from "../features/drive/browser/drive-dnd";
import { resolveDriveShortcutAction } from "../features/drive/browser/use-drive-keyboard-shortcuts";
import { isInvalidPickerDestination } from "../features/drive/dialogs/FolderPickerDialog";
import {
  validateFolderNameInput,
  validateRenameNodeInput,
} from "../features/drive/dialogs/node-name-validation";
import {
  type InfiniteNodesData,
  prepareOptimisticNodeMutation,
  restoreNodeCacheSnapshot,
} from "../lib/queries/nodes-cache";
import { nodeKeys } from "../lib/queries/nodes.queries";

function makeNode(overrides: Partial<NodeDto> & { id: string; name: string }): NodeDto {
  return {
    type: "FILE",
    parentId: null,
    size: 100,
    mimeType: "text/plain",
    isStarred: false,
    isShared: false,
    thumbnailStatus: "NONE",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides,
  };
}

describe("Plan 022: FolderPickerDialog destination & error guards", () => {
  it("blocks targeting a selected folder itself or any of its descendants via breadcrumbs", () => {
    const selected = new Set(["work-id"]);

    expect(
      isInvalidPickerDestination({
        browseFolderId: null,
        selectedFolderIds: selected,
        breadcrumbs: [],
      }),
    ).toBe(false);

    expect(
      isInvalidPickerDestination({
        browseFolderId: "work-id",
        selectedFolderIds: selected,
        breadcrumbs: [{ id: "work-id" }],
      }),
    ).toBe(true);

    // Opened inside Work > 2026 > Q4 while Work is selected
    expect(
      isInvalidPickerDestination({
        browseFolderId: "q4-id",
        selectedFolderIds: selected,
        breadcrumbs: [{ id: "work-id" }, { id: "2026-id" }, { id: "q4-id" }],
      }),
    ).toBe(true);

    // Unrelated sibling folder is valid
    expect(
      isInvalidPickerDestination({
        browseFolderId: "personal-id",
        selectedFolderIds: selected,
        breadcrumbs: [{ id: "personal-id" }],
      }),
    ).toBe(false);
  });
});

describe("Plan 022: Client-side sanitizeNodeName validation for Create & Rename", () => {
  it("rejects illegal folder names inline before API submission", () => {
    for (const bad of [
      "",
      "   ",
      ".",
      "..",
      "a/b",
      "a\\b",
      "evil\u202Etxt",
      "CON",
      "nul.txt",
      "folder.",
      "a".repeat(256),
    ]) {
      const res = validateFolderNameInput(bad);
      expect(res.ok).toBe(false);
    }

    expect(validateFolderNameInput("  Project 2026  ")).toEqual({
      ok: true,
      sanitized: "Project 2026",
    });
    expect(validateFolderNameInput(".github")).toEqual({
      ok: true,
      sanitized: ".github",
    });
  });

  it("validates renames with locked extensions, case-only renames, and unchanged short-circuit", () => {
    // Rejects illegal rename inputs inline
    expect(
      validateRenameNodeInput({
        currentName: "report.pdf",
        nodeType: "FILE",
        rawInput: "bad/name",
      }).ok,
    ).toBe(false);

    expect(
      validateRenameNodeInput({
        currentName: "report.pdf",
        nodeType: "FILE",
        rawInput: "CON",
      }).ok,
    ).toBe(false);

    expect(
      validateRenameNodeInput({
        currentName: "Folder",
        nodeType: "FOLDER",
        rawInput: "..",
      }).ok,
    ).toBe(false);

    // Case-only rename still works and preserves extension
    expect(
      validateRenameNodeInput({
        currentName: "notes.txt",
        nodeType: "FILE",
        rawInput: "NOTES",
      }),
    ).toEqual({
      ok: true,
      sanitized: "NOTES.txt",
      unchanged: false,
    });

    // Exact same name short-circuits cleanly
    expect(
      validateRenameNodeInput({
        currentName: "notes.txt",
        nodeType: "FILE",
        rawInput: "notes",
      }),
    ).toEqual({
      ok: true,
      sanitized: "notes.txt",
      unchanged: true,
    });
  });
});

describe("Plan 022: Search/Starred DnD same-parent guard & paginated selection honesty", () => {
  it("rejects dropping items onto their existing parent in Search/Starred views", () => {
    const fileInWork = makeNode({ id: "f1", name: "doc.txt", parentId: "work-id" });
    const rootFile = makeNode({ id: "f2", name: "root.txt", parentId: null });

    // In Search, dragging f1 onto its own parent folder work-id is a no-op
    expect(
      resolveInternalDropTarget({
        overId: toDropFolderId("work-id"),
        draggedNodeIds: [fileInWork.id],
        draggedNodes: [fileInWork],
        currentFolderId: null,
        selectedTab: "my-files",
        isSearchActive: true,
      }),
    ).toBeNull();

    // In Starred, dragging a root file onto Sidebar My Files (root) is a no-op
    expect(
      resolveInternalDropTarget({
        overId: DROP_SIDEBAR_MY_FILES,
        draggedNodeIds: [rootFile.id],
        draggedNodes: [rootFile],
        currentFolderId: null,
        selectedTab: "starred",
      }),
    ).toBeNull();

    // Dragging a nested file onto Sidebar My Files from Starred is allowed
    expect(
      resolveInternalDropTarget({
        overId: DROP_SIDEBAR_MY_FILES,
        draggedNodeIds: [fileInWork.id],
        draggedNodes: [fileInWork],
        currentFolderId: null,
        selectedTab: "starred",
      }),
    ).toEqual({ type: "move", targetParentId: null });
  });

  it("displays honest loaded count label when Select All runs on paginated lists", () => {
    expect(
      formatSelectionCountLabel({
        count: 100,
        isCompactBar: false,
        isAllLoadedSelected: true,
        hasMoreItems: true,
      }).label,
    ).toBe("100 loaded selected");

    expect(
      formatSelectionCountLabel({
        count: 100,
        isCompactBar: true,
        isAllLoadedSelected: true,
        hasMoreItems: true,
      }).label,
    ).toBe("100 loaded");

    expect(
      formatSelectionCountLabel({
        count: 100,
        isCompactBar: false,
        isAllLoadedSelected: true,
        hasMoreItems: false,
      }).label,
    ).toBe("100 selected");
  });
});

describe("Plan 022: Starred Delete block, Home/End navigation & optimistic rollback isolation", () => {
  it("blocks Delete/Backspace when canDelete is false (Starred view) and resolves Home/End bounds", () => {
    const n1 = makeNode({ id: "n1", name: "a.txt" });
    const n2 = makeNode({ id: "n2", name: "b.txt" });
    const n3 = makeNode({ id: "n3", name: "c.txt" });
    const nodes = [n1, n2, n3];

    expect(
      resolveDriveShortcutAction(
        {
          key: "Delete",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isInteractiveTarget: false,
        },
        {
          items: nodes,
          selectedNodes: [n1],
          isTrashView: false,
          canCreateFolder: false,
          canSearch: false,
          canDelete: false,
        },
      ),
    ).toBeNull();

    expect(
      resolveDriveShortcutAction(
        {
          key: "End",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isInteractiveTarget: false,
        },
        {
          items: nodes,
          selectedNodes: [n1],
          isTrashView: false,
          canCreateFolder: true,
          canSearch: true,
        },
      ),
    ).toEqual({ type: "navigate", targetIndex: 2, extend: false });

    expect(
      resolveDriveShortcutAction(
        {
          key: "Home",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          isInteractiveTarget: false,
        },
        {
          items: nodes,
          selectedNodes: [n3],
          isTrashView: false,
          canCreateFolder: true,
          canSearch: true,
        },
      ),
    ).toEqual({ type: "navigate", targetIndex: 0, extend: false });
  });

  it("does not clobber a newer overlapping optimistic mutation when an older mutation rolls back", async () => {
    const qc = new QueryClient();
    const listKey = nodeKeys.list({ parentId: undefined, sortBy: "name", sortDir: "asc" });
    const initial: InfiniteNodesData = {
      pages: [
        { items: [makeNode({ id: "n1", name: "old.txt" })], breadcrumbs: [], nextCursor: null },
      ],
      pageParams: [undefined],
    };
    const afterB: InfiniteNodesData = {
      pages: [
        { items: [makeNode({ id: "n1", name: "new-b.txt" })], breadcrumbs: [], nextCursor: null },
      ],
      pageParams: [undefined],
    };

    qc.setQueryData(listKey, initial);
    const snapA = await prepareOptimisticNodeMutation(qc);
    const snapB = await prepareOptimisticNodeMutation(qc);
    qc.setQueryData(listKey, afterB);

    // Older mutation A fails -> must NOT overwrite B's newer optimistic cache!
    restoreNodeCacheSnapshot(qc, snapA);
    expect(qc.getQueryData<InfiniteNodesData>(listKey)?.pages[0]?.items[0]?.name).toBe("new-b.txt");

    // Latest mutation B fails -> DOES roll back cleanly
    restoreNodeCacheSnapshot(qc, snapB);
    expect(qc.getQueryData<InfiniteNodesData>(listKey)?.pages[0]?.items[0]?.name).toBe("old.txt");
  });
});

describe("Plan 022: Workspace, Toolbar, Picker & Public Share wiring invariants", () => {
  it("hides Toolbar New menu during Search", () => {
    const source = readFileSync(
      join(import.meta.dir, "../features/drive/layout/DriveToolbarHeader.tsx"),
      "utf8",
    );
    expect(source).toContain('selectedId === "my-files" && !isSearchActive && !isPhoneViewport');
  });

  it("enforces Starred canDelete=false, Trash preview guard, orphan preview cleanup & Search picker root", () => {
    const shell = readFileSync(
      join(import.meta.dir, "../features/drive/DriveWorkspaceShell.tsx"),
      "utf8",
    );
    expect(shell).toContain('canDelete: selectedId !== "starred"');
    expect(shell).toContain("!isTrashView && search.preview");
    expect(shell).toContain(
      'selectedId === "my-files" && !isSearchActive ? currentFolderId : null',
    );
    expect(shell).toContain("isMovingToTrash={actions.isMovingToTrash}");
    expect(shell).toContain("isDeletingPermanently={actions.isDeletingPermanently}");
    expect(shell).toContain("isEmptyingTrash={actions.isEmptyingTrash}");
    expect(shell).toContain("scrollToIndexRef={scrollToIndexRef}");
  });

  it("enables Public Share EDITOR marquee selection and cleans orphaned ?preview params", () => {
    const share = readFileSync(
      join(import.meta.dir, "../features/public-share/PublicShareWorkspace.tsx"),
      "utf8",
    );
    expect(share).toContain('canSelectItems &&\n      info.type === "FOLDER"');
    expect(share).toContain("guest-preview-missing");
    expect(share).toContain("scrollToIndexRef={scrollToIndexRef}");
  });

  it("renders selected folders disabled and explicit error state in FolderPickerDialog", () => {
    const picker = readFileSync(
      join(import.meta.dir, "../features/drive/dialogs/FolderPickerDialog.tsx"),
      "utf8",
    );
    expect(picker).toContain('data-vexel-picker-row="disabled-folder"');
    expect(picker).toContain("listQuery.isError");
    expect(picker).toContain("Cannot place a folder inside itself");
  });
});

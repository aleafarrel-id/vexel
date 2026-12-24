import type { DriveDestinationId } from "../layout/drive-destinations";

const DRAG_NODE_PREFIX = "node:";
const DROP_FOLDER_PREFIX = "folder:";
export const DROP_ROOT_ID = "drop:root";
export const DROP_SIDEBAR_MY_FILES = "drop:sidebar:my-files";
export const DROP_SIDEBAR_STARRED = "drop:sidebar:starred";
export const DROP_SIDEBAR_TRASH = "drop:sidebar:trash";

export type InternalDropAction =
  | { readonly type: "move"; readonly targetParentId: string | null }
  | { readonly type: "star" }
  | { readonly type: "trash" }
  | { readonly type: "restore" };

export function toDragNodeId(nodeId: string): string {
  return `${DRAG_NODE_PREFIX}${nodeId}`;
}

export function parseDragNodeId(rawId: string | number | null | undefined): string | null {
  if (typeof rawId !== "string" || !rawId.startsWith(DRAG_NODE_PREFIX)) return null;
  const id = rawId.slice(DRAG_NODE_PREFIX.length);
  return id.length > 0 ? id : null;
}

export function toDropFolderId(folderId: string): string {
  return `${DROP_FOLDER_PREFIX}${folderId}`;
}

export function parseDropTargetId(
  rawId: string | number | null | undefined,
): { readonly targetParentId: string | null } | null {
  if (typeof rawId !== "string") return null;
  if (rawId === DROP_ROOT_ID) {
    return { targetParentId: null };
  }
  if (rawId.startsWith(DROP_FOLDER_PREFIX)) {
    const folderId = rawId.slice(DROP_FOLDER_PREFIX.length);
    return folderId.length > 0 ? { targetParentId: folderId } : null;
  }
  return null;
}

/**
 * Resolves the full set of node IDs moved when dragging starts on `activeNodeId`.
 * Dragging an already-selected item moves the entire active multi-selection;
 * dragging an unselected item moves only that single item.
 */
export function resolveDraggedNodeIds(
  activeNodeId: string,
  selectedIds: ReadonlySet<string>,
): readonly string[] {
  if (selectedIds.has(activeNodeId) && selectedIds.size > 0) {
    return Array.from(selectedIds);
  }
  return [activeNodeId];
}

/**
 * Validates and resolves an internal drag-and-drop gesture across folders,
 * breadcrumbs, and sidebar destinations (`My Files`, `Starred`, `Trash`).
 */
export function resolveInternalDropTarget(params: {
  readonly overId: string | number | null | undefined;
  readonly draggedNodeIds: readonly string[];
  readonly draggedNodes?: readonly { readonly id: string; readonly parentId: string | null }[];
  readonly currentFolderId: string | null;
  readonly selectedTab?: DriveDestinationId;
  readonly isSearchActive?: boolean;
}): InternalDropAction | null {
  const {
    overId,
    draggedNodeIds,
    draggedNodes,
    currentFolderId,
    selectedTab = "my-files",
    isSearchActive = false,
  } = params;
  if (draggedNodeIds.length === 0 || typeof overId !== "string") return null;

  const isTrashView = selectedTab === "trash";

  if (overId === DROP_SIDEBAR_MY_FILES) {
    if (isTrashView) return { type: "restore" };
    if (selectedTab === "my-files" && !isSearchActive && currentFolderId === null) return null;
    if (
      draggedNodes &&
      draggedNodes.length > 0 &&
      draggedNodes.every((node) => node.parentId === null)
    ) {
      return null;
    }
    return { type: "move", targetParentId: null };
  }

  if (overId === DROP_SIDEBAR_STARRED) {
    if (isTrashView || selectedTab === "starred") return null;
    return { type: "star" };
  }

  if (overId === DROP_SIDEBAR_TRASH) {
    if (isTrashView) return null;
    return { type: "trash" };
  }

  // Folder / breadcrumb drops are disabled for items currently in Trash.
  if (isTrashView) return null;

  const parsed = parseDropTargetId(overId);
  if (!parsed) return null;

  // No-op when dropping onto the folder the user is already viewing
  if (selectedTab === "my-files" && !isSearchActive && parsed.targetParentId === currentFolderId) {
    return null;
  }

  // No-op when every dragged item already resides in the target parent folder (including Search/Starred)
  if (
    draggedNodes &&
    draggedNodes.length > 0 &&
    draggedNodes.every((node) => node.parentId === parsed.targetParentId)
  ) {
    return null;
  }

  // Guard against dropping a folder directly onto itself
  if (parsed.targetParentId !== null && draggedNodeIds.includes(parsed.targetParentId)) {
    return null;
  }

  return { type: "move", targetParentId: parsed.targetParentId };
}

import type { BreadcrumbItem, NodeDto } from "@vexel/shared/core";
import { type ChangeEvent, type MouseEvent, useMemo, useRef, useState } from "react";
import {
  downloadNodesArchive,
  getNodeDownloadUrl,
  useCopyNodes,
  useEmptyTrash,
  useMoveNodes,
  usePermanentlyDeleteNodes,
  useRestoreNodes,
  useToggleStarNodes,
  useTrashNodes,
} from "../../lib/queries/nodes.queries";
import { useAppToast } from "../../lib/toast";
import type { DndUniqueId } from "./browser/DriveDndPrimitives";
import {
  parseDragNodeId,
  resolveDraggedNodeIds,
  resolveInternalDropTarget,
} from "./browser/drive-dnd";
import type { DriveSelectionController } from "./browser/use-drive-selection";
import type { FolderPickerMode } from "./dialogs/FolderPickerDialog";
import type { DriveDestinationId } from "./layout/drive-destinations";

export interface UseDriveActionsOptions {
  readonly selectedId: DriveDestinationId;
  readonly currentFolderId: string | null;
  readonly isSearchActive: boolean;
  readonly activeItems: readonly NodeDto[];
  readonly breadcrumbs: readonly BreadcrumbItem[];
  readonly selection: DriveSelectionController;
}

/**
 * Encapsulates Drive node mutation actions, confirmation dialog state,
 * internal drag-and-drop handlers, and file/folder upload input handlers.
 */
export function useDriveActions({
  selectedId,
  currentFolderId,
  isSearchActive,
  activeItems,
  breadcrumbs,
  selection,
}: UseDriveActionsOptions) {
  const showToast = useAppToast();

  const [folderPickerMode, setFolderPickerMode] = useState<FolderPickerMode | null>(null);
  const [trashingNodes, setTrashingNodes] = useState<readonly NodeDto[]>([]);
  const [deletingNodes, setDeletingNodes] = useState<readonly NodeDto[]>([]);
  const [isEmptyTrashConfirmOpen, setIsEmptyTrashConfirmOpen] = useState(false);
  const [activeDragIds, setActiveDragIds] = useState<readonly string[]>([]);

  const suppressClickAfterDragRef = useRef(false);

  const { mutate: toggleStarNodes } = useToggleStarNodes();
  const { mutate: moveNodes } = useMoveNodes();
  const { mutate: copyNodes, isPending: isCopying } = useCopyNodes();
  const { mutate: trashNodes } = useTrashNodes();
  const { mutate: restoreNodes } = useRestoreNodes();
  const { mutate: permanentlyDelete } = usePermanentlyDeleteNodes();
  const { mutate: emptyTrash, isPending: isEmptyingTrash } = useEmptyTrash();

  // Only server-authoritative copy locks the toolbar and drag-and-drop;
  // optimistic mutations (star, move, trash, restore, delete) settle in background.
  const isMutating = isCopying;

  const activeDragNodes = useMemo(() => {
    if (activeDragIds.length === 0) return [] as NodeDto[];
    const idSet = new Set(activeDragIds);
    return activeItems.filter((item) => idSet.has(item.id));
  }, [activeDragIds, activeItems]);

  const handleFilesSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selectedFiles.length === 0) return;
    void import("./uploads/upload-engine").then(({ enqueueFileUploads }) => {
      enqueueFileUploads(selectedFiles.map((file) => ({ file, parentId: currentFolderId })));
    });
  };

  const handleFolderSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selectedFiles.length === 0) return;
    void import("./uploads/upload-engine")
      .then(({ enqueueStructuredUpload }) =>
        enqueueStructuredUpload(
          selectedFiles.map((file) => ({ file, relativePath: file.webkitRelativePath })),
          currentFolderId,
        ),
      )
      .catch((err) => {
        showToast({
          type: "error",
          title: "Folder upload failed",
          description: err instanceof Error ? err.message : undefined,
        });
      });
  };

  const scheduleClickSuppressionClear = () => {
    window.setTimeout(() => {
      suppressClickAfterDragRef.current = false;
    }, 0);
  };

  const handleDragStart = (activeId: DndUniqueId) => {
    const activeNodeId = parseDragNodeId(activeId);
    if (!activeNodeId) return;
    suppressClickAfterDragRef.current = true;
    const draggedIds = resolveDraggedNodeIds(activeNodeId, selection.selectedIds);
    setActiveDragIds(draggedIds);
    if (!selection.isItemSelected(activeNodeId)) {
      selection.setSelectedIds([activeNodeId]);
    }
  };

  const handleDragCancel = () => {
    setActiveDragIds([]);
    scheduleClickSuppressionClear();
  };

  const handleDragEnd = (overId: DndUniqueId | undefined) => {
    const draggedIds = activeDragIds;
    setActiveDragIds([]);
    scheduleClickSuppressionClear();

    const dropAction = resolveInternalDropTarget({
      overId,
      draggedNodeIds: draggedIds,
      currentFolderId,
      selectedTab: selectedId,
      isSearchActive,
    });
    if (!dropAction) return;

    const draggedNodes = activeItems.filter((item) => draggedIds.includes(item.id));

    if (dropAction.type === "star") {
      selection.clearSelection();
      toggleStarNodes(
        { ids: [...draggedIds], isStarred: true },
        {
          onSuccess: () => {
            showToast({
              title:
                draggedNodes.length === 1
                  ? `Starred "${draggedNodes[0]?.name}"`
                  : `Starred ${draggedIds.length} items`,
              uniqueID: "drive-dnd-star",
            });
          },
          onError: (err) => {
            showToast({
              type: "error",
              title: "Unable to star items",
              description: err instanceof Error ? err.message : undefined,
            });
          },
        },
      );
      return;
    }

    if (dropAction.type === "trash") {
      selection.clearSelection();
      trashNodes([...draggedIds], {
        onSuccess: () => {
          showToast({
            title:
              draggedNodes.length === 1
                ? `Moved "${draggedNodes[0]?.name}" to Trash`
                : `Moved ${draggedIds.length} items to Trash`,
            uniqueID: "drive-dnd-trash",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to move to Trash",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      });
      return;
    }

    if (dropAction.type === "restore") {
      selection.clearSelection();
      restoreNodes([...draggedIds], {
        onSuccess: () => {
          showToast({
            title:
              draggedNodes.length === 1
                ? `Restored "${draggedNodes[0]?.name}"`
                : `Restored ${draggedIds.length} items`,
            uniqueID: "drive-dnd-restore",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to restore items",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      });
      return;
    }

    const targetName =
      dropAction.targetParentId === null
        ? "My Files"
        : (activeItems.find((item) => item.id === dropAction.targetParentId)?.name ??
          breadcrumbs.find((crumb) => crumb.id === dropAction.targetParentId)?.name ??
          "folder");

    selection.clearSelection();
    moveNodes(
      { nodeIds: [...draggedIds], targetParentId: dropAction.targetParentId },
      {
        onSuccess: () => {
          showToast({
            title:
              draggedNodes.length === 1
                ? `Moved to "${targetName}"`
                : `Moved ${draggedIds.length} items to "${targetName}"`,
            description: draggedNodes.length === 1 ? draggedNodes[0]?.name : undefined,
            uniqueID: "drive-dnd-move",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to move items",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const handleWorkspaceClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (suppressClickAfterDragRef.current) {
      event.stopPropagation();
      event.preventDefault();
      suppressClickAfterDragRef.current = false;
    }
  };

  const handleDownloadSelected = async () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;

    if (targets.length === 1 && targets[0]?.type === "FILE") {
      window.location.assign(getNodeDownloadUrl(targets[0].id));
      return;
    }

    const displayLabel =
      targets.length === 1 && targets[0] ? `${targets[0].name}.zip` : `${targets.length} items.zip`;

    try {
      await downloadNodesArchive(
        targets.map((node) => node.id),
        displayLabel,
      );
    } catch (err) {
      showToast({
        type: "error",
        title: "Unable to download",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDownloadFolder = async (folderId: string, folderName: string) => {
    try {
      await downloadNodesArchive([folderId], `${folderName}.zip`);
    } catch (err) {
      showToast({
        type: "error",
        title: "Unable to download",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleStarSelected = () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;
    const nextStarred = !targets.every((node) => node.isStarred);
    if (selectedId === "starred" && !nextStarred) {
      selection.clearSelection();
    }
    toggleStarNodes(
      { ids: targets.map((node) => node.id), isStarred: nextStarred },
      {
        onSuccess: () => {
          showToast({
            title:
              targets.length === 1
                ? nextStarred
                  ? `Starred "${targets[0]?.name}"`
                  : `Removed star from "${targets[0]?.name}"`
                : nextStarred
                  ? `Starred ${targets.length} items`
                  : `Removed star from ${targets.length} items`,
            uniqueID: "drive-star-batch",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to update star",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const handleConfirmFolderPicker = (targetParentId: string | null) => {
    const targets = selection.selectedNodes;
    if (targets.length === 0 || !folderPickerMode) return;
    const nodeIds = targets.map((node) => node.id);

    if (folderPickerMode === "move") {
      setFolderPickerMode(null);
      selection.clearSelection();
      moveNodes(
        { nodeIds, targetParentId },
        {
          onSuccess: () => {
            showToast({
              title:
                targets.length === 1
                  ? `Moved "${targets[0]?.name}"`
                  : `Moved ${targets.length} items`,
              uniqueID: "drive-move-batch",
            });
          },
          onError: (err) => {
            showToast({
              type: "error",
              title: "Unable to move items",
              description: err instanceof Error ? err.message : undefined,
            });
          },
        },
      );
      return;
    }

    copyNodes(
      { nodeIds, targetParentId },
      {
        onSuccess: () => {
          showToast({
            title:
              targets.length === 1
                ? `Copied "${targets[0]?.name}"`
                : `Copied ${targets.length} items`,
            uniqueID: "drive-copy-batch",
          });
          setFolderPickerMode(null);
          selection.clearSelection();
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to copy items",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const handleRequestMoveSelectedToTrash = () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;
    setTrashingNodes(targets);
  };

  const handleConfirmMoveToTrash = () => {
    const targets = trashingNodes;
    if (targets.length === 0) return;
    setTrashingNodes([]);
    selection.clearSelection();
    trashNodes(
      targets.map((node) => node.id),
      {
        onSuccess: () => {
          showToast({
            title:
              targets.length === 1
                ? `Moved "${targets[0]?.name}" to Trash`
                : `Moved ${targets.length} items to Trash`,
            uniqueID: "drive-trash-batch",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to move to Trash",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const handleRestoreSelected = () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;
    selection.clearSelection();
    restoreNodes(
      targets.map((node) => node.id),
      {
        onSuccess: () => {
          showToast({
            title:
              targets.length === 1
                ? `Restored "${targets[0]?.name}"`
                : `Restored ${targets.length} items`,
            uniqueID: "drive-restore-batch",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to restore",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const handleConfirmPermanentDelete = () => {
    if (deletingNodes.length === 0) return;
    const targets = deletingNodes;
    setDeletingNodes([]);
    selection.clearSelection();
    permanentlyDelete(
      targets.map((node) => node.id),
      {
        onSuccess: () => {
          showToast({
            title:
              targets.length === 1
                ? `Permanently deleted "${targets[0]?.name}"`
                : `Permanently deleted ${targets.length} items`,
            uniqueID: "drive-delete-batch",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to delete",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const notifyTrashEmpty = () => {
    showToast({
      title: "Trash is already empty",
      description: "There are no items to delete.",
      uniqueID: "drive-trash-empty",
    });
  };

  const handleRequestEmptyTrash = () => {
    if (activeItems.length === 0) {
      notifyTrashEmpty();
      return;
    }
    setIsEmptyTrashConfirmOpen(true);
  };

  const handleConfirmEmptyTrash = () => {
    if (activeItems.length === 0) {
      setIsEmptyTrashConfirmOpen(false);
      notifyTrashEmpty();
      return;
    }

    setIsEmptyTrashConfirmOpen(false);
    selection.clearSelection();
    emptyTrash(undefined, {
      onSuccess: ({ deletedCount }) => {
        showToast({
          title:
            deletedCount === 1
              ? "Deleted 1 item permanently"
              : `Deleted ${deletedCount} items permanently`,
          uniqueID: "drive-trash-emptied",
        });
      },
      onError: (err) => {
        showToast({
          type: "error",
          title: "Unable to empty Trash",
          description: err instanceof Error ? err.message : undefined,
        });
      },
    });
  };

  return {
    folderPickerMode,
    setFolderPickerMode,
    trashingNodes,
    setTrashingNodes,
    deletingNodes,
    setDeletingNodes,
    isEmptyTrashConfirmOpen,
    setIsEmptyTrashConfirmOpen,
    activeDragIds,
    activeDragNodes,
    isCopying,
    isEmptyingTrash,
    isMutating,
    handleFilesSelected,
    handleFolderSelected,
    handleDragStart,
    handleDragCancel,
    handleDragEnd,
    handleWorkspaceClickCapture,
    handleDownloadSelected,
    handleDownloadFolder,
    handleToggleStarSelected,
    handleConfirmFolderPicker,
    handleRequestMoveSelectedToTrash,
    handleConfirmMoveToTrash,
    handleRestoreSelected,
    handleConfirmPermanentDelete,
    handleRequestEmptyTrash,
    handleConfirmEmptyTrash,
  };
}

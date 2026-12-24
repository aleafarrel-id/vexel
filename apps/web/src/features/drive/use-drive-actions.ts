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
import { triggerBrowserFileDownload } from "./downloads/trigger-download";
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
  const [pickerTargets, setPickerTargets] = useState<readonly NodeDto[]>([]);
  const [trashingNodes, setTrashingNodes] = useState<readonly NodeDto[]>([]);
  const [deletingNodes, setDeletingNodes] = useState<readonly NodeDto[]>([]);
  const [isEmptyTrashConfirmOpen, setIsEmptyTrashConfirmOpen] = useState(false);
  const [activeDragIds, setActiveDragIds] = useState<readonly string[]>([]);

  const openFolderPicker = (mode: FolderPickerMode) => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;
    setPickerTargets(targets);
    setFolderPickerMode(mode);
  };

  const closeFolderPicker = () => {
    setFolderPickerMode(null);
  };

  const suppressClickAfterDragRef = useRef(false);
  const pickerSubmittingRef = useRef(false);
  const trashSubmittingRef = useRef(false);
  const deleteSubmittingRef = useRef(false);
  const emptyTrashSubmittingRef = useRef(false);

  const { mutate: toggleStarNodes } = useToggleStarNodes();
  const { mutate: moveNodes, isPending: isMoving } = useMoveNodes();
  const { mutate: copyNodes, isPending: isCopying } = useCopyNodes();
  const { mutate: trashNodes, isPending: isMovingToTrash } = useTrashNodes();
  const { mutate: restoreNodes } = useRestoreNodes();
  const { mutate: permanentlyDelete, isPending: isDeletingPermanently } =
    usePermanentlyDeleteNodes();
  const { mutate: emptyTrash, isPending: isEmptyingTrash } = useEmptyTrash();

  // Lock toolbar/DnD while structural server mutations are in flight.
  const isMutating = isCopying || isMoving || isEmptyingTrash;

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
    void Promise.all([import("./uploads/upload-engine"), import("./uploads/dropped-items")])
      .then(([{ enqueueStructuredUpload }, { isOsJunkFileName }]) => {
        const uploadable = selectedFiles.filter((file) => !isOsJunkFileName(file.name));
        if (uploadable.length === 0) {
          showToast({
            title: "No uploadable files found",
            description: "Only system metadata files were inside the selected folder.",
          });
          return;
        }
        enqueueStructuredUpload(
          uploadable.map((file) => ({ file, relativePath: file.webkitRelativePath })),
          currentFolderId,
        );
      })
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

    const draggedNodes = activeItems.filter((item) => draggedIds.includes(item.id));
    const dropAction = resolveInternalDropTarget({
      overId,
      draggedNodeIds: draggedIds,
      draggedNodes,
      currentFolderId,
      selectedTab: selectedId,
      isSearchActive,
    });
    if (!dropAction) return;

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
        onSuccess: (result) => {
          if (result.movedCount <= 0) return;
          showToast({
            title:
              result.movedCount === 1
                ? `Moved to "${targetName}"`
                : `Moved ${result.movedCount} items to "${targetName}"`,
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
      triggerBrowserFileDownload(getNodeDownloadUrl(targets[0].id));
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
    const targets = pickerTargets;
    if (targets.length === 0 || !folderPickerMode || pickerSubmittingRef.current) return;
    const nodeIds = targets.map((node) => node.id);
    pickerSubmittingRef.current = true;

    if (folderPickerMode === "move") {
      moveNodes(
        { nodeIds, targetParentId, skipOptimistic: true },
        {
          onSuccess: (result) => {
            if (result.movedCount > 0) {
              showToast({
                title:
                  result.movedCount === 1
                    ? `Moved "${targets[0]?.name}"`
                    : `Moved ${result.movedCount} items`,
                uniqueID: "drive-move-batch",
              });
            }
            setFolderPickerMode(null);
            setPickerTargets([]);
            selection.clearSelection();
          },
          onError: (err) => {
            showToast({
              type: "error",
              title: "Unable to move items",
              description: err instanceof Error ? err.message : undefined,
            });
          },
          onSettled: () => {
            pickerSubmittingRef.current = false;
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
          setPickerTargets([]);
          selection.clearSelection();
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to copy items",
            description: err instanceof Error ? err.message : undefined,
          });
        },
        onSettled: () => {
          pickerSubmittingRef.current = false;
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
    if (targets.length === 0 || trashSubmittingRef.current) return;
    trashSubmittingRef.current = true;
    trashNodes(
      { nodeIds: targets.map((node) => node.id), skipOptimistic: true },
      {
        onSuccess: () => {
          setTrashingNodes([]);
          selection.clearSelection();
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
        onSettled: () => {
          trashSubmittingRef.current = false;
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
    if (deletingNodes.length === 0 || deleteSubmittingRef.current) return;
    const targets = deletingNodes;
    deleteSubmittingRef.current = true;
    permanentlyDelete(
      { nodeIds: targets.map((node) => node.id), skipOptimistic: true },
      {
        onSuccess: () => {
          setDeletingNodes([]);
          selection.clearSelection();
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
        onSettled: () => {
          deleteSubmittingRef.current = false;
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
    if (emptyTrashSubmittingRef.current) return;
    emptyTrashSubmittingRef.current = true;
    emptyTrash(
      { skipOptimistic: true },
      {
        onSuccess: ({ deletedCount }) => {
          setIsEmptyTrashConfirmOpen(false);
          selection.clearSelection();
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
        onSettled: () => {
          emptyTrashSubmittingRef.current = false;
        },
      },
    );
  };

  return {
    folderPickerMode,
    pickerTargets,
    openFolderPicker,
    closeFolderPicker,
    trashingNodes,
    setTrashingNodes,
    deletingNodes,
    setDeletingNodes,
    isEmptyTrashConfirmOpen,
    setIsEmptyTrashConfirmOpen,
    activeDragIds,
    activeDragNodes,
    isMoving,
    isCopying,
    isMovingToTrash,
    isDeletingPermanently,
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

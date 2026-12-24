import type { NodeDto, PublicUser } from "@vexel/shared/core";
import { type ChangeEvent, type RefObject, Suspense, lazy, useEffect, useState } from "react";
import type { DriveDetailsPaneProps } from "./browser/DriveDetailsPane";
import type { FolderPickerMode } from "./dialogs/FolderPickerDialog";
import type { DriveSidebarProps } from "./layout/DriveSidebar";
import type { StorageMeterState } from "./layout/storage-meter";
import { DriveDropOverlay } from "./uploads/DriveDropOverlay";

const LazyDriveMobileNavDrawer = lazy(() =>
  import("./layout/DriveMobileNavDrawer").then((mod) => ({
    default: mod.DriveMobileNavDrawer,
  })),
);
const LazyCreateFolderDialog = lazy(() =>
  import("./dialogs/DriveDialogs").then((mod) => ({ default: mod.CreateFolderDialog })),
);
const LazyRenameNodeDialog = lazy(() =>
  import("./dialogs/DriveDialogs").then((mod) => ({ default: mod.RenameNodeDialog })),
);
const LazyConfirmDeleteDialog = lazy(() =>
  import("./dialogs/DriveDialogs").then((mod) => ({ default: mod.ConfirmDeleteDialog })),
);
const LazyDriveDetailsOverlay = lazy(() =>
  import("./browser/DriveDetailsPane").then((mod) => ({ default: mod.DriveDetailsOverlay })),
);
const LazyUploadQueueCard = lazy(() =>
  import("./uploads/UploadQueueCard").then((mod) => ({ default: mod.UploadQueueCard })),
);
const LazyFilePreviewModal = lazy(() =>
  import("../preview/FilePreviewModal").then((mod) => ({ default: mod.FilePreviewModal })),
);
const LazyWorkspaceSettingsDialog = lazy(() =>
  import("../settings/WorkspaceSettingsDialog").then((mod) => ({
    default: mod.WorkspaceSettingsDialog,
  })),
);
const LazyShareDialog = lazy(() =>
  import("../share/ShareDialog").then((mod) => ({ default: mod.ShareDialog })),
);
const LazyFolderPickerDialog = lazy(() =>
  import("./dialogs/FolderPickerDialog").then((mod) => ({ default: mod.FolderPickerDialog })),
);

export interface DriveWorkspaceOverlaysProps {
  readonly isCompactViewport: boolean;
  readonly isCoarsePointer: boolean;
  readonly isNodeView: boolean;
  readonly isDragOver: boolean;
  readonly hasActiveTransfers: boolean;
  readonly currentFolderId: string | null;
  readonly currentUser: PublicUser | null;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly selectedNodes: readonly NodeDto[];
  readonly previewableFiles: readonly NodeDto[];
  readonly sidebarSharedProps: Omit<DriveSidebarProps, "isDrawerMode" | "onCloseDrawer">;
  readonly detailsPaneSharedProps: Omit<DriveDetailsPaneProps, "isOpen">;
  readonly isDetailsOpen: boolean;
  readonly hasMountedDetails: boolean;
  readonly isMobileNavOpen: boolean;
  readonly onMobileNavOpenChange: (open: boolean) => void;
  readonly isCreateFolderOpen: boolean;
  readonly onCreateFolderOpenChange: (open: boolean) => void;
  readonly renamingNode: NodeDto | null;
  readonly onCloseRename: () => void;
  readonly sharingNode: NodeDto | null;
  readonly onCloseShare: () => void;
  readonly isSettingsOpen: boolean;
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly onSignOut: () => void;
  readonly onAccountDeleted: () => void;
  readonly folderPickerMode: FolderPickerMode | null;
  readonly pickerTargets: readonly NodeDto[];
  readonly pickerInitialFolderId: string | null;
  readonly isPickerPending: boolean;
  readonly onCloseFolderPicker: () => void;
  readonly onConfirmFolderPicker: (targetParentId: string | null) => void;
  readonly previewNode: NodeDto | null;
  readonly onSelectPreviewFile: (file: NodeDto) => void;
  readonly onClosePreview: () => void;
  readonly trashingNodes: readonly NodeDto[];
  readonly isMovingToTrash: boolean;
  readonly onCancelTrash: () => void;
  readonly onConfirmTrash: () => void;
  readonly deletingNodes: readonly NodeDto[];
  readonly isDeletingPermanently: boolean;
  readonly onCancelPermanentDelete: () => void;
  readonly onConfirmPermanentDelete: () => void;
  readonly isEmptyTrashConfirmOpen: boolean;
  readonly isEmptyingTrash: boolean;
  readonly onCancelEmptyTrash: () => void;
  readonly onConfirmEmptyTrash: () => void;
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  readonly folderInputRef: RefObject<HTMLInputElement | null>;
  readonly onFilesSelected: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onFolderSelected: (event: ChangeEvent<HTMLInputElement>) => void;
}

/**
 * Lazy-mounted modal, drawer, preview, details overlay, transfer tray,
 * and hidden upload input host for the Drive workspace.
 */
export function DriveWorkspaceOverlays({
  isCompactViewport,
  isCoarsePointer,
  isNodeView,
  isDragOver,
  hasActiveTransfers,
  currentFolderId,
  currentUser,
  storageMeter,
  isLoggingOut,
  selectedNodes,
  previewableFiles,
  sidebarSharedProps,
  detailsPaneSharedProps,
  isDetailsOpen,
  hasMountedDetails,
  isMobileNavOpen,
  onMobileNavOpenChange,
  isCreateFolderOpen,
  onCreateFolderOpenChange,
  renamingNode,
  onCloseRename,
  sharingNode,
  onCloseShare,
  isSettingsOpen,
  onSettingsOpenChange,
  onSignOut,
  onAccountDeleted,
  folderPickerMode,
  pickerTargets,
  pickerInitialFolderId,
  isPickerPending,
  onCloseFolderPicker,
  onConfirmFolderPicker,
  previewNode,
  onSelectPreviewFile,
  onClosePreview,
  trashingNodes,
  isMovingToTrash,
  onCancelTrash,
  onConfirmTrash,
  deletingNodes,
  isDeletingPermanently,
  onCancelPermanentDelete,
  onConfirmPermanentDelete,
  isEmptyTrashConfirmOpen,
  isEmptyingTrash,
  onCancelEmptyTrash,
  onConfirmEmptyTrash,
  fileInputRef,
  folderInputRef,
  onFilesSelected,
  onFolderSelected,
}: DriveWorkspaceOverlaysProps) {
  const [hasMountedCreateFolder, setHasMountedCreateFolder] = useState(false);
  const [hasMountedRename, setHasMountedRename] = useState(false);
  const [hasMountedConfirmDialog, setHasMountedConfirmDialog] = useState(false);
  const [hasMountedSettings, setHasMountedSettings] = useState(false);
  const [hasMountedShare, setHasMountedShare] = useState(false);
  const [hasMountedPicker, setHasMountedPicker] = useState(false);
  const [hasMountedPreview, setHasMountedPreview] = useState(false);
  const [hasMountedMobileNav, setHasMountedMobileNav] = useState(false);

  // Sticky-mount heavy lazy modals & drawers on first activation so initial /drive load stays lean
  // while preserving smooth Astryx Dialog/Drawer close animations after first open.
  useEffect(() => {
    if (isCreateFolderOpen && !hasMountedCreateFolder) setHasMountedCreateFolder(true);
  }, [hasMountedCreateFolder, isCreateFolderOpen]);
  useEffect(() => {
    if (renamingNode !== null && !hasMountedRename) setHasMountedRename(true);
  }, [hasMountedRename, renamingNode]);
  useEffect(() => {
    if (
      (trashingNodes.length > 0 || deletingNodes.length > 0 || isEmptyTrashConfirmOpen) &&
      !hasMountedConfirmDialog
    ) {
      setHasMountedConfirmDialog(true);
    }
  }, [
    deletingNodes.length,
    hasMountedConfirmDialog,
    isEmptyTrashConfirmOpen,
    trashingNodes.length,
  ]);
  useEffect(() => {
    if (isMobileNavOpen && !hasMountedMobileNav) setHasMountedMobileNav(true);
  }, [hasMountedMobileNav, isMobileNavOpen]);
  useEffect(() => {
    if (isSettingsOpen && !hasMountedSettings) setHasMountedSettings(true);
  }, [hasMountedSettings, isSettingsOpen]);
  useEffect(() => {
    if (sharingNode !== null && !hasMountedShare) setHasMountedShare(true);
  }, [hasMountedShare, sharingNode]);
  useEffect(() => {
    if (folderPickerMode !== null && !hasMountedPicker) setHasMountedPicker(true);
  }, [folderPickerMode, hasMountedPicker]);
  useEffect(() => {
    if (previewNode !== null && !hasMountedPreview) setHasMountedPreview(true);
  }, [hasMountedPreview, previewNode]);

  return (
    <>
      {isCompactViewport && (hasMountedMobileNav || isMobileNavOpen) && (
        <Suspense fallback={null}>
          <LazyDriveMobileNavDrawer
            {...sidebarSharedProps}
            isOpen={isMobileNavOpen}
            onOpenChange={onMobileNavOpenChange}
          />
        </Suspense>
      )}
      {isNodeView && hasMountedDetails && (
        <Suspense fallback={null}>
          <LazyDriveDetailsOverlay isOpen={isDetailsOpen} {...detailsPaneSharedProps} />
        </Suspense>
      )}
      {!isCoarsePointer && isDragOver && <DriveDropOverlay isVisible={isDragOver} />}

      {hasMountedCreateFolder && (
        <Suspense fallback={null}>
          <LazyCreateFolderDialog
            isOpen={isCreateFolderOpen}
            onOpenChange={onCreateFolderOpenChange}
            parentId={currentFolderId}
          />
        </Suspense>
      )}
      {hasMountedRename && (
        <Suspense fallback={null}>
          <LazyRenameNodeDialog node={renamingNode} onClose={onCloseRename} />
        </Suspense>
      )}
      {hasMountedShare && (
        <Suspense fallback={null}>
          <LazyShareDialog node={sharingNode} onClose={onCloseShare} />
        </Suspense>
      )}
      {hasMountedSettings && (
        <Suspense fallback={null}>
          <LazyWorkspaceSettingsDialog
            isOpen={isSettingsOpen}
            onOpenChange={onSettingsOpenChange}
            user={currentUser}
            storageMeter={storageMeter}
            isLoggingOut={isLoggingOut}
            onSignOut={onSignOut}
            onAccountDeleted={onAccountDeleted}
          />
        </Suspense>
      )}
      {hasMountedPicker && (
        <Suspense fallback={null}>
          <LazyFolderPickerDialog
            mode={folderPickerMode}
            selectedNodes={pickerTargets}
            initialFolderId={pickerInitialFolderId}
            isPending={isPickerPending}
            onClose={onCloseFolderPicker}
            onConfirm={onConfirmFolderPicker}
          />
        </Suspense>
      )}
      {hasMountedPreview && (
        <Suspense fallback={null}>
          <LazyFilePreviewModal
            node={previewNode}
            siblingFiles={previewableFiles}
            onSelectNode={onSelectPreviewFile}
            onClose={onClosePreview}
          />
        </Suspense>
      )}
      {hasMountedConfirmDialog && (
        <Suspense fallback={null}>
          <LazyConfirmDeleteDialog
            isOpen={trashingNodes.length > 0}
            title={
              trashingNodes.length === 1
                ? "Move to Trash?"
                : `Move ${trashingNodes.length} items to Trash?`
            }
            description={
              trashingNodes.length === 1
                ? `"${trashingNodes[0]?.name}" will be moved to Trash. You can restore it anytime from Trash.`
                : `${trashingNodes.length} selected items will be moved to Trash. You can restore them anytime from Trash.`
            }
            confirmLabel="Move to Trash"
            confirmVariant="primary"
            isPending={isMovingToTrash}
            onCancel={onCancelTrash}
            onConfirm={onConfirmTrash}
          />
          <LazyConfirmDeleteDialog
            isOpen={deletingNodes.length > 0}
            title={
              deletingNodes.length === 1
                ? "Delete permanently?"
                : `Delete ${deletingNodes.length} items permanently?`
            }
            description={
              deletingNodes.length === 1
                ? `"${deletingNodes[0]?.name}" will be permanently deleted and cannot be recovered.`
                : `${deletingNodes.length} selected items will be permanently deleted and cannot be recovered.`
            }
            confirmLabel="Delete permanently"
            isPending={isDeletingPermanently}
            onCancel={onCancelPermanentDelete}
            onConfirm={onConfirmPermanentDelete}
          />
          <LazyConfirmDeleteDialog
            isOpen={isEmptyTrashConfirmOpen}
            title="Empty Trash?"
            description="All items in Trash will be permanently deleted and cannot be recovered."
            confirmLabel="Empty trash"
            purpose="required"
            isPending={isEmptyingTrash}
            onCancel={onCancelEmptyTrash}
            onConfirm={onConfirmEmptyTrash}
          />
        </Suspense>
      )}
      {hasActiveTransfers && (
        <Suspense fallback={null}>
          <LazyUploadQueueCard />
        </Suspense>
      )}
      <input
        ref={fileInputRef}
        data-vexel-hidden-input=""
        type="file"
        multiple
        onChange={onFilesSelected}
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={folderInputRef}
        data-vexel-hidden-input=""
        type="file"
        multiple
        webkitdirectory=""
        onChange={onFolderSelected}
        aria-hidden="true"
        tabIndex={-1}
      />
    </>
  );
}

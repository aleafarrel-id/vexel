import { AppShell } from "@astryxdesign/core/AppShell";
import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  DEFAULT_USER_QUOTA_BYTES,
  type NodeDto,
  type NodeSortField,
  type SortDirection,
} from "@vexel/shared/core";
import {
  type ChangeEvent,
  type MouseEvent,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FolderGlyph } from "../../components/FolderGlyph";
import { ApiClientError } from "../../lib/api-client";
import {
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  MenuIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from "../../lib/icons";
import { authKeys, useLogout, useMe } from "../../lib/queries/auth.queries";
import {
  downloadNodesArchive,
  getNodeDownloadUrl,
  useCopyNodes,
  useEmptyTrash,
  useInfiniteNodesList,
  useMoveNodes,
  useNodesSearch,
  usePermanentlyDeleteNodes,
  useRestoreNodes,
  useToggleStarNodes,
  useTrashNodes,
} from "../../lib/queries/nodes.queries";
import { useSystemStatus, useSystemStorage } from "../../lib/queries/system.queries";
import { queryClient } from "../../lib/query-client";
import { useAppToast } from "../../lib/toast";
import { useAuthStore } from "../../stores/auth.store";
import { useDownloadStore } from "../../stores/download.store";
import { useUploadStore } from "../../stores/upload.store";
import { useViewStore } from "../../stores/view.store";
import {
  type DndUniqueId,
  DriveDndProvider,
  DroppableBreadcrumbTarget,
  loadDriveDndRuntimeIfDesktop,
} from "./browser/DriveDndPrimitives";
import { DriveFileList } from "./browser/DriveFileList";
import { DriveSelectionBar } from "./browser/DriveSelectionBar";
import { DriveViewBar } from "./browser/DriveViewBar";
import {
  DROP_ROOT_ID,
  parseDragNodeId,
  resolveDraggedNodeIds,
  resolveInternalDropTarget,
  toDropFolderId,
} from "./browser/drive-dnd";
import { blurFocusedRowControl, useDriveSelection } from "./browser/use-drive-selection";
import { useMarqueeSelection } from "./browser/use-marquee-selection";
import { flattenUniqueNodes } from "./browser/virtual-layout";
import type { FolderPickerMode } from "./dialogs/FolderPickerDialog";
import { DriveMobileBottomNav } from "./layout/DriveMobileBottomNav";
import { DriveSearchInput, type DriveSearchInputHandle } from "./layout/DriveSearchInput";
import { DRIVE_DESTINATIONS, type DriveDestinationId } from "./layout/drive-destinations";
import { resolveStorageMeter } from "./layout/storage-meter";
import { DriveDropOverlay } from "./uploads/DriveDropOverlay";
import { useDriveDropzone } from "./uploads/use-drive-dropzone";

const LazyDriveSidebar = lazy(() =>
  import("./layout/DriveSidebar").then((mod) => ({ default: mod.DriveSidebar })),
);
const LazyDriveMobileNavDrawer = lazy(() =>
  import("./layout/DriveMobileNavDrawer").then((mod) => ({
    default: mod.DriveMobileNavDrawer,
  })),
);

const LazyDriveDesktopKeyboardShortcuts = lazy(() =>
  import("./browser/DriveDesktopKeyboardShortcuts").then((mod) => ({
    default: mod.DriveDesktopKeyboardShortcuts,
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

const LazyDriveDetailsDockedPanel = lazy(() =>
  import("./browser/DriveDetailsPane").then((mod) => ({ default: mod.DriveDetailsDockedPanel })),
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
const LazySharedLinksView = lazy(() =>
  import("../share/SharedLinksView").then((mod) => ({ default: mod.SharedLinksView })),
);
const LazyFolderPickerDialog = lazy(() =>
  import("./dialogs/FolderPickerDialog").then((mod) => ({ default: mod.FolderPickerDialog })),
);

interface CreateActionMenuProps {
  readonly onCreateFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onUploadFolder: () => void;
}

function CreateActionMenu({
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
}: CreateActionMenuProps) {
  const items = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "New folder",
        icon: <FolderGlyph size="sm" />,
        onClick: onCreateFolder,
      },
      { type: "divider" },
      {
        label: "Upload files",
        icon: UploadIcon,
        onClick: onUploadFiles,
      },
      {
        label: "Upload folder",
        icon: FolderIcon,
        onClick: onUploadFolder,
      },
    ],
    [onCreateFolder, onUploadFiles, onUploadFolder],
  );

  return (
    <DropdownMenu
      renderTrigger={(triggerProps) => (
        <Button
          {...triggerProps}
          variant="primary"
          label="New"
          icon={<Icon icon={PlusIcon} size="sm" />}
        />
      )}
      placement="below"
      alignment="end"
      menuWidth={200}
      items={items}
    />
  );
}

const EMPTY_SELECTED_NODES: readonly NodeDto[] = [];

const KEEP_SELECTION_CLICK_SELECTOR =
  '[data-vexel-node-row], [data-vexel-selection-bar], [data-vexel-view-bar], [data-vexel-details-pane], [data-vexel-upload-tray], thead, button, a, input, label, [role="checkbox"], [role="menu"], [role="dialog"]';

/**
 * Authenticated Drive workspace orchestrating sidebar navigation,
 * folder browsing, sorting, selection command bar, and storage capacity.
 */
export function DriveWorkspaceShell() {
  const search = useSearch({ from: "/drive" });
  const selectedId: DriveDestinationId = search.tab ?? "my-files";
  const currentFolderId: string | null = selectedId === "my-files" ? (search.folder ?? null) : null;

  const sortBy = useViewStore((s) => s.sortBy);
  const sortDir = useViewStore((s) => s.sortDir);
  const setSort = useViewStore((s) => s.setSort);
  const viewMode = useViewStore((s) => s.viewMode);
  const setViewMode = useViewStore((s) => s.setViewMode);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [isCreateFolderOpen, setIsCreateFolderOpen] = useState(false);
  const [renamingNode, setRenamingNode] = useState<NodeDto | null>(null);
  const [sharingNodeId, setSharingNodeId] = useState<string | null>(null);
  const [folderPickerMode, setFolderPickerMode] = useState<FolderPickerMode | null>(null);
  const [trashingNodes, setTrashingNodes] = useState<readonly NodeDto[]>([]);
  const [deletingNodes, setDeletingNodes] = useState<readonly NodeDto[]>([]);
  const [isEmptyTrashConfirmOpen, setIsEmptyTrashConfirmOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [hasMountedCreateFolder, setHasMountedCreateFolder] = useState(false);
  const [hasMountedRename, setHasMountedRename] = useState(false);
  const [hasMountedConfirmDialog, setHasMountedConfirmDialog] = useState(false);
  const [hasMountedSettings, setHasMountedSettings] = useState(false);
  const [hasMountedShare, setHasMountedShare] = useState(false);
  const [hasMountedPicker, setHasMountedPicker] = useState(false);
  const [hasMountedPreview, setHasMountedPreview] = useState(false);
  const [hasMountedDetails, setHasMountedDetails] = useState(false);
  const [hasMountedMobileNav, setHasMountedMobileNav] = useState(false);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const hasUploadTasks = useUploadStore((s) => s.tasks.length > 0);
  const hasDownloadTasks = useDownloadStore((s) => s.tasks.length > 0);
  const hasActiveTransfers = hasUploadTasks || hasDownloadTasks;
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [activeDragIds, setActiveDragIds] = useState<readonly string[]>([]);
  const isCompactViewport = useMediaQuery("(max-width: 1023px)");
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const isTouchOrCompact = isCoarsePointer || isCompactViewport;
  const isNarrowDetailsViewport = useMediaQuery("(max-width: 1024px)");

  const navigate = useNavigate();
  const showToast = useAppToast();

  const storeUser = useAuthStore((s) => s.user);
  const { data: queryUser } = useMe();
  const { data: systemStatus } = useSystemStatus();
  const { mutate: logout, isPending: isLoggingOut } = useLogout();

  const currentUser = queryUser ?? storeUser;
  const instanceName = systemStatus?.instanceName?.trim() || "Vexel";
  const accountDisplayName = currentUser?.name?.trim() || currentUser?.email || "Workspace";

  const usedBytes = currentUser?.storageUsed ?? 0;
  const quotaBytes = currentUser?.storageQuota ?? DEFAULT_USER_QUOTA_BYTES;
  const isUnlimited = quotaBytes < 0;
  const { data: systemStorage } = useSystemStorage(Boolean(currentUser) && isUnlimited);

  const storageMeter = useMemo(
    () =>
      resolveStorageMeter({
        storageUsed: usedBytes,
        storageQuota: quotaBytes,
        disk: systemStorage?.disk ?? null,
        planCapacityBytes: systemStorage?.planCapacityBytes ?? null,
        workspaceStorageUsed: systemStorage?.workspaceStorageUsed ?? null,
      }),
    [
      usedBytes,
      quotaBytes,
      systemStorage?.disk,
      systemStorage?.planCapacityBytes,
      systemStorage?.workspaceStorageUsed,
    ],
  );

  const activeDestination =
    DRIVE_DESTINATIONS.find((item) => item.id === selectedId) ?? DRIVE_DESTINATIONS[0];

  const isNodeView = selectedId !== "shared";
  const isTrashView = selectedId === "trash";
  const isSearchActive = selectedId === "my-files" && debouncedSearch.length > 0;

  const listParams = useMemo(
    () => ({
      parentId: selectedId === "my-files" ? (currentFolderId ?? undefined) : undefined,
      sortBy,
      sortDir,
      starred: selectedId === "starred" ? true : undefined,
      trashed: selectedId === "trash" ? true : undefined,
    }),
    [selectedId, currentFolderId, sortBy, sortDir],
  );

  const listQuery = useInfiniteNodesList(listParams, isNodeView && !isSearchActive);
  const searchQuery = useNodesSearch(debouncedSearch, isSearchActive);

  const listItems = useMemo(
    () => flattenUniqueNodes(listQuery.data?.pages),
    [listQuery.data?.pages],
  );
  const activeItems = useMemo(
    () => (isSearchActive ? (searchQuery.data?.items ?? []) : listItems),
    [isSearchActive, listItems, searchQuery.data?.items],
  );
  const previewableFiles = useMemo(
    () => activeItems.filter((item) => item.type === "FILE"),
    [activeItems],
  );
  const previewNode = useMemo(
    () =>
      search.preview ? (previewableFiles.find((item) => item.id === search.preview) ?? null) : null,
    [previewableFiles, search.preview],
  );
  const sharingNode = useMemo(
    () => (sharingNodeId ? (activeItems.find((item) => item.id === sharingNodeId) ?? null) : null),
    [activeItems, sharingNodeId],
  );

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
  useEffect(() => {
    if (isDetailsOpen && !hasMountedDetails) setHasMountedDetails(true);
  }, [hasMountedDetails, isDetailsOpen]);
  const activeItemCount = isSearchActive
    ? searchQuery.data?.items.length
    : listQuery.data
      ? listItems.length
      : undefined;
  const hasMoreItems = !isSearchActive && Boolean(listQuery.hasNextPage);
  const breadcrumbs =
    selectedId === "my-files" && !isSearchActive
      ? (listQuery.data?.pages[0]?.breadcrumbs ?? [])
      : [];
  const isLoadingItems = isSearchActive ? searchQuery.isPending : listQuery.isPending;
  const activeError = isSearchActive ? searchQuery.error : listQuery.error;
  const scrollResetKey = `${selectedId}:${currentFolderId ?? "root"}:${sortBy}:${sortDir}:${debouncedSearch}`;

  const selection = useDriveSelection(activeItems);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const marqueeBoxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<DriveSearchInputHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const canUploadHere = selectedId === "my-files" && !isSearchActive;

  const { marqueeHandlers } = useMarqueeSelection({
    containerRef: canvasRef,
    marqueeBoxRef,
    selection,
    isEnabled:
      isNodeView && !isTouchOrCompact && activeItems.length > 0 && activeDragIds.length === 0,
  });

  const { isDragOver, dropzoneHandlers } = useDriveDropzone({
    isEnabled: canUploadHere && !isCoarsePointer,
    targetFolderId: currentFolderId,
    onError: (message) => {
      showToast({ type: "error", title: "Upload error", description: message });
    },
  });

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

  const isInternalDndEnabled = isNodeView && !isCopying && !isTouchOrCompact;
  const canDropOnSidebarMyFiles =
    isTrashView || selectedId !== "my-files" || isSearchActive || currentFolderId !== null;
  const suppressClickAfterDragRef = useRef(false);

  // If a desktop browser starts narrow and is resized wider later, load DnD on demand.
  useEffect(() => {
    if (!isTouchOrCompact) {
      void loadDriveDndRuntimeIfDesktop();
    }
  }, [isTouchOrCompact]);

  useEffect(() => {
    if (!isPhoneViewport || !isMobileSearchOpen) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isMobileSearchOpen, isPhoneViewport]);

  const handleListRetry = useCallback(() => {
    void (isSearchActive ? searchQuery.refetch() : listQuery.refetch());
  }, [isSearchActive, listQuery, searchQuery]);

  const handleListLoadMore = useCallback(() => {
    if (!isSearchActive && listQuery.hasNextPage && !listQuery.isFetchingNextPage) {
      void listQuery.fetchNextPage();
    }
  }, [isSearchActive, listQuery]);

  const activeDragNodes = useMemo(() => {
    if (activeDragIds.length === 0) return [] as NodeDto[];
    const idSet = new Set(activeDragIds);
    return activeItems.filter((item) => idSet.has(item.id));
  }, [activeDragIds, activeItems]);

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

  const sessionRedirectingRef = useRef(false);

  // Redirect cleanly to /login if the user's session was revoked or expired mid-session.
  useEffect(() => {
    if (
      !sessionRedirectingRef.current &&
      activeError instanceof ApiClientError &&
      activeError.status === 401
    ) {
      sessionRedirectingRef.current = true;
      setIsSettingsOpen(false);
      setIsMobileNavOpen(false);
      void queryClient.cancelQueries();
      useAuthStore.getState().setUser(null);
      queryClient.setQueryData(authKeys.me(), null);
      showToast({
        title: "Session expired",
        description: "Please sign in again to continue.",
        uniqueID: "auth-session-expired",
      });
      void navigate({ to: "/login", replace: true }).then(() => {
        queryClient.removeQueries({
          predicate: (query) => query.queryKey[0] !== "system" || query.queryKey[1] !== "status",
        });
      });
    }
  }, [activeError, navigate, showToast]);

  // Fall back to My Files root cleanly if a refreshed/bookmarked folder was deleted.
  useEffect(() => {
    if (
      currentFolderId &&
      listQuery.error instanceof ApiClientError &&
      listQuery.error.status === 404
    ) {
      showToast({
        title: "Folder not found",
        description: "Returned to My Files.",
        uniqueID: "drive-folder-missing",
      });
      void navigate({ to: "/drive", search: {}, replace: true });
    }
  }, [currentFolderId, listQuery.error, navigate, showToast]);

  const handleSelectDestination = (id: DriveDestinationId) => {
    void navigate({
      to: "/drive",
      search: id === "my-files" ? {} : { tab: id },
    });
    searchInputRef.current?.clear();
    setDebouncedSearch("");
    setIsMobileSearchOpen(false);
    setIsMobileNavOpen(false);
    selection.clearSelection();
  };

  const clearSelection = selection.clearSelection;

  const handleNavigateFolder = useCallback(
    (folderId: string | null) => {
      void navigate({
        to: "/drive",
        search: folderId ? { folder: folderId } : {},
      });
      searchInputRef.current?.clear();
      setDebouncedSearch("");
      clearSelection();
    },
    [clearSelection, navigate],
  );

  const handleOpenFile = useCallback(
    (file: NodeDto) => {
      void navigate({
        to: "/drive",
        search: (prev) => ({ ...prev, preview: file.id }),
      });
    },
    [navigate],
  );

  const handleSelectPreviewFile = useCallback(
    (file: NodeDto) => {
      void navigate({
        to: "/drive",
        search: (prev) => ({ ...prev, preview: file.id }),
        replace: true,
      });
    },
    [navigate],
  );

  const handleClosePreview = useCallback(() => {
    void navigate({
      to: "/drive",
      search: ({ preview: _omitted, ...rest }) => rest,
    });
  }, [navigate]);

  const handleOpenFolder = useCallback(
    (folder: NodeDto) => {
      handleNavigateFolder(folder.id);
    },
    [handleNavigateFolder],
  );

  const handleShareNode = useCallback((node: NodeDto) => {
    setSharingNodeId(node.id);
  }, []);

  const handleSortChange = (nextSortBy: NodeSortField, nextSortDir: SortDirection) => {
    setSort(nextSortBy, nextSortDir);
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

  const navigateToLoginAndClearCache = useCallback(() => {
    sessionRedirectingRef.current = true;
    setIsSettingsOpen(false);
    setIsMobileNavOpen(false);
    void navigate({ to: "/login", replace: true }).then(() => {
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "system" || query.queryKey[1] !== "status",
      });
    });
  }, [navigate]);

  const handleSignOut = () => {
    logout(undefined, {
      onSettled: () => {
        showToast({ title: "Signed out", uniqueID: "auth-logout-ok" });
        navigateToLoginAndClearCache();
      },
    });
  };

  const handleAccountDeleted = () => {
    showToast({
      title: "Account deleted",
      description: "Your account and all stored files have been permanently removed.",
      uniqueID: "settings-account-deleted",
    });
    navigateToLoginAndClearCache();
  };

  const handleCanvasClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest(KEEP_SELECTION_CLICK_SELECTOR)) {
      return;
    }
    if (selection.selectedCount > 0) {
      selection.clearSelection();
    } else {
      blurFocusedRowControl();
    }
  };

  const handleWorkspaceClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (suppressClickAfterDragRef.current) {
      event.stopPropagation();
      event.preventDefault();
      suppressClickAfterDragRef.current = false;
    }
  };

  const keyboardShortcutsProps = !isCoarsePointer
    ? {
        isEnabled: isNodeView && activeDragIds.length === 0,
        items: activeItems,
        selection,
        isTrashView,
        canCreateFolder: canUploadHere,
        canSearch: selectedId === "my-files",
        onOpenNode: (node: NodeDto) => {
          if (node.type === "FOLDER") {
            handleOpenFolder(node);
          } else {
            handleOpenFile(node);
          }
        },
        onRenameNode: (node: NodeDto) => setRenamingNode(node),
        onCopySelected: () => setFolderPickerMode("copy"),
        onMoveSelected: () => setFolderPickerMode("move"),
        onRequestTrash: handleRequestMoveSelectedToTrash,
        onRequestPermanentDelete: () => setDeletingNodes(selection.selectedNodes),
        onToggleStar: handleToggleStarSelected,
        onFocusSearch: () => {
          searchInputRef.current?.focus();
        },
        onCreateFolder: () => setIsCreateFolderOpen(true),
      }
    : null;

  const detailsPaneSharedProps = {
    onClose: () => setIsDetailsOpen(false),
    selectedNodes: isDetailsOpen ? selection.selectedNodes : EMPTY_SELECTED_NODES,
    destination: activeDestination,
    breadcrumbs,
    isSearchActive,
    isTrashView,
    isStarredView: selectedId === "starred",
    isMutating,
    isDownloading: false,
    onOpenNode: (node: NodeDto) => {
      if (node.type === "FOLDER") {
        handleOpenFolder(node);
      } else {
        handleOpenFile(node);
      }
    },
    onShare: (node: NodeDto) => setSharingNodeId(node.id),
    onDownload: () => void handleDownloadSelected(),
    onMoveTo: () => setFolderPickerMode("move"),
    onCopyTo: () => setFolderPickerMode("copy"),
    onToggleStar: handleToggleStarSelected,
    onRename: (node: NodeDto) => setRenamingNode(node),
    onMoveToTrash: handleRequestMoveSelectedToTrash,
    onRestore: handleRestoreSelected,
    onPermanentDelete: () => setDeletingNodes(selection.selectedNodes),
  };

  const maxTrailingBreadcrumbs = isPhoneViewport ? 1 : 2;
  const shouldCollapseBreadcrumbs = breadcrumbs.length > maxTrailingBreadcrumbs;
  const collapsedBreadcrumbs = shouldCollapseBreadcrumbs
    ? breadcrumbs.slice(0, breadcrumbs.length - maxTrailingBreadcrumbs)
    : [];
  const trailingBreadcrumbs = shouldCollapseBreadcrumbs
    ? breadcrumbs.slice(breadcrumbs.length - maxTrailingBreadcrumbs)
    : breadcrumbs;
  const collapsedBreadcrumbMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      collapsedBreadcrumbs.map((crumb) => ({
        label: crumb.name,
        onClick: () => handleNavigateFolder(crumb.id),
      })),
    [collapsedBreadcrumbs, handleNavigateFolder],
  );

  const sidebarSharedProps = {
    instanceName,
    accountDisplayName,
    isAdmin: currentUser?.role === "ADMIN",
    selectedId,
    onSelectDestination: handleSelectDestination,
    storageMeter,
    isLoggingOut,
    onOpenSettings: () => {
      setIsMobileNavOpen(false);
      setIsSettingsOpen(true);
    },
    onSignOut: () => {
      setIsMobileNavOpen(false);
      handleSignOut();
    },
    isDndEnabled: isInternalDndEnabled,
    canDropOnMyFiles: canDropOnSidebarMyFiles,
  };

  const desktopSidebarElement = !isCompactViewport ? (
    <Suspense fallback={null}>
      <LazyDriveSidebar {...sidebarSharedProps} isDrawerMode={false} />
    </Suspense>
  ) : undefined;

  return (
    <DriveDndProvider
      isEnabled={isInternalDndEnabled}
      activeDragNodes={activeDragNodes}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      {keyboardShortcutsProps && (
        <Suspense fallback={null}>
          <LazyDriveDesktopKeyboardShortcuts {...keyboardShortcutsProps} />
        </Suspense>
      )}
      <AppShell
        data-vexel-workspace-shell=""
        contentPadding={0}
        mobileNav={false}
        sideNav={desktopSidebarElement}
      >
        <VStack height="100%" width="100%" gap={0} onClickCapture={handleWorkspaceClickCapture}>
          <Layout
            height="fill"
            header={
              <LayoutHeader label="Workspace toolbar" padding={isPhoneViewport ? 3 : 4}>
                <VStack gap={isPhoneViewport ? 0 : 2} width="100%">
                  <HStack
                    data-vexel-toolbar-row=""
                    hAlign="between"
                    vAlign="center"
                    gap={2}
                    wrap="nowrap"
                    width="100%"
                  >
                    <HStack data-vexel-toolbar-lead="" vAlign="center" gap={2} wrap="nowrap">
                      {isCompactViewport && (
                        <IconButton
                          variant="ghost"
                          size="sm"
                          label="Open navigation menu"
                          icon={<Icon icon={MenuIcon} size="md" />}
                          onClick={() => {
                            setHasMountedMobileNav(true);
                            setIsMobileNavOpen(true);
                          }}
                        />
                      )}
                      {breadcrumbs.length > 0 ? (
                        <VStack data-vexel-drive-breadcrumbs="" gap={0}>
                          <Breadcrumbs
                            label="Folder path"
                            separator={<Icon icon={ChevronRightIcon} size="sm" color="secondary" />}
                          >
                            <BreadcrumbItem onClick={() => handleNavigateFolder(null)}>
                              <DroppableBreadcrumbTarget
                                dropId={DROP_ROOT_ID}
                                isDisabled={!isInternalDndEnabled}
                              >
                                My Files
                              </DroppableBreadcrumbTarget>
                            </BreadcrumbItem>
                            {shouldCollapseBreadcrumbs && (
                              <BreadcrumbItem>
                                <DropdownMenu
                                  renderTrigger={(triggerProps) => (
                                    <Button {...triggerProps} variant="ghost" size="sm" label="…" />
                                  )}
                                  placement="below"
                                  alignment="start"
                                  menuWidth={220}
                                  items={collapsedBreadcrumbMenuItems}
                                />
                              </BreadcrumbItem>
                            )}
                            {trailingBreadcrumbs.map((crumb, index) => {
                              const isLast = index === trailingBreadcrumbs.length - 1;
                              return (
                                <BreadcrumbItem
                                  key={crumb.id}
                                  isCurrent={isLast}
                                  onClick={
                                    isLast ? undefined : () => handleNavigateFolder(crumb.id)
                                  }
                                >
                                  {isLast ? (
                                    crumb.name
                                  ) : (
                                    <DroppableBreadcrumbTarget
                                      dropId={toDropFolderId(crumb.id)}
                                      isDisabled={!isInternalDndEnabled}
                                    >
                                      {crumb.name}
                                    </DroppableBreadcrumbTarget>
                                  )}
                                </BreadcrumbItem>
                              );
                            })}
                          </Breadcrumbs>
                        </VStack>
                      ) : (
                        <Heading level={1} maxLines={1}>
                          {activeDestination.label}
                        </Heading>
                      )}
                    </HStack>

                    <HStack data-vexel-toolbar-actions="" vAlign="center" gap={2} wrap="nowrap">
                      {selectedId === "my-files" &&
                        (isPhoneViewport ? (
                          <IconButton
                            variant={isMobileSearchOpen || isSearchActive ? "secondary" : "ghost"}
                            size="sm"
                            label={isMobileSearchOpen ? "Hide search" : "Search files"}
                            aria-pressed={isMobileSearchOpen}
                            icon={<Icon icon={SearchIcon} size="sm" />}
                            onClick={() => setIsMobileSearchOpen((prev) => !prev)}
                          />
                        ) : (
                          <DriveSearchInput
                            ref={searchInputRef}
                            width={220}
                            onDebouncedChange={setDebouncedSearch}
                          />
                        ))}
                      {isTrashView && (
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Empty trash"
                          icon={<Icon icon={TrashIcon} size="sm" />}
                          isDisabled={
                            listQuery.isFetching || Boolean(activeError) || isEmptyingTrash
                          }
                          onClick={handleRequestEmptyTrash}
                        />
                      )}
                      {selectedId === "my-files" && (
                        <CreateActionMenu
                          onCreateFolder={() => setIsCreateFolderOpen(true)}
                          onUploadFiles={() => fileInputRef.current?.click()}
                          onUploadFolder={() => folderInputRef.current?.click()}
                        />
                      )}
                    </HStack>
                  </HStack>

                  {isPhoneViewport && selectedId === "my-files" && (
                    <VStack
                      data-vexel-mobile-search-wrap=""
                      data-open={isMobileSearchOpen ? "true" : "false"}
                      aria-hidden={!isMobileSearchOpen || undefined}
                      width="100%"
                      gap={0}
                      {...(!isMobileSearchOpen ? { inert: true } : {})}
                    >
                      <VStack data-vexel-mobile-search-inner="" width="100%" gap={0}>
                        <HStack
                          data-vexel-mobile-search-bar=""
                          vAlign="center"
                          gap={2}
                          width="100%"
                        >
                          <DriveSearchInput
                            ref={searchInputRef}
                            width="100%"
                            dataAttrMobile
                            onDebouncedChange={setDebouncedSearch}
                            onEscape={() => setIsMobileSearchOpen(false)}
                          />
                          <IconButton
                            variant="ghost"
                            size="md"
                            label="Close search"
                            icon={<Icon icon={CloseIcon} size="sm" />}
                            onClick={() => {
                              searchInputRef.current?.clear();
                              setDebouncedSearch("");
                              setIsMobileSearchOpen(false);
                            }}
                          />
                        </HStack>
                      </VStack>
                    </VStack>
                  )}
                </VStack>
              </LayoutHeader>
            }
            content={
              <LayoutContent padding={isPhoneViewport ? 3 : 4} isScrollable={false}>
                {isNodeView ? (
                  <VStack
                    ref={canvasRef}
                    data-vexel-drive-canvas=""
                    data-vexel-drag-active={activeDragIds.length > 0 ? "true" : undefined}
                    gap={3}
                    height="100%"
                    onClick={handleCanvasClick}
                    {...marqueeHandlers}
                    {...dropzoneHandlers}
                  >
                    <VStack data-vexel-command-slot="" gap={0} width="100%">
                      {selection.selectedCount > 0 ? (
                        <DriveSelectionBar
                          selectedNodes={selection.selectedNodes}
                          isTrashView={isTrashView}
                          isStarredView={selectedId === "starred"}
                          isDownloading={false}
                          isMutating={isMutating}
                          isDetailsOpen={isDetailsOpen}
                          onToggleDetails={() => setIsDetailsOpen((prev) => !prev)}
                          onShare={() => {
                            const first = selection.selectedNodes[0];
                            if (first) setSharingNodeId(first.id);
                          }}
                          onDownload={() => void handleDownloadSelected()}
                          onMoveTo={() => setFolderPickerMode("move")}
                          onCopyTo={() => setFolderPickerMode("copy")}
                          onToggleStar={handleToggleStarSelected}
                          onRename={() => {
                            const first = selection.selectedNodes[0];
                            if (first) setRenamingNode(first);
                          }}
                          onMoveToTrash={handleRequestMoveSelectedToTrash}
                          onRestore={handleRestoreSelected}
                          onPermanentDelete={() => setDeletingNodes(selection.selectedNodes)}
                          onClearSelection={selection.clearSelection}
                        />
                      ) : (
                        <DriveViewBar
                          viewMode={viewMode}
                          onViewModeChange={setViewMode}
                          itemCount={activeItemCount ?? null}
                          hasMoreItems={hasMoreItems}
                          isRefreshing={
                            isSearchActive ? searchQuery.isFetching : listQuery.isFetching
                          }
                          onRefresh={() => {
                            void (isSearchActive ? searchQuery.refetch() : listQuery.refetch());
                          }}
                          isDetailsOpen={isDetailsOpen}
                          onToggleDetails={() => setIsDetailsOpen((prev) => !prev)}
                        />
                      )}
                    </VStack>
                    <VStack data-vexel-drive-viewport="" gap={0} width="100%">
                      <DriveFileList
                        items={activeItems}
                        isLoading={isLoadingItems}
                        error={activeError}
                        onRetry={handleListRetry}
                        isTrashView={isTrashView}
                        isSearchActive={isSearchActive}
                        searchQuery={debouncedSearch}
                        destination={activeDestination}
                        sortBy={sortBy}
                        sortDir={sortDir}
                        onSortChange={handleSortChange}
                        viewMode={viewMode}
                        selection={selection}
                        onOpenFolder={handleOpenFolder}
                        onOpenFile={handleOpenFile}
                        onShareNode={handleShareNode}
                        isDndEnabled={isInternalDndEnabled}
                        activeDragIds={activeDragIds}
                        hasNextPage={hasMoreItems}
                        isFetchingNextPage={!isSearchActive && listQuery.isFetchingNextPage}
                        onLoadMore={handleListLoadMore}
                        scrollResetKey={scrollResetKey}
                      />
                    </VStack>
                    <VStack ref={marqueeBoxRef} data-vexel-marquee-box="" aria-hidden="true" />
                  </VStack>
                ) : (
                  <Suspense fallback={null}>
                    <LazySharedLinksView
                      destination={activeDestination}
                      onGoToMyFiles={() => handleSelectDestination("my-files")}
                      onNavigateFolder={handleNavigateFolder}
                    />
                  </Suspense>
                )}
              </LayoutContent>
            }
            end={
              isNodeView && !isNarrowDetailsViewport && hasMountedDetails ? (
                <Suspense fallback={null}>
                  <LazyDriveDetailsDockedPanel isOpen={isDetailsOpen} {...detailsPaneSharedProps} />
                </Suspense>
              ) : undefined
            }
            footer={
              isPhoneViewport ? (
                <DriveMobileBottomNav
                  selectedId={selectedId}
                  onSelectDestination={handleSelectDestination}
                />
              ) : undefined
            }
          />
        </VStack>
        {isCompactViewport && hasMountedMobileNav && (
          <Suspense fallback={null}>
            <LazyDriveMobileNavDrawer
              {...sidebarSharedProps}
              isOpen={isMobileNavOpen}
              onOpenChange={setIsMobileNavOpen}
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
              onOpenChange={setIsCreateFolderOpen}
              parentId={currentFolderId}
            />
          </Suspense>
        )}
        {hasMountedRename && (
          <Suspense fallback={null}>
            <LazyRenameNodeDialog node={renamingNode} onClose={() => setRenamingNode(null)} />
          </Suspense>
        )}
        {hasMountedShare && (
          <Suspense fallback={null}>
            <LazyShareDialog node={sharingNode} onClose={() => setSharingNodeId(null)} />
          </Suspense>
        )}
        {hasMountedSettings && (
          <Suspense fallback={null}>
            <LazyWorkspaceSettingsDialog
              isOpen={isSettingsOpen}
              onOpenChange={setIsSettingsOpen}
              user={currentUser}
              storageMeter={storageMeter}
              isLoggingOut={isLoggingOut}
              onSignOut={handleSignOut}
              onAccountDeleted={handleAccountDeleted}
            />
          </Suspense>
        )}
        {hasMountedPicker && (
          <Suspense fallback={null}>
            <LazyFolderPickerDialog
              mode={folderPickerMode}
              selectedNodes={selection.selectedNodes}
              initialFolderId={currentFolderId}
              isPending={folderPickerMode === "copy" && isCopying}
              onClose={() => setFolderPickerMode(null)}
              onConfirm={handleConfirmFolderPicker}
            />
          </Suspense>
        )}
        {hasMountedPreview && (
          <Suspense fallback={null}>
            <LazyFilePreviewModal
              node={previewNode}
              siblingFiles={previewableFiles}
              onSelectNode={handleSelectPreviewFile}
              onClose={handleClosePreview}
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
              isPending={false}
              onCancel={() => setTrashingNodes([])}
              onConfirm={handleConfirmMoveToTrash}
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
              isPending={false}
              onCancel={() => setDeletingNodes([])}
              onConfirm={handleConfirmPermanentDelete}
            />
            <LazyConfirmDeleteDialog
              isOpen={isEmptyTrashConfirmOpen}
              title="Empty Trash?"
              description="All items in Trash will be permanently deleted and cannot be recovered."
              confirmLabel="Empty trash"
              isPending={false}
              onCancel={() => setIsEmptyTrashConfirmOpen(false)}
              onConfirm={handleConfirmEmptyTrash}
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
          onChange={handleFilesSelected}
          aria-hidden="true"
          tabIndex={-1}
        />
        <input
          ref={folderInputRef}
          data-vexel-hidden-input=""
          type="file"
          multiple
          webkitdirectory=""
          onChange={handleFolderSelected}
          aria-hidden="true"
          tabIndex={-1}
        />
      </AppShell>
    </DriveDndProvider>
  );
}

import { AppShell } from "@astryxdesign/core/AppShell";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { Layout, LayoutContent } from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  DEFAULT_USER_QUOTA_BYTES,
  type NodeDto,
  type NodeSortField,
  type SortDirection,
} from "@vexel/shared/core";
import {
  type MouseEvent,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { MobileCreateFab } from "../../components/MobileCreateFab";
import { PullToRefreshSurface } from "../../components/PullToRefreshSurface";
import { ApiClientError } from "../../lib/api-client";
import {
  canPopPreviewEntry,
  resolveDriveTabNavigation,
  useMobileExitGuard,
  useSafeHistoryBack,
} from "../../lib/history-navigation";
import { authKeys, cleanupSessionCaches, useLogout, useMe } from "../../lib/queries/auth.queries";
import { useInfiniteNodesList, useNodesSearch } from "../../lib/queries/nodes.queries";
import { useSystemStatus, useSystemStorage } from "../../lib/queries/system.queries";
import { queryClient } from "../../lib/query-client";
import { useAppToast } from "../../lib/toast";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../lib/use-dialog-auto-focus";
import { useAuthStore } from "../../stores/auth.store";
import { useDownloadStore } from "../../stores/download.store";
import { useUploadStore } from "../../stores/upload.store";
import { useViewStore } from "../../stores/view.store";
import { DriveWorkspaceOverlays } from "./DriveWorkspaceOverlays";
import { DriveContextMenu, isEditableContextTarget } from "./browser/DriveContextMenu";
import { DriveDndProvider, loadDriveDndRuntimeIfDesktop } from "./browser/DriveDndPrimitives";
import { DriveFileList } from "./browser/DriveFileList";
import { DriveSelectionBar } from "./browser/DriveSelectionBar";
import { DriveViewBar } from "./browser/DriveViewBar";
import { buildDriveContextMenuItems } from "./browser/context-menu-items";
import { blurFocusedRowControl, useDriveSelection } from "./browser/use-drive-selection";
import { useMarqueeSelection } from "./browser/use-marquee-selection";
import { flattenUniqueNodes } from "./browser/virtual-layout";
import { DriveMobileBottomNav } from "./layout/DriveMobileBottomNav";
import type { DriveSearchInputHandle } from "./layout/DriveSearchInput";
import { DriveToolbarHeader } from "./layout/DriveToolbarHeader";
import { DRIVE_DESTINATIONS, type DriveDestinationId } from "./layout/drive-destinations";
import { loadDriveSidebarIfDesktop, useDriveSidebarComponent } from "./layout/drive-sidebar-loader";
import { resolveStorageMeter } from "./layout/storage-meter";
import { useDriveDropzone } from "./uploads/use-drive-dropzone";
import { useDriveActions } from "./use-drive-actions";

const LazyDriveDesktopKeyboardShortcuts = lazy(() =>
  import("./browser/DriveDesktopKeyboardShortcuts").then((mod) => ({
    default: mod.DriveDesktopKeyboardShortcuts,
  })),
);
const LazyDriveDetailsDockedPanel = lazy(() =>
  import("./browser/DriveDetailsPane").then((mod) => ({ default: mod.DriveDetailsDockedPanel })),
);
const LazySharedLinksView = lazy(() =>
  import("../share/SharedLinksView").then((mod) => ({ default: mod.SharedLinksView })),
);

const EMPTY_SELECTED_NODES: readonly NodeDto[] = [];

const KEEP_SELECTION_CLICK_SELECTOR =
  '[data-vexel-node-row], [data-vexel-selection-bar], [data-vexel-view-bar], [data-vexel-details-pane], [data-vexel-upload-tray], [data-vexel-mobile-fab], thead, button, a, input, label, [role="checkbox"], [role="menu"], [role="dialog"]';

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
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [hasMountedDetails, setHasMountedDetails] = useState(false);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const hasUploadTasks = useUploadStore((s) => s.tasks.length > 0);
  const hasDownloadTasks = useDownloadStore((s) => s.tasks.length > 0);
  const hasActiveTransfers = hasUploadTasks || hasDownloadTasks;
  const hasUnfinishedUploads = useUploadStore((s) =>
    s.tasks.some(
      (task) => task.status === "uploading" || task.status === "queued" || task.status === "paused",
    ),
  );
  const hasUnfinishedDownloads = useDownloadStore((s) =>
    s.tasks.some((task) => task.status === "preparing" || task.status === "downloading"),
  );
  const hasUnfinishedTransfers = hasUnfinishedUploads || hasUnfinishedDownloads;
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const isCompactViewport = useMediaQuery("(max-width: 1023px)");
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const isTouchOrCompact = isCoarsePointer || isCompactViewport;
  const isNarrowDetailsViewport = useMediaQuery("(max-width: 1024px)");

  const navigate = useNavigate();
  const { locationState, canGoBack, popCurrentEntry } = useSafeHistoryBack();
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

  const exitTitleId = useId();
  const exitDescId = useId();
  const { isExitConfirmOpen, handleStayInApp, handleConfirmLeave, bypassExitGuard } =
    useMobileExitGuard({
      enabled: Boolean(currentUser) && isCoarsePointer,
      isAtRoot: selectedId === "my-files" && currentFolderId === null && !search.preview,
      onToastPressBackAgain: () => {
        showToast({
          title: `Press Back again to leave ${instanceName}`,
          description: hasUnfinishedTransfers
            ? "Transfers in progress will be cancelled."
            : undefined,
          uniqueID: "drive-exit-back-again",
        });
      },
      onBeforeConfirmedLeave: () => {
        if (hasUnfinishedUploads) {
          void import("./uploads/upload-engine")
            .then((mod) => mod.abortActiveUploadsOnPageHide())
            .catch(() => undefined);
        }
      },
    });
  const stayButtonRef = useDialogAutoFocus<HTMLButtonElement>(isExitConfirmOpen);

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

  const listQuery = useInfiniteNodesList(
    listParams,
    Boolean(currentUser) && isNodeView && !isSearchActive,
  );
  const searchQuery = useNodesSearch(debouncedSearch, Boolean(currentUser) && isSearchActive);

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
      !isTrashView && search.preview
        ? (previewableFiles.find((item) => item.id === search.preview) ?? null)
        : null,
    [isTrashView, previewableFiles, search.preview],
  );
  const sharingNode = useMemo(
    () => (sharingNodeId ? (activeItems.find((item) => item.id === sharingNodeId) ?? null) : null),
    [activeItems, sharingNodeId],
  );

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
  const activeFolderName = breadcrumbs[breadcrumbs.length - 1]?.name ?? null;
  useEffect(() => {
    const sectionTitle = isSearchActive
      ? `Search: ${debouncedSearch}`
      : (activeFolderName ?? activeDestination.label);
    document.title = `${sectionTitle} | ${instanceName}`;
  }, [activeDestination.label, activeFolderName, debouncedSearch, instanceName, isSearchActive]);
  const isLoadingItems = isSearchActive ? searchQuery.isPending : listQuery.isPending;
  const activeError = isSearchActive ? searchQuery.error : listQuery.error;
  const scrollResetKey = `${selectedId}:${currentFolderId ?? "root"}:${sortBy}:${sortDir}:${debouncedSearch}`;

  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const handleScrollToIndex = useCallback((index: number) => {
    scrollToIndexRef.current?.(index);
  }, []);

  const selection = useDriveSelection(activeItems, { onScrollToIndex: handleScrollToIndex });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const marqueeBoxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<DriveSearchInputHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const canUploadHere = selectedId === "my-files" && !isSearchActive;

  const actions = useDriveActions({
    selectedId,
    currentFolderId,
    isSearchActive,
    activeItems,
    breadcrumbs,
    selection,
  });

  const { marqueeHandlers } = useMarqueeSelection({
    containerRef: canvasRef,
    marqueeBoxRef,
    selection,
    isEnabled:
      isNodeView &&
      !isTouchOrCompact &&
      activeItems.length > 0 &&
      actions.activeDragIds.length === 0,
  });

  const { isDragOver, dropzoneHandlers } = useDriveDropzone({
    isEnabled: canUploadHere && !isCoarsePointer,
    targetFolderId: currentFolderId,
    onError: (message) => {
      showToast({ type: "error", title: "Upload error", description: message });
    },
    onNotice: (title, description) => {
      showToast({ title, description });
    },
  });

  const isInternalDndEnabled = isNodeView && !actions.isMutating && !isTouchOrCompact;
  const canDropOnSidebarMyFiles =
    isTrashView || selectedId !== "my-files" || isSearchActive || currentFolderId !== null;

  // If a desktop browser starts narrow and is resized wider later, load desktop Sidebar & DnD on demand.
  const DesktopSidebarComponent = useDriveSidebarComponent();
  useEffect(() => {
    if (!isCompactViewport) {
      void loadDriveSidebarIfDesktop();
    }
  }, [isCompactViewport]);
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

  const sessionRedirectingRef = useRef(false);

  // Redirect cleanly to /login if the user's session was revoked or expired mid-session.
  useEffect(() => {
    if (
      !sessionRedirectingRef.current &&
      activeError instanceof ApiClientError &&
      activeError.status === 401
    ) {
      sessionRedirectingRef.current = true;
      bypassExitGuard();
      setIsSettingsOpen(false);
      setIsMobileNavOpen(false);
      cleanupSessionCaches();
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
  }, [activeError, bypassExitGuard, navigate, showToast]);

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
    const plan = resolveDriveTabNavigation({
      currentTab: selectedId,
      nextTab: id,
      currentFolderId,
      isSearchActive,
      tabOrigin: locationState?.vexelTabOrigin,
      canGoBack,
    });
    if (plan.kind === "pop") {
      popCurrentEntry();
    } else if (plan.kind === "push") {
      void navigate({
        to: "/drive",
        search: plan.search,
        ...(plan.state ? { state: plan.state } : {}),
      });
    } else if (plan.kind === "replace") {
      void navigate({
        to: "/drive",
        search: plan.search,
        replace: true,
        ...(plan.state ? { state: plan.state } : {}),
      });
    }
    searchInputRef.current?.clear();
    setDebouncedSearch("");
    setIsMobileSearchOpen(false);
    setIsMobileNavOpen(false);
    selection.clearSelection();
  };

  const clearSelection = selection.clearSelection;

  // Clear stale selection and close location-bound dialogs whenever switching tabs,
  // folders (including browser Back/Forward), or entering/exiting Search.
  const prevSelectionScopeRef = useRef(`${selectedId}:${isSearchActive}`);
  useEffect(() => {
    const scope = `${selectedId}:${isSearchActive}`;
    if (prevSelectionScopeRef.current !== scope) {
      prevSelectionScopeRef.current = scope;
      clearSelection();
    }
  }, [clearSelection, isSearchActive, selectedId]);

  const prevLocationScopeRef = useRef(`${selectedId}:${currentFolderId ?? "root"}`);
  const closeFolderPicker = actions.closeFolderPicker;
  const setTrashingNodes = actions.setTrashingNodes;
  const setDeletingNodes = actions.setDeletingNodes;
  const setIsEmptyTrashConfirmOpen = actions.setIsEmptyTrashConfirmOpen;
  useEffect(() => {
    const locationKey = `${selectedId}:${currentFolderId ?? "root"}`;
    if (prevLocationScopeRef.current !== locationKey) {
      prevLocationScopeRef.current = locationKey;
      setIsCreateFolderOpen(false);
      setRenamingNode(null);
      setSharingNodeId(null);
      closeFolderPicker();
      setTrashingNodes([]);
      setDeletingNodes([]);
      setIsEmptyTrashConfirmOpen(false);
    }
  }, [
    closeFolderPicker,
    currentFolderId,
    selectedId,
    setDeletingNodes,
    setIsEmptyTrashConfirmOpen,
    setTrashingNodes,
  ]);

  // Clean orphaned `?preview=<id>` URL parameters (e.g., Trash/Shared tabs or file moved/deleted)
  // while avoiding prematurely stripping bookmarked page-2+ items before pagination completes.
  const activePreviewIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previewId = search.preview;
    if (!previewId) {
      activePreviewIdRef.current = null;
      return;
    }
    if (previewNode) {
      activePreviewIdRef.current = previewNode.id;
      return;
    }
    if (isTrashView || !isNodeView) {
      activePreviewIdRef.current = null;
      void navigate({
        to: "/drive",
        search: ({ preview: _omitted, ...rest }) => rest,
        replace: true,
      });
      return;
    }
    if (!isLoadingItems && !listQuery.isFetchingNextPage && !activeError) {
      const wasViewingThisFile = activePreviewIdRef.current === previewId;
      if (!wasViewingThisFile && hasMoreItems) {
        return;
      }
      activePreviewIdRef.current = null;
      void navigate({
        to: "/drive",
        search: ({ preview: _omitted, ...rest }) => rest,
        replace: true,
      });
      if (wasViewingThisFile) {
        showToast({
          title: "File no longer available",
          description: "This file was moved or deleted.",
          uniqueID: "drive-preview-missing",
        });
      }
    }
  }, [
    activeError,
    hasMoreItems,
    isLoadingItems,
    isNodeView,
    isTrashView,
    listQuery.isFetchingNextPage,
    navigate,
    previewNode,
    search.preview,
    showToast,
  ]);

  const handleNavigateFolder = useCallback(
    (folderId: string | null) => {
      if (selectedId === "my-files" && currentFolderId === folderId && !isSearchActive) {
        return;
      }
      void navigate({
        to: "/drive",
        search: folderId ? { folder: folderId } : {},
      });
      searchInputRef.current?.clear();
      setDebouncedSearch("");
      clearSelection();
    },
    [clearSelection, currentFolderId, isSearchActive, navigate, selectedId],
  );

  const handleOpenFile = useCallback(
    (file: NodeDto) => {
      if (search.preview) {
        void navigate({
          to: "/drive",
          search: (prev) => ({ ...prev, preview: file.id }),
          replace: true,
          state: true,
          resetScroll: false,
        });
        return;
      }
      void navigate({
        to: "/drive",
        search: (prev) => ({ ...prev, preview: file.id }),
        state: { vexelPreviewPushed: true },
        resetScroll: false,
      });
    },
    [navigate, search.preview],
  );

  const handleSelectPreviewFile = useCallback(
    (file: NodeDto) => {
      void navigate({
        to: "/drive",
        search: (prev) => ({ ...prev, preview: file.id }),
        replace: true,
        state: true,
        resetScroll: false,
      });
    },
    [navigate],
  );

  const handleClosePreview = useCallback(() => {
    if (!search.preview) return;
    if (canPopPreviewEntry(locationState, canGoBack)) {
      popCurrentEntry();
      return;
    }
    void navigate({
      to: "/drive",
      search: ({ preview: _omitted, ...rest }) => rest,
      replace: true,
      resetScroll: false,
    });
  }, [canGoBack, locationState, navigate, popCurrentEntry, search.preview]);

  const handleOpenFolder = useCallback(
    (folder: NodeDto) => {
      handleNavigateFolder(folder.id);
    },
    [handleNavigateFolder],
  );

  const handleShareNode = useCallback((node: NodeDto) => {
    setSharingNodeId(node.id);
  }, []);

  const handleSortChange = useCallback(
    (nextSortBy: NodeSortField, nextSortDir: SortDirection) => {
      setSort(nextSortBy, nextSortDir);
    },
    [setSort],
  );

  const navigateToLoginAndClearCache = useCallback(() => {
    sessionRedirectingRef.current = true;
    bypassExitGuard();
    setIsSettingsOpen(false);
    setIsMobileNavOpen(false);
    void navigate({ to: "/login", replace: true }).then(() => {
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "system" || query.queryKey[1] !== "status",
      });
    });
  }, [bypassExitGuard, navigate]);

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

  const handleRefreshActiveView = useCallback(() => {
    void (isSearchActive ? searchQuery.refetch() : listQuery.refetch());
  }, [isSearchActive, listQuery, searchQuery]);

  const keyboardShortcutsProps = !isCoarsePointer
    ? {
        isEnabled: isNodeView && actions.activeDragIds.length === 0,
        items: activeItems,
        selection,
        isTrashView,
        canCreateFolder: canUploadHere,
        canSearch: selectedId === "my-files",
        canDelete: selectedId !== "starred",
        canDownload: !isTrashView,
        onScrollToIndex: handleScrollToIndex,
        canDownloadCurrentFolder:
          selectedId === "my-files" &&
          !isSearchActive &&
          currentFolderId !== null &&
          !isLoadingItems &&
          !activeError &&
          activeItems.length > 0,
        onOpenNode: (node: NodeDto) => {
          if (node.type === "FOLDER") {
            handleOpenFolder(node);
          } else {
            handleOpenFile(node);
          }
        },
        onDownload: () => {
          if (isTrashView) return;
          if (selection.selectedCount > 0) {
            void actions.handleDownloadSelected();
            return;
          }
          if (selectedId === "my-files" && !isSearchActive && currentFolderId !== null) {
            const folderName = breadcrumbs[breadcrumbs.length - 1]?.name ?? "Folder";
            void actions.handleDownloadFolder(currentFolderId, folderName);
          }
        },
        onRenameNode: (node: NodeDto) => setRenamingNode(node),
        onCopySelected: () => actions.openFolderPicker("copy"),
        onMoveSelected: () => actions.openFolderPicker("move"),
        onRequestTrash: actions.handleRequestMoveSelectedToTrash,
        onRequestPermanentDelete: () => actions.setDeletingNodes(selection.selectedNodes),
        onToggleStar: actions.handleToggleStarSelected,
        onFocusSearch: () => {
          searchInputRef.current?.focus();
        },
        onCreateFolder: () => setIsCreateFolderOpen(true),
        onRefresh: handleRefreshActiveView,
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
    isMutating: actions.isMutating,
    onOpenNode: (node: NodeDto) => {
      if (node.type === "FOLDER") {
        handleOpenFolder(node);
      } else {
        handleOpenFile(node);
      }
    },
    onShare: (node: NodeDto) => setSharingNodeId(node.id),
    onDownload: () => void actions.handleDownloadSelected(),
    onMoveTo: () => actions.openFolderPicker("move"),
    onCopyTo: () => actions.openFolderPicker("copy"),
    onToggleStar: actions.handleToggleStarSelected,
    onRename: (node: NodeDto) => setRenamingNode(node),
    onMoveToTrash: actions.handleRequestMoveSelectedToTrash,
    onRestore: actions.handleRestoreSelected,
    onPermanentDelete: () => actions.setDeletingNodes(selection.selectedNodes),
  };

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

  const desktopSidebarElement =
    !isCompactViewport && DesktopSidebarComponent ? (
      <DesktopSidebarComponent {...sidebarSharedProps} isDrawerMode={false} />
    ) : undefined;

  return (
    <DriveDndProvider
      isEnabled={isInternalDndEnabled}
      activeDragNodes={actions.activeDragNodes}
      onDragStart={actions.handleDragStart}
      onDragEnd={actions.handleDragEnd}
      onDragCancel={actions.handleDragCancel}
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
        <VStack
          height="100%"
          width="100%"
          gap={0}
          onClickCapture={actions.handleWorkspaceClickCapture}
        >
          <Layout
            height="fill"
            header={
              <DriveToolbarHeader
                isPhoneViewport={isPhoneViewport}
                isCompactViewport={isCompactViewport}
                selectedId={selectedId}
                activeDestination={activeDestination}
                breadcrumbs={breadcrumbs}
                isInternalDndEnabled={isInternalDndEnabled}
                isTrashView={isTrashView}
                isSearchActive={isSearchActive}
                searchQueryValue={debouncedSearch}
                isMobileSearchOpen={isMobileSearchOpen}
                isEmptyTrashDisabled={
                  listQuery.isFetching || Boolean(activeError) || actions.isEmptyingTrash
                }
                searchInputRef={searchInputRef}
                onOpenMobileNav={() => setIsMobileNavOpen(true)}
                onNavigateFolder={handleNavigateFolder}
                onDebouncedSearchChange={setDebouncedSearch}
                onToggleMobileSearch={() => setIsMobileSearchOpen((prev) => !prev)}
                onCloseMobileSearch={() => setIsMobileSearchOpen(false)}
                onClearAndCloseMobileSearch={() => {
                  searchInputRef.current?.clear();
                  setDebouncedSearch("");
                  setIsMobileSearchOpen(false);
                }}
                onRequestEmptyTrash={actions.handleRequestEmptyTrash}
                onCreateFolder={() => setIsCreateFolderOpen(true)}
                onUploadFiles={() => fileInputRef.current?.click()}
                onUploadFolder={() => folderInputRef.current?.click()}
              />
            }
            content={
              <LayoutContent
                padding={isPhoneViewport ? 3 : 4}
                isScrollable={false}
                onContextMenu={(event) => {
                  if (!isEditableContextTarget(event.target)) {
                    event.preventDefault();
                  }
                }}
              >
                {isNodeView ? (
                  <VStack
                    ref={canvasRef}
                    data-vexel-drive-canvas=""
                    data-vexel-drag-active={actions.activeDragIds.length > 0 ? "true" : undefined}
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
                          isMutating={actions.isMutating}
                          isAllLoadedSelected={selection.isAllSelected}
                          hasMoreItems={hasMoreItems}
                          isDetailsOpen={isDetailsOpen}
                          onToggleDetails={() => setIsDetailsOpen((prev) => !prev)}
                          onShare={() => {
                            const first = selection.selectedNodes[0];
                            if (first) setSharingNodeId(first.id);
                          }}
                          onDownload={() => void actions.handleDownloadSelected()}
                          onMoveTo={() => actions.openFolderPicker("move")}
                          onCopyTo={() => actions.openFolderPicker("copy")}
                          onToggleStar={actions.handleToggleStarSelected}
                          onRename={() => {
                            const first = selection.selectedNodes[0];
                            if (first) setRenamingNode(first);
                          }}
                          onMoveToTrash={actions.handleRequestMoveSelectedToTrash}
                          onRestore={actions.handleRestoreSelected}
                          onPermanentDelete={() =>
                            actions.setDeletingNodes(selection.selectedNodes)
                          }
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
                          onRefresh={handleRefreshActiveView}
                          isDetailsOpen={isDetailsOpen}
                          onToggleDetails={() => setIsDetailsOpen((prev) => !prev)}
                        />
                      )}
                    </VStack>
                    <PullToRefreshSurface
                      isEnabled={isCoarsePointer || isPhoneViewport}
                      isRefreshing={isSearchActive ? searchQuery.isFetching : listQuery.isFetching}
                      onRefresh={() =>
                        isSearchActive ? searchQuery.refetch() : listQuery.refetch()
                      }
                    >
                      <DriveContextMenu
                        selection={selection}
                        isDisabled={actions.activeDragIds.length > 0}
                        getItems={(targetKind) =>
                          buildDriveContextMenuItems({
                            targetKind,
                            selectedNodes: selection.selectedNodes,
                            isTrashView,
                            isStarredView: selectedId === "starred",
                            canUploadHere,
                            isTrashEmpty: activeItems.length === 0,
                            isMutating: actions.isMutating,
                            isRefreshing: isSearchActive
                              ? searchQuery.isFetching
                              : listQuery.isFetching,
                            onOpenNode: (node) => {
                              if (node.type === "FOLDER") {
                                handleOpenFolder(node);
                              } else {
                                handleOpenFile(node);
                              }
                            },
                            onShare: (node) => setSharingNodeId(node.id),
                            onDownload: () => void actions.handleDownloadSelected(),
                            onMoveTo: () => actions.openFolderPicker("move"),
                            onCopyTo: () => actions.openFolderPicker("copy"),
                            onRename: (node) => setRenamingNode(node),
                            onToggleStar: actions.handleToggleStarSelected,
                            onShowDetails: () => setIsDetailsOpen(true),
                            onMoveToTrash: actions.handleRequestMoveSelectedToTrash,
                            onRestore: actions.handleRestoreSelected,
                            onPermanentDelete: () =>
                              actions.setDeletingNodes(selection.selectedNodes),
                            onCreateFolder: () => setIsCreateFolderOpen(true),
                            onUploadFiles: () => fileInputRef.current?.click(),
                            onUploadFolder: () => folderInputRef.current?.click(),
                            onEmptyTrash: actions.handleRequestEmptyTrash,
                            onRefresh: handleRefreshActiveView,
                          })
                        }
                      >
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
                          activeDragIds={actions.activeDragIds}
                          hasNextPage={hasMoreItems}
                          isFetchingNextPage={!isSearchActive && listQuery.isFetchingNextPage}
                          onLoadMore={handleListLoadMore}
                          scrollResetKey={scrollResetKey}
                          scrollToIndexRef={scrollToIndexRef}
                        />
                      </DriveContextMenu>
                    </PullToRefreshSurface>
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
        {isPhoneViewport && canUploadHere && (
          <MobileCreateFab
            onCreateFolder={() => setIsCreateFolderOpen(true)}
            onUploadFiles={() => fileInputRef.current?.click()}
            onUploadFolder={() => folderInputRef.current?.click()}
            hasBottomNav
            hasActiveTransfers={hasActiveTransfers}
            resetKey={`${selectedId}:${currentFolderId ?? "root"}:${isMobileNavOpen}:${isSettingsOpen}:${isDetailsOpen}:${previewNode?.id ?? ""}`}
          />
        )}
        <DriveWorkspaceOverlays
          isCompactViewport={isCompactViewport}
          isCoarsePointer={isCoarsePointer}
          isNodeView={isNodeView}
          isDragOver={isDragOver}
          hasActiveTransfers={hasActiveTransfers}
          currentFolderId={currentFolderId}
          currentUser={currentUser}
          storageMeter={storageMeter}
          isLoggingOut={isLoggingOut}
          selectedNodes={selection.selectedNodes}
          previewableFiles={previewableFiles}
          sidebarSharedProps={sidebarSharedProps}
          detailsPaneSharedProps={detailsPaneSharedProps}
          isDetailsOpen={isDetailsOpen}
          hasMountedDetails={hasMountedDetails}
          isMobileNavOpen={isMobileNavOpen}
          onMobileNavOpenChange={setIsMobileNavOpen}
          isCreateFolderOpen={isCreateFolderOpen}
          onCreateFolderOpenChange={setIsCreateFolderOpen}
          renamingNode={renamingNode}
          onCloseRename={() => setRenamingNode(null)}
          sharingNode={sharingNode}
          onCloseShare={() => setSharingNodeId(null)}
          isSettingsOpen={isSettingsOpen}
          onSettingsOpenChange={setIsSettingsOpen}
          onSignOut={handleSignOut}
          onAccountDeleted={handleAccountDeleted}
          folderPickerMode={actions.folderPickerMode}
          pickerTargets={actions.pickerTargets}
          pickerInitialFolderId={
            selectedId === "my-files" && !isSearchActive ? currentFolderId : null
          }
          isPickerPending={actions.isCopying || actions.isMoving}
          onCloseFolderPicker={actions.closeFolderPicker}
          onConfirmFolderPicker={actions.handleConfirmFolderPicker}
          previewNode={previewNode}
          onSelectPreviewFile={handleSelectPreviewFile}
          onClosePreview={handleClosePreview}
          trashingNodes={actions.trashingNodes}
          isMovingToTrash={actions.isMovingToTrash}
          onCancelTrash={() => actions.setTrashingNodes([])}
          onConfirmTrash={actions.handleConfirmMoveToTrash}
          deletingNodes={actions.deletingNodes}
          isDeletingPermanently={actions.isDeletingPermanently}
          onCancelPermanentDelete={() => actions.setDeletingNodes([])}
          onConfirmPermanentDelete={actions.handleConfirmPermanentDelete}
          isEmptyTrashConfirmOpen={actions.isEmptyTrashConfirmOpen}
          isEmptyingTrash={actions.isEmptyingTrash}
          onCancelEmptyTrash={() => actions.setIsEmptyTrashConfirmOpen(false)}
          onConfirmEmptyTrash={actions.handleConfirmEmptyTrash}
          fileInputRef={fileInputRef}
          folderInputRef={folderInputRef}
          onFilesSelected={actions.handleFilesSelected}
          onFolderSelected={actions.handleFolderSelected}
        />
        <Dialog
          isOpen={isExitConfirmOpen}
          onOpenChange={(open) => {
            if (!open) handleStayInApp();
          }}
          role="alertdialog"
          purpose="info"
          width={360}
          padding={4}
          aria-labelledby={exitTitleId}
          aria-describedby={exitDescId}
        >
          <VStack gap={4} width="100%">
            <VStack gap={2} width="100%">
              <Heading id={exitTitleId} level={2}>
                Leave {instanceName}?
              </Heading>
              {hasUnfinishedTransfers ? (
                <Banner
                  id={exitDescId}
                  status="warning"
                  title="Transfers in progress"
                  description={
                    hasUnfinishedUploads && hasUnfinishedDownloads
                      ? "Uploads and downloads are still running. Leaving now will stop them."
                      : hasUnfinishedUploads
                        ? "Uploads are still in progress. Leaving now will cancel them."
                        : "Downloads are still in progress. Leaving now will stop them."
                  }
                />
              ) : (
                <Text id={exitDescId} type="body" color="secondary">
                  You stay signed in and can return to your files anytime.
                </Text>
              )}
            </VStack>
            <HStack
              gap={2}
              hAlign="end"
              wrap="wrap"
              width="100%"
              onKeyDown={handleDialogActionsKeyDown}
            >
              <Button
                variant={hasUnfinishedTransfers ? "destructive" : "secondary"}
                label={hasUnfinishedTransfers ? "Leave anyway" : "Leave"}
                onClick={handleConfirmLeave}
              />
              <Button
                ref={stayButtonRef}
                variant="primary"
                label="Stay"
                onClick={handleStayInApp}
              />
            </HStack>
          </VStack>
        </Dialog>
      </AppShell>
    </DriveDndProvider>
  );
}

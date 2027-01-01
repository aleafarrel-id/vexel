import { Badge } from "@astryxdesign/core/Badge";
import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  type NodeDto,
  type NodeSortField,
  type SharePublicInfoDto,
  type SortDirection,
  formatBytes,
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
import { DriveContextMenu, isEditableContextTarget } from "../drive/browser/DriveContextMenu";
import { buildPublicShareContextMenuItems } from "../drive/browser/context-menu-items";
import "../../styles/features/share-workspace.css";
import { MobileCreateFab } from "../../components/MobileCreateFab";
import { NodePreview } from "../../components/NodePreview";
import { PullToRefreshSurface } from "../../components/PullToRefreshSurface";
import { ApiClientError } from "../../lib/api-client";
import { canPopPreviewEntry, useSafeHistoryBack } from "../../lib/history-navigation";
import {
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  FolderSolidIcon,
  PlusIcon,
  UploadIcon,
} from "../../lib/icons";
import {
  downloadPublicShareArchive,
  getPublicShareDownloadUrl,
  publicShareKeys,
  useDeletePublicShareNode,
  usePublicShareNodes,
} from "../../lib/queries/public-share.queries";
import { useAppToast } from "../../lib/toast";
import { useDownloadStore } from "../../stores/download.store";
import { useUploadStore } from "../../stores/upload.store";
import { useViewStore } from "../../stores/view.store";
import { DriveFileList } from "../drive/browser/DriveFileList";
import { DriveViewBar } from "../drive/browser/DriveViewBar";
import { blurFocusedRowControl, useDriveSelection } from "../drive/browser/use-drive-selection";
import { useMarqueeSelection } from "../drive/browser/use-marquee-selection";
import { ConfirmDeleteDialog } from "../drive/dialogs/DriveDialogs";
import { triggerBrowserFileDownload } from "../drive/downloads/trigger-download";
import { type DriveDestination, formatNodeDate } from "../drive/layout/drive-destinations";
import { DriveDropOverlay } from "../drive/uploads/DriveDropOverlay";
import { enqueueFileUploads } from "../drive/uploads/upload-engine";
import { useDriveDropzone } from "../drive/uploads/use-drive-dropzone";
import { formatShareDate } from "../share/share-form";
import { GuestSelectionBar } from "./GuestSelectionBar";
import { GuestCreateFolderDialog, GuestRenameDialog } from "./PublicShareDialogs";
import { sortGuestNodes } from "./public-share-helpers";

const LazyFilePreviewModal = lazy(() =>
  import("../preview/FilePreviewModal").then((mod) => ({ default: mod.FilePreviewModal })),
);
const LazyDriveDesktopKeyboardShortcuts = lazy(() =>
  import("../drive/browser/DriveDesktopKeyboardShortcuts").then((mod) => ({
    default: mod.DriveDesktopKeyboardShortcuts,
  })),
);
const NOOP = () => undefined;
const LazyUploadQueueCard = lazy(() =>
  import("../drive/uploads/UploadQueueCard").then((mod) => ({ default: mod.UploadQueueCard })),
);

const GUEST_DESTINATION: DriveDestination = {
  id: "shared",
  label: "Shared folder",
  icon: FolderIcon,
  activeIcon: FolderSolidIcon,
  emptyTitle: "This folder is empty",
  emptyDescription: "No files have been added to this folder yet.",
  illustrationSrc: "/folder-empty-state.svg",
};

const KEEP_SELECTION_CLICK_SELECTOR =
  '[data-vexel-node-row], [data-vexel-selection-bar], [data-vexel-view-bar], [data-vexel-upload-tray], [data-vexel-mobile-fab], thead, button, a, input, label, [role="checkbox"], [role="menu"], [role="dialog"]';

export interface PublicShareWorkspaceProps {
  readonly token: string;
  readonly info: SharePublicInfoDto;
}

export function PublicShareWorkspace({ token, info }: PublicShareWorkspaceProps) {
  const search = useSearch({ from: "/s/$token" });
  const navigate = useNavigate();
  const { locationState, canGoBack, popCurrentEntry } = useSafeHistoryBack();
  const queryClient = useQueryClient();
  const showToast = useAppToast();

  const currentFolderId: string | null = info.type === "FOLDER" ? (search.folder ?? null) : null;
  const isEditor = info.type === "FOLDER" && info.permission === "EDITOR";

  const viewMode = useViewStore((s) => s.viewMode);
  const setViewMode = useViewStore((s) => s.setViewMode);
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const [sortBy, setSortBy] = useState<NodeSortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [isCreateFolderOpen, setIsCreateFolderOpen] = useState(false);
  const [renamingNode, setRenamingNode] = useState<NodeDto | null>(null);
  const [deletingNodes, setDeletingNodes] = useState<readonly NodeDto[]>([]);
  const [hasMountedPreview, setHasMountedPreview] = useState(false);
  const hasUploadTasks = useUploadStore((s) => s.tasks.length > 0);
  const hasDownloadTasks = useDownloadStore((s) => s.tasks.length > 0);
  const hasActiveTransfers = hasUploadTasks || hasDownloadTasks;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const marqueeBoxRef = useRef<HTMLDivElement | null>(null);
  const scrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const guestDeleteSubmittingRef = useRef(false);
  const activePreviewIdRef = useRef<string | null>(null);

  const handleScrollToIndex = useCallback((index: number) => {
    scrollToIndexRef.current?.(index);
  }, []);

  const nodesQuery = usePublicShareNodes(token, currentFolderId, true);
  const { mutate: deleteGuestNodes, isPending: isDeletingGuestNodes } =
    useDeletePublicShareNode(token);

  useEffect(() => {
    const err = nodesQuery.error;
    if (!(err instanceof ApiClientError)) return;
    if (
      err.code === "SHARE_PASSWORD_REQUIRED" ||
      err.code === "SHARE_EXPIRED" ||
      err.code === "SHARE_NOT_FOUND"
    ) {
      void queryClient.invalidateQueries({ queryKey: publicShareKeys.info(token) });
      return;
    }
    if (currentFolderId && (err.status === 404 || err.code === "NODE_OUT_OF_SHARE_SCOPE")) {
      void navigate({ to: "/s/$token", params: { token }, search: {}, replace: true });
    }
  }, [currentFolderId, navigate, nodesQuery.error, queryClient, token]);

  const sortedItems = useMemo(
    () => sortGuestNodes(nodesQuery.data?.items ?? [], sortBy, sortDir),
    [nodesQuery.data?.items, sortBy, sortDir],
  );
  const breadcrumbs = nodesQuery.data?.breadcrumbs ?? [];
  const sharedSingleFile = info.type === "FILE" ? (sortedItems[0] ?? null) : null;

  const previewableFiles = useMemo(
    () => sortedItems.filter((item) => item.type === "FILE"),
    [sortedItems],
  );
  const previewNode = useMemo(() => {
    if (!search.preview) return null;
    return previewableFiles.find((item) => item.id === search.preview) ?? null;
  }, [previewableFiles, search.preview]);

  useEffect(() => {
    if (previewNode !== null && !hasMountedPreview) {
      setHasMountedPreview(true);
    }
  }, [hasMountedPreview, previewNode]);

  // Close folder-bound guest dialogs on folder navigation (including browser Back/Forward).
  const prevFolderRef = useRef(currentFolderId);
  useEffect(() => {
    if (prevFolderRef.current !== currentFolderId) {
      prevFolderRef.current = currentFolderId;
      setIsCreateFolderOpen(false);
      setRenamingNode(null);
      setDeletingNodes([]);
    }
  }, [currentFolderId]);

  // Clean orphaned `?preview=<id>` URL parameters if the shared file was removed.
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
    if (!nodesQuery.isPending && !nodesQuery.isError) {
      const wasViewingThisFile = activePreviewIdRef.current === previewId;
      activePreviewIdRef.current = null;
      void navigate({
        to: "/s/$token",
        params: { token },
        search: ({ preview: _omitted, ...rest }) => rest,
        replace: true,
      });
      if (wasViewingThisFile) {
        showToast({
          title: "File no longer available",
          description: "This file was removed from the shared folder.",
          uniqueID: "guest-preview-missing",
        });
      }
    }
  }, [
    navigate,
    nodesQuery.isError,
    nodesQuery.isPending,
    previewNode,
    search.preview,
    showToast,
    token,
  ]);

  const canSelectItems = info.allowDownload || isEditor;
  const selection = useDriveSelection(sortedItems, {
    isEnabled: canSelectItems,
    onScrollToIndex: handleScrollToIndex,
  });
  const { marqueeHandlers } = useMarqueeSelection({
    containerRef: canvasRef,
    marqueeBoxRef,
    selection,
    isEnabled:
      canSelectItems &&
      info.type === "FOLDER" &&
      !isPhoneViewport &&
      !isCoarsePointer &&
      sortedItems.length > 0 &&
      !previewNode &&
      !isCreateFolderOpen &&
      !renamingNode &&
      deletingNodes.length === 0,
  });

  const { isDragOver, dropzoneHandlers } = useDriveDropzone({
    isEnabled: info.type === "FOLDER" && isEditor && !isCoarsePointer,
    targetFolderId: currentFolderId,
    shareToken: token,
    onError: (message) => {
      showToast({ type: "error", title: "Upload error", description: message });
    },
    onNotice: (title, description) => {
      showToast({ title, description });
    },
  });

  const handleNavigateFolder = (folderId: string | null) => {
    if (currentFolderId === folderId) return;
    void navigate({
      to: "/s/$token",
      params: { token },
      search: folderId ? { folder: folderId } : {},
    });
    selection.clearSelection();
  };

  const handleOpenFile = (file: NodeDto) => {
    if (search.preview) {
      void navigate({
        to: "/s/$token",
        params: { token },
        search: (prev) => ({ ...prev, preview: file.id }),
        replace: true,
        state: true,
        resetScroll: false,
      });
      return;
    }
    void navigate({
      to: "/s/$token",
      params: { token },
      search: (prev) => ({ ...prev, preview: file.id }),
      state: { vexelPreviewPushed: true },
      resetScroll: false,
    });
  };

  const handleSelectPreviewFile = (file: NodeDto) => {
    void navigate({
      to: "/s/$token",
      params: { token },
      search: (prev) => ({ ...prev, preview: file.id }),
      replace: true,
      state: true,
      resetScroll: false,
    });
  };

  const handleClosePreview = () => {
    if (!search.preview) return;
    if (canPopPreviewEntry(locationState, canGoBack)) {
      popCurrentEntry();
      return;
    }
    void navigate({
      to: "/s/$token",
      params: { token },
      search: ({ preview: _omitted, ...rest }) => rest,
      replace: true,
      resetScroll: false,
    });
  };

  const downloadArchiveWithToast = async (
    nodeIds: readonly string[] | undefined,
    displayLabel: string,
  ) => {
    try {
      await downloadPublicShareArchive(token, nodeIds, displayLabel);
    } catch (err) {
      showToast({
        type: "error",
        title: "Unable to download",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDownloadTargets = async (targets?: readonly NodeDto[]) => {
    if (!info.allowDownload) return;
    if (targets && targets.length === 1 && targets[0]?.type === "FILE") {
      triggerBrowserFileDownload(getPublicShareDownloadUrl(token, targets[0].id));
      return;
    }

    if (!targets || targets.length === 0) {
      if (currentFolderId) {
        const folderLabel = currentCrumb?.name ?? info.name;
        await downloadArchiveWithToast([currentFolderId], `${folderLabel}.zip`);
        return;
      }
      await downloadArchiveWithToast(undefined, `${info.name}.zip`);
      return;
    }

    const displayLabel =
      targets.length === 1 && targets[0] ? `${targets[0].name}.zip` : `${targets.length} items.zip`;

    await downloadArchiveWithToast(
      targets.map((item) => item.id),
      displayLabel,
    );
  };

  const handleFilesSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selectedFiles.length === 0) return;
    enqueueFileUploads(
      selectedFiles.map((file) => ({
        file,
        parentId: currentFolderId,
        shareToken: token,
      })),
    );
  };

  const handleConfirmDelete = () => {
    if (deletingNodes.length === 0 || guestDeleteSubmittingRef.current) return;
    const targets = deletingNodes;
    guestDeleteSubmittingRef.current = true;
    deleteGuestNodes(
      { nodeIds: targets.map((node) => node.id), skipOptimistic: true },
      {
        onSuccess: () => {
          setDeletingNodes([]);
          selection.clearSelection();
          showToast({
            title:
              targets.length === 1
                ? `Removed "${targets[0]?.name}"`
                : `Removed ${targets.length} items`,
            uniqueID: "guest-delete-batch",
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
          guestDeleteSubmittingRef.current = false;
        },
      },
    );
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

  const createMenuItems = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "New folder",
        icon: <FolderGlyph size="sm" />,
        onClick: () => setIsCreateFolderOpen(true),
      },
      { type: "divider" },
      {
        label: "Upload files",
        icon: UploadIcon,
        onClick: () => fileInputRef.current?.click(),
      },
    ],
    [],
  );

  const rootCrumb = breadcrumbs[0] ?? null;
  const currentCrumb =
    breadcrumbs.length > 1 ? (breadcrumbs[breadcrumbs.length - 1] ?? null) : null;
  const middleCrumbs = breadcrumbs.length > 2 ? breadcrumbs.slice(1, -1) : [];
  const collapsedBreadcrumbMenuItems: DropdownMenuOption[] = middleCrumbs.map((crumb) => ({
    label: crumb.name,
    icon: FolderIcon,
    onClick: () => handleNavigateFolder(crumb.id),
  }));

  const shareBreadcrumbOrTitle =
    info.type === "FOLDER" && rootCrumb && currentCrumb ? (
      <VStack data-vexel-drive-breadcrumbs="" gap={0} width="100%">
        <Breadcrumbs
          label="Shared folder path"
          separator={<Icon icon={ChevronRightIcon} size="sm" color="secondary" />}
        >
          <BreadcrumbItem onClick={() => handleNavigateFolder(null)}>
            {rootCrumb.name}
          </BreadcrumbItem>
          {middleCrumbs.length > 0 && (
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
          <BreadcrumbItem isCurrent>{currentCrumb.name}</BreadcrumbItem>
        </Breadcrumbs>
      </VStack>
    ) : (
      <VStack data-vexel-truncate-wrap="" gap={0} width="100%">
        <Heading level={1} maxLines={1}>
          {info.name}
        </Heading>
      </VStack>
    );

  const shareActions = (
    <HStack data-vexel-toolbar-actions="" vAlign="center" gap={2} wrap="nowrap">
      {info.allowDownload && info.type === "FOLDER" && (
        <Button
          variant={isEditor ? "secondary" : "primary"}
          size="sm"
          label="Download all"
          icon={<Icon icon={DownloadIcon} size="sm" />}
          isDisabled={nodesQuery.isPending || sortedItems.length === 0}
          onClick={() => void handleDownloadTargets()}
        />
      )}
      {info.allowDownload && info.type === "FILE" && sharedSingleFile && (
        <Button
          variant="primary"
          size="sm"
          label="Download"
          icon={<Icon icon={DownloadIcon} size="sm" />}
          onClick={() =>
            triggerBrowserFileDownload(getPublicShareDownloadUrl(token, sharedSingleFile.id))
          }
        />
      )}
      {isEditor && !isPhoneViewport && (
        <DropdownMenu
          renderTrigger={(triggerProps) => (
            <Button
              {...triggerProps}
              variant="primary"
              size="sm"
              label="New"
              icon={<Icon icon={PlusIcon} size="sm" />}
            />
          )}
          placement="below"
          alignment="end"
          menuWidth={180}
          items={createMenuItems}
        />
      )}
    </HStack>
  );

  useEffect(() => {
    document.title = `${info.name} | Vexel`;
  }, [info.name]);

  const isKeyboardNavEnabled =
    !isPhoneViewport &&
    (info.type === "FOLDER" ||
      (info.type === "FILE" && info.allowDownload && Boolean(sharedSingleFile))) &&
    !previewNode &&
    !isCreateFolderOpen &&
    !renamingNode &&
    deletingNodes.length === 0;

  return (
    <VStack data-vexel-public-share-shell="" width="100%" gap={0}>
      {isKeyboardNavEnabled && (
        <Suspense fallback={null}>
          <LazyDriveDesktopKeyboardShortcuts
            isEnabled={isKeyboardNavEnabled}
            items={info.type === "FOLDER" ? sortedItems : []}
            selection={selection}
            isTrashView={false}
            canCreateFolder={info.type === "FOLDER" && isEditor}
            canSearch={false}
            canNavigateSelection={canSelectItems}
            canDownload={info.allowDownload}
            canDownloadCurrentFolder={
              info.allowDownload &&
              (info.type === "FOLDER"
                ? !nodesQuery.isPending && !nodesQuery.isError && sortedItems.length > 0
                : Boolean(sharedSingleFile))
            }
            canCopyMove={false}
            canRename={info.type === "FOLDER" && isEditor}
            canDelete={info.type === "FOLDER" && isEditor}
            canStar={false}
            onScrollToIndex={handleScrollToIndex}
            onOpenNode={(node) => {
              if (node.type === "FOLDER") {
                handleNavigateFolder(node.id);
              } else {
                handleOpenFile(node);
              }
            }}
            onDownload={() => {
              if (!info.allowDownload) return;
              if (info.type === "FILE") {
                if (sharedSingleFile) {
                  triggerBrowserFileDownload(getPublicShareDownloadUrl(token, sharedSingleFile.id));
                }
                return;
              }
              if (selection.selectedCount > 0) {
                void handleDownloadTargets(selection.selectedNodes);
                return;
              }
              void handleDownloadTargets();
            }}
            onRenameNode={
              info.type === "FOLDER" && isEditor ? (node) => setRenamingNode(node) : NOOP
            }
            onCopySelected={NOOP}
            onMoveSelected={NOOP}
            onRequestTrash={
              info.type === "FOLDER" && isEditor
                ? () => setDeletingNodes(selection.selectedNodes)
                : NOOP
            }
            onRequestPermanentDelete={NOOP}
            onToggleStar={NOOP}
            onFocusSearch={NOOP}
            onCreateFolder={
              info.type === "FOLDER" && isEditor ? () => setIsCreateFolderOpen(true) : NOOP
            }
            onRefresh={() => void nodesQuery.refetch()}
          />
        </Suspense>
      )}
      <Link href="#vexel-main-content" data-vexel-skip-link="">
        Skip to content
      </Link>
      <Layout
        height="fill"
        header={
          <LayoutHeader label="Shared workspace" padding={isPhoneViewport ? 3 : 4}>
            {isPhoneViewport ? (
              <VStack gap={2} width="100%">
                <HStack hAlign="between" vAlign="center" gap={2} wrap="nowrap" width="100%">
                  <HStack vAlign="center" gap={2} wrap="nowrap">
                    <img src="/vexel-logo.svg" alt="Vexel" width={26} height={26} />
                    <Badge variant="neutral" label={isEditor ? "Can edit" : "Can view"} />
                  </HStack>
                  {shareActions}
                </HStack>
                <HStack vAlign="center" gap={2} wrap="nowrap" width="100%">
                  {shareBreadcrumbOrTitle}
                </HStack>
                {info.expiresAt !== null && (
                  <Text type="supporting" size="xsm" hasTabularNumbers>
                    Ends {formatShareDate(info.expiresAt)}
                  </Text>
                )}
              </VStack>
            ) : (
              <HStack hAlign="between" vAlign="center" gap={3} wrap="nowrap" width="100%">
                <HStack data-vexel-public-share-title="" vAlign="center" gap={3} wrap="nowrap">
                  <img src="/vexel-logo.svg" alt="Vexel" width={28} height={28} />
                  {shareBreadcrumbOrTitle}
                  <HStack data-vexel-toolbar-actions="" vAlign="center" gap={1.5} wrap="nowrap">
                    <Badge variant="neutral" label={isEditor ? "Can edit" : "Can view"} />
                    {info.expiresAt !== null && (
                      <Text type="supporting" size="xsm" hasTabularNumbers>
                        Ends {formatShareDate(info.expiresAt)}
                      </Text>
                    )}
                  </HStack>
                </HStack>
                {shareActions}
              </HStack>
            )}
          </LayoutHeader>
        }
        content={
          <LayoutContent
            id="vexel-main-content"
            tabIndex={-1}
            padding={4}
            isScrollable={false}
            onContextMenu={(event) => {
              if (!isEditableContextTarget(event.target)) {
                event.preventDefault();
              }
            }}
          >
            {info.type === "FILE" ? (
              <Center axis="both" height="100%" width="100%" padding={4}>
                {sharedSingleFile ? (
                  <Card data-vexel-share-file-card="" variant="default" padding={6} width="100%">
                    <VStack hAlign="center" gap={4} width="100%">
                      <NodePreview node={sharedSingleFile} size="lg" />
                      <VStack data-vexel-truncate-wrap="" hAlign="center" gap={1} width="100%">
                        <Heading level={2} maxLines={1}>
                          {sharedSingleFile.name}
                        </Heading>
                        <Text type="supporting" hasTabularNumbers>
                          {formatBytes(sharedSingleFile.size)} ·{" "}
                          {formatNodeDate(sharedSingleFile.updatedAt)}
                        </Text>
                      </VStack>
                      <HStack vAlign="center" hAlign="center" gap={2} wrap="wrap">
                        <Button
                          variant="primary"
                          label="Open preview"
                          onClick={() => handleOpenFile(sharedSingleFile)}
                        />
                        {info.allowDownload && (
                          <Button
                            variant="secondary"
                            label="Download"
                            icon={<Icon icon={DownloadIcon} size="sm" />}
                            onClick={() =>
                              triggerBrowserFileDownload(
                                getPublicShareDownloadUrl(token, sharedSingleFile.id),
                              )
                            }
                          />
                        )}
                      </HStack>
                    </VStack>
                  </Card>
                ) : (
                  <Text type="supporting">
                    {nodesQuery.isPending ? "Loading file…" : "File details unavailable."}
                  </Text>
                )}
              </Center>
            ) : (
              <VStack
                ref={canvasRef}
                data-vexel-drive-canvas=""
                gap={3}
                height="100%"
                onClick={handleCanvasClick}
                {...marqueeHandlers}
                {...dropzoneHandlers}
              >
                <VStack data-vexel-command-slot="" gap={0} width="100%">
                  {selection.selectedCount > 0 && (info.allowDownload || isEditor) ? (
                    <GuestSelectionBar
                      selectedNodes={selection.selectedNodes}
                      allowDownload={info.allowDownload}
                      isEditor={isEditor}
                      isDeleting={isDeletingGuestNodes}
                      onDownload={() => void handleDownloadTargets(selection.selectedNodes)}
                      onRename={() => {
                        const first = selection.selectedNodes[0];
                        if (first) setRenamingNode(first);
                      }}
                      onDelete={() => setDeletingNodes(selection.selectedNodes)}
                      onClearSelection={selection.clearSelection}
                    />
                  ) : (
                    <DriveViewBar
                      viewMode={viewMode}
                      onViewModeChange={setViewMode}
                      itemCount={nodesQuery.data ? sortedItems.length : null}
                      hasMoreItems={false}
                      isRefreshing={nodesQuery.isFetching}
                      onRefresh={() => void nodesQuery.refetch()}
                    />
                  )}
                </VStack>

                <PullToRefreshSurface
                  isEnabled={isCoarsePointer || isPhoneViewport}
                  isRefreshing={nodesQuery.isFetching}
                  onRefresh={() => nodesQuery.refetch()}
                >
                  <DriveContextMenu
                    selection={selection}
                    isSelectionEnabled={canSelectItems}
                    getItems={(targetKind, targetNodeId) => {
                      const contextNodes =
                        selection.selectedNodes.length > 0
                          ? selection.selectedNodes
                          : targetNodeId
                            ? sortedItems.filter((item) => item.id === targetNodeId)
                            : [];
                      return buildPublicShareContextMenuItems({
                        targetKind,
                        selectedNodes: contextNodes,
                        allowDownload: info.allowDownload,
                        isEditor,
                        isRefreshing: nodesQuery.isFetching,
                        onOpenNode: (node) => {
                          if (node.type === "FOLDER") {
                            handleNavigateFolder(node.id);
                          } else {
                            handleOpenFile(node);
                          }
                        },
                        onDownload: () => void handleDownloadTargets(contextNodes),
                        onRename: (node) => setRenamingNode(node),
                        onDelete: () => setDeletingNodes(contextNodes),
                        onCreateFolder: () => setIsCreateFolderOpen(true),
                        onUploadFiles: () => fileInputRef.current?.click(),
                        onRefresh: () => void nodesQuery.refetch(),
                      });
                    }}
                  >
                    <DriveFileList
                      items={sortedItems}
                      isLoading={nodesQuery.isPending}
                      error={nodesQuery.error}
                      onRetry={() => void nodesQuery.refetch()}
                      isTrashView={false}
                      isSelectionEnabled={canSelectItems}
                      showSharingColumn={false}
                      isSearchActive={false}
                      searchQuery=""
                      destination={GUEST_DESTINATION}
                      sortBy={sortBy}
                      sortDir={sortDir}
                      onSortChange={(nextSortBy, nextSortDir) => {
                        setSortBy(nextSortBy);
                        setSortDir(nextSortDir);
                      }}
                      viewMode={viewMode}
                      selection={selection}
                      onOpenFolder={(folder) => handleNavigateFolder(folder.id)}
                      onOpenFile={handleOpenFile}
                      scrollResetKey={`${token}:${currentFolderId ?? "root"}:${sortBy}:${sortDir}`}
                      scrollToIndexRef={scrollToIndexRef}
                    />
                  </DriveContextMenu>
                </PullToRefreshSurface>
                {canSelectItems && (
                  <VStack ref={marqueeBoxRef} data-vexel-marquee-box="" aria-hidden="true" />
                )}
                {!isCoarsePointer && isDragOver && <DriveDropOverlay isVisible={isDragOver} />}
              </VStack>
            )}
          </LayoutContent>
        }
      />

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

      {isEditor && (
        <>
          <GuestCreateFolderDialog
            token={token}
            isOpen={isCreateFolderOpen}
            onOpenChange={setIsCreateFolderOpen}
            parentId={currentFolderId}
          />
          <GuestRenameDialog
            token={token}
            node={renamingNode}
            onClose={() => setRenamingNode(null)}
          />
          <ConfirmDeleteDialog
            isOpen={deletingNodes.length > 0}
            title={
              deletingNodes.length === 1 ? "Delete item?" : `Delete ${deletingNodes.length} items?`
            }
            description={
              deletingNodes.length === 1
                ? `"${deletingNodes[0]?.name}" will be moved to the owner's Trash.`
                : `${deletingNodes.length} selected items will be moved to the owner's Trash.`
            }
            confirmLabel="Delete"
            isPending={isDeletingGuestNodes}
            onCancel={() => setDeletingNodes([])}
            onConfirm={handleConfirmDelete}
          />
          <input
            ref={fileInputRef}
            data-vexel-hidden-input=""
            type="file"
            multiple
            onChange={handleFilesSelected}
            aria-hidden="true"
            tabIndex={-1}
          />
        </>
      )}

      {isEditor && isPhoneViewport && info.type === "FOLDER" && (
        <MobileCreateFab
          onCreateFolder={() => setIsCreateFolderOpen(true)}
          onUploadFiles={() => fileInputRef.current?.click()}
          hasBottomNav={false}
          hasActiveTransfers={hasActiveTransfers}
          resetKey={`${currentFolderId ?? "root"}:${previewNode?.id ?? ""}`}
        />
      )}

      {hasActiveTransfers && (
        <Suspense fallback={null}>
          <LazyUploadQueueCard />
        </Suspense>
      )}
    </VStack>
  );
}

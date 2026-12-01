import { AppShell } from "@astryxdesign/core/AppShell";
import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useNavigate } from "@tanstack/react-router";
import {
  DEFAULT_USER_QUOTA_BYTES,
  type NodeDto,
  type NodeSortField,
  type SortDirection,
} from "@vexel/shared";
import { type ChangeEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { EmptyIllustration } from "../../components/EmptyIllustration";
import {
  ChevronRightIcon,
  FolderIcon,
  FolderSolidIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from "../../lib/icons";
import { useLogout, useMe } from "../../lib/queries/auth.queries";
import {
  downloadNodesArchive,
  getNodeDownloadUrl,
  useEmptyTrash,
  useNodesList,
  useNodesSearch,
  usePermanentlyDeleteNodes,
  useRestoreNodes,
  useToggleStarNode,
  useTrashNodes,
} from "../../lib/queries/nodes.queries";
import { useSystemStatus, useSystemStorage } from "../../lib/queries/system.queries";
import { useAppToast } from "../../lib/toast";
import { useAuthStore } from "../../stores/auth.store";
import { useViewStore } from "../../stores/view.store";
import { ConfirmDeleteDialog, CreateFolderDialog, RenameNodeDialog } from "./DriveDialogs";
import { DriveDropOverlay } from "./DriveDropOverlay";
import { DriveFileList } from "./DriveFileList";
import { DriveSelectionBar } from "./DriveSelectionBar";
import { DriveSidebar } from "./DriveSidebar";
import { DriveViewBar } from "./DriveViewBar";
import { UploadQueueCard } from "./UploadQueueCard";
import { DRIVE_DESTINATIONS, type DriveDestinationId } from "./drive-destinations";
import { resolveStorageMeter } from "./storage-meter";
import { enqueueFileUploads, enqueueStructuredUpload } from "./upload-engine";
import { useDriveDropzone } from "./use-drive-dropzone";
import { useDriveSelection } from "./use-drive-selection";
import { useMarqueeSelection } from "./use-marquee-selection";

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
        icon: <Icon icon={FolderSolidIcon} color="yellow" size="sm" />,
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

const KEEP_SELECTION_CLICK_SELECTOR =
  '[data-vexel-node-row], [data-vexel-selection-bar], [data-vexel-view-bar], [data-vexel-upload-tray], thead, button, a, input, label, [role="checkbox"], [role="menu"], [role="dialog"]';

/**
 * Authenticated Drive workspace orchestrating sidebar navigation,
 * folder browsing, sorting, selection command bar, and storage capacity.
 */
export function DriveWorkspaceShell() {
  const [selectedId, setSelectedId] = useState<DriveDestinationId>("my-files");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<NodeSortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const viewMode = useViewStore((s) => s.viewMode);
  const setViewMode = useViewStore((s) => s.setViewMode);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [isCreateFolderOpen, setIsCreateFolderOpen] = useState(false);
  const [renamingNode, setRenamingNode] = useState<NodeDto | null>(null);
  const [deletingNodes, setDeletingNodes] = useState<readonly NodeDto[]>([]);
  const [isEmptyTrashConfirmOpen, setIsEmptyTrashConfirmOpen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const navigate = useNavigate();
  const showToast = useAppToast();

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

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
      }),
    [usedBytes, quotaBytes, systemStorage?.disk],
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

  const listQuery = useNodesList(listParams, isNodeView && !isSearchActive);
  const searchQuery = useNodesSearch(debouncedSearch, isSearchActive);

  const activeItems = useMemo(
    () => (isSearchActive ? (searchQuery.data?.items ?? []) : (listQuery.data?.items ?? [])),
    [isSearchActive, listQuery.data?.items, searchQuery.data?.items],
  );
  const breadcrumbs =
    selectedId === "my-files" && !isSearchActive ? (listQuery.data?.breadcrumbs ?? []) : [];
  const isLoadingItems = isSearchActive ? searchQuery.isPending : listQuery.isPending;
  const activeError = isSearchActive ? searchQuery.error : listQuery.error;

  const selection = useDriveSelection(activeItems);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const marqueeBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const canUploadHere = selectedId === "my-files" && !isSearchActive;
  const uploadTargetLabel =
    breadcrumbs.length > 0 ? (breadcrumbs[breadcrumbs.length - 1]?.name ?? "My Files") : "My Files";

  const { marqueeHandlers } = useMarqueeSelection({
    containerRef: canvasRef,
    marqueeBoxRef,
    selection,
    isEnabled: isNodeView && activeItems.length > 0,
  });

  const { isDragOver, dropzoneHandlers } = useDriveDropzone({
    isEnabled: canUploadHere,
    targetFolderId: currentFolderId,
    onError: (message) => {
      showToast({ type: "error", title: "Upload error", description: message });
    },
  });

  const handleFilesSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selectedFiles.length === 0) return;
    enqueueFileUploads(selectedFiles.map((file) => ({ file, parentId: currentFolderId })));
  };

  const handleFolderSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selectedFiles.length === 0) return;
    void enqueueStructuredUpload(
      selectedFiles.map((file) => ({ file, relativePath: file.webkitRelativePath })),
      currentFolderId,
    ).catch((err) => {
      showToast({
        type: "error",
        title: "Folder upload failed",
        description: err instanceof Error ? err.message : undefined,
      });
    });
  };

  const { mutateAsync: toggleStarAsync, isPending: isTogglingStar } = useToggleStarNode();
  const { mutate: trashNodes, isPending: isTrashing } = useTrashNodes();
  const { mutate: restoreNodes, isPending: isRestoring } = useRestoreNodes();
  const { mutate: permanentlyDelete, isPending: isDeletingPermanently } =
    usePermanentlyDeleteNodes();
  const { mutate: emptyTrash, isPending: isEmptyingTrash } = useEmptyTrash();

  const isMutating = isTogglingStar || isTrashing || isRestoring || isDeletingPermanently;

  const notifyPreview = useMemo(
    () => (title: string, description: string, uniqueID: string) => {
      showToast({ title, description, uniqueID });
    },
    [showToast],
  );

  const handleSelectDestination = (id: DriveDestinationId) => {
    setSelectedId(id);
    setCurrentFolderId(null);
    setSearchInput("");
    setDebouncedSearch("");
    selection.clearSelection();
  };

  const handleOpenFolder = (folder: NodeDto) => {
    setSelectedId("my-files");
    setCurrentFolderId(folder.id);
    setSearchInput("");
    setDebouncedSearch("");
    selection.clearSelection();
  };

  const handleSortChange = (nextSortBy: NodeSortField, nextSortDir: SortDirection) => {
    setSortBy(nextSortBy);
    setSortDir(nextSortDir);
  };

  const handleDownloadSelected = async () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;

    if (targets.length === 1 && targets[0]?.type === "FILE") {
      window.location.assign(getNodeDownloadUrl(targets[0].id));
      return;
    }

    setIsDownloading(true);
    try {
      await downloadNodesArchive(targets.map((node) => node.id));
    } catch (err) {
      showToast({
        type: "error",
        title: "Unable to download",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setIsDownloading(false);
    }
  };

  const handleToggleStarSelected = async () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;
    const nextStarred = !targets.every((node) => node.isStarred);
    try {
      await Promise.all(
        targets.map((node) => toggleStarAsync({ id: node.id, isStarred: nextStarred })),
      );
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
    } catch (err) {
      showToast({
        type: "error",
        title: "Unable to update star",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleMoveSelectedToTrash = () => {
    const targets = selection.selectedNodes;
    if (targets.length === 0) return;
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
          selection.clearSelection();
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
          selection.clearSelection();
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
          setDeletingNodes([]);
          selection.clearSelection();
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

  const handleConfirmEmptyTrash = () => {
    emptyTrash(undefined, {
      onSuccess: ({ deletedCount }) => {
        showToast({
          title:
            deletedCount === 1
              ? "Deleted 1 item permanently"
              : `Deleted ${deletedCount} items permanently`,
          uniqueID: "drive-trash-emptied",
        });
        setIsEmptyTrashConfirmOpen(false);
        selection.clearSelection();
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

  const handleSignOut = () => {
    logout(undefined, {
      onSettled: () => {
        showToast({ title: "Signed out", uniqueID: "auth-logout-ok" });
        void navigate({ to: "/login", replace: true });
      },
    });
  };

  const handleCanvasClick = (event: MouseEvent<HTMLElement>) => {
    if (selection.selectedCount === 0) return;
    if (event.target instanceof Element && event.target.closest(KEEP_SELECTION_CLICK_SELECTOR)) {
      return;
    }
    selection.clearSelection();
  };

  return (
    <AppShell
      data-vexel-workspace-shell=""
      contentPadding={0}
      sideNav={
        <DriveSidebar
          instanceName={instanceName}
          accountDisplayName={accountDisplayName}
          isAdmin={currentUser?.role === "ADMIN"}
          selectedId={selectedId}
          onSelectDestination={handleSelectDestination}
          storageMeter={storageMeter}
          isLoggingOut={isLoggingOut}
          onOpenSettings={() =>
            notifyPreview(
              "Coming next in Phase 4",
              "Settings & Admin console are next on the roadmap.",
              "drive-settings-preview",
            )
          }
          onSignOut={handleSignOut}
        />
      }
    >
      <Layout
        height="fill"
        header={
          <LayoutHeader label="Workspace toolbar" padding={4}>
            <HStack hAlign="between" vAlign="center" gap={3} wrap="wrap">
              {breadcrumbs.length > 0 ? (
                <VStack data-vexel-drive-breadcrumbs="" gap={0}>
                  <Breadcrumbs
                    label="Folder path"
                    separator={<Icon icon={ChevronRightIcon} size="sm" color="secondary" />}
                  >
                    <BreadcrumbItem
                      onClick={() => {
                        setCurrentFolderId(null);
                        selection.clearSelection();
                      }}
                    >
                      My Files
                    </BreadcrumbItem>
                    {breadcrumbs.map((crumb, index) => {
                      const isLast = index === breadcrumbs.length - 1;
                      return (
                        <BreadcrumbItem
                          key={crumb.id}
                          isCurrent={isLast}
                          onClick={
                            isLast
                              ? undefined
                              : () => {
                                  setCurrentFolderId(crumb.id);
                                  selection.clearSelection();
                                }
                          }
                        >
                          {crumb.name}
                        </BreadcrumbItem>
                      );
                    })}
                  </Breadcrumbs>
                </VStack>
              ) : (
                <Heading level={1}>{activeDestination.label}</Heading>
              )}

              <HStack vAlign="center" gap={2} wrap="wrap">
                {selectedId === "my-files" && (
                  <TextInput
                    type="search"
                    size="md"
                    label="Search files"
                    isLabelHidden
                    placeholder="Search files…"
                    startIcon={SearchIcon}
                    hasClear
                    value={searchInput}
                    onChange={setSearchInput}
                    width={220}
                  />
                )}
                {isTrashView && activeItems.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Empty trash"
                    icon={<Icon icon={TrashIcon} size="sm" />}
                    onClick={() => setIsEmptyTrashConfirmOpen(true)}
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
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={4}>
            {isNodeView ? (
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
                  {selection.selectedCount > 0 ? (
                    <DriveSelectionBar
                      selectedNodes={selection.selectedNodes}
                      isTrashView={isTrashView}
                      isDownloading={isDownloading}
                      isMutating={isMutating}
                      onDownload={() => void handleDownloadSelected()}
                      onToggleStar={() => void handleToggleStarSelected()}
                      onRename={() => {
                        const first = selection.selectedNodes[0];
                        if (first) setRenamingNode(first);
                      }}
                      onMoveToTrash={handleMoveSelectedToTrash}
                      onRestore={handleRestoreSelected}
                      onPermanentDelete={() => setDeletingNodes(selection.selectedNodes)}
                      onClearSelection={selection.clearSelection}
                    />
                  ) : (
                    <DriveViewBar
                      viewMode={viewMode}
                      onViewModeChange={setViewMode}
                      itemCount={activeItems.length}
                      isRefreshing={isSearchActive ? searchQuery.isFetching : listQuery.isFetching}
                      onRefresh={() => {
                        void (isSearchActive ? searchQuery.refetch() : listQuery.refetch());
                      }}
                    />
                  )}
                </VStack>
                <DriveFileList
                  items={activeItems}
                  isLoading={isLoadingItems}
                  error={activeError}
                  onRetry={() => {
                    void (isSearchActive ? searchQuery.refetch() : listQuery.refetch());
                  }}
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
                />
                <VStack ref={marqueeBoxRef} data-vexel-marquee-box="" aria-hidden="true" />
                <DriveDropOverlay isVisible={isDragOver} targetLabel={uploadTargetLabel} />
              </VStack>
            ) : (
              <VStack height="100%" vAlign="center" hAlign="center">
                <EmptyState
                  headingLevel={2}
                  title={activeDestination.emptyTitle}
                  description={activeDestination.emptyDescription}
                  icon={<EmptyIllustration src={activeDestination.illustrationSrc} />}
                />
              </VStack>
            )}
          </LayoutContent>
        }
      />

      <CreateFolderDialog
        isOpen={isCreateFolderOpen}
        onOpenChange={setIsCreateFolderOpen}
        parentId={currentFolderId}
      />
      <RenameNodeDialog node={renamingNode} onClose={() => setRenamingNode(null)} />
      <ConfirmDeleteDialog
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
        onCancel={() => setDeletingNodes([])}
        onConfirm={handleConfirmPermanentDelete}
      />
      <ConfirmDeleteDialog
        isOpen={isEmptyTrashConfirmOpen}
        title="Empty Trash?"
        description="All items in Trash will be permanently deleted and cannot be recovered."
        confirmLabel="Empty trash"
        isPending={isEmptyingTrash}
        onCancel={() => setIsEmptyTrashConfirmOpen(false)}
        onConfirm={handleConfirmEmptyTrash}
      />
      <UploadQueueCard />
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
  );
}

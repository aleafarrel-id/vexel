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
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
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
  type ReactElement,
  Suspense,
  lazy,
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
import { ApiClientError } from "../../lib/api-client";
import {
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  FolderIcon,
  FolderSolidIcon,
  PlusIcon,
  RenameIcon,
  TrashIcon,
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
import { useDesktopTooltip } from "../../lib/use-desktop-tooltip";
import { useDownloadStore } from "../../stores/download.store";
import { useUploadStore } from "../../stores/upload.store";
import { useViewStore } from "../../stores/view.store";
import { DriveFileList } from "../drive/browser/DriveFileList";
import { DriveViewBar } from "../drive/browser/DriveViewBar";
import { blurFocusedRowControl, useDriveSelection } from "../drive/browser/use-drive-selection";
import { useMarqueeSelection } from "../drive/browser/use-marquee-selection";
import { ConfirmDeleteDialog } from "../drive/dialogs/DriveDialogs";
import { type DriveDestination, formatNodeDate } from "../drive/layout/drive-destinations";
import { enqueueFileUploads } from "../drive/uploads/upload-engine";
import { formatShareDate } from "../share/share-form";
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

interface GuestSelectionBarProps {
  readonly selectedNodes: readonly NodeDto[];
  readonly allowDownload: boolean;
  readonly isEditor: boolean;
  readonly isDeleting: boolean;
  readonly onDownload: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
  readonly onClearSelection: () => void;
}

interface GuestToolbarAction {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactElement;
  readonly estimatedWidth: number;
  readonly isDisabled?: boolean;
  readonly isDestructive?: boolean;
  readonly onClick: () => void;
}

const GUEST_RESERVED_RIGHT_WIDTH = 132;
const GUEST_COMPACT_RESERVED_RIGHT_WIDTH = 68;
const GUEST_OVERFLOW_TRIGGER_WIDTH = 40;
const GUEST_ACTION_GAP_PX = 4;

function GuestSelectionBar({
  selectedNodes,
  allowDownload,
  isEditor,
  isDeleting,
  onDownload,
  onRename,
  onDelete,
  onClearSelection,
}: GuestSelectionBarProps) {
  const dt = useDesktopTooltip();
  const barRef = useRef<HTMLDivElement | null>(null);
  const [barWidth, setBarWidth] = useState<number>(() =>
    typeof window !== "undefined" && window.innerWidth < 640 ? 340 : 720,
  );

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    setBarWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === "number" && width > 0) {
        setBarWidth(Math.round(width));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const count = selectedNodes.length;
  const isSingle = count === 1;
  const isCompactBar = barWidth < 480;

  const actions = useMemo<GuestToolbarAction[]>(() => {
    const list: GuestToolbarAction[] = [];
    if (allowDownload) {
      list.push({
        id: "download",
        label: "Download",
        icon: <Icon icon={DownloadIcon} size="sm" />,
        estimatedWidth: 108,
        isDisabled: isDeleting,
        onClick: onDownload,
      });
    }
    if (isEditor && isSingle) {
      list.push({
        id: "rename",
        label: "Rename",
        icon: <Icon icon={RenameIcon} size="sm" />,
        estimatedWidth: 94,
        isDisabled: isDeleting,
        onClick: onRename,
      });
    }
    if (isEditor) {
      list.push({
        id: "delete",
        label: "Delete",
        icon: <Icon icon={TrashIcon} size="sm" color="error" />,
        estimatedWidth: 88,
        isDisabled: isDeleting,
        isDestructive: true,
        onClick: onDelete,
      });
    }
    return list;
  }, [allowDownload, isDeleting, isEditor, isSingle, onDelete, onDownload, onRename]);

  const { visibleActions, overflowActions } = useMemo(() => {
    const reservedRight = isCompactBar
      ? GUEST_COMPACT_RESERVED_RIGHT_WIDTH
      : GUEST_RESERVED_RIGHT_WIDTH;
    const budgetWithoutOverflow = Math.max(0, barWidth - reservedRight);
    const totalNeeded = actions.reduce(
      (sum, action, idx) => sum + action.estimatedWidth + (idx > 0 ? GUEST_ACTION_GAP_PX : 0),
      0,
    );

    if (totalNeeded <= budgetWithoutOverflow) {
      return { visibleActions: actions, overflowActions: [] as GuestToolbarAction[] };
    }

    const budgetWithOverflow = Math.max(
      0,
      budgetWithoutOverflow - GUEST_OVERFLOW_TRIGGER_WIDTH - GUEST_ACTION_GAP_PX,
    );
    const visible: GuestToolbarAction[] = [];
    const overflow: GuestToolbarAction[] = [];
    let used = 0;

    for (const action of actions) {
      const nextCost = action.estimatedWidth + (visible.length > 0 ? GUEST_ACTION_GAP_PX : 0);
      if (overflow.length === 0 && used + nextCost <= budgetWithOverflow) {
        visible.push(action);
        used += nextCost;
      } else {
        overflow.push(action);
      }
    }

    return { visibleActions: visible, overflowActions: overflow };
  }, [actions, barWidth, isCompactBar]);

  const overflowMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      overflowActions.map((action) => ({
        id: action.id,
        label: action.label,
        icon: action.icon,
        isDisabled: action.isDisabled,
        variant: action.isDestructive ? "destructive" : undefined,
        onClick: action.onClick,
      })),
    [overflowActions],
  );

  return (
    <Card
      role="toolbar"
      aria-label="Selected item actions"
      data-vexel-selection-bar=""
      variant="default"
      padding={2}
      width="100%"
    >
      <output data-vexel-sr-only="" aria-live="polite" aria-atomic="true">
        {count === 1 ? "1 item selected" : `${count} items selected`}
      </output>
      <HStack ref={barRef} hAlign="between" vAlign="center" gap={2} wrap="nowrap">
        <HStack vAlign="center" gap={1} wrap="nowrap">
          {visibleActions.map((action) => (
            <Button
              key={action.id}
              variant="ghost"
              size="sm"
              label={action.label}
              icon={action.icon}
              isDisabled={action.isDisabled}
              onClick={action.onClick}
            />
          ))}
          {overflowMenuItems.length > 0 && (
            <MoreMenu
              items={overflowMenuItems}
              size="sm"
              variant="ghost"
              alignment="start"
              label="More actions"
              isDisabled={isDeleting}
            />
          )}
        </HStack>

        <Button
          variant="secondary"
          size="sm"
          label={isCompactBar ? `${count}` : `${count} selected`}
          tooltip={dt(`${count} selected (clear)`)}
          icon={<Icon icon={CloseIcon} size="sm" />}
          onClick={onClearSelection}
        />
      </HStack>
    </Card>
  );
}

export interface PublicShareWorkspaceProps {
  readonly token: string;
  readonly info: SharePublicInfoDto;
}

export function PublicShareWorkspace({ token, info }: PublicShareWorkspaceProps) {
  const search = useSearch({ from: "/s/$token" });
  const navigate = useNavigate();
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

  const canSelectItems = info.allowDownload || isEditor;
  const selection = useDriveSelection(sortedItems, { isEnabled: canSelectItems });
  const { marqueeHandlers } = useMarqueeSelection({
    containerRef: canvasRef,
    marqueeBoxRef,
    selection,
    isEnabled:
      info.allowDownload &&
      info.type === "FOLDER" &&
      !isPhoneViewport &&
      !isCoarsePointer &&
      sortedItems.length > 0 &&
      !previewNode &&
      !isCreateFolderOpen &&
      !renamingNode &&
      deletingNodes.length === 0,
  });

  const handleNavigateFolder = (folderId: string | null) => {
    void navigate({
      to: "/s/$token",
      params: { token },
      search: folderId ? { folder: folderId } : {},
    });
    selection.clearSelection();
  };

  const handleOpenFile = (file: NodeDto) => {
    void navigate({
      to: "/s/$token",
      params: { token },
      search: (prev) => ({ ...prev, preview: file.id }),
    });
  };

  const handleSelectPreviewFile = (file: NodeDto) => {
    void navigate({
      to: "/s/$token",
      params: { token },
      search: (prev) => ({ ...prev, preview: file.id }),
      replace: true,
    });
  };

  const handleClosePreview = () => {
    void navigate({
      to: "/s/$token",
      params: { token },
      search: ({ preview: _omitted, ...rest }) => rest,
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
      window.location.assign(getPublicShareDownloadUrl(token, targets[0].id));
      return;
    }

    const displayLabel =
      targets && targets.length === 1 && targets[0]
        ? `${targets[0].name}.zip`
        : targets && targets.length > 1
          ? `${targets.length} items.zip`
          : `${info.name}.zip`;

    await downloadArchiveWithToast(
      targets && targets.length > 0 ? targets.map((item) => item.id) : undefined,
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
    if (deletingNodes.length === 0) return;
    const targets = deletingNodes;
    setDeletingNodes([]);
    selection.clearSelection();
    deleteGuestNodes(
      targets.map((node) => node.id),
      {
        onSuccess: () => {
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
          href={getPublicShareDownloadUrl(token, sharedSingleFile.id)}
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
                  window.location.assign(getPublicShareDownloadUrl(token, sharedSingleFile.id));
                }
                return;
              }
              if (selection.selectedCount > 0) {
                void handleDownloadTargets(selection.selectedNodes);
                return;
              }
              if (currentFolderId) {
                const folderLabel = currentCrumb?.name ?? info.name;
                void downloadArchiveWithToast([currentFolderId], `${folderLabel}.zip`);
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
                            href={getPublicShareDownloadUrl(token, sharedSingleFile.id)}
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

                <VStack data-vexel-drive-viewport="" gap={0} width="100%">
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
                    />
                  </DriveContextMenu>
                </VStack>
                {info.allowDownload && (
                  <VStack ref={marqueeBoxRef} data-vexel-marquee-box="" aria-hidden="true" />
                )}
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

import type { ContextMenuOption } from "@astryxdesign/core/ContextMenu";
import { Icon } from "@astryxdesign/core/Icon";
import type { NodeDto } from "@vexel/shared/core";
import { FolderGlyph } from "../../../components/FolderGlyph";
import {
  CopyIcon,
  DetailsPaneIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  MoveIcon,
  RenameIcon,
  RestoreIcon,
  RetryIcon,
  ShareIcon,
  StarIcon,
  StarSolidIcon,
  TrashIcon,
  UploadIcon,
} from "../../../lib/icons";

export type ContextMenuTargetKind = "item" | "canvas";

export interface BuildDriveContextMenuOptions {
  readonly targetKind: ContextMenuTargetKind;
  readonly selectedNodes: readonly NodeDto[];
  readonly isTrashView: boolean;
  readonly isStarredView: boolean;
  readonly canUploadHere: boolean;
  readonly isTrashEmpty: boolean;
  readonly isMutating: boolean;
  readonly isRefreshing: boolean;
  readonly onOpenNode: (node: NodeDto) => void;
  readonly onShare: (node: NodeDto) => void;
  readonly onDownload: () => void;
  readonly onMoveTo: () => void;
  readonly onCopyTo: () => void;
  readonly onRename: (node: NodeDto) => void;
  readonly onToggleStar: () => void;
  readonly onShowDetails: () => void;
  readonly onMoveToTrash: () => void;
  readonly onRestore: () => void;
  readonly onPermanentDelete: () => void;
  readonly onCreateFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onUploadFolder: () => void;
  readonly onEmptyTrash: () => void;
  readonly onRefresh: () => void;
}

/**
 * Builds OneDrive-style context menu entries tailored to the current Drive selection or canvas.
 */
export function buildDriveContextMenuItems({
  targetKind,
  selectedNodes,
  isTrashView,
  isStarredView,
  canUploadHere,
  isTrashEmpty,
  isMutating,
  isRefreshing,
  onOpenNode,
  onShare,
  onDownload,
  onMoveTo,
  onCopyTo,
  onRename,
  onToggleStar,
  onShowDetails,
  onMoveToTrash,
  onRestore,
  onPermanentDelete,
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
  onEmptyTrash,
  onRefresh,
}: BuildDriveContextMenuOptions): ContextMenuOption[] {
  if (targetKind === "item" && selectedNodes.length > 0) {
    if (isTrashView) {
      return [
        {
          id: "ctx-restore",
          label: "Restore",
          icon: <Icon icon={RestoreIcon} size="sm" />,
          isDisabled: isMutating,
          onClick: onRestore,
        },
        { type: "divider" },
        {
          id: "ctx-permanent-delete",
          label: "Delete permanently",
          icon: <Icon icon={TrashIcon} size="sm" color="error" />,
          variant: "destructive",
          isDisabled: isMutating,
          onClick: onPermanentDelete,
        },
      ];
    }

    const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
    const allStarred = selectedNodes.every((node) => node.isStarred);
    const items: ContextMenuOption[] = [];

    if (single) {
      items.push(
        {
          id: "ctx-open",
          label: "Open",
          icon: <Icon icon={single.type === "FOLDER" ? FolderIcon : FileIcon} size="sm" />,
          onClick: () => onOpenNode(single),
        },
        {
          id: "ctx-share",
          label: "Share",
          icon: <Icon icon={ShareIcon} size="sm" />,
          isDisabled: isMutating,
          onClick: () => onShare(single),
        },
        { type: "divider" },
      );
    }

    items.push(
      {
        id: "ctx-download",
        label: "Download",
        icon: <Icon icon={DownloadIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: onDownload,
      },
      {
        id: "ctx-move",
        label: "Move to",
        icon: <Icon icon={MoveIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: onMoveTo,
      },
      {
        id: "ctx-copy",
        label: "Copy to",
        icon: <Icon icon={CopyIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: onCopyTo,
      },
    );

    if (single) {
      items.push({
        id: "ctx-rename",
        label: "Rename",
        icon: <Icon icon={RenameIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: () => onRename(single),
      });
    }

    items.push(
      {
        id: "ctx-star",
        label: allStarred ? "Remove star" : "Star",
        icon: (
          <Icon
            icon={allStarred ? StarSolidIcon : StarIcon}
            size="sm"
            color={allStarred ? "accent" : undefined}
          />
        ),
        isDisabled: isMutating,
        onClick: onToggleStar,
      },
      { type: "divider" },
      {
        id: "ctx-details",
        label: "Details",
        icon: <Icon icon={DetailsPaneIcon} size="sm" />,
        onClick: onShowDetails,
      },
    );

    if (!isStarredView) {
      items.push(
        { type: "divider" },
        {
          id: "ctx-delete",
          label: "Delete",
          icon: <Icon icon={TrashIcon} size="sm" color="error" />,
          variant: "destructive",
          isDisabled: isMutating,
          onClick: onMoveToTrash,
        },
      );
    }

    return items;
  }

  if (isTrashView) {
    const items: ContextMenuOption[] = [];
    if (!isTrashEmpty) {
      items.push(
        {
          id: "ctx-empty-trash",
          label: "Empty trash",
          icon: <Icon icon={TrashIcon} size="sm" color="error" />,
          variant: "destructive",
          isDisabled: isMutating,
          onClick: onEmptyTrash,
        },
        { type: "divider" },
      );
    }
    items.push({
      id: "ctx-refresh",
      label: "Refresh",
      icon: <Icon icon={RetryIcon} size="sm" />,
      isDisabled: isRefreshing,
      onClick: onRefresh,
    });
    return items;
  }

  if (canUploadHere) {
    return [
      {
        id: "ctx-new-folder",
        label: "New folder",
        icon: <FolderGlyph size="sm" />,
        onClick: onCreateFolder,
      },
      { type: "divider" },
      {
        id: "ctx-upload-files",
        label: "Upload files",
        icon: <Icon icon={UploadIcon} size="sm" />,
        onClick: onUploadFiles,
      },
      {
        id: "ctx-upload-folder",
        label: "Upload folder",
        icon: <Icon icon={FolderIcon} size="sm" />,
        onClick: onUploadFolder,
      },
      { type: "divider" },
      {
        id: "ctx-refresh",
        label: "Refresh",
        icon: <Icon icon={RetryIcon} size="sm" />,
        isDisabled: isRefreshing,
        onClick: onRefresh,
      },
    ];
  }

  return [
    {
      id: "ctx-refresh",
      label: "Refresh",
      icon: <Icon icon={RetryIcon} size="sm" />,
      isDisabled: isRefreshing,
      onClick: onRefresh,
    },
  ];
}

export interface BuildPublicShareContextMenuOptions {
  readonly targetKind: ContextMenuTargetKind;
  readonly selectedNodes: readonly NodeDto[];
  readonly allowDownload: boolean;
  readonly isEditor: boolean;
  readonly isRefreshing: boolean;
  readonly onOpenNode: (node: NodeDto) => void;
  readonly onDownload: () => void;
  readonly onRename: (node: NodeDto) => void;
  readonly onDelete: () => void;
  readonly onCreateFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onRefresh: () => void;
}

/**
 * Builds context menu entries for a public share folder workspace.
 */
export function buildPublicShareContextMenuItems({
  targetKind,
  selectedNodes,
  allowDownload,
  isEditor,
  isRefreshing,
  onOpenNode,
  onDownload,
  onRename,
  onDelete,
  onCreateFolder,
  onUploadFiles,
  onRefresh,
}: BuildPublicShareContextMenuOptions): ContextMenuOption[] {
  if (targetKind === "item" && selectedNodes.length > 0) {
    const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
    const items: ContextMenuOption[] = [];

    if (single) {
      items.push({
        id: "ctx-share-open",
        label: "Open",
        icon: <Icon icon={single.type === "FOLDER" ? FolderIcon : FileIcon} size="sm" />,
        onClick: () => onOpenNode(single),
      });
    }

    if (allowDownload) {
      if (items.length > 0) items.push({ type: "divider" });
      items.push({
        id: "ctx-share-download",
        label: "Download",
        icon: <Icon icon={DownloadIcon} size="sm" />,
        onClick: onDownload,
      });
    }

    if (isEditor) {
      if (single) {
        items.push({
          id: "ctx-share-rename",
          label: "Rename",
          icon: <Icon icon={RenameIcon} size="sm" />,
          onClick: () => onRename(single),
        });
      }
      items.push(
        { type: "divider" },
        {
          id: "ctx-share-delete",
          label: "Delete",
          icon: <Icon icon={TrashIcon} size="sm" color="error" />,
          variant: "destructive",
          onClick: onDelete,
        },
      );
    }

    return items;
  }

  if (isEditor) {
    return [
      {
        id: "ctx-share-new-folder",
        label: "New folder",
        icon: <FolderGlyph size="sm" />,
        onClick: onCreateFolder,
      },
      {
        id: "ctx-share-upload-files",
        label: "Upload files",
        icon: <Icon icon={UploadIcon} size="sm" />,
        onClick: onUploadFiles,
      },
      { type: "divider" },
      {
        id: "ctx-share-refresh",
        label: "Refresh",
        icon: <Icon icon={RetryIcon} size="sm" />,
        isDisabled: isRefreshing,
        onClick: onRefresh,
      },
    ];
  }

  return [
    {
      id: "ctx-share-refresh",
      label: "Refresh",
      icon: <Icon icon={RetryIcon} size="sm" />,
      isDisabled: isRefreshing,
      onClick: onRefresh,
    },
  ];
}

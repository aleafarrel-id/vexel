import { Badge } from "@astryxdesign/core/Badge";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { Drawer } from "@astryxdesign/core/Drawer";
import type { DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { LayoutPanel } from "@astryxdesign/core/Layout";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { type BreadcrumbItem, type NodeDto, formatBytes } from "@vexel/shared/core";
import { useMemo } from "react";
import "../../../styles/features/drive-details.css";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { FolderGlyph } from "../../../components/FolderGlyph";
import { NodePreview } from "../../../components/NodePreview";
import { copyTextToClipboard } from "../../../lib/clipboard";
import {
  CloseIcon,
  CopyIcon,
  DetailsPaneIcon,
  DownloadIcon,
  LockIcon,
  MoveIcon,
  PeopleIcon,
  RenameIcon,
  RestoreIcon,
  ShareIcon,
  StarIcon,
  StarSolidIcon,
  TrashIcon,
} from "../../../lib/icons";
import { useNodeShares } from "../../../lib/queries/shares.queries";
import { useAppToast } from "../../../lib/toast";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { type DriveDestination, formatNodeDateTime } from "../layout/drive-destinations";
import { formatNodePathLabel, formatNodeTypeLabel, formatShareAccessSummary } from "./details-meta";

export interface DriveDetailsPaneProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly selectedNodes: readonly NodeDto[];
  readonly destination: DriveDestination;
  readonly breadcrumbs: readonly BreadcrumbItem[];
  readonly isSearchActive: boolean;
  readonly isTrashView: boolean;
  readonly isStarredView: boolean;
  readonly isMutating: boolean;
  readonly isDownloading: boolean;
  readonly onOpenNode: (node: NodeDto) => void;
  readonly onShare: (node: NodeDto) => void;
  readonly onDownload: () => void;
  readonly onMoveTo: () => void;
  readonly onCopyTo: () => void;
  readonly onToggleStar: () => void;
  readonly onRename: (node: NodeDto) => void;
  readonly onMoveToTrash: () => void;
  readonly onRestore: () => void;
  readonly onPermanentDelete: () => void;
}

function DetailsPaneBody({
  onClose,
  selectedNodes,
  destination,
  breadcrumbs,
  isSearchActive,
  isTrashView,
  isStarredView,
  isMutating,
  isDownloading,
  onOpenNode,
  onShare,
  onDownload,
  onMoveTo,
  onCopyTo,
  onToggleStar,
  onRename,
  onMoveToTrash,
  onRestore,
  onPermanentDelete,
  showHeaderClose,
}: Omit<DriveDetailsPaneProps, "isOpen"> & { readonly showHeaderClose: boolean }) {
  const showToast = useAppToast();
  const dt = useDesktopTooltip();
  const singleNode = selectedNodes.length === 1 ? (selectedNodes[0] ?? null) : null;
  const sharesQuery = useNodeShares(
    singleNode?.id ?? null,
    Boolean(singleNode?.isShared && !isTrashView),
  );

  const singleMenuItems = useMemo<DropdownMenuOption[]>(() => {
    if (!singleNode) return [];
    if (isTrashView) {
      return [
        {
          id: "restore",
          label: "Restore",
          icon: <Icon icon={RestoreIcon} size="sm" />,
          isDisabled: isMutating,
          onClick: onRestore,
        },
        {
          id: "permanent-delete",
          label: "Delete permanently",
          icon: <Icon icon={TrashIcon} size="sm" color="error" />,
          isDisabled: isMutating,
          variant: "destructive",
          onClick: onPermanentDelete,
        },
      ];
    }

    const items: DropdownMenuOption[] = [
      {
        id: "open",
        label: singleNode.type === "FOLDER" ? "Open folder" : "Open preview",
        icon: <Icon icon={DetailsPaneIcon} size="sm" />,
        onClick: () => onOpenNode(singleNode),
      },
      {
        id: "share",
        label: singleNode.isShared ? "Manage access" : "Share",
        icon: <Icon icon={ShareIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: () => onShare(singleNode),
      },
      {
        id: "download",
        label: isDownloading ? "Preparing download…" : "Download",
        icon: <Icon icon={DownloadIcon} size="sm" />,
        isDisabled: isMutating || isDownloading,
        onClick: onDownload,
      },
      {
        id: "move",
        label: "Move to",
        icon: <Icon icon={MoveIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: onMoveTo,
      },
      {
        id: "copy",
        label: "Copy to",
        icon: <Icon icon={CopyIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: onCopyTo,
      },
      {
        id: "rename",
        label: "Rename",
        icon: <Icon icon={RenameIcon} size="sm" />,
        isDisabled: isMutating,
        onClick: () => onRename(singleNode),
      },
      {
        id: "star",
        label: singleNode.isStarred ? "Remove star" : "Star",
        icon: (
          <Icon
            icon={singleNode.isStarred ? StarSolidIcon : StarIcon}
            size="sm"
            color={singleNode.isStarred ? "accent" : undefined}
          />
        ),
        isDisabled: isMutating,
        onClick: onToggleStar,
      },
    ];

    if (!isStarredView) {
      items.push({
        id: "trash",
        label: "Move to Trash",
        icon: <Icon icon={TrashIcon} size="sm" color="error" />,
        isDisabled: isMutating,
        variant: "destructive",
        onClick: onMoveToTrash,
      });
    }
    return items;
  }, [
    isDownloading,
    isMutating,
    isStarredView,
    isTrashView,
    onCopyTo,
    onDownload,
    onMoveTo,
    onMoveToTrash,
    onOpenNode,
    onPermanentDelete,
    onRename,
    onRestore,
    onShare,
    onToggleStar,
    singleNode,
  ]);

  if (selectedNodes.length === 0) {
    return (
      <VStack data-vexel-details-body="" gap={4} height="100%">
        <HStack hAlign="between" vAlign="center" gap={2}>
          <HStack vAlign="center" gap={2}>
            <Icon icon={DetailsPaneIcon} size="sm" color="secondary" />
            <Heading level={3}>Details</Heading>
          </HStack>
          {showHeaderClose && (
            <IconButton
              icon={<Icon icon={CloseIcon} size="sm" />}
              label="Close details"
              variant="ghost"
              size="sm"
              onClick={onClose}
            />
          )}
        </HStack>
        <VStack paddingBlock={6}>
          <EmptyState
            isCompact
            icon={<Icon icon={DetailsPaneIcon} size="lg" color="secondary" />}
            title="Select an item"
            description="Choose a file or folder to view its preview, access status, and properties."
          />
        </VStack>
      </VStack>
    );
  }

  if (!singleNode) {
    const folderCount = selectedNodes.filter((n) => n.type === "FOLDER").length;
    const fileCount = selectedNodes.length - folderCount;
    const totalBytes = selectedNodes.reduce(
      (sum, node) => sum + (node.type === "FILE" ? node.size : 0),
      0,
    );
    const sharedCount = selectedNodes.filter((n) => n.isShared).length;
    const starredCount = selectedNodes.filter((n) => n.isStarred).length;

    return (
      <VStack data-vexel-details-body="" gap={4}>
        <HStack hAlign="between" vAlign="center" gap={2}>
          <Heading level={3}>{selectedNodes.length} items selected</Heading>
          {showHeaderClose && (
            <IconButton
              icon={<Icon icon={CloseIcon} size="sm" />}
              label="Close details"
              variant="ghost"
              size="sm"
              onClick={onClose}
            />
          )}
        </HStack>

        <Card variant="muted" padding={4}>
          <VStack data-vexel-details-preview="" hAlign="center" vAlign="center" gap={3}>
            <HStack hAlign="center" vAlign="center" gap={2}>
              <FolderGlyph size="md" label="Folders" />
              <FileTypeIcon fileName="file" size="sm" />
            </HStack>
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {folderCount} {folderCount === 1 ? "folder" : "folders"} · {fileCount}{" "}
              {fileCount === 1 ? "file" : "files"}
            </Text>
          </VStack>
        </Card>

        <Divider />

        <MetadataList label={{ position: "top" }}>
          <MetadataListItem label="Total file size">
            <Text type="body" hasTabularNumbers>
              {formatBytes(totalBytes)}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Sharing">
            <Text type="body" hasTabularNumbers>
              {sharedCount > 0 ? `${sharedCount} shared` : "Private"}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="Starred">
            <Text type="body" hasTabularNumbers>
              {starredCount}
            </Text>
          </MetadataListItem>
        </MetadataList>
      </VStack>
    );
  }

  const node = singleNode;
  const accessSummary = formatShareAccessSummary(node, isTrashView, sharesQuery.data);
  const pathText = formatNodePathLabel({ node, destination, breadcrumbs, isSearchActive });

  const handleCopyPath = async () => {
    const copied = await copyTextToClipboard(pathText);
    if (copied) {
      showToast({ title: "Path copied", uniqueID: "details-path-copied" });
    }
  };

  return (
    <VStack data-vexel-details-body="" gap={4}>
      <HStack data-vexel-details-header="" hAlign="between" vAlign="center" gap={2} wrap="nowrap">
        <HStack data-vexel-details-title="" vAlign="center" gap={2} wrap="nowrap">
          {node.type === "FOLDER" ? (
            <FolderGlyph size="sm" label="Folder" />
          ) : (
            <FileTypeIcon fileName={node.name} mimeType={node.mimeType} size="sm" />
          )}
          <Heading level={3} maxLines={1}>
            {node.name}
          </Heading>
        </HStack>

        <HStack vAlign="center" gap={0.5} wrap="nowrap">
          <MoreMenu
            items={singleMenuItems}
            size="sm"
            variant="ghost"
            alignment="end"
            label="Item actions"
            isDisabled={isMutating}
          />
          {showHeaderClose && (
            <IconButton
              icon={<Icon icon={CloseIcon} size="sm" />}
              label="Close details"
              variant="ghost"
              size="sm"
              onClick={onClose}
            />
          )}
        </HStack>
      </HStack>

      <Card variant="muted" padding={2}>
        <VStack gap={2}>
          <VStack data-vexel-details-preview="" hAlign="center" vAlign="center">
            <NodePreview node={node} size="lg" />
          </VStack>
          {!isTrashView && (
            <HStack hAlign="between" vAlign="center" paddingInline={1}>
              <Text type="supporting" color="secondary" size="xsm">
                {node.type === "FOLDER" ? "Folder" : formatBytes(node.size)}
              </Text>
              <Button
                variant="ghost"
                size="sm"
                label={node.type === "FOLDER" ? "Open folder" : "Open preview"}
                onClick={() => onOpenNode(node)}
              />
            </HStack>
          )}
        </VStack>
      </Card>

      <VStack gap={2}>
        <HStack hAlign="between" vAlign="center">
          <Text type="label" weight="semibold">
            Has access
          </Text>
          {node.isStarred && <Badge variant="info" label="Starred" />}
        </HStack>

        <HStack vAlign="center" gap={2}>
          <VStack data-vexel-details-access-badge="" hAlign="center" vAlign="center">
            <Icon
              icon={node.isShared && !isTrashView ? PeopleIcon : LockIcon}
              size="sm"
              color={node.isShared && !isTrashView ? "accent" : "secondary"}
            />
          </VStack>
          <VStack gap={0.5}>
            <Text type="body" size="sm" weight="medium">
              {accessSummary.headline}
            </Text>
            {accessSummary.detail && (
              <Text type="supporting" size="xsm" color="secondary">
                {accessSummary.detail}
              </Text>
            )}
          </VStack>
        </HStack>

        {!isTrashView && (
          <HStack>
            <Button
              variant="secondary"
              size="sm"
              label={node.isShared ? "Manage access" : "Share"}
              icon={<Icon icon={ShareIcon} size="sm" />}
              isDisabled={isMutating}
              onClick={() => onShare(node)}
            />
          </HStack>
        )}
      </VStack>

      <Divider />

      <MetadataList label={{ position: "top" }}>
        <MetadataListItem label="Type">
          <Text type="body">{formatNodeTypeLabel(node)}</Text>
        </MetadataListItem>
        <MetadataListItem label={node.deletedAt !== null ? "Deleted" : "Modified"}>
          <Text type="body" hasTabularNumbers>
            {formatNodeDateTime(node.deletedAt ?? node.updatedAt)}
          </Text>
        </MetadataListItem>
        <MetadataListItem label="Date created">
          <Text type="body" hasTabularNumbers>
            {formatNodeDateTime(node.createdAt)}
          </Text>
        </MetadataListItem>
        <MetadataListItem label="Path">
          <HStack
            data-vexel-details-path-row=""
            vAlign="start"
            hAlign="between"
            gap={2}
            width="100%"
            wrap="nowrap"
          >
            <VStack data-vexel-details-path-text="" gap={0}>
              <Text type="body" wordBreak="break-word">
                {pathText}
              </Text>
            </VStack>
            <IconButton
              icon={<Icon icon={CopyIcon} size="sm" color="secondary" />}
              label="Copy path"
              tooltip={dt("Copy path")}
              variant="ghost"
              size="sm"
              onClick={() => void handleCopyPath()}
            />
          </HStack>
        </MetadataListItem>
        <MetadataListItem label="Size">
          <Text type="body" hasTabularNumbers>
            {node.type === "FILE" ? formatBytes(node.size) : "-"}
          </Text>
        </MetadataListItem>
      </MetadataList>
    </VStack>
  );
}

/**
 * Responsive OneDrive-style Details Inspector:
 * - > 1024px: Docked right `LayoutPanel` inside `DriveWorkspaceShell`
 * - 640px – 1024px: Right overlay `Drawer`
 * - < 640px: Mobile touch `BottomSheet`
 */
export function DriveDetailsOverlay(props: DriveDetailsPaneProps) {
  const isNarrow = useMediaQuery("(max-width: 1024px)");
  const isPhone = useMediaQuery("(max-width: 639px)");

  if (!isNarrow) return null;

  if (isPhone) {
    return (
      <BottomSheet
        isOpen={props.isOpen}
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
        height="tall"
        padding={4}
        label="Details"
      >
        <VStack data-vexel-details-pane="">
          <DetailsPaneBody {...props} showHeaderClose />
        </VStack>
      </BottomSheet>
    );
  }

  return (
    <Drawer
      isOpen={props.isOpen}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      side="end"
      width={360}
      padding={4}
      label="Details"
    >
      <VStack data-vexel-details-pane="">
        <DetailsPaneBody {...props} showHeaderClose />
      </VStack>
    </Drawer>
  );
}

/**
 * Desktop docked inspector panel rendered inside `Layout`'s `end` slot above 1024px.
 * Kept mounted across open/close toggles so CSS width and opacity transitions animate smoothly.
 */
export function DriveDetailsDockedPanel({ isOpen, ...props }: DriveDetailsPaneProps) {
  return (
    <LayoutPanel
      data-vexel-details-panel=""
      data-vexel-details-open={isOpen ? "true" : "false"}
      width={isOpen ? 340 : 0}
      hasDivider={isOpen}
      isScrollable={isOpen}
      padding={isOpen ? 4 : 0}
      role="complementary"
      label="Details"
      aria-hidden={!isOpen || undefined}
      {...(!isOpen ? { inert: true } : {})}
    >
      <VStack data-vexel-details-pane="">
        <DetailsPaneBody {...props} showHeaderClose />
      </VStack>
    </LayoutPanel>
  );
}

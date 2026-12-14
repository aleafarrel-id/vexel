import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { type TableColumn, pixel, proportional } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { type NodeDto, formatBytes } from "@vexel/shared/core";
import { type MutableRefObject, useMemo } from "react";
import { MiddleTruncateName } from "../../../components/MiddleTruncateName";
import { NodePreview } from "../../../components/NodePreview";
import { FileIcon, PeopleIcon, StarSolidIcon } from "../../../lib/icons";
import { formatNodeDate } from "../layout/drive-destinations";
import { DriveTableRowDndMount, type RowDndListeners } from "./DriveDndPrimitives";

/**
 * Attaches desktop `@dnd-kit/core` draggable & droppable registration directly onto the
 * enclosing `<tr>` of each mounted virtualized table row without re-rendering the table.
 * Skips mounting DnD hooks entirely on touch/compact viewports where DnD is disabled.
 */
function DriveTableRowDndCell({
  node,
  isDndEnabled,
  isDropDisabled,
  listenersMapRef,
}: {
  readonly node: NodeDto;
  readonly isDndEnabled: boolean;
  readonly isDropDisabled: boolean;
  readonly listenersMapRef: MutableRefObject<Map<string, RowDndListeners>>;
}) {
  if (!isDndEnabled) {
    return (
      <VStack gap={0} hAlign="center" vAlign="center">
        <NodePreview node={node} size="sm" />
      </VStack>
    );
  }
  return (
    <DriveTableRowDndMount
      node={node}
      isDropDisabled={isDropDisabled}
      listenersMapRef={listenersMapRef}
    />
  );
}

export interface UseDriveFileColumnsOptions {
  readonly activeDragIdSet: ReadonlySet<string>;
  readonly isDndEnabled: boolean;
  readonly isPhoneViewport: boolean;
  readonly isSearchActive: boolean;
  readonly isSelectionEnabled: boolean;
  readonly isSharingColumnVisible: boolean;
  readonly isTrashView: boolean;
  readonly onOpenFile: (file: NodeDto) => void;
  readonly onOpenFolder: (folder: NodeDto) => void;
  readonly onShareNode?: ((node: NodeDto) => void) | undefined;
  readonly rowDndListenersMapRef: MutableRefObject<Map<string, RowDndListeners>>;
}

/**
 * Builds memoized Astryx `TableColumn<NodeDto>` definitions for the Drive list view,
 * adapting visible metadata columns across phone, compact, and desktop viewports.
 */
export function useDriveFileColumns({
  activeDragIdSet,
  isDndEnabled,
  isPhoneViewport,
  isSearchActive,
  isSelectionEnabled,
  isSharingColumnVisible,
  isTrashView,
  onOpenFile,
  onOpenFolder,
  onShareNode,
  rowDndListenersMapRef,
}: UseDriveFileColumnsOptions): TableColumn<NodeDto>[] {
  return useMemo<TableColumn<NodeDto>[]>(
    () => [
      {
        key: "type",
        header: <Icon icon={FileIcon} color="secondary" size="md" label="File type" />,
        width: pixel(isSelectionEnabled ? 28 : 48),
        align: "center",
        sortable: false,
        renderCell: (node) =>
          isDndEnabled ? (
            <DriveTableRowDndCell
              node={node}
              isDndEnabled={isDndEnabled}
              isDropDisabled={isTrashView || activeDragIdSet.has(node.id)}
              listenersMapRef={rowDndListenersMapRef}
            />
          ) : (
            <NodePreview node={node} size="sm" />
          ),
      },
      {
        key: "name",
        header: "Name",
        width: proportional(2.5, { minWidth: 180 }),
        sortable: !isSearchActive,
        renderCell: (node) => {
          const isFolder = node.type === "FOLDER";
          const name = isTrashView ? (
            <MiddleTruncateName name={node.name} isFolder={isFolder} />
          ) : isFolder ? (
            <Button
              data-vexel-node-open=""
              variant="ghost"
              size="sm"
              label={node.name}
              onClick={() => onOpenFolder(node)}
            >
              <MiddleTruncateName name={node.name} isFolder />
            </Button>
          ) : (
            <Button
              data-vexel-node-open=""
              variant="ghost"
              size="sm"
              label={node.name}
              onClick={() => onOpenFile(node)}
            >
              <MiddleTruncateName name={node.name} />
            </Button>
          );

          return (
            <VStack data-vexel-name-cell-wrap="" gap={0.5} width="100%">
              <HStack data-vexel-name-cell="" vAlign="center" hAlign="between" gap={2} width="100%">
                <VStack data-vexel-truncate-wrap="" gap={0}>
                  {name}
                </VStack>
                {!isTrashView && node.isStarred && (
                  <VStack
                    data-vexel-row-star=""
                    vAlign="center"
                    hAlign="center"
                    aria-label="Starred"
                  >
                    <Icon icon={StarSolidIcon} color="accent" size="xsm" />
                  </VStack>
                )}
              </HStack>
              {isPhoneViewport && (
                <HStack vAlign="center" gap={1.5} wrap="nowrap">
                  <Text
                    type="supporting"
                    size="xsm"
                    color="secondary"
                    hasTabularNumbers
                    maxLines={1}
                  >
                    {node.type === "FOLDER"
                      ? `Folder · ${formatNodeDate(
                          isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt,
                        )}`
                      : `${formatBytes(node.size)} · ${formatNodeDate(
                          isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt,
                        )}`}
                  </Text>
                  {!isTrashView && node.isShared && (
                    <Icon icon={PeopleIcon} size="xsm" color="accent" label="Shared" />
                  )}
                </HStack>
              )}
            </VStack>
          );
        },
      },
      ...(!isPhoneViewport
        ? [
            {
              key: "updatedAt",
              header: isTrashView ? "Deleted" : "Modified",
              sortable: !isSearchActive,
              width: proportional(0.75, { minWidth: 96 }),
              renderCell: (node: NodeDto) => (
                <Text type="supporting" hasTabularNumbers>
                  {formatNodeDate(isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt)}
                </Text>
              ),
            } satisfies TableColumn<NodeDto>,
            {
              key: "size",
              header: "File size",
              sortable: !isSearchActive,
              width: proportional(0.6, { minWidth: 96 }),
              renderCell: (node: NodeDto) =>
                node.type === "FOLDER" ? (
                  <Text type="supporting">-</Text>
                ) : (
                  <Text type="supporting" hasTabularNumbers>
                    {formatBytes(node.size)}
                  </Text>
                ),
            } satisfies TableColumn<NodeDto>,
          ]
        : []),
      ...(isSharingColumnVisible
        ? [
            {
              key: "sharing",
              header: "Sharing",
              sortable: false,
              width: proportional(0.6, { minWidth: 100 }),
              renderCell: (node: NodeDto) =>
                node.isShared ? (
                  <Button
                    data-vexel-share-cell-btn=""
                    variant="ghost"
                    size="sm"
                    label="Shared"
                    icon={<Icon icon={PeopleIcon} size="sm" />}
                    onClick={() => onShareNode?.(node)}
                  />
                ) : (
                  <Text type="supporting">Private</Text>
                ),
            } satisfies TableColumn<NodeDto>,
          ]
        : []),
    ],
    [
      activeDragIdSet,
      isDndEnabled,
      isPhoneViewport,
      isSearchActive,
      isSelectionEnabled,
      isSharingColumnVisible,
      isTrashView,
      onOpenFile,
      onOpenFolder,
      onShareNode,
      rowDndListenersMapRef,
    ],
  );
}

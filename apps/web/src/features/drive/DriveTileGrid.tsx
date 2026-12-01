import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Icon } from "@astryxdesign/core/Icon";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type NodeDto, formatBytes } from "@vexel/shared";
import type { MouseEvent } from "react";
import { FileIcon, FolderSolidIcon, StarSolidIcon } from "../../lib/icons";
import { getNodeDownloadUrl } from "../../lib/queries/nodes.queries";
import { formatNodeDate } from "./drive-destinations";
import type { DriveSelectionController } from "./use-drive-selection";

const INTERACTIVE_TILE_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [data-vexel-node-open]';
const SKELETON_TILE_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h"];

export function DriveTileGridSkeleton() {
  return (
    <VStack data-vexel-drive-tiles="" width="100%" aria-busy="true">
      {SKELETON_TILE_KEYS.map((key, index) => (
        <Card key={key} variant="muted" padding={3}>
          <VStack gap={3}>
            <Skeleton width="100%" height={96} index={index * 2} />
            <VStack gap={1}>
              <Skeleton width="72%" height={16} index={index * 2 + 1} />
              <Skeleton width="45%" height={12} index={index * 2 + 2} />
            </VStack>
          </VStack>
        </Card>
      ))}
    </VStack>
  );
}

export interface DriveTileGridProps {
  readonly items: readonly NodeDto[];
  readonly isTrashView: boolean;
  readonly selection: DriveSelectionController;
  readonly onOpenFolder: (folder: NodeDto) => void;
}

export function DriveTileGrid({ items, isTrashView, selection, onOpenFolder }: DriveTileGridProps) {
  return (
    <VStack data-vexel-drive-tiles="" width="100%">
      {items.map((node) => {
        const isFolder = node.type === "FOLDER";
        const isSelected = selection.isItemSelected(node.id);
        const hasThumbnail = !isFolder && node.thumbnailStatus === "READY";

        const handleTileClick = (event: MouseEvent<HTMLElement>) => {
          if (
            event.target instanceof Element &&
            event.target.closest(INTERACTIVE_TILE_TARGET_SELECTOR)
          ) {
            return;
          }
          selection.toggleItem(node.id, { shiftKey: event.shiftKey });
        };

        const handleTileDoubleClick = () => {
          if (isTrashView) return;
          if (isFolder) {
            onOpenFolder(node);
          } else {
            window.location.assign(getNodeDownloadUrl(node.id));
          }
        };

        const subtitle = isFolder
          ? formatNodeDate(isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt)
          : `${formatBytes(node.size)} · ${formatNodeDate(isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt)}`;

        return (
          <Card
            key={node.id}
            data-vexel-node-row={node.id}
            data-vexel-drive-tile=""
            data-selected={isSelected ? "selected" : undefined}
            aria-selected={isSelected}
            variant="muted"
            padding={3}
            onClick={handleTileClick}
            onDoubleClick={handleTileDoubleClick}
          >
            <VStack gap={2} height="100%">
              <VStack
                data-vexel-tile-preview=""
                data-has-thumb={hasThumbnail ? "true" : undefined}
                hAlign="center"
                vAlign="center"
              >
                <VStack data-vexel-tile-check="">
                  <CheckboxInput
                    size="sm"
                    label={`Select ${node.name}`}
                    isLabelHidden
                    value={isSelected}
                    onChange={(checked) => selection.setItemSelected(node.id, checked)}
                  />
                </VStack>
                {!isTrashView && node.isStarred && (
                  <VStack data-vexel-tile-star="" aria-hidden="true">
                    <Icon icon={StarSolidIcon} color="yellow" size="sm" />
                  </VStack>
                )}
                {hasThumbnail ? (
                  <img
                    data-vexel-tile-thumb=""
                    src={`/api/nodes/${encodeURIComponent(node.id)}/thumbnail`}
                    alt=""
                    loading="lazy"
                    draggable={false}
                  />
                ) : (
                  <VStack data-vexel-tile-icon="" hAlign="center" vAlign="center">
                    <Icon
                      icon={isFolder ? FolderSolidIcon : FileIcon}
                      color={isFolder ? "yellow" : "secondary"}
                      size="lg"
                    />
                  </VStack>
                )}
              </VStack>

              <VStack data-vexel-tile-caption="" gap={0.5} align="start">
                <HStack vAlign="center" gap={1} width="100%">
                  {isTrashView ? (
                    <Text type="label" maxLines={1}>
                      {node.name}
                    </Text>
                  ) : isFolder ? (
                    <Button
                      data-vexel-node-open=""
                      variant="ghost"
                      size="sm"
                      label={node.name}
                      onClick={() => onOpenFolder(node)}
                    />
                  ) : (
                    <Button
                      data-vexel-node-open=""
                      variant="ghost"
                      size="sm"
                      label={node.name}
                      href={getNodeDownloadUrl(node.id)}
                    />
                  )}
                </HStack>
                <Text type="supporting" size="xsm" hasTabularNumbers maxLines={1}>
                  {subtitle}
                </Text>
              </VStack>
            </VStack>
          </Card>
        );
      })}
    </VStack>
  );
}

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack } from "@astryxdesign/core/Stack";
import type { NodeDto } from "@vexel/shared";
import {
  CloseIcon,
  DownloadIcon,
  RenameIcon,
  RestoreIcon,
  StarIcon,
  StarSolidIcon,
  TrashIcon,
} from "../../lib/icons";

export interface DriveSelectionBarProps {
  readonly selectedNodes: readonly NodeDto[];
  readonly isTrashView: boolean;
  readonly isDownloading: boolean;
  readonly isMutating: boolean;
  readonly onDownload: () => void;
  readonly onToggleStar: () => void;
  readonly onRename: () => void;
  readonly onMoveToTrash: () => void;
  readonly onRestore: () => void;
  readonly onPermanentDelete: () => void;
  readonly onClearSelection: () => void;
}

/**
 * OneDrive-style contextual command bar rendered between the directory header
 * and file table whenever one or more items are selected.
 */
export function DriveSelectionBar({
  selectedNodes,
  isTrashView,
  isDownloading,
  isMutating,
  onDownload,
  onToggleStar,
  onRename,
  onMoveToTrash,
  onRestore,
  onPermanentDelete,
  onClearSelection,
}: DriveSelectionBarProps) {
  const count = selectedNodes.length;
  if (count === 0) return null;

  const allStarred = selectedNodes.every((node) => node.isStarred);
  const canRename = count === 1;

  return (
    <Card data-vexel-selection-bar="" variant="default" padding={2} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
        <HStack vAlign="center" gap={1} wrap="wrap">
          {isTrashView ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                label="Restore"
                icon={<Icon icon={RestoreIcon} size="sm" />}
                isDisabled={isMutating}
                onClick={onRestore}
              />
              <Button
                variant="ghost"
                size="sm"
                label="Delete permanently"
                icon={<Icon icon={TrashIcon} size="sm" color="error" />}
                isDisabled={isMutating}
                onClick={onPermanentDelete}
              />
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                label="Download"
                icon={<Icon icon={DownloadIcon} size="sm" />}
                isLoading={isDownloading}
                isDisabled={isMutating}
                onClick={onDownload}
              />
              <Button
                variant="ghost"
                size="sm"
                label={allStarred ? "Remove star" : "Star"}
                icon={
                  <Icon
                    icon={allStarred ? StarSolidIcon : StarIcon}
                    size="sm"
                    color={allStarred ? "yellow" : undefined}
                  />
                }
                isDisabled={isMutating}
                onClick={onToggleStar}
              />
              {canRename && (
                <Button
                  variant="ghost"
                  size="sm"
                  label="Rename"
                  icon={<Icon icon={RenameIcon} size="sm" />}
                  isDisabled={isMutating}
                  onClick={onRename}
                />
              )}
              <Button
                variant="ghost"
                size="sm"
                label="Delete"
                icon={<Icon icon={TrashIcon} size="sm" />}
                isDisabled={isMutating}
                onClick={onMoveToTrash}
              />
            </>
          )}
        </HStack>

        <Button
          variant="secondary"
          size="sm"
          label={`${count} selected`}
          icon={<Icon icon={CloseIcon} size="sm" />}
          onClick={onClearSelection}
        />
      </HStack>
    </Card>
  );
}

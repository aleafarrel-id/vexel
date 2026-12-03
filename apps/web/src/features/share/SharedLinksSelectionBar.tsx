import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack } from "@astryxdesign/core/Stack";
import type { ShareDto } from "@vexel/shared";
import {
  CloseIcon,
  CopyIcon,
  FolderIcon,
  LinkIcon,
  SettingsIcon,
  TrashIcon,
} from "../../lib/icons";
import { getShareStateLabel } from "./share-form";

export interface SharedLinksSelectionBarProps {
  readonly selectedShares: readonly ShareDto[];
  readonly isRevoking: boolean;
  readonly onCopyLink: (share: ShareDto) => void;
  readonly onManageShare: (share: ShareDto) => void;
  readonly onOpenLink: (share: ShareDto) => void;
  readonly onGoToItem: (share: ShareDto) => void;
  readonly onStopSharing: (shares: readonly ShareDto[]) => void;
  readonly onClearSelection: () => void;
}

/**
 * Contextual command bar for the Shared Links view, mirroring DriveSelectionBar's
 * calm rhythm with single-item actions (Copy link, Manage, Open link, Go to item)
 * and batch Stop sharing.
 */
export function SharedLinksSelectionBar({
  selectedShares,
  isRevoking,
  onCopyLink,
  onManageShare,
  onOpenLink,
  onGoToItem,
  onStopSharing,
  onClearSelection,
}: SharedLinksSelectionBarProps) {
  const count = selectedShares.length;
  const single = count === 1 ? (selectedShares[0] ?? null) : null;
  const singleState = single ? getShareStateLabel(single) : null;
  const singleIsActive = singleState?.tone === "active";
  const singleIsInTrash = Boolean(single?.node && single.node.deletedAt !== null);

  return (
    <Card data-vexel-selection-bar="" variant="muted" padding={2} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
        <HStack vAlign="center" gap={1} wrap="wrap">
          {single && (
            <>
              <Button
                variant="ghost"
                size="sm"
                label="Copy link"
                icon={<Icon icon={CopyIcon} size="sm" />}
                isDisabled={isRevoking}
                onClick={() => onCopyLink(single)}
              />
              {!singleIsInTrash && single.node && (
                <Button
                  variant="ghost"
                  size="sm"
                  label="Settings"
                  icon={<Icon icon={SettingsIcon} size="sm" />}
                  isDisabled={isRevoking}
                  onClick={() => onManageShare(single)}
                />
              )}
              {singleIsActive && (
                <Button
                  variant="ghost"
                  size="sm"
                  label="Open link"
                  icon={<Icon icon={LinkIcon} size="sm" />}
                  isDisabled={isRevoking}
                  onClick={() => onOpenLink(single)}
                />
              )}
              {!singleIsInTrash && single.node && (
                <Button
                  variant="ghost"
                  size="sm"
                  label="Show in files"
                  icon={<Icon icon={FolderIcon} size="sm" />}
                  isDisabled={isRevoking}
                  onClick={() => onGoToItem(single)}
                />
              )}
            </>
          )}

          <Button
            variant="ghost"
            size="sm"
            label="Stop sharing"
            icon={<Icon icon={TrashIcon} size="sm" />}
            isLoading={isRevoking}
            onClick={() => onStopSharing(selectedShares)}
          />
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

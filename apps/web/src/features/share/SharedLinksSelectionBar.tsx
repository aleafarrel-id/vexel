import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import type { DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Icon } from "@astryxdesign/core/Icon";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { HStack } from "@astryxdesign/core/Stack";
import type { ShareDto } from "@vexel/shared/core";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import {
  CloseIcon,
  CopyIcon,
  FolderIcon,
  LinkIcon,
  SettingsIcon,
  TrashIcon,
} from "../../lib/icons";
import { useDesktopTooltip } from "../../lib/use-desktop-tooltip";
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

interface ToolbarAction {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactElement;
  readonly estimatedWidth: number;
  readonly isLoading?: boolean;
  readonly isDisabled?: boolean;
  readonly isDestructive?: boolean;
  readonly onClick: () => void;
}

const RESERVED_RIGHT_WIDTH = 148;
const COMPACT_RESERVED_RIGHT_WIDTH = 68;
const OVERFLOW_TRIGGER_WIDTH = 40;
const ACTION_GAP_PX = 4;

/**
 * Contextual command bar for the Shared Links view, mirroring DriveSelectionBar's
 * single-row responsive layout and MoreMenu overflow on narrow viewports.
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
  const dt = useDesktopTooltip();
  const barRef = useRef<HTMLDivElement | null>(null);
  const [barWidth, setBarWidth] = useState<number>(() =>
    typeof window !== "undefined" && window.innerWidth < 640 ? 360 : 960,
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

  const count = selectedShares.length;
  const isCompactBar = barWidth < 540;
  const effectiveReservedRightWidth = isCompactBar
    ? COMPACT_RESERVED_RIGHT_WIDTH
    : RESERVED_RIGHT_WIDTH;
  const single = count === 1 ? (selectedShares[0] ?? null) : null;
  const singleState = single ? getShareStateLabel(single) : null;
  const singleIsActive = singleState?.tone === "active";
  const singleIsInTrash = Boolean(single?.node && single.node.deletedAt !== null);

  const actions = useMemo<ToolbarAction[]>(() => {
    const list: ToolbarAction[] = [];

    if (single) {
      list.push({
        id: "copy-link",
        label: "Copy link",
        icon: <Icon icon={CopyIcon} size="sm" />,
        estimatedWidth: 104,
        isDisabled: isRevoking,
        onClick: () => onCopyLink(single),
      });

      if (!singleIsInTrash && single.node) {
        list.push({
          id: "settings",
          label: "Settings",
          icon: <Icon icon={SettingsIcon} size="sm" />,
          estimatedWidth: 96,
          isDisabled: isRevoking,
          onClick: () => onManageShare(single),
        });
      }

      if (singleIsActive) {
        list.push({
          id: "open-link",
          label: "Open link",
          icon: <Icon icon={LinkIcon} size="sm" />,
          estimatedWidth: 104,
          isDisabled: isRevoking,
          onClick: () => onOpenLink(single),
        });
      }

      if (!singleIsInTrash && single.node) {
        list.push({
          id: "show-in-files",
          label: "Show in files",
          icon: <Icon icon={FolderIcon} size="sm" />,
          estimatedWidth: 124,
          isDisabled: isRevoking,
          onClick: () => onGoToItem(single),
        });
      }
    }

    list.push({
      id: "stop-sharing",
      label: "Stop sharing",
      icon: <Icon icon={TrashIcon} size="sm" color="error" />,
      estimatedWidth: 124,
      isLoading: isRevoking,
      isDestructive: true,
      onClick: () => onStopSharing(selectedShares),
    });

    return list;
  }, [
    isRevoking,
    onCopyLink,
    onGoToItem,
    onManageShare,
    onOpenLink,
    onStopSharing,
    selectedShares,
    single,
    singleIsActive,
    singleIsInTrash,
  ]);

  const { visibleActions, overflowActions } = useMemo(() => {
    const budgetWithoutOverflow = Math.max(0, barWidth - effectiveReservedRightWidth);
    const totalNeeded = actions.reduce(
      (sum, item, idx) => sum + item.estimatedWidth + (idx > 0 ? ACTION_GAP_PX : 0),
      0,
    );

    if (totalNeeded <= budgetWithoutOverflow) {
      return { visibleActions: actions, overflowActions: [] as ToolbarAction[] };
    }

    const budgetWithOverflow = Math.max(
      0,
      budgetWithoutOverflow - OVERFLOW_TRIGGER_WIDTH - ACTION_GAP_PX,
    );
    const visible: ToolbarAction[] = [];
    const overflow: ToolbarAction[] = [];
    let used = 0;

    for (const action of actions) {
      const nextCost = action.estimatedWidth + (visible.length > 0 ? ACTION_GAP_PX : 0);
      if (overflow.length === 0 && used + nextCost <= budgetWithOverflow) {
        visible.push(action);
        used += nextCost;
      } else {
        overflow.push(action);
      }
    }

    return { visibleActions: visible, overflowActions: overflow };
  }, [actions, barWidth, effectiveReservedRightWidth]);

  const overflowMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      overflowActions.map((action) => ({
        id: action.id,
        label: action.label,
        icon: action.icon,
        isDisabled: action.isDisabled || action.isLoading,
        variant: action.isDestructive ? "destructive" : undefined,
        onClick: action.onClick,
      })),
    [overflowActions],
  );

  if (count === 0) return null;

  return (
    <Card data-vexel-selection-bar="" variant="default" padding={2} width="100%">
      <HStack ref={barRef} hAlign="between" vAlign="center" gap={2} wrap="nowrap">
        <HStack vAlign="center" gap={1} wrap="nowrap">
          {visibleActions.map((action) => (
            <Button
              key={action.id}
              variant="ghost"
              size="sm"
              label={action.label}
              icon={action.icon}
              isLoading={action.isLoading}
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
              isDisabled={isRevoking}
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

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import type { DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Icon } from "@astryxdesign/core/Icon";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { HStack } from "@astryxdesign/core/Stack";
import type { NodeDto } from "@vexel/shared/core";
import { type ReactElement, memo, useEffect, useMemo, useRef, useState } from "react";
import {
  CloseIcon,
  CopyIcon,
  DetailsPaneIcon,
  DownloadIcon,
  MoveIcon,
  RenameIcon,
  RestoreIcon,
  ShareIcon,
  StarIcon,
  StarSolidIcon,
  TrashIcon,
} from "../../../lib/icons";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";

export interface DriveSelectionBarProps {
  readonly selectedNodes: readonly NodeDto[];
  readonly isTrashView: boolean;
  readonly isStarredView?: boolean;
  readonly isMutating: boolean;
  readonly isAllLoadedSelected?: boolean;
  readonly hasMoreItems?: boolean;
  readonly isDetailsOpen?: boolean;
  readonly onToggleDetails?: () => void;
  readonly onShare: () => void;
  readonly onDownload: () => void;
  readonly onMoveTo: () => void;
  readonly onCopyTo: () => void;
  readonly onToggleStar: () => void;
  readonly onRename: () => void;
  readonly onMoveToTrash: () => void;
  readonly onRestore: () => void;
  readonly onPermanentDelete: () => void;
  readonly onClearSelection: () => void;
}

/**
 * Formats an honest selection count label so paginated Select All (`Ctrl+A` when
 * `hasMoreItems` is true) never implies unloaded items are included.
 */
export function formatSelectionCountLabel(params: {
  readonly count: number;
  readonly isCompactBar: boolean;
  readonly isAllLoadedSelected: boolean;
  readonly hasMoreItems: boolean;
}): { readonly label: string; readonly tooltip: string; readonly liveAnnouncement: string } {
  const { count, isCompactBar, isAllLoadedSelected, hasMoreItems } = params;
  if (hasMoreItems && isAllLoadedSelected) {
    return {
      label: isCompactBar ? `${count} loaded` : `${count} loaded selected`,
      tooltip: `${count} loaded items selected (clear)`,
      liveAnnouncement: `${count} loaded items selected. Scroll to load more items.`,
    };
  }
  return {
    label: isCompactBar ? `${count}` : `${count} selected`,
    tooltip: `${count} selected (clear)`,
    liveAnnouncement: count === 1 ? "1 item selected" : `${count} items selected`,
  };
}

interface ToolbarAction {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactElement;
  readonly estimatedWidth: number;
  readonly isDisabled?: boolean;
  readonly isDestructive?: boolean;
  readonly onClick: () => void;
}

const RESERVED_RIGHT_WIDTH = 276;
const OVERFLOW_TRIGGER_WIDTH = 40;
const ACTION_GAP_PX = 4;

/**
 * OneDrive-style contextual command bar rendered between the directory header
 * and file table whenever one or more items are selected.
 * Automatically spills lower-priority actions into a MoreMenu (...) dropdown
 * whenever horizontal toolbar space is tight.
 */
export const DriveSelectionBar = memo(function DriveSelectionBar({
  selectedNodes,
  isTrashView,
  isStarredView = false,
  isMutating,
  isAllLoadedSelected = false,
  hasMoreItems = false,
  isDetailsOpen = false,
  onToggleDetails,
  onShare,
  onDownload,
  onMoveTo,
  onCopyTo,
  onToggleStar,
  onRename,
  onMoveToTrash,
  onRestore,
  onPermanentDelete,
  onClearSelection,
}: DriveSelectionBarProps) {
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

  const count = selectedNodes.length;
  const isCompactBar = barWidth < 540;
  const isPartialSelectAll = hasMoreItems && isAllLoadedSelected;
  const effectiveReservedRightWidth =
    (isCompactBar ? 132 : RESERVED_RIGHT_WIDTH) + (isPartialSelectAll ? 56 : 0);
  const selectionSummary = formatSelectionCountLabel({
    count,
    isCompactBar,
    isAllLoadedSelected,
    hasMoreItems,
  });
  const allStarred = selectedNodes.every((node) => node.isStarred);
  const canShare = count === 1;
  const canRename = count === 1;

  const actions = useMemo<ToolbarAction[]>(() => {
    if (isTrashView) {
      return [
        {
          id: "restore",
          label: "Restore",
          icon: <Icon icon={RestoreIcon} size="sm" />,
          estimatedWidth: 96,
          isDisabled: isMutating,
          onClick: onRestore,
        },
        {
          id: "permanent-delete",
          label: "Delete permanently",
          icon: <Icon icon={TrashIcon} size="sm" color="error" />,
          estimatedWidth: 164,
          isDisabled: isMutating,
          isDestructive: true,
          onClick: onPermanentDelete,
        },
      ];
    }

    const list: ToolbarAction[] = [];

    if (canShare) {
      list.push({
        id: "share",
        label: "Share",
        icon: <Icon icon={ShareIcon} size="sm" />,
        estimatedWidth: 84,
        isDisabled: isMutating,
        onClick: onShare,
      });
    }

    list.push(
      {
        id: "download",
        label: "Download",
        icon: <Icon icon={DownloadIcon} size="sm" />,
        estimatedWidth: 108,
        isDisabled: isMutating,
        onClick: onDownload,
      },
      {
        id: "move",
        label: "Move to",
        icon: <Icon icon={MoveIcon} size="sm" />,
        estimatedWidth: 98,
        isDisabled: isMutating,
        onClick: onMoveTo,
      },
      {
        id: "copy",
        label: "Copy to",
        icon: <Icon icon={CopyIcon} size="sm" />,
        estimatedWidth: 96,
        isDisabled: isMutating,
        onClick: onCopyTo,
      },
    );

    if (canRename) {
      list.push({
        id: "rename",
        label: "Rename",
        icon: <Icon icon={RenameIcon} size="sm" />,
        estimatedWidth: 96,
        isDisabled: isMutating,
        onClick: onRename,
      });
    }

    list.push({
      id: "star",
      label: allStarred ? "Remove star" : "Star",
      icon: (
        <Icon
          icon={allStarred ? StarSolidIcon : StarIcon}
          size="sm"
          color={allStarred ? "accent" : undefined}
        />
      ),
      estimatedWidth: allStarred ? 124 : 78,
      isDisabled: isMutating,
      onClick: onToggleStar,
    });

    if (!isStarredView) {
      list.push({
        id: "delete",
        label: "Delete",
        icon: <Icon icon={TrashIcon} size="sm" />,
        estimatedWidth: 92,
        isDisabled: isMutating,
        isDestructive: true,
        onClick: onMoveToTrash,
      });
    }

    return list;
  }, [
    allStarred,
    canRename,
    canShare,
    isMutating,
    isStarredView,
    isTrashView,
    onCopyTo,
    onDownload,
    onMoveTo,
    onMoveToTrash,
    onPermanentDelete,
    onRename,
    onRestore,
    onShare,
    onToggleStar,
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
        isDisabled: action.isDisabled,
        variant: action.isDestructive ? "destructive" : undefined,
        onClick: action.onClick,
      })),
    [overflowActions],
  );

  if (count === 0) return null;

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
        {selectionSummary.liveAnnouncement}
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
              isDisabled={isMutating}
            />
          )}
        </HStack>

        <HStack vAlign="center" gap={1.5} wrap="nowrap">
          <Button
            variant="secondary"
            size="sm"
            label={selectionSummary.label}
            tooltip={dt(selectionSummary.tooltip)}
            icon={<Icon icon={CloseIcon} size="sm" />}
            onClick={onClearSelection}
          />
          {onToggleDetails && (
            <Button
              variant={isDetailsOpen ? "secondary" : "ghost"}
              size="sm"
              isIconOnly={isCompactBar}
              label="Details"
              tooltip={dt(isDetailsOpen ? "Hide details pane" : "Show details pane")}
              aria-pressed={isDetailsOpen}
              icon={
                <Icon
                  icon={DetailsPaneIcon}
                  size="sm"
                  color={isDetailsOpen ? "accent" : undefined}
                />
              }
              onClick={onToggleDetails}
            />
          )}
        </HStack>
      </HStack>
    </Card>
  );
});

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import type { DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Icon } from "@astryxdesign/core/Icon";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { HStack } from "@astryxdesign/core/Stack";
import type { NodeDto } from "@vexel/shared/core";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon, DownloadIcon, RenameIcon, TrashIcon } from "../../lib/icons";
import { useDesktopTooltip } from "../../lib/use-desktop-tooltip";

export interface GuestSelectionBarProps {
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

export function GuestSelectionBar({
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

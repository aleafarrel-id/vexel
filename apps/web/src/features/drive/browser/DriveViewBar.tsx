import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { DetailsPaneIcon, ListIcon, RetryIcon, TilesIcon } from "../../../lib/icons";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import type { DriveViewMode } from "../../../stores/view.store";

export interface DriveViewBarProps {
  readonly viewMode: DriveViewMode;
  readonly onViewModeChange: (mode: DriveViewMode) => void;
  readonly itemCount: number | null;
  readonly hasMoreItems?: boolean | undefined;
  readonly isRefreshing: boolean;
  readonly onRefresh: () => void;
  readonly isDetailsOpen?: boolean;
  readonly onToggleDetails?: () => void;
}

/**
 * Occupies the command bar slot when no items are selected, providing a compact
 * view-mode selector and a separate Refresh button.
 */
export function DriveViewBar({
  viewMode,
  onViewModeChange,
  itemCount,
  hasMoreItems = false,
  isRefreshing,
  onRefresh,
  isDetailsOpen = false,
  onToggleDetails,
}: DriveViewBarProps) {
  const dt = useDesktopTooltip();
  const countLabel =
    itemCount === null
      ? ""
      : hasMoreItems
        ? `${itemCount}+ items`
        : itemCount === 1
          ? "1 item"
          : `${itemCount} items`;

  return (
    <HStack
      role="toolbar"
      aria-label="View options"
      data-vexel-view-bar=""
      hAlign="between"
      vAlign="center"
      paddingInline={1}
      width="100%"
    >
      <Text type="supporting" hasTabularNumbers aria-live="polite" aria-atomic="true">
        {countLabel}
      </Text>

      <HStack vAlign="center" gap={1.5}>
        <SegmentedControl
          label="View mode"
          size="sm"
          value={viewMode}
          onChange={(value) => {
            if (value === "list" || value === "tiles") onViewModeChange(value);
          }}
        >
          <SegmentedControlItem
            value="list"
            label="List view"
            isLabelHidden
            icon={<Icon icon={ListIcon} size="sm" />}
          />
          <SegmentedControlItem
            value="tiles"
            label="Grid view"
            isLabelHidden
            icon={<Icon icon={TilesIcon} size="sm" />}
          />
        </SegmentedControl>

        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          label="Refresh"
          tooltip={dt("Refresh")}
          isLoading={isRefreshing}
          icon={<Icon icon={RetryIcon} size="sm" color="secondary" />}
          onClick={onRefresh}
        />

        {onToggleDetails && (
          <Button
            variant={isDetailsOpen ? "secondary" : "ghost"}
            size="sm"
            isIconOnly
            label={isDetailsOpen ? "Hide details pane" : "Show details pane"}
            tooltip={dt(isDetailsOpen ? "Hide details pane" : "Details")}
            aria-pressed={isDetailsOpen}
            icon={
              <Icon
                icon={DetailsPaneIcon}
                size="sm"
                color={isDetailsOpen ? "accent" : "secondary"}
              />
            }
            onClick={onToggleDetails}
          />
        )}
      </HStack>
    </HStack>
  );
}

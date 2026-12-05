import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { LayoutFooter } from "@astryxdesign/core/Layout";
import { HStack } from "@astryxdesign/core/Stack";
import { DRIVE_DESTINATIONS, type DriveDestinationId } from "./drive-destinations";

export interface DriveMobileBottomNavProps {
  readonly selectedId: DriveDestinationId;
  readonly onSelectDestination: (id: DriveDestinationId) => void;
}

const SHORT_LABELS: Readonly<Record<DriveDestinationId, string>> = {
  "my-files": "Files",
  starred: "Starred",
  shared: "Shared",
  trash: "Trash",
};

/**
 * Sticky bottom navigation bar rendered on phone portrait viewports (`< 640px`)
 * inside `Layout`'s `footer` slot so core Drive destinations stay one thumb-tap away.
 */
export function DriveMobileBottomNav({
  selectedId,
  onSelectDestination,
}: DriveMobileBottomNavProps) {
  return (
    <LayoutFooter hasDivider padding={0}>
      <HStack
        as="nav"
        data-vexel-mobile-bottom-nav=""
        aria-label="Drive destinations"
        hAlign="around"
        vAlign="center"
        gap={1}
        width="100%"
      >
        {DRIVE_DESTINATIONS.map((destination) => {
          const isSelected = destination.id === selectedId;
          return (
            <Button
              key={destination.id}
              data-vexel-mobile-nav-item=""
              data-selected={isSelected ? "selected" : undefined}
              variant="ghost"
              size="md"
              label={SHORT_LABELS[destination.id]}
              aria-current={isSelected ? "page" : undefined}
              icon={
                <Icon
                  icon={isSelected ? destination.activeIcon : destination.icon}
                  size="md"
                  color={isSelected ? "accent" : "secondary"}
                />
              }
              onClick={() => onSelectDestination(destination.id)}
            />
          );
        })}
      </HStack>
    </LayoutFooter>
  );
}

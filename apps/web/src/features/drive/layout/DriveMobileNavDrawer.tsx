import { Drawer } from "@astryxdesign/core/Drawer";
import { VStack } from "@astryxdesign/core/Stack";
import { DriveSidebar, type DriveSidebarProps } from "./DriveSidebar";

export interface DriveMobileNavDrawerProps
  extends Omit<DriveSidebarProps, "isDrawerMode" | "onCloseDrawer"> {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
}

/**
 * Lazy-loaded compact/mobile navigation drawer wrapping `DriveSidebar` so phones
 * never download or parse `Drawer`, `SideNav`, or `ProgressBar` during initial `/drive` load.
 */
export function DriveMobileNavDrawer({
  isOpen,
  onOpenChange,
  ...sidebarProps
}: DriveMobileNavDrawerProps) {
  return (
    <Drawer
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      side="start"
      width={272}
      padding={0}
      label="Workspace navigation"
    >
      <VStack data-vexel-mobile-drawer="" height="100%" width="100%" gap={0}>
        <DriveSidebar {...sidebarProps} isDrawerMode onCloseDrawer={() => onOpenChange(false)} />
      </VStack>
    </Drawer>
  );
}

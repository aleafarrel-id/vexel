import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type CSSProperties, memo, useState } from "react";
import { BrandLogo } from "../../../components/BrandLogo";
import {
  CollapseSidebarIcon,
  ExpandSidebarIcon,
  LogOutIcon,
  SettingsIcon,
  StorageIcon,
} from "../../../lib/icons";
import { DroppableSidebarTarget } from "../browser/DriveDndPrimitives";
import {
  DROP_SIDEBAR_MY_FILES,
  DROP_SIDEBAR_STARRED,
  DROP_SIDEBAR_TRASH,
} from "../browser/drive-dnd";
import { DRIVE_DESTINATIONS, type DriveDestinationId } from "./drive-destinations";
import type { StorageMeterState } from "./storage-meter";

const DEFAULT_SIDEBAR_WIDTH = 268;
const SIDEBAR_MIN_WIDTH = 220;
const SIDEBAR_MAX_WIDTH = 360;
const SIDEBAR_COLLAPSED_STORAGE_KEY = "vexel:drive-sidebar:collapsed:v1";
const SIDEBAR_RESIZE_AUTO_SAVE_ID = "vexel:drive-sidebar:width:v1";

type SidebarStyle = CSSProperties & {
  "--vexel-sidebar-expanded-width": string;
};

function readStoredSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writeStoredSidebarCollapsed(isCollapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(isCollapsed));
  } catch {
    // Keep the sidebar usable when browser storage is unavailable.
  }
}

interface SidebarStorageSectionProps {
  readonly isCollapsed: boolean;
  readonly meter: StorageMeterState;
}

function SidebarStorageSection({ isCollapsed, meter }: SidebarStorageSectionProps) {
  return (
    <VStack data-vexel-sidebar-storage="" gap={0}>
      <VStack
        data-vexel-sidebar-storage-details=""
        aria-hidden={isCollapsed}
        gap={1.5}
        paddingInline={1}
      >
        <HStack hAlign="between" vAlign="center">
          <Text type="label">Storage</Text>
          <Text type="supporting" hasTabularNumbers>
            {meter.label}
          </Text>
        </HStack>
        <ProgressBar label="Storage usage" isLabelHidden value={meter.value} max={meter.max} />
      </VStack>
      <VStack data-vexel-sidebar-storage-compact="" gap={0}>
        <SideNavSection title="Storage" isHeaderHidden>
          <SideNavItem label={`Storage (${meter.label})`} icon={StorageIcon} />
        </SideNavSection>
      </VStack>
    </VStack>
  );
}

export interface DriveSidebarProps {
  readonly instanceName: string;
  readonly accountDisplayName: string;
  readonly isAdmin: boolean;
  readonly selectedId: DriveDestinationId;
  readonly onSelectDestination: (id: DriveDestinationId) => void;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly onOpenSettings: () => void;
  readonly onSignOut: () => void;
  readonly isDndEnabled?: boolean | undefined;
  readonly canDropOnMyFiles?: boolean | undefined;
  readonly isDrawerMode?: boolean | undefined;
  readonly onCloseDrawer?: (() => void) | undefined;
}

export const DriveSidebar = memo(function DriveSidebar({
  instanceName,
  accountDisplayName,
  isAdmin,
  selectedId,
  onSelectDestination,
  storageMeter,
  isLoggingOut,
  onOpenSettings,
  onSignOut,
  isDndEnabled = false,
  canDropOnMyFiles = false,
  isDrawerMode = false,
  onCloseDrawer,
}: DriveSidebarProps) {
  const [isCollapsed, setIsCollapsed] = useState(readStoredSidebarCollapsed);
  const effectiveCollapsed = isDrawerMode ? false : isCollapsed;
  const [hasSidebarToggled, setHasSidebarToggled] = useState(false);
  const [sidebarAnimationWidth, setSidebarAnimationWidth] = useState(DEFAULT_SIDEBAR_WIDTH);

  const sidebarStyle: SidebarStyle = {
    "--vexel-sidebar-expanded-width": `${sidebarAnimationWidth}px`,
  };

  const handleSidebarCollapsedChange = (collapsed: boolean) => {
    if (collapsed && !isCollapsed) {
      const currentWidth = document
        .querySelector<HTMLElement>("[data-vexel-workspace-shell] .astryx-side-nav")
        ?.getBoundingClientRect().width;
      if (currentWidth) setSidebarAnimationWidth(currentWidth);
    }
    setHasSidebarToggled(true);
    setIsCollapsed(collapsed);
    writeStoredSidebarCollapsed(collapsed);
  };

  return (
    // Keep resizing bounded while expanded; only the explicit toggle enables collapse.
    <SideNav
      data-vexel-sidebar-collapsed={effectiveCollapsed}
      data-vexel-sidebar-has-toggled={hasSidebarToggled}
      style={sidebarStyle}
      collapsible={
        isDrawerMode
          ? undefined
          : {
              isCollapsed: effectiveCollapsed,
              onCollapsedChange: handleSidebarCollapsedChange,
              hasButton: false,
            }
      }
      resizable={
        isDrawerMode
          ? undefined
          : {
              defaultWidth: DEFAULT_SIDEBAR_WIDTH,
              minWidth: SIDEBAR_MIN_WIDTH,
              maxWidth: SIDEBAR_MAX_WIDTH,
              autoSaveId: SIDEBAR_RESIZE_AUTO_SAVE_ID,
              onWidthChange: setSidebarAnimationWidth,
            }
      }
      header={
        <VStack paddingBlock={3}>
          {isDrawerMode && onCloseDrawer ? (
            <HStack hAlign="between" vAlign="center" paddingInlineEnd={2} width="100%">
              <SideNavHeading heading={instanceName} icon={<BrandLogo size={26} />} />
              <Button
                variant="ghost"
                size="sm"
                label="Close navigation"
                isIconOnly
                icon={<Icon icon={CollapseSidebarIcon} size="sm" />}
                onClick={onCloseDrawer}
              />
            </HStack>
          ) : (
            <SideNavHeading heading={instanceName} icon={<BrandLogo size={26} />} />
          )}
        </VStack>
      }
      topContent={
        isDrawerMode ? (
          <HStack
            hAlign="start"
            vAlign="center"
            paddingInline={4}
            paddingBlockStart={2}
            paddingBlockEnd={2}
          >
            <Text type="label">{accountDisplayName}</Text>
          </HStack>
        ) : effectiveCollapsed ? (
          <HStack hAlign="center" paddingBlock={1}>
            <Button
              variant="ghost"
              size="sm"
              label="Expand sidebar"
              isIconOnly
              icon={<Icon icon={ExpandSidebarIcon} size="sm" />}
              onClick={() => handleSidebarCollapsedChange(false)}
            />
          </HStack>
        ) : (
          <HStack hAlign="between" vAlign="center" paddingInline={4} paddingBlock={1}>
            <Text type="label">{accountDisplayName}</Text>
            <Button
              variant="ghost"
              size="sm"
              label="Collapse sidebar"
              isIconOnly
              icon={<Icon icon={CollapseSidebarIcon} size="sm" />}
              onClick={() => handleSidebarCollapsedChange(true)}
            />
          </HStack>
        )
      }
      footer={
        <VStack gap={3} padding={2}>
          <SidebarStorageSection isCollapsed={effectiveCollapsed} meter={storageMeter} />
          <SideNavSection title="Account" isHeaderHidden>
            <VStack gap={2}>
              <SideNavItem
                label={isAdmin ? "Workspace Settings" : "Account Settings"}
                icon={SettingsIcon}
                onClick={onOpenSettings}
              />
              <SideNavItem
                label={isLoggingOut ? "Signing out…" : "Sign out"}
                icon={LogOutIcon}
                isDisabled={isLoggingOut}
                onClick={onSignOut}
              />
            </VStack>
          </SideNavSection>
        </VStack>
      }
    >
      <SideNavSection title="Drive" isHeaderHidden>
        <VStack gap={2}>
          {DRIVE_DESTINATIONS.map((destination) => {
            const isSelected = destination.id === selectedId;
            const navItem = (
              <SideNavItem
                key={destination.id}
                label={destination.label}
                icon={isSelected ? destination.activeIcon : destination.icon}
                isSelected={isSelected}
                onClick={() => onSelectDestination(destination.id)}
              />
            );

            if (destination.id === "my-files") {
              return (
                <DroppableSidebarTarget
                  key={destination.id}
                  dropId={DROP_SIDEBAR_MY_FILES}
                  isDisabled={!isDndEnabled || !canDropOnMyFiles}
                >
                  {navItem}
                </DroppableSidebarTarget>
              );
            }

            if (destination.id === "starred") {
              return (
                <DroppableSidebarTarget
                  key={destination.id}
                  dropId={DROP_SIDEBAR_STARRED}
                  isDisabled={!isDndEnabled || selectedId === "trash" || selectedId === "starred"}
                >
                  {navItem}
                </DroppableSidebarTarget>
              );
            }

            if (destination.id === "trash") {
              return (
                <DroppableSidebarTarget
                  key={destination.id}
                  dropId={DROP_SIDEBAR_TRASH}
                  isDisabled={!isDndEnabled || selectedId === "trash"}
                >
                  {navItem}
                </DroppableSidebarTarget>
              );
            }

            return navItem;
          })}
        </VStack>
      </SideNavSection>
    </SideNav>
  );
});

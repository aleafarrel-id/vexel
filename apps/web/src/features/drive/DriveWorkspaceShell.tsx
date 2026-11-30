import { AppShell } from "@astryxdesign/core/AppShell";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon, type IconType } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_USER_QUOTA_BYTES, formatBytes } from "@vexel/shared";
import { type CSSProperties, useMemo, useState } from "react";
import { BrandLogo } from "../../components/BrandLogo";
import { EmptyIllustration } from "../../components/EmptyIllustration";
import { ThemeSwitcher } from "../../components/ThemeSwitcher";
import {
  CollapseSidebarIcon,
  ExpandSidebarIcon,
  FolderIcon,
  FolderSolidIcon,
  LinkBoldIcon,
  LinkIcon,
  LogOutIcon,
  PlusIcon,
  SettingsIcon,
  StarIcon,
  StarSolidIcon,
  StorageIcon,
  TrashIcon,
  TrashSolidIcon,
  UploadIcon,
} from "../../lib/icons";
import { useLogout, useMe } from "../../lib/queries/auth.queries";
import { useSystemStatus } from "../../lib/queries/system.queries";
import { useAppToast } from "../../lib/toast";
import { useAuthStore } from "../../stores/auth.store";

type DriveDestinationId = "my-files" | "starred" | "shared" | "trash";

interface DriveDestination {
  readonly id: DriveDestinationId;
  readonly label: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly illustrationSrc: string;
  readonly icon: IconType;
  readonly activeIcon: IconType;
}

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

const DRIVE_DESTINATIONS = [
  {
    id: "my-files",
    label: "My Files",
    emptyTitle: "Your drive is ready",
    emptyDescription:
      "Drag files or folders here, or use New in the toolbar above to start organizing your cloud storage.",
    illustrationSrc: "/folder-empty-state.svg",
    icon: FolderIcon,
    activeIcon: FolderSolidIcon,
  },
  {
    id: "starred",
    label: "Starred",
    emptyTitle: "No starred items yet",
    emptyDescription: "Star important files and folders so you can reach them in a single click.",
    illustrationSrc: "/starred-empty-state.svg",
    icon: StarIcon,
    activeIcon: StarSolidIcon,
  },
  {
    id: "shared",
    label: "Shared Links",
    emptyTitle: "No active share links",
    emptyDescription:
      "Create password-protected or expiring capability links for any file or folder.",
    illustrationSrc: "/shared-links-empty-state.svg",
    icon: LinkIcon,
    activeIcon: LinkBoldIcon,
  },
  {
    id: "trash",
    label: "Trash",
    emptyTitle: "Trash is empty",
    emptyDescription: "Items moved to Trash stay recoverable for 30 days before permanent cleanup.",
    illustrationSrc: "/trash-empty-state.svg",
    icon: TrashIcon,
    activeIcon: TrashSolidIcon,
  },
] as const satisfies readonly DriveDestination[];

interface SidebarStorageSectionProps {
  readonly isCollapsed: boolean;
  readonly usedBytes: number;
  readonly quotaBytes: number;
  readonly isUnlimited: boolean;
  readonly quotaLabel: string;
}

function SidebarStorageSection({
  isCollapsed,
  usedBytes,
  quotaBytes,
  isUnlimited,
  quotaLabel,
}: SidebarStorageSectionProps) {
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
            {quotaLabel}
          </Text>
        </HStack>
        <ProgressBar
          label="Storage quota usage"
          isLabelHidden
          value={isUnlimited ? 0 : usedBytes}
          max={isUnlimited ? 100 : Math.max(quotaBytes, 1)}
        />
      </VStack>
      <VStack data-vexel-sidebar-storage-compact="" gap={0}>
        <SideNavSection title="Storage" isHeaderHidden>
          <SideNavItem label={`Storage (${quotaLabel})`} icon={StorageIcon} />
        </SideNavSection>
      </VStack>
    </VStack>
  );
}

interface CreateActionMenuProps {
  readonly onNotifyPreview: (title: string, description: string, uniqueID: string) => void;
}

function CreateActionMenu({ onNotifyPreview }: CreateActionMenuProps) {
  const items = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "New folder",
        icon: <Icon icon={FolderSolidIcon} color="yellow" size="sm" />,
        onClick: () =>
          onNotifyPreview(
            "Folder actions",
            "File & folder creation lands in Milestone 3.",
            "drive-folder-preview",
          ),
      },
      { type: "divider" },
      {
        label: "Upload files",
        icon: UploadIcon,
        onClick: () =>
          onNotifyPreview(
            "Upload queue",
            "Resumable chunked uploads open in Milestone 3.",
            "drive-upload-preview",
          ),
      },
      {
        label: "Upload folder",
        icon: FolderIcon,
        onClick: () =>
          onNotifyPreview(
            "Folder upload",
            "Resumable folder uploads open in Milestone 3.",
            "drive-folder-upload-preview",
          ),
      },
    ],
    [onNotifyPreview],
  );

  return (
    <DropdownMenu
      renderTrigger={(triggerProps) => (
        <Button
          {...triggerProps}
          variant="primary"
          label="New"
          icon={<Icon icon={PlusIcon} size="sm" />}
        />
      )}
      placement="below"
      alignment="end"
      menuWidth={200}
      items={items}
    />
  );
}

/**
 * Authenticated Drive shell with collapsible OneDrive-style navigation,
 * storage quota telemetry, and illustrated empty states.
 */
export function DriveWorkspaceShell() {
  const [selectedId, setSelectedId] = useState<DriveDestinationId>("my-files");
  const [isCollapsed, setIsCollapsed] = useState(readStoredSidebarCollapsed);
  const [hasSidebarToggled, setHasSidebarToggled] = useState(false);
  const [sidebarAnimationWidth, setSidebarAnimationWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const navigate = useNavigate();
  const showToast = useAppToast();

  const sidebarStyle: SidebarStyle = {
    "--vexel-sidebar-expanded-width": `${sidebarAnimationWidth}px`,
  };

  const storeUser = useAuthStore((s) => s.user);
  const { data: queryUser } = useMe();
  const { data: systemStatus } = useSystemStatus();
  const { mutate: logout, isPending: isLoggingOut } = useLogout();

  const currentUser = queryUser ?? storeUser;
  const instanceName = systemStatus?.instanceName?.trim() || "Vexel";
  const accountDisplayName = currentUser?.name?.trim() || currentUser?.email || "Workspace";

  const usedBytes = currentUser?.storageUsed ?? 0;
  const quotaBytes = currentUser?.storageQuota ?? DEFAULT_USER_QUOTA_BYTES;
  const isUnlimited = quotaBytes < 0;
  const quotaLabel = isUnlimited
    ? `${formatBytes(usedBytes)} used`
    : `${formatBytes(usedBytes)} / ${formatBytes(quotaBytes)}`;

  const activeDestination =
    DRIVE_DESTINATIONS.find((item) => item.id === selectedId) ?? DRIVE_DESTINATIONS[0];

  const notifyPreview = useMemo(
    () => (title: string, description: string, uniqueID: string) => {
      showToast({ title, description, uniqueID });
    },
    [showToast],
  );

  const handleSignOut = () => {
    logout(undefined, {
      onSettled: () => {
        showToast({ title: "Signed out", uniqueID: "auth-logout-ok" });
        void navigate({ to: "/login", replace: true });
      },
    });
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
    <AppShell
      data-vexel-workspace-shell=""
      contentPadding={0}
      sideNav={
        // Keep resizing bounded while expanded; only the explicit toggle enables collapse.
        <SideNav
          data-vexel-sidebar-collapsed={isCollapsed}
          data-vexel-sidebar-has-toggled={hasSidebarToggled}
          style={sidebarStyle}
          collapsible={
            isCollapsed
              ? { isCollapsed, onCollapsedChange: handleSidebarCollapsedChange, hasButton: false }
              : false
          }
          resizable={{
            defaultWidth: DEFAULT_SIDEBAR_WIDTH,
            minWidth: SIDEBAR_MIN_WIDTH,
            maxWidth: SIDEBAR_MAX_WIDTH,
            autoSaveId: SIDEBAR_RESIZE_AUTO_SAVE_ID,
          }}
          header={
            <VStack paddingBlock={3}>
              <SideNavHeading heading={instanceName} icon={<BrandLogo size={26} />} />
            </VStack>
          }
          topContent={
            isCollapsed ? (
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
              <SidebarStorageSection
                isCollapsed={isCollapsed}
                usedBytes={usedBytes}
                quotaBytes={quotaBytes}
                isUnlimited={isUnlimited}
                quotaLabel={quotaLabel}
              />
              <SideNavSection title="Account" isHeaderHidden>
                <VStack gap={2}>
                  <SideNavItem
                    label={
                      currentUser?.role === "ADMIN" ? "Workspace Settings" : "Account Settings"
                    }
                    icon={SettingsIcon}
                    onClick={() =>
                      notifyPreview(
                        "Coming in Milestone 3-4",
                        "Settings & Admin console are next on the roadmap.",
                        "drive-settings-preview",
                      )
                    }
                  />
                  <SideNavItem
                    label={isLoggingOut ? "Signing out…" : "Sign out"}
                    icon={LogOutIcon}
                    isDisabled={isLoggingOut}
                    onClick={handleSignOut}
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
                return (
                  <SideNavItem
                    key={destination.id}
                    label={destination.label}
                    icon={isSelected ? destination.activeIcon : destination.icon}
                    isSelected={isSelected}
                    onClick={() => setSelectedId(destination.id)}
                  />
                );
              })}
            </VStack>
          </SideNavSection>
        </SideNav>
      }
    >
      <Layout
        height="fill"
        header={
          <LayoutHeader label="Workspace toolbar" padding={4}>
            <HStack hAlign="between" vAlign="center" gap={3} wrap="wrap">
              <Heading level={1}>{activeDestination.label}</Heading>
              <HStack vAlign="center" gap={2} wrap="wrap">
                <ThemeSwitcher isCompact />
                <CreateActionMenu onNotifyPreview={notifyPreview} />
              </HStack>
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={6}>
            <VStack height="100%" vAlign="center" hAlign="center">
              <EmptyState
                headingLevel={2}
                title={activeDestination.emptyTitle}
                description={activeDestination.emptyDescription}
                icon={<EmptyIllustration src={activeDestination.illustrationSrc} />}
              />
            </VStack>
          </LayoutContent>
        }
      />
    </AppShell>
  );
}

import { AppShell } from "@astryxdesign/core/AppShell";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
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
import { useState } from "react";
import { BrandLogo } from "../../components/BrandLogo";
import { ThemeSwitcher } from "../../components/ThemeSwitcher";
import {
  CollapseSidebarIcon,
  ExpandSidebarIcon,
  FolderIcon,
  FolderPlusIcon,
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
  readonly icon: IconType;
  readonly activeIcon: IconType;
}

const DRIVE_DESTINATIONS: readonly DriveDestination[] = [
  {
    id: "my-files",
    label: "My Files",
    emptyTitle: "Your drive is ready",
    emptyDescription:
      "Drag files or folders here, or use Create in the toolbar above to start organizing your cloud storage.",
    icon: FolderIcon,
    activeIcon: FolderSolidIcon,
  },
  {
    id: "starred",
    label: "Starred",
    emptyTitle: "No starred items yet",
    emptyDescription: "Star important files and folders so you can reach them in a single click.",
    icon: StarIcon,
    activeIcon: StarSolidIcon,
  },
  {
    id: "shared",
    label: "Shared Links",
    emptyTitle: "No active share links",
    emptyDescription:
      "Create password-protected or expiring capability links for any file or folder.",
    icon: LinkIcon,
    activeIcon: LinkBoldIcon,
  },
  {
    id: "trash",
    label: "Trash",
    emptyTitle: "Trash is empty",
    emptyDescription: "Items moved to Trash stay recoverable for 30 days before permanent cleanup.",
    icon: TrashIcon,
    activeIcon: TrashSolidIcon,
  },
];

export function DriveWorkspaceShell() {
  const [selectedId, setSelectedId] = useState<DriveDestinationId>("my-files");
  const [isCollapsed, setIsCollapsed] = useState(false);
  const navigate = useNavigate();
  const showToast = useAppToast();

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

  const handleSignOut = () => {
    logout(undefined, {
      onSettled: () => {
        showToast({ title: "Signed out", uniqueID: "auth-logout-ok" });
        void navigate({ to: "/login", replace: true });
      },
    });
  };

  return (
    <AppShell
      contentPadding={0}
      sideNav={
        <SideNav
          collapsible={{ hasButton: false }}
          resizable={{
            defaultWidth: 268,
            minWidth: 220,
            maxWidth: 360,
            isCollapsed,
            onCollapseChange: setIsCollapsed,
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
                  onClick={() => setIsCollapsed(false)}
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
                  onClick={() => setIsCollapsed(true)}
                />
              </HStack>
            )
          }
          footer={
            <VStack gap={3} padding={2}>
              {isCollapsed ? (
                <SideNavSection title="Storage" isHeaderHidden>
                  <SideNavItem label={`Storage (${quotaLabel})`} icon={StorageIcon} />
                </SideNavSection>
              ) : (
                <VStack gap={1.5} paddingInline={1}>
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
              )}
              <SideNavSection title="Account" isHeaderHidden>
                <VStack gap={2}>
                  <SideNavItem
                    label={
                      currentUser?.role === "ADMIN" ? "Workspace Settings" : "Account Settings"
                    }
                    icon={SettingsIcon}
                    onClick={() => {
                      showToast({
                        title: "Coming in Milestone 3-4",
                        description: "Settings & Admin console are next on the roadmap.",
                        uniqueID: "drive-settings-preview",
                      });
                    }}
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
              <Heading level={1}>{activeDestination?.label ?? "My Files"}</Heading>
              <HStack vAlign="center" gap={2} wrap="wrap">
                <ThemeSwitcher isCompact />
                <DropdownMenu
                  renderTrigger={(triggerProps) => (
                    <Button
                      {...triggerProps}
                      variant="primary"
                      label="Create"
                      icon={<Icon icon={PlusIcon} size="sm" />}
                    />
                  )}
                  placement="below"
                  alignment="end"
                  menuWidth={200}
                  items={[
                    {
                      label: "New folder",
                      icon: FolderPlusIcon,
                      onClick: () => {
                        showToast({
                          title: "Folder actions",
                          description: "File & folder creation lands in Milestone 3.",
                          uniqueID: "drive-folder-preview",
                        });
                      },
                    },
                    { type: "divider" },
                    {
                      label: "Upload files",
                      icon: UploadIcon,
                      onClick: () => {
                        showToast({
                          title: "Upload queue",
                          description: "Resumable chunked uploads open in Milestone 3.",
                          uniqueID: "drive-upload-preview",
                        });
                      },
                    },
                    {
                      label: "Upload folder",
                      icon: FolderIcon,
                      onClick: () => {
                        showToast({
                          title: "Folder upload",
                          description: "Resumable folder uploads open in Milestone 3.",
                          uniqueID: "drive-folder-upload-preview",
                        });
                      },
                    },
                  ]}
                />
              </HStack>
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={6}>
            <VStack height="100%" vAlign="center" hAlign="center">
              <EmptyState
                headingLevel={2}
                title={activeDestination?.emptyTitle ?? "Your drive is ready"}
                description={activeDestination?.emptyDescription}
                icon={<Icon icon={activeDestination?.icon ?? FolderIcon} size="lg" />}
              />
            </VStack>
          </LayoutContent>
        }
      />
    </AppShell>
  );
}

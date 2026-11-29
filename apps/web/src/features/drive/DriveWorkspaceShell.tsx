import { AppShell } from "@astryxdesign/core/AppShell";
import { Button } from "@astryxdesign/core/Button";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon, type IconType } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { NavIcon } from "@astryxdesign/core/NavIcon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_USER_QUOTA_BYTES, formatBytes } from "@vexel/shared";
import { useState } from "react";
import { ThemeSwitcher } from "../../components/ThemeSwitcher";
import {
  CloudIcon,
  FolderIcon,
  FolderPlusIcon,
  LinkIcon,
  LogOutIcon,
  SettingsIcon,
  StarIcon,
  TrashIcon,
  UploadIcon,
} from "../../lib/icons";
import { useLogout, useMe } from "../../lib/queries/auth.queries";
import { useSystemStatus } from "../../lib/queries/system.queries";
import { useAuthStore } from "../../stores/auth.store";

type DriveDestinationId = "my-files" | "starred" | "shared" | "trash";

interface DriveDestination {
  readonly id: DriveDestinationId;
  readonly label: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly icon: IconType;
}

const DRIVE_DESTINATIONS: readonly DriveDestination[] = [
  {
    id: "my-files",
    label: "My Files",
    emptyTitle: "Your drive is ready",
    emptyDescription:
      "Drop files or folders anywhere in this workspace, or upload directly to start organizing your cloud storage.",
    icon: FolderIcon,
  },
  {
    id: "starred",
    label: "Starred",
    emptyTitle: "No starred items yet",
    emptyDescription: "Star important files and folders so you can reach them in a single click.",
    icon: StarIcon,
  },
  {
    id: "shared",
    label: "Shared Links",
    emptyTitle: "No active share links",
    emptyDescription:
      "Create password-protected or expiring capability links for any file or folder.",
    icon: LinkIcon,
  },
  {
    id: "trash",
    label: "Trash",
    emptyTitle: "Trash is empty",
    emptyDescription: "Items moved to Trash stay recoverable for 30 days before permanent cleanup.",
    icon: TrashIcon,
  },
];

export function DriveWorkspaceShell() {
  const [selectedId, setSelectedId] = useState<DriveDestinationId>("my-files");
  const navigate = useNavigate();
  const showToast = useToast();

  const storeUser = useAuthStore((s) => s.user);
  const { data: queryUser } = useMe();
  const { data: systemStatus } = useSystemStatus();
  const { mutate: logout, isPending: isLoggingOut } = useLogout();

  const currentUser = queryUser ?? storeUser;
  const instanceName = systemStatus?.instanceName?.trim() || "Vexel";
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
        showToast({ body: "Signed out.", uniqueID: "auth-logout-ok" });
        void navigate({ to: "/login", replace: true });
      },
    });
  };

  return (
    <AppShell
      contentPadding={0}
      sideNav={
        <SideNav
          collapsible
          resizable={{ defaultWidth: 280, minWidth: 220, maxWidth: 380 }}
          header={
            <SideNavHeading
              heading={instanceName}
              subheading={currentUser?.name ?? "Cloud Workspace"}
              icon={<NavIcon icon={<Icon icon={CloudIcon} size="sm" />} />}
            />
          }
          topContent={
            <VStack paddingInline={2} paddingBlock={1}>
              <Button
                variant="primary"
                label="Upload Files"
                width="100%"
                icon={<Icon icon={UploadIcon} size="sm" />}
                onClick={() => {
                  showToast({
                    body: "File upload workspace opens in Milestone 3.",
                    uniqueID: "drive-upload-preview",
                  });
                }}
              />
            </VStack>
          }
          footer={
            <VStack gap={3} padding={2}>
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
              <SideNavSection title="Account" isHeaderHidden>
                <SideNavItem
                  label={currentUser?.role === "ADMIN" ? "Workspace Settings" : "Account Settings"}
                  icon={SettingsIcon}
                  onClick={() => {
                    showToast({
                      body: "Settings & Admin panels open in Milestones 3-4.",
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
              </SideNavSection>
            </VStack>
          }
        >
          <SideNavSection title="Drive" isHeaderHidden>
            {DRIVE_DESTINATIONS.map((destination) => (
              <SideNavItem
                key={destination.id}
                label={destination.label}
                icon={destination.icon}
                isSelected={destination.id === selectedId}
                onClick={() => setSelectedId(destination.id)}
              />
            ))}
          </SideNavSection>
          <Divider />
        </SideNav>
      }
    >
      <Layout
        height="fill"
        defaultHasDividers
        header={
          <LayoutHeader label="Workspace toolbar" padding={4}>
            <HStack hAlign="between" vAlign="center" gap={3} wrap="wrap">
              <Heading level={1}>{activeDestination?.label ?? "My Files"}</Heading>
              <HStack vAlign="center" gap={2} wrap="wrap">
                <ThemeSwitcher isCompact />
                <Button
                  variant="secondary"
                  label="New Folder"
                  icon={<Icon icon={FolderPlusIcon} size="sm" />}
                  onClick={() => {
                    showToast({
                      body: "Folder actions open in Milestone 3.",
                      uniqueID: "drive-folder-preview",
                    });
                  }}
                />
                <Button
                  variant="primary"
                  label="Upload"
                  icon={<Icon icon={UploadIcon} size="sm" />}
                  onClick={() => {
                    showToast({
                      body: "Upload queue opens in Milestone 3.",
                      uniqueID: "drive-upload-preview",
                    });
                  }}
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
                actions={
                  <HStack gap={2} wrap="wrap" hAlign="center">
                    <Button
                      variant="primary"
                      label="Upload Files"
                      icon={<Icon icon={UploadIcon} size="sm" />}
                      onClick={() => {
                        showToast({
                          body: "Upload queue opens in Milestone 3.",
                          uniqueID: "drive-upload-preview",
                        });
                      }}
                    />
                    <Button
                      variant="secondary"
                      label="New Folder"
                      icon={<Icon icon={FolderPlusIcon} size="sm" />}
                      onClick={() => {
                        showToast({
                          body: "Folder actions open in Milestone 3.",
                          uniqueID: "drive-folder-preview",
                        });
                      }}
                    />
                  </HStack>
                }
              />
            </VStack>
          </LayoutContent>
        }
      />
    </AppShell>
  );
}

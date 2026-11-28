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
import {
  ArrowUpTrayIcon,
  CloudIcon,
  Cog6ToothIcon,
  FolderIcon,
  FolderPlusIcon,
  LinkIcon,
  StarIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { DEFAULT_USER_QUOTA_BYTES, formatBytes } from "@vexel/shared";
import { useState } from "react";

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
  const activeDestination =
    DRIVE_DESTINATIONS.find((item) => item.id === selectedId) ?? DRIVE_DESTINATIONS[0];
  const usedBytes = 0;

  return (
    <AppShell
      contentPadding={0}
      sideNav={
        <SideNav
          collapsible
          resizable={{ defaultWidth: 280, minWidth: 220, maxWidth: 380 }}
          header={
            <SideNavHeading
              heading="Vexel"
              subheading="Cloud Workspace"
              icon={<NavIcon icon={<Icon icon={CloudIcon} size="sm" />} />}
            />
          }
          topContent={
            <VStack paddingInline={2} paddingBlock={1}>
              <Button
                variant="primary"
                label="Upload Files"
                width="100%"
                icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
              />
            </VStack>
          }
          footer={
            <VStack gap={3} padding={2}>
              <VStack gap={1.5} paddingInline={1}>
                <HStack hAlign="between" vAlign="center">
                  <Text type="label">Storage</Text>
                  <Text type="supporting" hasTabularNumbers>
                    {`${formatBytes(usedBytes)} / ${formatBytes(DEFAULT_USER_QUOTA_BYTES)}`}
                  </Text>
                </HStack>
                <ProgressBar
                  label="Storage quota usage"
                  isLabelHidden
                  value={usedBytes}
                  max={DEFAULT_USER_QUOTA_BYTES}
                />
              </VStack>
              <SideNavSection title="Administration" isHeaderHidden>
                <SideNavItem label="Workspace Settings" icon={Cog6ToothIcon} />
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
            <HStack hAlign="between" vAlign="center" gap={3}>
              <Heading level={1}>{activeDestination?.label ?? "My Files"}</Heading>
              <HStack vAlign="center" gap={2}>
                <Button
                  variant="secondary"
                  label="New Folder"
                  icon={<Icon icon={FolderPlusIcon} size="sm" />}
                />
                <Button
                  variant="primary"
                  label="Upload"
                  icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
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
                  <HStack gap={2}>
                    <Button
                      variant="primary"
                      label="Upload Files"
                      icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
                    />
                    <Button
                      variant="secondary"
                      label="New Folder"
                      icon={<Icon icon={FolderPlusIcon} size="sm" />}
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

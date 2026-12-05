import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { SideNav, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import type { PublicUser } from "@vexel/shared";
import { useEffect, useId, useMemo, useState } from "react";
import { CloseIcon, SearchIcon } from "../../lib/icons";
import type { StorageMeterState } from "../drive/layout/storage-meter";
import { AdminInvitesPanel } from "./panels/AdminInvitesPanel";
import { AdminOverviewPanel } from "./panels/AdminOverviewPanel";
import { AdminUsersPanel } from "./panels/AdminUsersPanel";
import { AdminWorkspacePanel } from "./panels/AdminWorkspacePanel";
import { AppearancePanel } from "./panels/AppearancePanel";
import { KeyboardShortcutsPanel } from "./panels/KeyboardShortcutsPanel";
import { ProfilePanel } from "./panels/ProfilePanel";
import { SecurityPanel } from "./panels/SecurityPanel";
import {
  type SettingsPanelId,
  type SettingsPanelMeta,
  getVisibleSettingsGroups,
  getVisibleSettingsPanels,
  searchSettingsPanels,
} from "./settings-registry";

const NARROW_VIEWPORT_QUERY = "(max-width: 640px)";

export interface WorkspaceSettingsDialogProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly user: PublicUser | null;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly onSignOut: () => void;
}

function SettingsPanelBody({
  panelId,
  user,
  storageMeter,
  isLoggingOut,
  onSignOut,
  onSelectPanel,
}: {
  readonly panelId: SettingsPanelId;
  readonly user: PublicUser;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly onSignOut: () => void;
  readonly onSelectPanel: (panelId: SettingsPanelId) => void;
}) {
  switch (panelId) {
    case "profile":
      return <ProfilePanel user={user} storageMeter={storageMeter} />;
    case "security":
      return <SecurityPanel isLoggingOut={isLoggingOut} onSignOut={onSignOut} />;
    case "appearance":
      return <AppearancePanel />;
    case "shortcuts":
      return <KeyboardShortcutsPanel />;
    case "admin-overview":
      return user.role === "ADMIN" ? (
        <AdminOverviewPanel onOpenWorkspaceSettings={() => onSelectPanel("admin-workspace")} />
      ) : null;
    case "admin-workspace":
      return user.role === "ADMIN" ? <AdminWorkspacePanel /> : null;
    case "admin-users":
      return user.role === "ADMIN" ? <AdminUsersPanel currentUserId={user.id} /> : null;
    case "admin-invites":
      return user.role === "ADMIN" ? (
        <AdminInvitesPanel onOpenWorkspaceSettings={() => onSelectPanel("admin-workspace")} />
      ) : null;
  }
}

/**
 * Shared two-pane Settings Dialog following Astryx's official `settings-dialog` template:
 * - Searchable grouped sidebar navigation on the left, scrollable content pane with pinned close on the right.
 * - Available to every authenticated user (Profile, Login & security, Appearance).
 * - Role-gates Administration panels (Overview & monitoring, Workspace settings, Users, Invites) to ADMIN accounts.
 */
export function WorkspaceSettingsDialog({
  isOpen,
  onOpenChange,
  user,
  storageMeter,
  isLoggingOut,
  onSignOut,
}: WorkspaceSettingsDialogProps) {
  const isAdmin = user?.role === "ADMIN";
  const titleId = useId();
  const isNarrow = useMediaQuery(NARROW_VIEWPORT_QUERY);

  const [activePanelId, setActivePanelId] = useState<SettingsPanelId>("profile");
  const [searchQuery, setSearchQuery] = useState("");

  const visibleGroups = useMemo(() => getVisibleSettingsGroups(isAdmin), [isAdmin]);
  const visiblePanels = useMemo(() => getVisibleSettingsPanels(isAdmin), [isAdmin]);
  const matchedPanels = useMemo(
    () => searchSettingsPanels(searchQuery, isAdmin),
    [isAdmin, searchQuery],
  );

  // Reset to a valid panel if role changes or dialog re-opens cleanly.
  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery("");
    if (!visiblePanels.some((panel) => panel.id === activePanelId)) {
      setActivePanelId("profile");
    }
  }, [activePanelId, isOpen, visiblePanels]);

  const activePanel: SettingsPanelMeta | undefined =
    visiblePanels.find((panel) => panel.id === activePanelId) ?? visiblePanels[0];

  const isSearching = searchQuery.trim().length > 0;

  const handleSelectPanel = (panelId: SettingsPanelId) => {
    setActivePanelId(panelId);
    setSearchQuery("");
  };

  const handleClose = () => {
    onOpenChange(false);
  };

  const mobileContent = user && activePanel && (
    <VStack data-vexel-settings-shell="mobile" gap={0}>
      <HStack hAlign="between" vAlign="center" paddingInline={4} paddingBlock={3}>
        <Heading id={titleId} level={2}>
          {isAdmin ? "Workspace Settings" : "Settings"}
        </Heading>
        <IconButton
          variant="ghost"
          size="sm"
          label="Close settings"
          icon={<Icon icon={CloseIcon} size="md" />}
          onClick={handleClose}
        />
      </HStack>
      <Divider />
      <VStack paddingInline={4} paddingBlock={2} width="100%">
        <TextInput
          type="search"
          size="sm"
          label="Search settings"
          isLabelHidden
          placeholder="Search settings"
          startIcon={SearchIcon}
          hasClear
          value={searchQuery}
          onChange={setSearchQuery}
          width="100%"
        />
      </VStack>
      <Divider />
      <HStack data-vexel-settings-mobile-body="" height="100%" width="100%" gap={0} align="stretch">
        <VStack
          data-vexel-settings-mobile-rail=""
          hAlign="center"
          gap={1.5}
          paddingBlock={3}
          paddingInline={1.5}
          aria-label="Settings sections"
        >
          {matchedPanels.map((panel) => {
            const isSelected = panel.id === activePanel.id;
            return (
              <IconButton
                key={panel.id}
                variant={isSelected ? "primary" : "ghost"}
                size="md"
                label={panel.label}
                aria-current={isSelected ? "page" : undefined}
                icon={<Icon icon={panel.icon} size="md" />}
                onClick={() => handleSelectPanel(panel.id)}
              />
            );
          })}
        </VStack>
        <VStack data-vexel-settings-pane="" padding={3} gap={4}>
          {isSearching && matchedPanels.length === 0 ? (
            <Text type="supporting" color="secondary">
              No matching settings
            </Text>
          ) : (
            <>
              <VStack gap={0.5}>
                <Heading level={2}>{activePanel.title}</Heading>
                <Text type="supporting" color="secondary">
                  {activePanel.description}
                </Text>
              </VStack>
              <SettingsPanelBody
                panelId={activePanel.id}
                user={user}
                storageMeter={storageMeter}
                isLoggingOut={isLoggingOut}
                onSignOut={onSignOut}
                onSelectPanel={handleSelectPanel}
              />
            </>
          )}
        </VStack>
      </HStack>
    </VStack>
  );

  if (isNarrow) {
    return (
      <BottomSheet
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        height="tall"
        padding={0}
        label={isAdmin ? "Workspace Settings" : "Settings"}
      >
        {mobileContent}
      </BottomSheet>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      purpose="info"
      width={1060}
      maxHeight="min(760px, calc(100dvh - 2rem))"
      padding={0}
    >
      {user && activePanel && (
        <VStack data-vexel-settings-shell="" gap={0}>
          <HStack height="100%" width="100%" gap={0} align="stretch">
            <VStack data-vexel-settings-nav="" gap={0}>
              <SideNav
                header={
                  <VStack paddingInline={3} paddingBlockStart={4} paddingBlockEnd={2} gap={3}>
                    <Heading id={titleId} level={3}>
                      Settings
                    </Heading>
                    <TextInput
                      type="search"
                      size="sm"
                      label="Search settings"
                      isLabelHidden
                      placeholder="Search settings"
                      startIcon={SearchIcon}
                      hasClear
                      value={searchQuery}
                      onChange={setSearchQuery}
                      width="100%"
                    />
                  </VStack>
                }
              >
                {isSearching ? (
                  <VStack data-vexel-settings-nav-section="" gap={0.5}>
                    <SideNavSection title="Results">
                      {matchedPanels.length === 0 ? (
                        <VStack paddingInline={3} paddingBlock={2}>
                          <Text type="supporting" size="xsm">
                            No matching settings
                          </Text>
                        </VStack>
                      ) : (
                        matchedPanels.map((panel) => (
                          <SideNavItem
                            key={panel.id}
                            label={panel.label}
                            icon={panel.icon}
                            isSelected={panel.id === activePanel.id}
                            onClick={() => handleSelectPanel(panel.id)}
                          />
                        ))
                      )}
                    </SideNavSection>
                  </VStack>
                ) : (
                  visibleGroups.map((group) => {
                    const groupPanels = visiblePanels.filter((p) => p.group === group.id);
                    return (
                      <VStack key={group.id} data-vexel-settings-nav-section="" gap={0.5}>
                        <SideNavSection title={group.title}>
                          {groupPanels.map((panel) => (
                            <SideNavItem
                              key={panel.id}
                              label={panel.label}
                              icon={panel.icon}
                              isSelected={panel.id === activePanel.id}
                              onClick={() => handleSelectPanel(panel.id)}
                            />
                          ))}
                        </SideNavSection>
                      </VStack>
                    );
                  })
                )}
              </SideNav>
            </VStack>

            <VStack data-vexel-settings-pane="" padding={6} gap={5}>
              <HStack
                data-vexel-settings-close-anchor=""
                hAlign="end"
                vAlign="start"
                width="100%"
                gap={0}
              >
                <VStack data-vexel-settings-close-backing="" gap={0}>
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label="Close settings"
                    tooltip="Close"
                    icon={<Icon icon={CloseIcon} size="md" />}
                    onClick={handleClose}
                  />
                </VStack>
              </HStack>

              <VStack data-vexel-settings-heading-spacer="" gap={1} width="100%">
                <Heading level={2}>{activePanel.title}</Heading>
                <Text type="supporting" color="secondary">
                  {activePanel.description}
                </Text>
              </VStack>

              <SettingsPanelBody
                panelId={activePanel.id}
                user={user}
                storageMeter={storageMeter}
                isLoggingOut={isLoggingOut}
                onSignOut={onSignOut}
                onSelectPanel={handleSelectPanel}
              />
            </VStack>
          </HStack>
        </VStack>
      )}
    </Dialog>
  );
}

import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { SideNav, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import type { PublicUser } from "@vexel/shared/core";
import { Fragment, Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from "react";
import { CloseIcon, SearchIcon } from "../../lib/icons";
import "../../styles/features/settings-dialog.css";
import type { StorageMeterState } from "../drive/layout/storage-meter";
import {
  type SettingsPanelId,
  type SettingsPanelMeta,
  getVisibleSettingsGroups,
  getVisibleSettingsPanels,
  searchSettingsPanels,
} from "./settings-registry";

const LazyProfilePanel = lazy(() =>
  import("./panels/ProfilePanel").then((mod) => ({ default: mod.ProfilePanel })),
);
const LazySecurityPanel = lazy(() =>
  import("./panels/SecurityPanel").then((mod) => ({ default: mod.SecurityPanel })),
);
const LazyAppearancePanel = lazy(() =>
  import("./panels/AppearancePanel").then((mod) => ({ default: mod.AppearancePanel })),
);
const LazyKeyboardShortcutsPanel = lazy(() =>
  import("./panels/KeyboardShortcutsPanel").then((mod) => ({
    default: mod.KeyboardShortcutsPanel,
  })),
);
const LazyAdminOverviewPanel = lazy(() =>
  import("./panels/AdminOverviewPanel").then((mod) => ({ default: mod.AdminOverviewPanel })),
);
const LazyAdminWorkspacePanel = lazy(() =>
  import("./panels/AdminWorkspacePanel").then((mod) => ({ default: mod.AdminWorkspacePanel })),
);
const LazyAdminUsersPanel = lazy(() =>
  import("./panels/AdminUsersPanel").then((mod) => ({ default: mod.AdminUsersPanel })),
);
const LazyAdminInvitesPanel = lazy(() =>
  import("./panels/AdminInvitesPanel").then((mod) => ({ default: mod.AdminInvitesPanel })),
);

function SettingsPanelFallback() {
  return (
    <VStack gap={4} width="100%" aria-busy="true">
      <Skeleton width="100%" height={116} />
      <Skeleton width="100%" height={116} index={1} />
    </VStack>
  );
}

const NARROW_VIEWPORT_QUERY = "(max-width: 640px)";

export interface WorkspaceSettingsDialogProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly user: PublicUser | null;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly onSignOut: () => void;
  readonly onAccountDeleted?: () => void;
}

function SettingsPanelBody({
  panelId,
  user,
  storageMeter,
  isLoggingOut,
  onSignOut,
  onAccountDeleted,
  onCloseSettings,
  onSelectPanel,
}: {
  readonly panelId: SettingsPanelId;
  readonly user: PublicUser;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly onSignOut: () => void;
  readonly onAccountDeleted?: (() => void) | undefined;
  readonly onCloseSettings: () => void;
  readonly onSelectPanel: (panelId: SettingsPanelId) => void;
}) {
  const renderPanel = () => {
    switch (panelId) {
      case "profile":
        return <LazyProfilePanel user={user} storageMeter={storageMeter} />;
      case "security":
        return (
          <LazySecurityPanel
            user={user}
            isLoggingOut={isLoggingOut}
            onSignOut={onSignOut}
            onAccountDeleted={onAccountDeleted ?? onCloseSettings}
          />
        );
      case "appearance":
        return <LazyAppearancePanel />;
      case "shortcuts":
        return <LazyKeyboardShortcutsPanel />;
      case "admin-overview":
        return user.role === "ADMIN" ? (
          <LazyAdminOverviewPanel
            onOpenWorkspaceSettings={() => onSelectPanel("admin-workspace")}
          />
        ) : null;
      case "admin-workspace":
        return user.role === "ADMIN" ? <LazyAdminWorkspacePanel /> : null;
      case "admin-users":
        return user.role === "ADMIN" ? <LazyAdminUsersPanel currentUserId={user.id} /> : null;
      case "admin-invites":
        return user.role === "ADMIN" ? (
          <LazyAdminInvitesPanel onOpenWorkspaceSettings={() => onSelectPanel("admin-workspace")} />
        ) : null;
    }
  };

  return <Suspense fallback={<SettingsPanelFallback />}>{renderPanel()}</Suspense>;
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
  onAccountDeleted,
}: WorkspaceSettingsDialogProps) {
  const isAdmin = user?.role === "ADMIN";
  const titleId = useId();
  const isNarrow = useMediaQuery(NARROW_VIEWPORT_QUERY);

  const [activePanelId, setActivePanelId] = useState<SettingsPanelId>("profile");
  const [searchQuery, setSearchQuery] = useState("");
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const mobileSearchWrapRef = useRef<HTMLDivElement | null>(null);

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
    setIsMobileSearchOpen(false);
    if (!visiblePanels.some((panel) => panel.id === activePanelId)) {
      setActivePanelId("profile");
    }
  }, [activePanelId, isOpen, visiblePanels]);

  useEffect(() => {
    if (!isNarrow || !isMobileSearchOpen) return;
    const raf = window.requestAnimationFrame(() => {
      mobileSearchWrapRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isMobileSearchOpen, isNarrow]);

  const activePanel: SettingsPanelMeta | undefined =
    visiblePanels.find((panel) => panel.id === activePanelId) ?? visiblePanels[0];

  const isSearching = searchQuery.trim().length > 0;

  const handleSelectPanel = (panelId: SettingsPanelId) => {
    setActivePanelId(panelId);
    setSearchQuery("");
    setIsMobileSearchOpen(false);
  };

  const handleToggleMobileSearch = () => {
    setIsMobileSearchOpen((prev) => {
      if (prev) {
        setSearchQuery("");
      }
      return !prev;
    });
  };

  const handleClose = () => {
    onOpenChange(false);
  };

  const showMobileSearch = isMobileSearchOpen || isSearching;

  const mobileContent = user && activePanel && (
    <VStack data-vexel-settings-shell="mobile" gap={0}>
      <HStack hAlign="between" vAlign="center" paddingInline={4} paddingBlock={3} gap={2}>
        <Heading id={titleId} level={2} maxLines={1}>
          {isAdmin ? "Workspace Settings" : "Settings"}
        </Heading>
        <HStack vAlign="center" gap={1}>
          <IconButton
            variant={showMobileSearch ? "secondary" : "ghost"}
            size="sm"
            label={showMobileSearch ? "Hide settings search" : "Search settings"}
            aria-expanded={showMobileSearch}
            icon={<Icon icon={SearchIcon} size="md" />}
            onClick={handleToggleMobileSearch}
          />
          <IconButton
            variant="ghost"
            size="sm"
            label="Close settings"
            icon={<Icon icon={CloseIcon} size="md" />}
            onClick={handleClose}
          />
        </HStack>
      </HStack>
      {showMobileSearch && (
        <>
          <Divider />
          <VStack ref={mobileSearchWrapRef} paddingInline={4} paddingBlock={2} width="100%">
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
        </>
      )}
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
          {isSearching
            ? matchedPanels.map((panel) => {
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
              })
            : visibleGroups.map((group, groupIndex) => {
                const groupPanels = visiblePanels.filter((p) => p.group === group.id);
                if (groupPanels.length === 0) return null;
                return (
                  <Fragment key={group.id}>
                    {groupIndex > 0 && (
                      <VStack data-vexel-settings-rail-divider="" gap={0} aria-hidden="true">
                        <Divider variant="subtle" />
                      </VStack>
                    )}
                    {groupPanels.map((panel) => {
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
                  </Fragment>
                );
              })}
        </VStack>
        <VStack data-vexel-settings-pane="" padding={3} gap={3}>
          {isSearching && matchedPanels.length === 0 ? (
            <Text type="supporting" color="secondary">
              No matching settings
            </Text>
          ) : (
            <>
              <VStack gap={0.5}>
                <Heading level={3}>{activePanel.title}</Heading>
                <Text type="supporting" size="xsm" color="secondary">
                  {activePanel.description}
                </Text>
              </VStack>
              <SettingsPanelBody
                panelId={activePanel.id}
                user={user}
                storageMeter={storageMeter}
                isLoggingOut={isLoggingOut}
                onSignOut={onSignOut}
                onAccountDeleted={onAccountDeleted}
                onCloseSettings={handleClose}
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
      aria-labelledby={titleId}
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
                onAccountDeleted={onAccountDeleted}
                onCloseSettings={handleClose}
                onSelectPanel={handleSelectPanel}
              />
            </VStack>
          </HStack>
        </VStack>
      )}
    </Dialog>
  );
}

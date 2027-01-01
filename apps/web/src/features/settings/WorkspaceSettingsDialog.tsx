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
import {
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { CloseIcon, SearchIcon } from "../../lib/icons";
import { useDesktopTooltip } from "../../lib/use-desktop-tooltip";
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
const LazyAdminBackupsPanel = lazy(() =>
  import("./panels/AdminBackupsPanel").then((mod) => ({ default: mod.AdminBackupsPanel })),
);
const LazyMobileSettingsView = lazy(() =>
  import("./MobileSettingsView").then((mod) => ({ default: mod.MobileSettingsView })),
);

function SettingsPanelFallback() {
  return (
    <VStack gap={4} width="100%" aria-busy="true">
      <Skeleton width="100%" height={116} />
      <Skeleton width="100%" height={116} index={1} />
    </VStack>
  );
}

const NARROW_VIEWPORT_QUERY = "(max-width: 767px)";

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
      case "admin-backups":
        return user.role === "ADMIN" ? <LazyAdminBackupsPanel /> : null;
    }
  };

  return <Suspense fallback={<SettingsPanelFallback />}>{renderPanel()}</Suspense>;
}

function DesktopSettingsView({
  isOpen,
  onOpenChange,
  user,
  isLoggingOut,
  renderPanelBody,
}: {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly user: PublicUser | null;
  readonly isLoggingOut: boolean;
  readonly renderPanelBody: (
    panelId: SettingsPanelId,
    onSelectPanel: (panelId: SettingsPanelId) => void,
  ) => ReactNode;
}) {
  const isAdmin = user?.role === "ADMIN";
  const dt = useDesktopTooltip();
  const titleId = useId();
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

  const handleSelectPanel = useCallback((panelId: SettingsPanelId) => {
    setActivePanelId(panelId);
    setSearchQuery("");
  }, []);

  const handleClose = useCallback(() => {
    if (isLoggingOut) return;
    onOpenChange(false);
  }, [isLoggingOut, onOpenChange]);

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && isLoggingOut) return;
        onOpenChange(nextOpen);
      }}
      purpose={isLoggingOut ? "required" : "info"}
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
                    tooltip={dt("Close")}
                    isDisabled={isLoggingOut}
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

              {renderPanelBody(activePanel.id, handleSelectPanel)}
            </VStack>
          </HStack>
        </VStack>
      )}
    </Dialog>
  );
}

/**
 * Shared responsive Settings Dialog dispatcher:
 * - Desktop (`>= 768px`): Two-pane Astryx dialog with searchable `SideNav`.
 * - Mobile (`< 768px`): Lazy-loaded full-screen two-level `MobileSettingsView` (0 bytes on desktop).
 * - Role-gates Administration panels strictly to `ADMIN` accounts.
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
  const isNarrow = useMediaQuery(NARROW_VIEWPORT_QUERY);

  const handleClose = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const renderPanelBody = useCallback(
    (panelId: SettingsPanelId, onSelectPanel: (nextPanelId: SettingsPanelId) => void) =>
      user ? (
        <SettingsPanelBody
          panelId={panelId}
          user={user}
          storageMeter={storageMeter}
          isLoggingOut={isLoggingOut}
          onSignOut={onSignOut}
          onAccountDeleted={onAccountDeleted}
          onCloseSettings={handleClose}
          onSelectPanel={onSelectPanel}
        />
      ) : null,
    [handleClose, isLoggingOut, onAccountDeleted, onSignOut, storageMeter, user],
  );

  if (isNarrow) {
    return (
      <Suspense fallback={null}>
        <LazyMobileSettingsView
          isOpen={isOpen}
          onOpenChange={onOpenChange}
          user={user}
          storageMeter={storageMeter}
          isLoggingOut={isLoggingOut}
          onSignOut={onSignOut}
          renderPanelBody={renderPanelBody}
        />
      </Suspense>
    );
  }

  return (
    <DesktopSettingsView
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      user={user}
      isLoggingOut={isLoggingOut}
      renderPanelBody={renderPanelBody}
    />
  );
}

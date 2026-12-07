import { Avatar } from "@astryxdesign/core/Avatar";
import { Button } from "@astryxdesign/core/Button";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Item } from "@astryxdesign/core/Item";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import type { PublicUser } from "@vexel/shared/core";
import {
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  LogOutIcon,
  SearchIcon,
} from "../../lib/icons";
import { useThemeStore } from "../../stores/theme.store";
import { useViewStore } from "../../stores/view.store";
import type { StorageMeterState } from "../drive/layout/storage-meter";
import { SettingsCard } from "./SettingsPrimitives";
import {
  type SettingsGroupMeta,
  type SettingsPanelId,
  type SettingsPanelMeta,
  getMobileSettingsPanels,
  getVisibleSettingsGroups,
  resolveSafeMobilePanel,
  searchMobileSettingsPanels,
} from "./settings-registry";

export interface MobileSettingsViewProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly user: PublicUser | null;
  readonly storageMeter: StorageMeterState;
  readonly isLoggingOut: boolean;
  readonly onSignOut: () => void;
  readonly renderPanelBody: (
    panelId: SettingsPanelId,
    onSelectPanel: (panelId: SettingsPanelId) => void,
  ) => ReactNode;
}

const THEME_LABELS = {
  light: "Light",
  dark: "Dark",
  system: "System",
} as const;

const VIEW_MODE_LABELS = {
  list: "List view",
  tiles: "Grid view",
} as const;

/**
 * Isolated leaf subscriber so theme/view changes only re-render the single
 * Appearance subtitle text — never the entire settings tree or closed modal.
 */
function MobileAppearanceSubtitle() {
  const themePreference = useThemeStore((s) => s.preference);
  const viewMode = useViewStore((s) => s.viewMode);
  return `${THEME_LABELS[themePreference]} · ${VIEW_MODE_LABELS[viewMode]}`;
}

/**
 * Mobile-native two-level Settings experience (`< 768px`) composed purely from
 * Astryx primitives (`Dialog`, `Layout`, `ClickableCard`, `Avatar`, `SettingsCard`,
 * `Item`, `Button`) so it blends seamlessly with Vexel's calm visual language.
 */
export const MobileSettingsView = memo(function MobileSettingsView({
  isOpen,
  onOpenChange,
  user,
  storageMeter,
  isLoggingOut,
  onSignOut,
  renderPanelBody,
}: MobileSettingsViewProps) {
  const isAdmin = user?.role === "ADMIN";
  const titleId = useId();
  const headingRef = useRef<HTMLDivElement | null>(null);

  // `null` = Level 1 (Settings root list); non-null = Level 2 (Detail screen).
  const [selectedPanelId, setSelectedPanelId] = useState<SettingsPanelId | null>(null);
  const [navDirection, setNavDirection] = useState<"root" | "push" | "pop">("root");
  const [searchQuery, setSearchQuery] = useState("");

  const visibleGroups: readonly SettingsGroupMeta[] = useMemo(
    () => getVisibleSettingsGroups(isAdmin),
    [isAdmin],
  );
  const visiblePanels: readonly SettingsPanelMeta[] = useMemo(
    () => getMobileSettingsPanels(isAdmin),
    [isAdmin],
  );
  const matchedPanels = useMemo(
    () => searchMobileSettingsPanels(searchQuery, isAdmin),
    [isAdmin, searchQuery],
  );

  const activePanel = resolveSafeMobilePanel(selectedPanelId, visiblePanels);

  // Reset to clean root screen whenever the modal opens.
  useEffect(() => {
    if (!isOpen) return;
    setSelectedPanelId(null);
    setNavDirection("root");
    setSearchQuery("");
  }, [isOpen]);

  // Defensive RBAC guard: clear stale admin panel ID if role changes mid-session.
  useEffect(() => {
    if (selectedPanelId !== null && activePanel === null) {
      setSelectedPanelId(null);
      setNavDirection("root");
    }
  }, [activePanel, selectedPanelId]);

  const focusHeadingNextFrame = useCallback(() => {
    window.requestAnimationFrame(() => {
      headingRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const isSearching = searchQuery.trim().length > 0;

  const handleOpenPanel = useCallback(
    (panelId: SettingsPanelId) => {
      if (isLoggingOut) return;
      setNavDirection("push");
      setSelectedPanelId(panelId);
      setSearchQuery("");
      focusHeadingNextFrame();
    },
    [focusHeadingNextFrame, isLoggingOut],
  );

  const handleBackToRoot = useCallback(() => {
    if (isLoggingOut) return;
    setNavDirection("pop");
    setSelectedPanelId(null);
    focusHeadingNextFrame();
  }, [focusHeadingNextFrame, isLoggingOut]);

  const handleClose = useCallback(() => {
    if (isLoggingOut) return;
    onOpenChange(false);
  }, [isLoggingOut, onOpenChange]);

  // Pressing Escape in Level 2 pops back to Settings root instead of abruptly closing.
  const handleDialogOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (isLoggingOut) return;
      if (!nextOpen && activePanel !== null) {
        handleBackToRoot();
        return;
      }
      onOpenChange(nextOpen);
    },
    [activePanel, handleBackToRoot, isLoggingOut, onOpenChange],
  );

  const displayName = user?.name?.trim() || user?.email || "Account";

  const renderNavigationRow = (panel: SettingsPanelMeta) => (
    <Item
      key={panel.id}
      density="spacious"
      label={panel.label}
      labelLines={1}
      description={panel.id === "appearance" ? <MobileAppearanceSubtitle /> : panel.mobileSubtitle}
      descriptionLines={1}
      startContent={<Icon icon={panel.icon} size="md" color="secondary" />}
      endContent={<Icon icon={ChevronRightIcon} size="sm" color="secondary" />}
      onClick={() => handleOpenPanel(panel.id)}
    />
  );

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={handleDialogOpenChange}
      variant="fullscreen"
      purpose={isLoggingOut ? "required" : "info"}
      padding={0}
      aria-labelledby={titleId}
    >
      {user && (
        <VStack data-vexel-msettings-shell="" height="100%" width="100%" gap={0}>
          <Layout
            height="fill"
            header={
              <LayoutHeader
                label={activePanel ? activePanel.title : "Workspace Settings"}
                hasDivider
                padding={3}
              >
                {activePanel ? (
                  <HStack data-vexel-msettings-header="detail" vAlign="center" gap={2} width="100%">
                    <IconButton
                      variant="ghost"
                      size="sm"
                      label="Back to Settings"
                      isDisabled={isLoggingOut}
                      icon={<Icon icon={ChevronLeftIcon} size="md" color="primary" />}
                      onClick={handleBackToRoot}
                    />
                    <VStack
                      ref={headingRef}
                      tabIndex={-1}
                      data-vexel-msettings-header-title=""
                      data-vexel-msettings-heading=""
                      gap={0}
                    >
                      <Heading id={titleId} level={2} maxLines={1}>
                        {activePanel.title}
                      </Heading>
                    </VStack>
                  </HStack>
                ) : (
                  <HStack
                    data-vexel-msettings-header="root"
                    hAlign="between"
                    vAlign="center"
                    gap={2}
                    width="100%"
                  >
                    <VStack
                      ref={headingRef}
                      tabIndex={-1}
                      data-vexel-msettings-header-title=""
                      data-vexel-msettings-heading=""
                      paddingInlineStart={1}
                      gap={0}
                    >
                      <Heading id={titleId} level={2} maxLines={1}>
                        {isAdmin ? "Workspace Settings" : "Settings"}
                      </Heading>
                    </VStack>
                    <IconButton
                      variant="ghost"
                      size="sm"
                      label="Close settings"
                      isDisabled={isLoggingOut}
                      icon={<Icon icon={CloseIcon} size="md" />}
                      onClick={handleClose}
                    />
                  </HStack>
                )}
              </LayoutHeader>
            }
            content={
              <LayoutContent
                key={activePanel ? `detail-${activePanel.id}` : "root-list"}
                data-vexel-msettings-content=""
                padding={4}
                isScrollable
              >
                {activePanel ? (
                  <VStack
                    data-vexel-msettings-detail=""
                    data-vexel-msettings-view="push"
                    gap={4}
                    width="100%"
                  >
                    <Text type="supporting" size="sm" color="secondary">
                      {activePanel.description}
                    </Text>
                    {renderPanelBody(activePanel.id, handleOpenPanel)}
                  </VStack>
                ) : (
                  <VStack
                    data-vexel-msettings-list=""
                    data-vexel-msettings-view={navDirection === "pop" ? "pop" : "idle"}
                    gap={4}
                    width="100%"
                  >
                    <TextInput
                      type="search"
                      size="sm"
                      label="Search settings"
                      isLabelHidden
                      placeholder="Search settings"
                      startIcon={SearchIcon}
                      hasClear
                      isDisabled={isLoggingOut}
                      value={searchQuery}
                      onChange={setSearchQuery}
                      width="100%"
                    />

                    {isSearching && (
                      <output data-vexel-sr-only="" aria-live="polite" aria-atomic="true">
                        {matchedPanels.length === 0
                          ? "No matching settings"
                          : matchedPanels.length === 1
                            ? "1 matching setting"
                            : `${matchedPanels.length} matching settings`}
                      </output>
                    )}

                    {isSearching ? (
                      matchedPanels.length === 0 ? (
                        <VStack paddingBlock={6} hAlign="center" width="100%">
                          <Text type="supporting" color="secondary">
                            No matching settings
                          </Text>
                        </VStack>
                      ) : (
                        <SettingsCard>{matchedPanels.map(renderNavigationRow)}</SettingsCard>
                      )
                    ) : (
                      <>
                        {/* Account Card (Astryx ClickableCard + Avatar) */}
                        <ClickableCard
                          variant="muted"
                          padding={3}
                          width="100%"
                          label={`Profile: ${displayName}`}
                          isDisabled={isLoggingOut}
                          onClick={() => handleOpenPanel("profile")}
                        >
                          <HStack hAlign="between" vAlign="center" gap={3} width="100%">
                            <HStack vAlign="center" gap={3} data-vexel-msettings-row-lead="">
                              <Avatar name={displayName} size="md" />
                              <VStack data-vexel-msettings-row-text="" gap={0.5}>
                                <HStack vAlign="center" gap={2} wrap="wrap">
                                  <Text type="label" maxLines={1}>
                                    {displayName}
                                  </Text>
                                  <Token
                                    label={isAdmin ? "Admin" : "Member"}
                                    size="sm"
                                    color={isAdmin ? "blue" : "default"}
                                  />
                                </HStack>
                                <Text type="supporting" size="xsm" color="secondary" maxLines={1}>
                                  {user.email}
                                </Text>
                                <Text
                                  type="supporting"
                                  size="xsm"
                                  color="secondary"
                                  hasTabularNumbers
                                  maxLines={1}
                                >
                                  {storageMeter.label}
                                </Text>
                              </VStack>
                            </HStack>
                            <Icon icon={ChevronRightIcon} size="sm" color="secondary" />
                          </HStack>
                        </ClickableCard>

                        {/* Grouped Settings Sections using shared SettingsCard + Astryx Item */}
                        {visibleGroups.map((group) => {
                          const groupPanels = visiblePanels.filter(
                            (panel) => panel.group === group.id && panel.id !== "profile",
                          );
                          if (groupPanels.length === 0) return null;

                          return (
                            <SettingsCard key={group.id} title={group.title}>
                              {groupPanels.map(renderNavigationRow)}
                            </SettingsCard>
                          );
                        })}

                        {/* Calm Neutral Sign Out Action (consistent with DriveSidebar & SecurityPanel) */}
                        <VStack paddingBlockStart={1} width="100%">
                          <Button
                            variant="secondary"
                            size="md"
                            width="100%"
                            label={isLoggingOut ? "Signing out…" : "Sign out"}
                            icon={<Icon icon={LogOutIcon} size="sm" />}
                            isLoading={isLoggingOut}
                            onClick={onSignOut}
                          />
                        </VStack>
                      </>
                    )}
                  </VStack>
                )}
              </LayoutContent>
            }
          />
        </VStack>
      )}
    </Dialog>
  );
});

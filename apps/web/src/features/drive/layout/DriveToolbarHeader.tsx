import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { LayoutHeader } from "@astryxdesign/core/Layout";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import type { BreadcrumbItem as NodeBreadcrumbItem } from "@vexel/shared/core";
import { type RefObject, useMemo } from "react";
import { FolderGlyph } from "../../../components/FolderGlyph";
import {
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  MenuIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from "../../../lib/icons";
import { DroppableBreadcrumbTarget } from "../browser/DriveDndPrimitives";
import { DROP_ROOT_ID, toDropFolderId } from "../browser/drive-dnd";
import { DriveSearchInput, type DriveSearchInputHandle } from "./DriveSearchInput";
import type { DriveDestination, DriveDestinationId } from "./drive-destinations";

interface CreateActionMenuProps {
  readonly onCreateFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onUploadFolder: () => void;
}

function CreateActionMenu({
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
}: CreateActionMenuProps) {
  const items = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "New folder",
        icon: <FolderGlyph size="sm" />,
        onClick: onCreateFolder,
      },
      { type: "divider" },
      {
        label: "Upload files",
        icon: UploadIcon,
        onClick: onUploadFiles,
      },
      {
        label: "Upload folder",
        icon: FolderIcon,
        onClick: onUploadFolder,
      },
    ],
    [onCreateFolder, onUploadFiles, onUploadFolder],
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

export interface DriveToolbarHeaderProps {
  readonly isPhoneViewport: boolean;
  readonly isCompactViewport: boolean;
  readonly selectedId: DriveDestinationId;
  readonly activeDestination: DriveDestination;
  readonly breadcrumbs: readonly NodeBreadcrumbItem[];
  readonly isInternalDndEnabled: boolean;
  readonly isTrashView: boolean;
  readonly isSearchActive: boolean;
  readonly searchQueryValue: string;
  readonly isMobileSearchOpen: boolean;
  readonly isEmptyTrashDisabled: boolean;
  readonly searchInputRef: RefObject<DriveSearchInputHandle | null>;
  readonly onOpenMobileNav: () => void;
  readonly onNavigateFolder: (folderId: string | null) => void;
  readonly onDebouncedSearchChange: (value: string) => void;
  readonly onToggleMobileSearch: () => void;
  readonly onCloseMobileSearch: () => void;
  readonly onClearAndCloseMobileSearch: () => void;
  readonly onRequestEmptyTrash: () => void;
  readonly onCreateFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onUploadFolder: () => void;
}

/**
 * Top workspace toolbar containing navigation trigger, responsive collapsed
 * folder breadcrumbs, desktop/mobile search controls, and primary create actions.
 */
export function DriveToolbarHeader({
  isPhoneViewport,
  isCompactViewport,
  selectedId,
  activeDestination,
  breadcrumbs,
  isInternalDndEnabled,
  isTrashView,
  isSearchActive,
  searchQueryValue,
  isMobileSearchOpen,
  isEmptyTrashDisabled,
  searchInputRef,
  onOpenMobileNav,
  onNavigateFolder,
  onDebouncedSearchChange,
  onToggleMobileSearch,
  onCloseMobileSearch,
  onClearAndCloseMobileSearch,
  onRequestEmptyTrash,
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
}: DriveToolbarHeaderProps) {
  const maxTrailingBreadcrumbs = isPhoneViewport ? 1 : 2;
  const shouldCollapseBreadcrumbs = breadcrumbs.length > maxTrailingBreadcrumbs;
  const collapsedBreadcrumbMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      shouldCollapseBreadcrumbs
        ? breadcrumbs.slice(0, breadcrumbs.length - maxTrailingBreadcrumbs).map((crumb) => ({
            label: crumb.name,
            icon: FolderIcon,
            onClick: () => onNavigateFolder(crumb.id),
          }))
        : [],
    [breadcrumbs, maxTrailingBreadcrumbs, onNavigateFolder, shouldCollapseBreadcrumbs],
  );
  const trailingBreadcrumbs = shouldCollapseBreadcrumbs
    ? breadcrumbs.slice(breadcrumbs.length - maxTrailingBreadcrumbs)
    : breadcrumbs;

  return (
    <LayoutHeader label="Workspace toolbar" padding={isPhoneViewport ? 3 : 4}>
      <VStack gap={isPhoneViewport ? 0 : 2} width="100%">
        <HStack
          data-vexel-toolbar-row=""
          hAlign="between"
          vAlign="center"
          gap={2}
          wrap="nowrap"
          width="100%"
        >
          <HStack data-vexel-toolbar-lead="" vAlign="center" gap={2} wrap="nowrap">
            {isCompactViewport && (
              <IconButton
                variant="ghost"
                size="sm"
                label="Open navigation menu"
                icon={<Icon icon={MenuIcon} size="md" />}
                onClick={onOpenMobileNav}
              />
            )}
            {breadcrumbs.length > 0 ? (
              <VStack data-vexel-drive-breadcrumbs="" gap={0}>
                <Breadcrumbs
                  label="Folder path"
                  separator={<Icon icon={ChevronRightIcon} size="sm" color="secondary" />}
                >
                  <BreadcrumbItem onClick={() => onNavigateFolder(null)}>
                    <DroppableBreadcrumbTarget
                      dropId={DROP_ROOT_ID}
                      isDisabled={!isInternalDndEnabled}
                    >
                      My Files
                    </DroppableBreadcrumbTarget>
                  </BreadcrumbItem>
                  {shouldCollapseBreadcrumbs && (
                    <BreadcrumbItem>
                      <DropdownMenu
                        renderTrigger={(triggerProps) => (
                          <Button {...triggerProps} variant="ghost" size="sm" label="…" />
                        )}
                        placement="below"
                        alignment="start"
                        menuWidth={220}
                        items={collapsedBreadcrumbMenuItems}
                      />
                    </BreadcrumbItem>
                  )}
                  {trailingBreadcrumbs.map((crumb, index) => {
                    const isLast = index === trailingBreadcrumbs.length - 1;
                    return (
                      <BreadcrumbItem
                        key={crumb.id}
                        isCurrent={isLast}
                        onClick={isLast ? undefined : () => onNavigateFolder(crumb.id)}
                      >
                        {isLast ? (
                          crumb.name
                        ) : (
                          <DroppableBreadcrumbTarget
                            dropId={toDropFolderId(crumb.id)}
                            isDisabled={!isInternalDndEnabled}
                          >
                            {crumb.name}
                          </DroppableBreadcrumbTarget>
                        )}
                      </BreadcrumbItem>
                    );
                  })}
                </Breadcrumbs>
              </VStack>
            ) : (
              <Heading level={1} maxLines={1}>
                {activeDestination.label}
              </Heading>
            )}
          </HStack>

          <HStack data-vexel-toolbar-actions="" vAlign="center" gap={2} wrap="nowrap">
            {selectedId === "my-files" &&
              (isPhoneViewport ? (
                <IconButton
                  variant={isMobileSearchOpen || isSearchActive ? "secondary" : "ghost"}
                  size="sm"
                  label={isMobileSearchOpen ? "Hide search" : "Search files"}
                  aria-pressed={isMobileSearchOpen}
                  icon={<Icon icon={SearchIcon} size="sm" />}
                  onClick={onToggleMobileSearch}
                />
              ) : (
                <DriveSearchInput
                  ref={searchInputRef}
                  width={220}
                  initialValue={searchQueryValue}
                  onDebouncedChange={onDebouncedSearchChange}
                />
              ))}
            {isTrashView && (
              <Button
                variant="secondary"
                size="sm"
                label="Empty trash"
                icon={<Icon icon={TrashIcon} size="sm" />}
                isDisabled={isEmptyTrashDisabled}
                onClick={onRequestEmptyTrash}
              />
            )}
            {selectedId === "my-files" && !isSearchActive && !isPhoneViewport && (
              <CreateActionMenu
                onCreateFolder={onCreateFolder}
                onUploadFiles={onUploadFiles}
                onUploadFolder={onUploadFolder}
              />
            )}
          </HStack>
        </HStack>

        {isPhoneViewport && selectedId === "my-files" && (
          <VStack
            data-vexel-mobile-search-wrap=""
            data-open={isMobileSearchOpen ? "true" : "false"}
            aria-hidden={!isMobileSearchOpen || undefined}
            width="100%"
            gap={0}
            {...(!isMobileSearchOpen ? { inert: true } : {})}
          >
            <VStack data-vexel-mobile-search-inner="" width="100%" gap={0}>
              <HStack data-vexel-mobile-search-bar="" vAlign="center" gap={2} width="100%">
                <DriveSearchInput
                  ref={searchInputRef}
                  width="100%"
                  initialValue={searchQueryValue}
                  dataAttrMobile
                  onDebouncedChange={onDebouncedSearchChange}
                  onEscape={onCloseMobileSearch}
                />
                <IconButton
                  variant="ghost"
                  size="md"
                  label="Close search"
                  icon={<Icon icon={CloseIcon} size="sm" />}
                  onClick={onClearAndCloseMobileSearch}
                />
              </HStack>
            </VStack>
          </VStack>
        )}
      </VStack>
    </LayoutHeader>
  );
}

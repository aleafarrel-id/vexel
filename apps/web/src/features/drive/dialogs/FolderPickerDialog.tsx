import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Dialog } from "@astryxdesign/core/Dialog";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type NodeDto,
  type NodeSortField,
  type SortDirection,
  formatBytes,
} from "@vexel/shared/core";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import "../../../styles/features/folder-picker.css";
import { NodePreview } from "../../../components/NodePreview";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ErrorCircleIcon,
  FilterIcon,
  FolderPlusIcon,
  FolderSolidIcon,
} from "../../../lib/icons";
import { useInfiniteNodesList } from "../../../lib/queries/nodes.queries";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../../lib/use-dialog-auto-focus";
import { flattenUniqueNodes, shouldPrefetchNextPage } from "../browser/virtual-layout";
import { formatNodeDate } from "../layout/drive-destinations";
import { FolderPickerNewFolderBar } from "./FolderPickerNewFolderBar";

export type FolderPickerMode = "move" | "copy";

export interface FolderPickerDialogProps {
  readonly mode: FolderPickerMode | null;
  readonly selectedNodes: readonly NodeDto[];
  readonly initialFolderId: string | null;
  readonly isPending: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (targetParentId: string | null) => void;
}

const PICKER_ROW_HEIGHT_PX = 56;
const PICKER_PREFETCH_THRESHOLD = 12;

/**
 * Returns true if `browseFolderId` is one of the selected folders or a descendant
 * of any selected folder (based on the current folder breadcrumbs).
 */
export function isInvalidPickerDestination(params: {
  readonly browseFolderId: string | null;
  readonly selectedFolderIds: ReadonlySet<string>;
  readonly breadcrumbs: readonly { readonly id: string }[];
}): boolean {
  if (params.browseFolderId === null || params.selectedFolderIds.size === 0) return false;
  if (params.selectedFolderIds.has(params.browseFolderId)) return true;
  return params.breadcrumbs.some((crumb) => params.selectedFolderIds.has(crumb.id));
}

export function FolderPickerDialog({
  mode,
  selectedNodes,
  initialFolderId,
  isPending,
  onClose,
  onConfirm,
}: FolderPickerDialogProps) {
  const isOpen = mode !== null;
  const dt = useDesktopTooltip();
  const isPhone = useMediaQuery("(max-width: 640px)");
  const [latchedMode, setLatchedMode] = useState<FolderPickerMode>("move");
  const [latchedNodes, setLatchedNodes] = useState<readonly NodeDto[]>([]);
  const [browseFolderId, setBrowseFolderId] = useState<string | null>(initialFolderId);
  const [sortBy, setSortBy] = useState<NodeSortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const cancelButtonRef = useDialogAutoFocus<HTMLButtonElement>(isOpen && !isCreatingFolder);

  useEffect(() => {
    if (mode !== null) {
      setLatchedMode(mode);
      setBrowseFolderId(initialFolderId);
      setSortBy("name");
      setSortDir("asc");
      setIsCreatingFolder(false);
    }
  }, [initialFolderId, mode]);

  useEffect(() => {
    if (mode !== null) {
      setLatchedNodes(selectedNodes);
    }
  }, [mode, selectedNodes]);

  const activeMode = mode ?? latchedMode;
  const activeNodes = isOpen ? selectedNodes : latchedNodes;

  const listQuery = useInfiniteNodesList(
    {
      parentId: browseFolderId ?? undefined,
      sortBy,
      sortDir,
    },
    isOpen,
  );

  const selectedFolderIds = useMemo(
    () => new Set(activeNodes.filter((n) => n.type === "FOLDER").map((n) => n.id)),
    [activeNodes],
  );

  const visibleItems = useMemo(
    () => flattenUniqueNodes(listQuery.data?.pages),
    [listQuery.data?.pages],
  );

  const rowVirtualizer = useVirtualizer({
    count: isOpen && !listQuery.isPending ? visibleItems.length : 0,
    getScrollElement: () => scrollEl,
    estimateSize: () => PICKER_ROW_HEIGHT_PX,
    getItemKey: (index) => visibleItems[index]?.id ?? index,
    overscan: 6,
    initialRect: { width: 600, height: 360 },
  });

  const scrollResetKey = `${browseFolderId ?? "root"}:${sortBy}:${sortDir}`;
  useEffect(() => {
    if (scrollEl && scrollResetKey) {
      scrollEl.scrollTop = 0;
    }
  }, [scrollEl, scrollResetKey]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const lastVisibleIndex = virtualRows[virtualRows.length - 1]?.index;
  const hasNextPage = Boolean(listQuery.hasNextPage);
  const isFetchingNextPage = listQuery.isFetchingNextPage;
  const fetchNextPage = listQuery.fetchNextPage;

  useEffect(() => {
    if (
      isOpen &&
      shouldPrefetchNextPage({
        lastVisibleIndex,
        totalLoadedCount: visibleItems.length,
        threshold: PICKER_PREFETCH_THRESHOLD,
        hasNextPage,
        isFetchingNextPage,
      })
    ) {
      void fetchNextPage();
    }
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isOpen,
    lastVisibleIndex,
    visibleItems.length,
  ]);

  const breadcrumbs = listQuery.data?.pages[0]?.breadcrumbs ?? [];
  const currentFolderName =
    breadcrumbs.length > 0 ? (breadcrumbs[breadcrumbs.length - 1]?.name ?? "My Files") : "My Files";
  const maxTrailingCrumbs = isPhone ? 1 : 2;
  const shouldCollapseMiddle = breadcrumbs.length > maxTrailingCrumbs;
  const collapsedCrumbs = shouldCollapseMiddle
    ? breadcrumbs.slice(0, breadcrumbs.length - maxTrailingCrumbs)
    : [];
  const trailingCrumbs = shouldCollapseMiddle
    ? breadcrumbs.slice(breadcrumbs.length - maxTrailingCrumbs)
    : breadcrumbs;
  const collapsedBreadcrumbItems = useMemo<DropdownMenuOption[]>(
    () =>
      collapsedCrumbs.map((crumb) => ({
        label: crumb.name,
        onClick: () => handleNavigate(crumb.id),
      })),
    [collapsedCrumbs],
  );

  const count = activeNodes.length;
  const actionHeading = activeMode === "copy" ? "Copy to" : "Move to";
  const targetSummary =
    count === 1 && activeNodes[0] ? activeNodes[0].name : `${count} selected items`;

  const isSameFolderForMove =
    activeMode === "move" &&
    activeNodes.length > 0 &&
    activeNodes.every((item) => item.parentId === browseFolderId);

  const isInvalidSelfOrDescendantTarget = isInvalidPickerDestination({
    browseFolderId,
    selectedFolderIds,
    breadcrumbs,
  });

  const handleToggleSort = (field: NodeSortField) => {
    if (sortBy === field) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortDir(field === "updatedAt" ? "desc" : "asc");
    }
  };

  const sortMenuItems = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "Name (A–Z)",
        onClick: () => {
          setSortBy("name");
          setSortDir("asc");
        },
      },
      {
        label: "Name (Z–A)",
        onClick: () => {
          setSortBy("name");
          setSortDir("desc");
        },
      },
      { type: "divider" },
      {
        label: "Modified (newest)",
        onClick: () => {
          setSortBy("updatedAt");
          setSortDir("desc");
        },
      },
      {
        label: "Modified (oldest)",
        onClick: () => {
          setSortBy("updatedAt");
          setSortDir("asc");
        },
      },
    ],
    [],
  );

  const handleNavigate = (folderId: string | null) => {
    setIsCreatingFolder(false);
    setBrowseFolderId(folderId);
  };

  const pickerBody = (
    <HStack data-vexel-picker-shell={isPhone ? "mobile" : "desktop"} gap={0} width="100%">
      {/* Left Navigation Rail (OneDrive-style) */}
      <VStack data-vexel-picker-sidebar="" gap={isPhone ? 2 : 4} padding={isPhone ? 3 : 4}>
        <VStack data-vexel-truncate-wrap="" gap={1} width="100%">
          <Heading level={2}>{actionHeading}</Heading>
          <Text type="supporting" maxLines={1} display="block">
            {targetSummary}
          </Text>
        </VStack>

        <VStack gap={1} width="100%">
          <Button
            data-vexel-picker-rail-item=""
            data-active="true"
            variant="ghost"
            size={isPhone ? "sm" : "md"}
            width="100%"
            label="My Files"
            icon={<Icon icon={FolderSolidIcon} color="blue" size="md" />}
            isDisabled={isPending}
            onClick={() => handleNavigate(null)}
          />
        </VStack>
      </VStack>

      {/* Right Main Explorer Pane */}
      <VStack data-vexel-picker-main="" gap={2} padding={isPhone ? 3 : 4}>
        {/* Row 1: Breadcrumbs with middle-ellipsis overflow menu for deep paths */}
        <HStack data-vexel-picker-breadcrumbs="" vAlign="center" gap={1} width="100%">
          <Breadcrumbs separator={<Icon icon={ChevronRightIcon} size="sm" />}>
            <BreadcrumbItem
              onClick={browseFolderId !== null ? () => handleNavigate(null) : undefined}
              isCurrent={browseFolderId === null}
            >
              My Files
            </BreadcrumbItem>
            {shouldCollapseMiddle && (
              <BreadcrumbItem>
                <DropdownMenu
                  renderTrigger={(triggerProps) => (
                    <Button
                      {...triggerProps}
                      variant="ghost"
                      size="sm"
                      label="…"
                      isDisabled={isPending}
                    />
                  )}
                  placement="below"
                  alignment="start"
                  menuWidth={220}
                  items={collapsedBreadcrumbItems}
                />
              </BreadcrumbItem>
            )}
            {trailingCrumbs.map((crumb, index) => {
              const isLast = index === trailingCrumbs.length - 1;
              return (
                <BreadcrumbItem
                  key={crumb.id}
                  onClick={!isLast ? () => handleNavigate(crumb.id) : undefined}
                  isCurrent={isLast}
                >
                  {crumb.name}
                </BreadcrumbItem>
              );
            })}
          </Breadcrumbs>
        </HStack>

        {/* Row 2: Dedicated action bar so long folder paths never collide with controls */}
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <Button
            variant="ghost"
            size="sm"
            label="New folder"
            icon={<Icon icon={FolderPlusIcon} size="sm" />}
            isDisabled={
              isPending || isCreatingFolder || listQuery.isError || isInvalidSelfOrDescendantTarget
            }
            onClick={() => setIsCreatingFolder(true)}
          />
          <DropdownMenu
            renderTrigger={(triggerProps) => (
              <Button
                {...triggerProps}
                variant="ghost"
                size="sm"
                isIconOnly
                label="Sort options"
                tooltip={dt("Sort options")}
                icon={<Icon icon={FilterIcon} size="sm" />}
                isDisabled={isPending}
              />
            )}
            placement="below"
            alignment="end"
            menuWidth={172}
            items={sortMenuItems}
          />
        </HStack>

        {/* Inline New Folder Creator (shrinks table below, never changes modal height) */}
        {isCreatingFolder && (
          <FolderPickerNewFolderBar
            parentId={browseFolderId}
            onCreated={(created) => {
              setIsCreatingFolder(false);
              setBrowseFolderId(created.id);
            }}
            onCancel={() => setIsCreatingFolder(false)}
          />
        )}

        {/* Virtualized Folder & File List Card */}
        <Card data-vexel-picker-card="" variant="muted" padding={0} width="100%">
          <HStack
            data-vexel-picker-table-header=""
            hAlign="between"
            vAlign="center"
            paddingInline={4}
            paddingBlock={2}
            gap={3}
          >
            <Button
              data-vexel-picker-sort-btn=""
              variant="ghost"
              size="sm"
              label="Name"
              icon={
                sortBy === "name" ? (
                  <Icon icon={sortDir === "asc" ? ChevronUpIcon : ChevronDownIcon} size="sm" />
                ) : undefined
              }
              onClick={() => handleToggleSort("name")}
            />
            <Button
              data-vexel-picker-sort-btn=""
              variant="ghost"
              size="sm"
              label="Modified"
              icon={
                sortBy === "updatedAt" ? (
                  <Icon icon={sortDir === "asc" ? ChevronUpIcon : ChevronDownIcon} size="sm" />
                ) : undefined
              }
              onClick={() => handleToggleSort("updatedAt")}
            />
          </HStack>

          <VStack
            ref={setScrollEl}
            data-vexel-picker-scroll=""
            gap={0}
            padding={2}
            isScrollable
            width="100%"
          >
            {listQuery.isPending ? (
              <VStack gap={2} padding={2}>
                <Skeleton width="100%" height={48} />
                <Skeleton width="100%" height={48} />
                <Skeleton width="100%" height={48} />
                <Skeleton width="100%" height={48} />
              </VStack>
            ) : listQuery.isError ? (
              <VStack height="100%" vAlign="center" hAlign="center" gap={2} padding={6}>
                <Icon icon={ErrorCircleIcon} size="lg" color="error" />
                <Text type="label">Unable to load folders</Text>
                <Text type="supporting">
                  {listQuery.error instanceof Error
                    ? listQuery.error.message
                    : "Check your connection and try again."}
                </Text>
                <Button
                  variant="secondary"
                  size="sm"
                  label="Try again"
                  isDisabled={isPending}
                  onClick={() => void listQuery.refetch()}
                />
              </VStack>
            ) : visibleItems.length === 0 ? (
              <VStack height="100%" vAlign="center" hAlign="center" gap={2} padding={6}>
                <Text type="supporting">This folder is empty</Text>
                {!isCreatingFolder && !isInvalidSelfOrDescendantTarget && (
                  <Button
                    variant="secondary"
                    size="sm"
                    label="New folder"
                    icon={<Icon icon={FolderPlusIcon} size="sm" />}
                    isDisabled={isPending}
                    onClick={() => setIsCreatingFolder(true)}
                  />
                )}
              </VStack>
            ) : (
              <>
                <VStack
                  data-vexel-picker-stage=""
                  width="100%"
                  height={rowVirtualizer.getTotalSize()}
                >
                  {virtualRows.map((virtualRow) => {
                    const item = visibleItems[virtualRow.index];
                    if (!item) return null;

                    const rowStyle: CSSProperties = {
                      transform: `translateY(${virtualRow.start}px)`,
                      height: `${virtualRow.size}px`,
                    };
                    const isFolder = item.type === "FOLDER";
                    const isDisabledSelectedFolder = isFolder && selectedFolderIds.has(item.id);

                    if (isDisabledSelectedFolder) {
                      return (
                        <HStack
                          key={virtualRow.key}
                          data-vexel-picker-row="disabled-folder"
                          aria-disabled="true"
                          hAlign="between"
                          vAlign="center"
                          paddingInline={3}
                          gap={3}
                          width="100%"
                          style={rowStyle}
                        >
                          <HStack data-vexel-picker-row-lead="" vAlign="center" gap={3}>
                            <VStack data-vexel-picker-icon="" hAlign="center" vAlign="center">
                              <NodePreview node={item} size="sm" />
                            </VStack>
                            <VStack data-vexel-truncate-wrap="" gap={0}>
                              <Text type="label" maxLines={1} display="block" color="secondary">
                                {item.name}
                              </Text>
                              <Text type="supporting" size="xsm">
                                Selected item
                              </Text>
                            </VStack>
                          </HStack>
                          <Text type="supporting" hasTabularNumbers>
                            {formatNodeDate(item.updatedAt)}
                          </Text>
                        </HStack>
                      );
                    }

                    if (isFolder) {
                      return (
                        <HStack
                          key={virtualRow.key}
                          data-vexel-picker-row="folder"
                          hAlign="between"
                          vAlign="center"
                          paddingInline={3}
                          gap={3}
                          width="100%"
                          style={rowStyle}
                          onClick={() => {
                            if (!isPending) handleNavigate(item.id);
                          }}
                        >
                          <HStack data-vexel-picker-row-lead="" vAlign="center" gap={3}>
                            <VStack data-vexel-picker-icon="" hAlign="center" vAlign="center">
                              <NodePreview node={item} size="sm" />
                            </VStack>
                            <VStack data-vexel-truncate-wrap="" gap={0}>
                              <Text type="label" maxLines={1} display="block">
                                {item.name}
                              </Text>
                            </VStack>
                          </HStack>
                          <HStack vAlign="center" gap={2}>
                            <Text type="supporting" hasTabularNumbers>
                              {formatNodeDate(item.updatedAt)}
                            </Text>
                            <Button
                              variant="ghost"
                              size="sm"
                              isIconOnly
                              label={`Open ${item.name}`}
                              isDisabled={isPending}
                              icon={<Icon icon={ChevronRightIcon} size="sm" />}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!isPending) handleNavigate(item.id);
                              }}
                            />
                          </HStack>
                        </HStack>
                      );
                    }

                    return (
                      <HStack
                        key={virtualRow.key}
                        data-vexel-picker-row="file"
                        hAlign="between"
                        vAlign="center"
                        paddingInline={3}
                        gap={3}
                        width="100%"
                        style={rowStyle}
                      >
                        <HStack data-vexel-picker-row-lead="" vAlign="center" gap={3}>
                          <VStack data-vexel-picker-icon="" hAlign="center" vAlign="center">
                            <NodePreview node={item} size="sm" />
                          </VStack>
                          <VStack data-vexel-truncate-wrap="" gap={0}>
                            <Text type="body" maxLines={1} display="block" color="secondary">
                              {item.name}
                            </Text>
                            <Text type="supporting" hasTabularNumbers>
                              {formatBytes(item.size)}
                            </Text>
                          </VStack>
                        </HStack>
                        <Text type="supporting" hasTabularNumbers>
                          {formatNodeDate(item.updatedAt)}
                        </Text>
                      </HStack>
                    );
                  })}
                </VStack>

                {isFetchingNextPage && (
                  <HStack
                    data-vexel-load-more-row=""
                    hAlign="center"
                    vAlign="center"
                    paddingBlock={2}
                  >
                    <Text type="supporting">Loading more items…</Text>
                  </HStack>
                )}
              </>
            )}
          </VStack>
        </Card>

        {/* Footer: Destination summary + Action buttons */}
        <HStack data-vexel-picker-footer="" hAlign="between" vAlign="center" gap={3} width="100%">
          <VStack data-vexel-truncate-wrap="" gap={0}>
            <Text type="supporting" maxLines={1} display="block">
              {isInvalidSelfOrDescendantTarget
                ? "Cannot place a folder inside itself"
                : `Destination: ${currentFolderName}`}
            </Text>
          </VStack>

          <HStack vAlign="center" gap={2} onKeyDown={handleDialogActionsKeyDown}>
            <Button
              variant="primary"
              label={activeMode === "copy" ? "Copy here" : "Move here"}
              isLoading={isPending}
              isDisabled={
                isSameFolderForMove ||
                isInvalidSelfOrDescendantTarget ||
                listQuery.isPending ||
                listQuery.isError ||
                isCreatingFolder
              }
              onClick={() => onConfirm(browseFolderId)}
            />
            <Button
              ref={cancelButtonRef}
              variant="secondary"
              label="Cancel"
              onClick={onClose}
              isDisabled={isPending}
            />
          </HStack>
        </HStack>
      </VStack>
    </HStack>
  );

  if (isPhone) {
    return (
      <BottomSheet
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open && !isPending) onClose();
        }}
        height="tall"
        padding={0}
        label={actionHeading}
      >
        {pickerBody}
      </BottomSheet>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isPending) onClose();
      }}
      purpose="info"
      width="min(860px, calc(100vw - 2rem))"
      maxHeight="min(600px, 86dvh)"
      padding={0}
      aria-label={actionHeading}
    >
      {pickerBody}
    </Dialog>
  );
}

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery, usePressFeedback } from "@astryxdesign/core/hooks";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type NodeDto, formatBytes } from "@vexel/shared/core";
import {
  type CSSProperties,
  type MouseEvent,
  type MutableRefObject,
  type RefObject,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { MiddleTruncateName } from "../../../components/MiddleTruncateName";
import { NodePreview } from "../../../components/NodePreview";
import { StarSolidIcon } from "../../../lib/icons";
import { formatNodeDate } from "../layout/drive-destinations";
import { DriveTileDndWrap } from "./DriveDndPrimitives";
import type { DriveSelectionController } from "./use-drive-selection";
import {
  TILE_ESTIMATED_ROW_HEIGHT_PX,
  TILE_GAP_PX,
  TILE_PHONE_VIRTUALIZE_THRESHOLD,
  TILE_VIRTUALIZE_THRESHOLD,
  computeTileColumnCount,
  shouldPrefetchNextPage,
} from "./virtual-layout";

const INTERACTIVE_TILE_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [data-vexel-node-open]';
const GRID_PREFETCH_ROW_THRESHOLD = 3;
const EMPTY_DRAG_IDS: readonly string[] = [];

export interface DriveTileGridProps {
  readonly items: readonly NodeDto[];
  readonly isTrashView: boolean;
  readonly isDndEnabled?: boolean | undefined;
  readonly isSelectionEnabled?: boolean | undefined;
  readonly activeDragIds?: readonly string[] | undefined;
  readonly selection: DriveSelectionController;
  readonly onOpenFolder: (folder: NodeDto) => void;
  readonly onOpenFile: (file: NodeDto) => void;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly scrollResetKey?: string | undefined;
  readonly scrollToIndexRef?: MutableRefObject<((index: number) => void) | null> | undefined;
}

const DriveTileCard = memo(function DriveTileCard({
  node,
  isTrashView,
  isDndEnabled,
  isDropDisabled,
  isSelectionEnabled,
  isSelected,
  isCoarsePointer,
  hasSelectionRef,
  onToggleSelect,
  onSetSelected,
  onOpenFolder,
  onOpenFile,
}: {
  readonly node: NodeDto;
  readonly isTrashView: boolean;
  readonly isDndEnabled: boolean;
  readonly isDropDisabled: boolean;
  readonly isSelectionEnabled: boolean;
  readonly isSelected: boolean;
  readonly isCoarsePointer: boolean;
  readonly hasSelectionRef: RefObject<boolean>;
  readonly onToggleSelect: (
    id: string,
    options?: { readonly shiftKey?: boolean; readonly additive?: boolean },
  ) => void;
  readonly onSetSelected: (id: string, selected: boolean) => void;
  readonly onOpenFolder: (folder: NodeDto) => void;
  readonly onOpenFile: (file: NodeDto) => void;
}) {
  const isFolder = node.type === "FOLDER";
  const hasThumbnail = !isFolder && node.thumbnailStatus === "READY";
  const canDrop = isDndEnabled && isFolder && !isDropDisabled;
  const tilePressFeedbackProps = usePressFeedback();

  const handleOpenFromName = () => {
    if (isCoarsePointer && isSelectionEnabled && hasSelectionRef.current) {
      onToggleSelect(node.id);
      return;
    }
    if (isFolder) {
      onOpenFolder(node);
    } else {
      onOpenFile(node);
    }
  };

  const handleTileClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_TILE_TARGET_SELECTOR)) {
      return;
    }
    if (!isSelectionEnabled || (isCoarsePointer && !hasSelectionRef.current)) {
      if (!isTrashView) {
        if (isFolder) {
          onOpenFolder(node);
        } else {
          onOpenFile(node);
        }
      } else if (isSelectionEnabled) {
        onToggleSelect(node.id);
      }
      return;
    }
    onToggleSelect(node.id, {
      shiftKey: event.shiftKey,
      additive: event.ctrlKey || event.metaKey,
    });
  };

  const handleTileDoubleClick = (event: MouseEvent<HTMLElement>) => {
    if (isTrashView || isCoarsePointer) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_TILE_TARGET_SELECTOR)) {
      return;
    }
    if (isFolder) {
      onOpenFolder(node);
    } else {
      onOpenFile(node);
    }
  };

  const subtitle = isFolder
    ? formatNodeDate(isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt)
    : `${formatBytes(node.size)} · ${formatNodeDate(
        isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt,
      )}`;

  const card = (
    <Card
      {...(isCoarsePointer ? tilePressFeedbackProps : {})}
      data-vexel-node-row={node.id}
      data-vexel-drive-tile=""
      data-selected={isSelected ? "selected" : undefined}
      variant="muted"
      padding={3}
      height="100%"
      onMouseDown={(event) => {
        if (event.shiftKey && event.button === 0) {
          event.preventDefault();
        }
      }}
      onClick={handleTileClick}
      onDoubleClick={handleTileDoubleClick}
    >
      <VStack gap={2} height="100%">
        <VStack
          data-vexel-tile-preview=""
          data-has-thumb={hasThumbnail ? "true" : undefined}
          hAlign="center"
          vAlign="center"
        >
          {isSelectionEnabled && (
            <VStack data-vexel-tile-check="">
              <CheckboxInput
                size="sm"
                label={`Select ${node.name}`}
                isLabelHidden
                value={isSelected}
                onChange={(checked) => onSetSelected(node.id, checked)}
              />
            </VStack>
          )}
          {!isTrashView && node.isStarred && (
            <VStack data-vexel-tile-star="" aria-hidden="true">
              <Icon icon={StarSolidIcon} color="accent" size="sm" />
            </VStack>
          )}
          <NodePreview node={node} size="lg" />
        </VStack>

        <VStack data-vexel-tile-caption="" gap={0.5} align="start">
          <HStack vAlign="center" gap={1.5} wrap="nowrap" width="100%">
            {!isFolder && <FileTypeIcon fileName={node.name} mimeType={node.mimeType} size="sm" />}
            <VStack data-vexel-truncate-wrap="" gap={0} width="100%">
              {isTrashView ? (
                <MiddleTruncateName name={node.name} isFolder={isFolder} />
              ) : isFolder ? (
                <Button
                  data-vexel-node-open=""
                  variant="ghost"
                  size="sm"
                  label={node.name}
                  onClick={handleOpenFromName}
                >
                  <MiddleTruncateName name={node.name} isFolder />
                </Button>
              ) : (
                <Button
                  data-vexel-node-open=""
                  variant="ghost"
                  size="sm"
                  label={node.name}
                  onClick={handleOpenFromName}
                >
                  <MiddleTruncateName name={node.name} />
                </Button>
              )}
            </VStack>
          </HStack>
          <Text type="supporting" size="xsm" hasTabularNumbers maxLines={1}>
            {subtitle}
          </Text>
        </VStack>
      </VStack>
    </Card>
  );

  if (!isDndEnabled) {
    return (
      <VStack data-vexel-tile-dnd-wrap="" gap={0} height="100%">
        {card}
      </VStack>
    );
  }

  return (
    <DriveTileDndWrap nodeId={node.id} canDrop={canDrop}>
      {card}
    </DriveTileDndWrap>
  );
});

export const DriveTileGrid = memo(function DriveTileGrid({
  items,
  isTrashView,
  isDndEnabled = false,
  isSelectionEnabled = true,
  activeDragIds = EMPTY_DRAG_IDS,
  selection,
  onOpenFolder,
  onOpenFile,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  scrollResetKey,
  scrollToIndexRef,
}: DriveTileGridProps) {
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [columnCount, setColumnCount] = useState(4);
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const hasSelectionRef = useRef(false);
  hasSelectionRef.current = selection.selectedCount > 0;
  const tileVirtualizeThreshold = isPhoneViewport
    ? TILE_PHONE_VIRTUALIZE_THRESHOLD
    : TILE_VIRTUALIZE_THRESHOLD;
  const isVirtualized = items.length > tileVirtualizeThreshold;
  const hasMeasuredColsRef = useRef(false);
  const resizeRafRef = useRef<number | null>(null);
  const activeDragIdSet = useMemo(() => new Set(activeDragIds), [activeDragIds]);

  useEffect(() => {
    if (!scrollEl || !isVirtualized) return;
    const applyColumns = () => {
      const next = computeTileColumnCount(scrollEl.clientWidth);
      setColumnCount((prev) => (prev === next ? prev : next));
    };

    if (!hasMeasuredColsRef.current) {
      hasMeasuredColsRef.current = true;
      applyColumns();
    }

    const observer = new ResizeObserver(() => {
      if (resizeRafRef.current !== null) return;
      resizeRafRef.current = window.requestAnimationFrame(() => {
        resizeRafRef.current = null;
        applyColumns();
      });
    });
    observer.observe(scrollEl);
    return () => {
      observer.disconnect();
      if (resizeRafRef.current !== null) {
        window.cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
    };
  }, [isVirtualized, scrollEl]);

  const rowCount = isVirtualized ? Math.ceil(items.length / columnCount) : 0;
  const estimatedRowHeight = isPhoneViewport ? 168 : TILE_ESTIMATED_ROW_HEIGHT_PX;

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollEl,
    estimateSize: () => estimatedRowHeight,
    gap: TILE_GAP_PX,
    overscan: isPhoneViewport ? 2 : 4,
    initialRect: { width: 960, height: 720 },
  });

  useEffect(() => {
    if (isVirtualized && columnCount > 0) {
      rowVirtualizer.measure();
    }
  }, [columnCount, isVirtualized, rowVirtualizer]);

  // Reset scroll offset when navigating folders, tabs, or changing sort order.
  useEffect(() => {
    if (scrollEl && scrollResetKey !== undefined) {
      scrollEl.scrollTop = 0;
    }
  }, [scrollEl, scrollResetKey]);

  // Register imperative virtualizer scroll helper for keyboard Home/End/Arrow jumps.
  useEffect(() => {
    if (!scrollToIndexRef) return;
    scrollToIndexRef.current = (index: number) => {
      if (items.length === 0) return;
      const clamped = Math.max(0, Math.min(items.length - 1, index));
      if (isVirtualized) {
        const rowIndex = Math.floor(clamped / Math.max(1, columnCount));
        rowVirtualizer.scrollToIndex(rowIndex, { align: "auto" });
      }
    };
    return () => {
      scrollToIndexRef.current = null;
    };
  }, [columnCount, isVirtualized, items.length, rowVirtualizer, scrollToIndexRef]);

  const virtualRows = isVirtualized ? rowVirtualizer.getVirtualItems() : [];
  const lastVisibleRowIndex = virtualRows[virtualRows.length - 1]?.index;

  useEffect(() => {
    if (
      isVirtualized &&
      onLoadMore &&
      shouldPrefetchNextPage({
        lastVisibleIndex: lastVisibleRowIndex,
        totalLoadedCount: rowCount,
        threshold: GRID_PREFETCH_ROW_THRESHOLD,
        hasNextPage,
        isFetchingNextPage,
      })
    ) {
      onLoadMore();
    }
  }, [hasNextPage, isFetchingNextPage, isVirtualized, lastVisibleRowIndex, onLoadMore, rowCount]);

  useEffect(() => {
    if (isVirtualized || !scrollEl || !hasNextPage || isFetchingNextPage || !onLoadMore) {
      return;
    }
    const handleScroll = () => {
      if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 320) {
        onLoadMore();
      }
    };
    handleScroll();
    scrollEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => scrollEl.removeEventListener("scroll", handleScroll);
  }, [hasNextPage, isFetchingNextPage, isVirtualized, onLoadMore, scrollEl]);

  return (
    <VStack ref={setScrollEl} data-vexel-drive-tiles-scroll="" gap={3} width="100%" isScrollable>
      {!isVirtualized ? (
        <VStack as="section" aria-label="Files and folders" data-vexel-drive-tiles="" width="100%">
          {items.map((node) => (
            <DriveTileCard
              key={node.id}
              node={node}
              isTrashView={isTrashView}
              isDndEnabled={isDndEnabled}
              isDropDisabled={isTrashView || activeDragIdSet.has(node.id)}
              isSelectionEnabled={isSelectionEnabled}
              isSelected={isSelectionEnabled && selection.isItemSelected(node.id)}
              isCoarsePointer={isCoarsePointer}
              hasSelectionRef={hasSelectionRef}
              onToggleSelect={selection.toggleItem}
              onSetSelected={selection.setItemSelected}
              onOpenFolder={onOpenFolder}
              onOpenFile={onOpenFile}
            />
          ))}
        </VStack>
      ) : (
        <VStack
          as="section"
          aria-label="Files and folders"
          data-vexel-tiles-stage=""
          width="100%"
          height={rowVirtualizer.getTotalSize()}
        >
          {virtualRows.map((virtualRow) => {
            const rowStart = virtualRow.index * columnCount;
            const rowItems = items.slice(rowStart, rowStart + columnCount);
            const rowStyle = {
              transform: `translateY(${virtualRow.start}px)`,
              "--vexel-tile-cols": String(columnCount),
            } as CSSProperties;

            return (
              <VStack
                key={virtualRow.key}
                data-index={virtualRow.index}
                data-vexel-tiles-row=""
                width="100%"
                style={rowStyle}
              >
                {rowItems.map((node) => (
                  <DriveTileCard
                    key={node.id}
                    node={node}
                    isTrashView={isTrashView}
                    isDndEnabled={isDndEnabled}
                    isDropDisabled={isTrashView || activeDragIdSet.has(node.id)}
                    isSelectionEnabled={isSelectionEnabled}
                    isSelected={isSelectionEnabled && selection.isItemSelected(node.id)}
                    isCoarsePointer={isCoarsePointer}
                    hasSelectionRef={hasSelectionRef}
                    onToggleSelect={selection.toggleItem}
                    onSetSelected={selection.setItemSelected}
                    onOpenFolder={onOpenFolder}
                    onOpenFile={onOpenFile}
                  />
                ))}
              </VStack>
            );
          })}
        </VStack>
      )}

      {isFetchingNextPage && (
        <HStack data-vexel-load-more-row="" hAlign="center" vAlign="center" paddingBlock={3}>
          <Text type="supporting">Loading more items…</Text>
        </HStack>
      )}
    </VStack>
  );
});

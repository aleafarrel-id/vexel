import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Icon } from "@astryxdesign/core/Icon";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type NodeDto, formatBytes } from "@vexel/shared";
import {
  type CSSProperties,
  type MouseEvent,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { NodePreview } from "../../../components/NodePreview";
import { StarSolidIcon } from "../../../lib/icons";
import { formatNodeDate } from "../layout/drive-destinations";
import { toDragNodeId, toDropFolderId } from "./drive-dnd";
import type { DriveSelectionController } from "./use-drive-selection";
import {
  TILE_ESTIMATED_ROW_HEIGHT_PX,
  TILE_GAP_PX,
  TILE_VIRTUALIZE_THRESHOLD,
  computeTileColumnCount,
  shouldPrefetchNextPage,
} from "./virtual-layout";

const INTERACTIVE_TILE_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [data-vexel-node-open]';
const DND_IGNORE_TILE_TARGET_SELECTOR = 'input, label, [role="checkbox"]';
const SKELETON_TILE_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h"];
const GRID_PREFETCH_ROW_THRESHOLD = 3;

export function DriveTileGridSkeleton() {
  return (
    <VStack data-vexel-drive-tiles="" width="100%" aria-busy="true">
      {SKELETON_TILE_KEYS.map((key, index) => (
        <Card key={key} variant="muted" padding={3}>
          <VStack gap={3}>
            <Skeleton width="100%" height={96} index={index * 2} />
            <VStack gap={1}>
              <Skeleton width="72%" height={16} index={index * 2 + 1} />
              <Skeleton width="45%" height={12} index={index * 2 + 2} />
            </VStack>
          </VStack>
        </Card>
      ))}
    </VStack>
  );
}

export interface DriveTileGridProps {
  readonly items: readonly NodeDto[];
  readonly isTrashView: boolean;
  readonly isDndEnabled?: boolean | undefined;
  readonly activeDragIds?: readonly string[] | undefined;
  readonly selection: DriveSelectionController;
  readonly onOpenFolder: (folder: NodeDto) => void;
  readonly onOpenFile: (file: NodeDto) => void;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly scrollResetKey?: string | undefined;
}

const DriveTileCard = memo(function DriveTileCard({
  node,
  isTrashView,
  isDndEnabled,
  isDropDisabled,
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
  readonly isSelected: boolean;
  readonly isCoarsePointer: boolean;
  readonly hasSelectionRef: RefObject<boolean>;
  readonly onToggleSelect: (id: string, options?: { readonly shiftKey?: boolean }) => void;
  readonly onSetSelected: (id: string, selected: boolean) => void;
  readonly onOpenFolder: (folder: NodeDto) => void;
  readonly onOpenFile: (file: NodeDto) => void;
}) {
  const isFolder = node.type === "FOLDER";
  const hasThumbnail = !isFolder && node.thumbnailStatus === "READY";
  const canDrop = isDndEnabled && isFolder && !isDropDisabled;

  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: toDragNodeId(node.id),
    disabled: !isDndEnabled,
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: toDropFolderId(node.id),
    disabled: !canDrop,
  });

  const setCombinedRef = useCallback(
    (el: HTMLElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef],
  );

  const handleTileMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (!isDndEnabled || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(DND_IGNORE_TILE_TARGET_SELECTOR)) {
      return;
    }
    const handler = listeners?.onMouseDown as ((evt: MouseEvent<HTMLElement>) => void) | undefined;
    handler?.(event);
  };

  const handleTileClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_TILE_TARGET_SELECTOR)) {
      return;
    }
    if (isCoarsePointer && !hasSelectionRef.current) {
      if (!isTrashView) {
        if (isFolder) {
          onOpenFolder(node);
        } else {
          onOpenFile(node);
        }
      } else {
        onToggleSelect(node.id);
      }
      return;
    }
    onToggleSelect(node.id, { shiftKey: event.shiftKey });
  };

  const handleTileDoubleClick = () => {
    if (isTrashView) return;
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

  return (
    <VStack
      ref={setCombinedRef}
      data-vexel-tile-dnd-wrap=""
      data-vexel-draggable={isDndEnabled ? "true" : undefined}
      data-vexel-dragging={isDragging ? "true" : undefined}
      data-vexel-drop-target={isOver && canDrop ? "active" : undefined}
      gap={0}
      height="100%"
      onMouseDown={handleTileMouseDown}
    >
      <Card
        data-vexel-node-row={node.id}
        data-vexel-drive-tile=""
        data-selected={isSelected ? "selected" : undefined}
        aria-selected={isSelected}
        variant="muted"
        padding={3}
        height="100%"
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
            <VStack data-vexel-tile-check="">
              <CheckboxInput
                size="sm"
                label={`Select ${node.name}`}
                isLabelHidden
                value={isSelected}
                onChange={(checked) => onSetSelected(node.id, checked)}
              />
            </VStack>
            {!isTrashView && node.isStarred && (
              <VStack data-vexel-tile-star="" aria-hidden="true">
                <Icon icon={StarSolidIcon} color="accent" size="sm" />
              </VStack>
            )}
            <NodePreview node={node} size="lg" />
          </VStack>

          <VStack data-vexel-tile-caption="" gap={0.5} align="start">
            <HStack vAlign="center" gap={1} width="100%">
              {isTrashView ? (
                <Text type="label" maxLines={1}>
                  {node.name}
                </Text>
              ) : isFolder ? (
                <Button
                  data-vexel-node-open=""
                  variant="ghost"
                  size="sm"
                  label={node.name}
                  onClick={() => onOpenFolder(node)}
                />
              ) : (
                <Button
                  data-vexel-node-open=""
                  variant="ghost"
                  size="sm"
                  label={node.name}
                  onClick={() => onOpenFile(node)}
                />
              )}
            </HStack>
            <Text type="supporting" size="xsm" hasTabularNumbers maxLines={1}>
              {subtitle}
            </Text>
          </VStack>
        </VStack>
      </Card>
    </VStack>
  );
});

export function DriveTileGrid({
  items,
  isTrashView,
  isDndEnabled = false,
  activeDragIds = [],
  selection,
  onOpenFolder,
  onOpenFile,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  scrollResetKey,
}: DriveTileGridProps) {
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [columnCount, setColumnCount] = useState(4);
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const hasSelectionRef = useRef(false);
  hasSelectionRef.current = selection.selectedCount > 0;
  const isVirtualized = items.length > TILE_VIRTUALIZE_THRESHOLD;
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
    overscan: 4,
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
        <VStack data-vexel-drive-tiles="" width="100%">
          {items.map((node) => (
            <DriveTileCard
              key={node.id}
              node={node}
              isTrashView={isTrashView}
              isDndEnabled={isDndEnabled}
              isDropDisabled={isTrashView || activeDragIdSet.has(node.id)}
              isSelected={selection.isItemSelected(node.id)}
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
        <VStack data-vexel-tiles-stage="" width="100%" height={rowVirtualizer.getTotalSize()}>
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
                    isSelected={selection.isItemSelected(node.id)}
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
}

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import {
  Table,
  type TablePlugin,
  useTableColumnResize,
  useTableSelection,
  useTableSortable,
} from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery, usePressFeedback } from "@astryxdesign/core/hooks";
import type { NodeDto, NodeSortField, SortDirection } from "@vexel/shared/core";
import {
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { EmptyIllustration } from "../../../components/EmptyIllustration";
import { ErrorCircleIcon } from "../../../lib/icons";
import { type DriveViewMode, useViewStore } from "../../../stores/view.store";
import type { DriveDestination } from "../layout/drive-destinations";
import type { RowDndListeners } from "./DriveDndPrimitives";
import { DriveFileListSkeleton, DriveTileGridSkeleton } from "./DriveFileListSkeleton";
import { useDriveFileColumns } from "./use-drive-file-columns";
import type { DriveSelectionController } from "./use-drive-selection";
import {
  LIST_DEFAULT_ROW_HEIGHT_PX,
  LIST_PHONE_VIRTUALIZE_THRESHOLD,
  LIST_VIRTUALIZE_THRESHOLD,
  type ListWindowRange,
  computeStableListWindow,
  shouldPrefetchNextPage,
} from "./virtual-layout";

const INTERACTIVE_ROW_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [role="separator"], [data-vexel-node-open]';
const DND_IGNORE_ROW_TARGET_SELECTOR =
  'input, label, [role="checkbox"], [role="separator"], [data-resize-handle], [data-vexel-share-cell-btn]';

const LazyDriveTileGrid = lazy(() =>
  import("./DriveTileGrid").then((mod) => ({ default: mod.DriveTileGrid })),
);

const LIST_PREFETCH_ROW_THRESHOLD = 15;
const EMPTY_DRAG_IDS: readonly string[] = [];

export interface DriveFileListProps {
  readonly items: readonly NodeDto[];
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly onRetry: () => void;
  readonly isTrashView: boolean;
  readonly isSearchActive: boolean;
  readonly searchQuery: string;
  readonly destination: DriveDestination;
  readonly sortBy: NodeSortField;
  readonly sortDir: SortDirection;
  readonly onSortChange: (sortBy: NodeSortField, sortDir: SortDirection) => void;
  readonly viewMode: DriveViewMode;
  readonly selection: DriveSelectionController;
  readonly onOpenFolder: (folder: NodeDto) => void;
  readonly onOpenFile: (file: NodeDto) => void;
  readonly onShareNode?: ((node: NodeDto) => void) | undefined;
  readonly showSharingColumn?: boolean | undefined;
  readonly isDndEnabled?: boolean | undefined;
  readonly isSelectionEnabled?: boolean | undefined;
  readonly activeDragIds?: readonly string[] | undefined;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly scrollResetKey?: string | undefined;
  readonly scrollToIndexRef?: MutableRefObject<((index: number) => void) | null> | undefined;
}

export const DriveFileList = memo(function DriveFileList({
  items,
  isLoading,
  error,
  onRetry,
  isTrashView,
  isSearchActive,
  searchQuery,
  destination,
  sortBy,
  sortDir,
  onSortChange,
  viewMode,
  selection,
  onOpenFolder,
  onOpenFile,
  onShareNode,
  showSharingColumn,
  isDndEnabled = false,
  isSelectionEnabled = true,
  activeDragIds = EMPTY_DRAG_IDS,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  scrollResetKey,
  scrollToIndexRef,
}: DriveFileListProps) {
  const columnWidths = useViewStore((s) => s.columnWidths);
  const setColumnWidths = useViewStore((s) => s.setColumnWidths);
  const [tableScrollEl, setTableScrollEl] = useState<HTMLDivElement | null>(null);
  const rowHeightRef = useRef<number>(LIST_DEFAULT_ROW_HEIGHT_PX);
  const topSpacerRef = useRef<HTMLDivElement | null>(null);
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null);
  const rowDndListenersMapRef = useRef<Map<string, RowDndListeners>>(new Map());
  const mergedScrollRefCacheRef = useRef<{
    readonly inner: Ref<HTMLDivElement> | undefined;
    readonly merged: (node: HTMLDivElement | null) => void;
  } | null>(null);
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const isCompactViewport = useMediaQuery("(max-width: 1023px)");
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const isSharingColumnVisible = (showSharingColumn ?? !isTrashView) && !isCompactViewport;
  const activeDragIdSet = useMemo(() => new Set(activeDragIds), [activeDragIds]);

  const isListActive = viewMode === "list" && !isLoading && !error && items.length > 0;
  const prefetchStateRef = useRef({
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
    totalCount: items.length,
  });
  prefetchStateRef.current = {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
    totalCount: items.length,
  };

  const listVirtualizeThreshold = isPhoneViewport
    ? LIST_PHONE_VIRTUALIZE_THRESHOLD
    : LIST_VIRTUALIZE_THRESHOLD;

  const [windowRange, setWindowRange] = useState<ListWindowRange>(
    () =>
      computeStableListWindow({
        totalCount: isListActive ? items.length : 0,
        scrollTop: 0,
        viewportHeight: 720,
        rowHeight: LIST_DEFAULT_ROW_HEIGHT_PX,
        prevRange: null,
        virtualizeThreshold: listVirtualizeThreshold,
      }).range,
  );
  const windowRangeRef = useRef(windowRange);
  windowRangeRef.current = windowRange;

  const syncListWindow = useCallback(
    (forceReset = false) => {
      const totalCount = isListActive ? items.length : 0;
      const scrollTop = tableScrollEl?.scrollTop ?? 0;
      const viewportHeight =
        tableScrollEl && tableScrollEl.clientHeight > 0 ? tableScrollEl.clientHeight : 720;
      const { range, lastVisibleIndex } = computeStableListWindow({
        totalCount,
        scrollTop,
        viewportHeight,
        rowHeight: rowHeightRef.current,
        prevRange: forceReset ? null : windowRangeRef.current,
        virtualizeThreshold: listVirtualizeThreshold,
      });

      if (
        range.start !== windowRangeRef.current.start ||
        range.end !== windowRangeRef.current.end
      ) {
        windowRangeRef.current = range;
        setWindowRange(range);
      }

      const prefetch = prefetchStateRef.current;
      if (
        isListActive &&
        prefetch.onLoadMore &&
        shouldPrefetchNextPage({
          lastVisibleIndex,
          totalLoadedCount: prefetch.totalCount,
          threshold: LIST_PREFETCH_ROW_THRESHOLD,
          hasNextPage: prefetch.hasNextPage,
          isFetchingNextPage: prefetch.isFetchingNextPage,
        })
      ) {
        prefetch.onLoadMore();
      }
    },
    [isListActive, items.length, listVirtualizeThreshold, tableScrollEl],
  );
  const syncListWindowRef = useRef(syncListWindow);
  syncListWindowRef.current = syncListWindow;

  // Recompute window when list items, active state, or scroll container changes.
  useLayoutEffect(() => {
    syncListWindow(false);
  }, [syncListWindow]);

  // Passive scroll + resize observation: zero React renders while viewport stays inside the buffer.
  useEffect(() => {
    if (!isListActive || !tableScrollEl) return;
    let rafId: number | null = null;
    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncListWindow(false);
      });
    };
    tableScrollEl.addEventListener("scroll", scheduleSync, { passive: true });
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleSync);
    resizeObserver?.observe(tableScrollEl);
    return () => {
      tableScrollEl.removeEventListener("scroll", scheduleSync);
      resizeObserver?.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isListActive, syncListWindow, tableScrollEl]);

  // Calibrate row pitch from the rendered Astryx table row once so zoom/font scaling stays exact.
  useEffect(() => {
    if (!isListActive || !tableScrollEl) return;
    const firstRow = tableScrollEl.querySelector<HTMLTableRowElement>(
      "tbody tr[data-vexel-node-row]",
    );
    if (!firstRow) return;
    const measured = Math.round(firstRow.getBoundingClientRect().height);
    if (measured > 20 && Math.abs(measured - rowHeightRef.current) >= 1) {
      rowHeightRef.current = measured;
      syncListWindow(true);
    }
  }, [isListActive, syncListWindow, tableScrollEl]);

  // Reset scroll offset ONLY when navigating folders, tabs, or changing sort order
  // (never when items.length changes on infinite-scroll page load or mutations).
  useEffect(() => {
    if (tableScrollEl && scrollResetKey !== undefined) {
      tableScrollEl.scrollTop = 0;
      syncListWindowRef.current(true);
    }
  }, [scrollResetKey, tableScrollEl]);

  // Register imperative virtualizer scroll helper for keyboard Home/End/Arrow jumps.
  useEffect(() => {
    if (!scrollToIndexRef || !isListActive) return;
    scrollToIndexRef.current = (index: number) => {
      if (!tableScrollEl || items.length === 0) return;
      const clamped = Math.max(0, Math.min(items.length - 1, index));
      const rowH = rowHeightRef.current;
      const targetTop = clamped * rowH;
      const targetBottom = targetTop + rowH;
      const viewTop = tableScrollEl.scrollTop;
      const viewHeight = tableScrollEl.clientHeight > 0 ? tableScrollEl.clientHeight : 720;
      const viewBottom = viewTop + viewHeight;
      if (targetTop < viewTop) {
        tableScrollEl.scrollTop = targetTop;
      } else if (targetBottom > viewBottom) {
        tableScrollEl.scrollTop = Math.max(0, targetBottom - viewHeight);
      }
      syncListWindowRef.current(false);
    };
    return () => {
      scrollToIndexRef.current = null;
    };
  }, [isListActive, items.length, scrollToIndexRef, tableScrollEl]);

  const firstVisibleIndex = isListActive ? Math.min(windowRange.start, items.length - 1) : 0;
  const lastVisibleIndex = isListActive ? Math.min(windowRange.end, items.length - 1) : -1;
  const paddingTop = firstVisibleIndex > 0 ? firstVisibleIndex * rowHeightRef.current : 0;
  const paddingBottom =
    lastVisibleIndex >= firstVisibleIndex
      ? Math.max(0, items.length - 1 - lastVisibleIndex) * rowHeightRef.current
      : 0;

  // Imperatively sync spacer heights so `virtualScrollPlugin` and `plugins` never recreate on scroll.
  useLayoutEffect(() => {
    if (!tableScrollEl) return;
    const topEl = topSpacerRef.current;
    if (topEl) {
      topEl.style.height = paddingTop > 0 ? `${paddingTop}px` : "0px";
    }
    const bottomEl = bottomSpacerRef.current;
    if (bottomEl) {
      bottomEl.style.height = paddingBottom > 0 ? `${paddingBottom}px` : "0px";
    }
  }, [paddingBottom, paddingTop, tableScrollEl]);

  const visibleItems = useMemo(() => {
    if (!isListActive || lastVisibleIndex < firstVisibleIndex) {
      return [] as NodeDto[];
    }
    if (firstVisibleIndex === 0 && lastVisibleIndex === items.length - 1) {
      return items as NodeDto[];
    }
    return items.slice(firstVisibleIndex, lastVisibleIndex + 1);
  }, [firstVisibleIndex, isListActive, items, lastVisibleIndex]);

  const toggleRowSelection = selection.toggleItem;
  const hasSelectionRef = useRef(false);
  hasSelectionRef.current = selection.selectedCount > 0;
  const rowPressFeedbackProps = usePressFeedback();

  const handleOpenFolderFromCell = useCallback(
    (folder: NodeDto) => {
      if (isCoarsePointer && isSelectionEnabled && hasSelectionRef.current) {
        toggleRowSelection(folder.id);
        return;
      }
      onOpenFolder(folder);
    },
    [isCoarsePointer, isSelectionEnabled, onOpenFolder, toggleRowSelection],
  );

  const handleOpenFileFromCell = useCallback(
    (file: NodeDto) => {
      if (isCoarsePointer && isSelectionEnabled && hasSelectionRef.current) {
        toggleRowSelection(file.id);
        return;
      }
      onOpenFile(file);
    },
    [isCoarsePointer, isSelectionEnabled, onOpenFile, toggleRowSelection],
  );

  const columns = useDriveFileColumns({
    activeDragIdSet,
    isDndEnabled,
    isPhoneViewport,
    isSearchActive,
    isSelectionEnabled,
    isSharingColumnVisible,
    isTrashView,
    onOpenFile: handleOpenFileFromCell,
    onOpenFolder: handleOpenFolderFromCell,
    onShareNode,
    rowDndListenersMapRef,
  });

  const resizeColumns = useMemo(
    () =>
      columns
        .filter(({ key }) => key !== "type")
        .map(({ key, header, width }) => ({ key, header, width })),
    [columns],
  );
  const columnResizePlugin = useTableColumnResize<NodeDto>({
    columns: resizeColumns,
    columnWidths,
    onColumnResizeEnd: (updates) => {
      setColumnWidths(updates);
    },
  });

  const captureResizePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const handle = event.target.closest<HTMLElement>("[data-resize-handle]");
    if (handle && !handle.hasPointerCapture(event.pointerId)) {
      handle.setPointerCapture(event.pointerId);
    }
  }, []);

  const selectionPlugin = useTableSelection<NodeDto>({
    getIsItemSelected: (item) => selection.isItemSelected(item.id),
    onSelectItem: ({ item, isSelected }) => selection.setItemSelected(item.id, isSelected),
    onSelectAll: ({ isAllSelected }) => selection.setAllSelected(isAllSelected),
    getIsAllSelected: () => selection.isAllSelected,
    getIsIndeterminate: () => selection.isIndeterminate,
    getRowLabel: (item) => item.name,
    hasRowHighlight: true,
  });

  const sortPlugin = useTableSortable<NodeDto, NodeSortField>({
    sort: [
      {
        sortKey: sortBy,
        direction: sortDir === "asc" ? "ascending" : "descending",
      },
    ],
    allowUnsortedState: false,
    onSortChange: (nextSort) => {
      const primary = nextSort[0];
      if (!primary) return;
      onSortChange(primary.sortKey, primary.direction === "ascending" ? "asc" : "desc");
    },
  });

  const rowClickPlugin = useMemo<TablePlugin<NodeDto>>(
    () => ({
      rowModel: "flat",
      transformBodyRow: (props, item) => {
        const prevOnClick = props.htmlProps?.onClick;
        const prevOnMouseDown = props.htmlProps?.onMouseDown;
        return {
          ...props,
          htmlProps: {
            ...props.htmlProps,
            ...(isCoarsePointer ? rowPressFeedbackProps : {}),
            "data-vexel-node-row": item.id,
            "data-vexel-draggable": isDndEnabled ? "true" : undefined,
            onMouseDown: (event: MouseEvent<HTMLTableRowElement>) => {
              prevOnMouseDown?.(event);
              if (event.shiftKey && event.button === 0) {
                event.preventDefault();
              }
              if (!isDndEnabled || event.button !== 0) return;
              const target = event.target;
              if (target instanceof Element && target.closest(DND_IGNORE_ROW_TARGET_SELECTOR)) {
                return;
              }
              rowDndListenersMapRef.current.get(item.id)?.onMouseDown?.(event);
            },
            onClick: (event: MouseEvent<HTMLTableRowElement>) => {
              prevOnClick?.(event);
              const target = event.target;
              if (target instanceof Element && target.closest(INTERACTIVE_ROW_TARGET_SELECTOR)) {
                return;
              }
              if (!isSelectionEnabled || (isCoarsePointer && !hasSelectionRef.current)) {
                if (!isTrashView) {
                  if (item.type === "FOLDER") {
                    onOpenFolder(item);
                  } else {
                    onOpenFile(item);
                  }
                } else if (isSelectionEnabled) {
                  toggleRowSelection(item.id);
                }
                return;
              }
              toggleRowSelection(item.id, {
                shiftKey: event.shiftKey,
                additive: event.ctrlKey || event.metaKey,
              });
            },
          },
        };
      },
    }),
    [
      isCoarsePointer,
      isDndEnabled,
      isSelectionEnabled,
      isTrashView,
      onOpenFile,
      onOpenFolder,
      rowPressFeedbackProps,
      toggleRowSelection,
    ],
  );

  const virtualScrollPlugin = useMemo<TablePlugin<NodeDto>>(
    () => ({
      rowModel: "flat",
      transformScrollWrapper: (props) => {
        // Compose with any ref attached by prior plugins (e.g. useTableColumnResize's scroll gate)
        // and keep the callback identity stable so TableScrollWrapper never re-attaches observers.
        const existingRef = props.htmlProps?.ref as Ref<HTMLDivElement> | undefined;
        const cached = mergedScrollRefCacheRef.current;
        const composedRef =
          cached && cached.inner === existingRef
            ? cached.merged
            : (node: HTMLDivElement | null) => {
                setTableScrollEl(node);
                if (typeof existingRef === "function") {
                  existingRef(node);
                } else if (existingRef != null && "current" in existingRef) {
                  (existingRef as MutableRefObject<HTMLDivElement | null>).current = node;
                }
              };
        if (!cached || cached.inner !== existingRef) {
          mergedScrollRefCacheRef.current = { inner: existingRef, merged: composedRef };
        }

        return {
          ...props,
          htmlProps: {
            ...props.htmlProps,
            ref: composedRef,
            "data-vexel-table-scroll": "",
          },
          beforeTable: (
            <VStack ref={topSpacerRef} data-vexel-virtual-spacer="" aria-hidden="true" />
          ),
          afterTable: (
            <>
              <VStack ref={bottomSpacerRef} data-vexel-virtual-spacer="" aria-hidden="true" />
              {isFetchingNextPage && (
                <HStack
                  data-vexel-load-more-row=""
                  hAlign="center"
                  vAlign="center"
                  paddingBlock={3}
                >
                  <Text type="supporting">Loading more items…</Text>
                </HStack>
              )}
            </>
          ),
        };
      },
    }),
    [isFetchingNextPage],
  );

  const plugins = useMemo(
    () => ({
      ...(isPhoneViewport ? {} : { columnResize: columnResizePlugin }),
      ...(isSelectionEnabled ? { selection: selectionPlugin } : {}),
      sort: sortPlugin,
      rowClick: rowClickPlugin,
      virtualScroll: virtualScrollPlugin,
    }),
    [
      columnResizePlugin,
      isPhoneViewport,
      isSelectionEnabled,
      rowClickPlugin,
      selectionPlugin,
      sortPlugin,
      virtualScrollPlugin,
    ],
  );

  if (isLoading) {
    return viewMode === "tiles" ? (
      <DriveTileGridSkeleton />
    ) : (
      <DriveFileListSkeleton
        isTrashView={isTrashView}
        showSharingColumn={isSharingColumnVisible}
        isSelectionEnabled={isSelectionEnabled}
        isPhoneViewport={isPhoneViewport}
      />
    );
  }

  if (error) {
    return (
      <VStack height="100%" vAlign="center" hAlign="center" paddingInline={4}>
        <EmptyState
          isCompact={isPhoneViewport}
          headingLevel={2}
          title="Unable to load files"
          description={error.message || "Check your connection and try again."}
          icon={<Icon icon={ErrorCircleIcon} size="lg" color="error" />}
          actions={<Button variant="primary" label="Try again" onClick={onRetry} />}
        />
      </VStack>
    );
  }

  if (items.length === 0) {
    return (
      <VStack height="100%" vAlign="center" hAlign="center" paddingInline={4}>
        <EmptyState
          isCompact={isPhoneViewport}
          headingLevel={2}
          title={isSearchActive ? `No results for "${searchQuery}"` : destination.emptyTitle}
          description={
            isSearchActive
              ? "Try a different keyword or check another folder."
              : destination.emptyDescription
          }
          icon={
            <EmptyIllustration
              src={isSearchActive ? "/not-found-empty-state.svg" : destination.illustrationSrc}
            />
          }
        />
      </VStack>
    );
  }

  if (viewMode === "tiles") {
    return (
      <Suspense fallback={<DriveTileGridSkeleton />}>
        <LazyDriveTileGrid
          items={items}
          isTrashView={isTrashView}
          isDndEnabled={isDndEnabled}
          isSelectionEnabled={isSelectionEnabled}
          activeDragIds={activeDragIds}
          selection={selection}
          onOpenFolder={onOpenFolder}
          onOpenFile={onOpenFile}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          onLoadMore={onLoadMore}
          scrollResetKey={scrollResetKey}
          scrollToIndexRef={scrollToIndexRef}
        />
      </Suspense>
    );
  }

  return (
    <Card
      data-vexel-drive-table=""
      data-has-selection={isSelectionEnabled ? "true" : "false"}
      variant="muted"
      padding={0}
      width="100%"
      onPointerDownCapture={isPhoneViewport ? undefined : captureResizePointer}
    >
      <Table<NodeDto>
        data={visibleItems}
        columns={columns}
        idKey="id"
        density="spacious"
        dividers="rows"
        hasHover={!isCoarsePointer}
        textOverflow="truncate"
        rowIndexStart={firstVisibleIndex + 1}
        rowCount={items.length}
        plugins={plugins}
      />
    </Card>
  );
});

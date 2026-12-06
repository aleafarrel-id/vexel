import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import {
  Table,
  TableBody,
  TableCell,
  type TableColumn,
  TableHeader,
  TableHeaderCell,
  type TablePlugin,
  TableRow,
  pixel,
  proportional,
  useTableColumnResize,
  useTableSelection,
  useTableSortable,
} from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { type NodeDto, type NodeSortField, type SortDirection, formatBytes } from "@vexel/shared";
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
import { MiddleTruncateName } from "../../../components/MiddleTruncateName";
import { NodePreview } from "../../../components/NodePreview";
import { ErrorCircleIcon, FileIcon, PeopleIcon, StarSolidIcon } from "../../../lib/icons";
import { type DriveViewMode, useViewStore } from "../../../stores/view.store";
import { type DriveDestination, formatNodeDate } from "../layout/drive-destinations";
import { toDragNodeId, toDropFolderId } from "./drive-dnd";
import type { DriveSelectionController } from "./use-drive-selection";
import {
  LIST_DEFAULT_ROW_HEIGHT_PX,
  LIST_PHONE_VIRTUALIZE_THRESHOLD,
  LIST_VIRTUALIZE_THRESHOLD,
  type ListWindowRange,
  computeStableListWindow,
  shouldPrefetchNextPage,
} from "./virtual-layout";

interface RowDndListeners {
  readonly onMouseDown?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}

interface DriveTableRowDndProps {
  readonly node: NodeDto;
  readonly isDropDisabled: boolean;
  readonly listenersMapRef: MutableRefObject<Map<string, RowDndListeners>>;
}

function DriveTableRowDndMount({ node, isDropDisabled, listenersMapRef }: DriveTableRowDndProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canDrop = node.type === "FOLDER" && !isDropDisabled;

  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: toDragNodeId(node.id),
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: toDropFolderId(node.id),
    disabled: !canDrop,
  });

  useEffect(() => {
    const tr = hostRef.current?.closest("tr") ?? null;
    setDragRef(tr);
    setDropRef(tr);
    return () => {
      setDragRef(null);
      setDropRef(null);
    };
  }, [setDragRef, setDropRef]);

  useEffect(() => {
    const tr = hostRef.current?.closest("tr");
    if (!tr) return;
    if (isDragging) {
      tr.dataset.vexelDragging = "true";
    } else {
      delete tr.dataset.vexelDragging;
    }
    if (isOver && canDrop) {
      tr.dataset.vexelDropTarget = "active";
    } else {
      delete tr.dataset.vexelDropTarget;
    }
    return () => {
      delete tr.dataset.vexelDragging;
      delete tr.dataset.vexelDropTarget;
    };
  }, [canDrop, isDragging, isOver]);

  useEffect(() => {
    const map = listenersMapRef.current;
    const onMouseDown = listeners?.onMouseDown as
      | ((event: MouseEvent<HTMLElement>) => void)
      | undefined;
    if (onMouseDown) {
      map.set(node.id, { onMouseDown });
    } else {
      map.delete(node.id);
    }
    return () => {
      map.delete(node.id);
    };
  }, [listeners, listenersMapRef, node.id]);

  return (
    <VStack ref={hostRef} gap={0} hAlign="center" vAlign="center">
      <NodePreview node={node} size="sm" />
    </VStack>
  );
}

/**
 * Attaches `@dnd-kit/core` draggable & droppable registration directly onto the
 * enclosing `<tr>` of each mounted virtualized table row without re-rendering the table.
 * Skips mounting DnD hooks entirely on touch/compact viewports where DnD is disabled.
 */
function DriveTableRowDndCell({
  node,
  isDndEnabled,
  isDropDisabled,
  listenersMapRef,
}: {
  readonly node: NodeDto;
  readonly isDndEnabled: boolean;
  readonly isDropDisabled: boolean;
  readonly listenersMapRef: MutableRefObject<Map<string, RowDndListeners>>;
}) {
  if (!isDndEnabled) {
    return (
      <VStack gap={0} hAlign="center" vAlign="center">
        <NodePreview node={node} size="sm" />
      </VStack>
    );
  }
  return (
    <DriveTableRowDndMount
      node={node}
      isDropDisabled={isDropDisabled}
      listenersMapRef={listenersMapRef}
    />
  );
}

const INTERACTIVE_ROW_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [role="separator"], [data-vexel-node-open]';
const DND_IGNORE_ROW_TARGET_SELECTOR =
  'input, label, [role="checkbox"], [role="separator"], [data-resize-handle], [data-vexel-share-cell-btn]';

const LazyDriveTileGrid = lazy(() =>
  import("./DriveTileGrid").then((mod) => ({ default: mod.DriveTileGrid })),
);

const SKELETON_NAME_WIDTHS = [156, 204, 132, 180, 96];
const SKELETON_TILE_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h"];
const LIST_PREFETCH_ROW_THRESHOLD = 15;

function DriveTileGridSkeleton() {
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

function DriveFileListSkeleton({
  isTrashView,
  showSharingColumn,
  isPhoneViewport,
}: {
  readonly isTrashView: boolean;
  readonly showSharingColumn: boolean;
  readonly isPhoneViewport: boolean;
}) {
  return (
    <Card data-vexel-drive-table="" variant="muted" padding={0} width="100%" aria-busy="true">
      <Table density="spacious" dividers="rows" textOverflow="truncate">
        <TableHeader>
          <TableRow>
            <TableHeaderCell>
              <Skeleton width={16} height={16} radius={1} />
            </TableHeaderCell>
            <TableHeaderCell>
              <Skeleton width={16} height={16} />
            </TableHeaderCell>
            <TableHeaderCell>Name</TableHeaderCell>
            {!isPhoneViewport && (
              <>
                <TableHeaderCell>{isTrashView ? "Deleted" : "Modified"}</TableHeaderCell>
                <TableHeaderCell>File size</TableHeaderCell>
              </>
            )}
            {showSharingColumn && <TableHeaderCell>Sharing</TableHeaderCell>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {SKELETON_NAME_WIDTHS.map((nameWidth, rowIndex) => (
            <TableRow key={nameWidth}>
              <TableCell>
                <Skeleton width={16} height={16} index={rowIndex * 5} radius={1} />
              </TableCell>
              <TableCell>
                <Skeleton width={24} height={24} index={rowIndex * 5 + 1} />
              </TableCell>
              <TableCell>
                {isPhoneViewport ? (
                  <VStack gap={1}>
                    <Skeleton
                      width={Math.min(nameWidth, 160)}
                      height={14}
                      index={rowIndex * 5 + 2}
                    />
                    <Skeleton width={108} height={12} index={rowIndex * 5 + 3} />
                  </VStack>
                ) : (
                  <Skeleton width={nameWidth} height={16} index={rowIndex * 5 + 2} />
                )}
              </TableCell>
              {!isPhoneViewport && (
                <>
                  <TableCell>
                    <Skeleton width={96} height={16} index={rowIndex * 5 + 3} />
                  </TableCell>
                  <TableCell>
                    <Skeleton width={48} height={16} index={rowIndex * 5 + 4} />
                  </TableCell>
                </>
              )}
              {showSharingColumn && (
                <TableCell>
                  <Skeleton width={56} height={16} index={rowIndex * 5 + 5} />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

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
  readonly activeDragIds?: readonly string[] | undefined;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly scrollResetKey?: string | undefined;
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
  activeDragIds = [],
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  scrollResetKey,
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

  // Reset scroll offset when navigating folders, tabs, or changing sort order.
  useEffect(() => {
    if (tableScrollEl && scrollResetKey !== undefined) {
      tableScrollEl.scrollTop = 0;
      syncListWindow(true);
    }
  }, [scrollResetKey, syncListWindow, tableScrollEl]);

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

  const columns = useMemo<TableColumn<NodeDto>[]>(
    () => [
      {
        key: "type",
        header: <Icon icon={FileIcon} color="secondary" size="md" label="File type" />,
        width: pixel(28),
        align: "center",
        sortable: false,
        renderCell: (node) =>
          isDndEnabled ? (
            <DriveTableRowDndCell
              node={node}
              isDndEnabled={isDndEnabled}
              isDropDisabled={isTrashView || activeDragIdSet.has(node.id)}
              listenersMapRef={rowDndListenersMapRef}
            />
          ) : (
            <NodePreview node={node} size="sm" />
          ),
      },
      {
        key: "name",
        header: "Name",
        width: proportional(2.5, { minWidth: 180 }),
        sortable: !isSearchActive,
        renderCell: (node) => {
          const isFolder = node.type === "FOLDER";
          const name = isTrashView ? (
            <MiddleTruncateName name={node.name} isFolder={isFolder} />
          ) : isFolder ? (
            <Button
              data-vexel-node-open=""
              variant="ghost"
              size="sm"
              label={node.name}
              onClick={() => onOpenFolder(node)}
            >
              <MiddleTruncateName name={node.name} isFolder />
            </Button>
          ) : (
            <Button
              data-vexel-node-open=""
              variant="ghost"
              size="sm"
              label={node.name}
              onClick={() => onOpenFile(node)}
            >
              <MiddleTruncateName name={node.name} />
            </Button>
          );

          return (
            <VStack data-vexel-name-cell-wrap="" gap={0.5} width="100%">
              <HStack data-vexel-name-cell="" vAlign="center" hAlign="between" gap={2} width="100%">
                <VStack data-vexel-truncate-wrap="" gap={0}>
                  {name}
                </VStack>
                {!isTrashView && node.isStarred && (
                  <VStack
                    data-vexel-row-star=""
                    vAlign="center"
                    hAlign="center"
                    aria-label="Starred"
                  >
                    <Icon icon={StarSolidIcon} color="accent" size="xsm" />
                  </VStack>
                )}
              </HStack>
              {isPhoneViewport && (
                <HStack vAlign="center" gap={1.5} wrap="nowrap">
                  <Text
                    type="supporting"
                    size="xsm"
                    color="secondary"
                    hasTabularNumbers
                    maxLines={1}
                  >
                    {node.type === "FOLDER"
                      ? `Folder · ${formatNodeDate(
                          isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt,
                        )}`
                      : `${formatBytes(node.size)} · ${formatNodeDate(
                          isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt,
                        )}`}
                  </Text>
                  {!isTrashView && node.isShared && (
                    <Icon icon={PeopleIcon} size="xsm" color="accent" label="Shared" />
                  )}
                </HStack>
              )}
            </VStack>
          );
        },
      },
      ...(!isPhoneViewport
        ? [
            {
              key: "updatedAt",
              header: isTrashView ? "Deleted" : "Modified",
              sortable: !isSearchActive,
              width: proportional(0.75, { minWidth: 96 }),
              renderCell: (node: NodeDto) => (
                <Text type="supporting" hasTabularNumbers>
                  {formatNodeDate(isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt)}
                </Text>
              ),
            } satisfies TableColumn<NodeDto>,
            {
              key: "size",
              header: "File size",
              sortable: !isSearchActive,
              width: proportional(0.6, { minWidth: 96 }),
              renderCell: (node: NodeDto) =>
                node.type === "FOLDER" ? (
                  <Text type="supporting">-</Text>
                ) : (
                  <Text type="supporting" hasTabularNumbers>
                    {formatBytes(node.size)}
                  </Text>
                ),
            } satisfies TableColumn<NodeDto>,
          ]
        : []),
      ...(isSharingColumnVisible
        ? [
            {
              key: "sharing",
              header: "Sharing",
              sortable: false,
              width: proportional(0.6, { minWidth: 100 }),
              renderCell: (node: NodeDto) =>
                node.isShared ? (
                  <Button
                    data-vexel-share-cell-btn=""
                    variant="ghost"
                    size="sm"
                    label="Shared"
                    icon={<Icon icon={PeopleIcon} size="sm" />}
                    onClick={() => onShareNode?.(node)}
                  />
                ) : (
                  <Text type="supporting">Private</Text>
                ),
            } satisfies TableColumn<NodeDto>,
          ]
        : []),
    ],
    [
      activeDragIdSet,
      isDndEnabled,
      isPhoneViewport,
      isSearchActive,
      isSharingColumnVisible,
      isTrashView,
      onOpenFile,
      onOpenFolder,
      onShareNode,
    ],
  );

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

  const toggleRowSelection = selection.toggleItem;
  const hasSelectionRef = useRef(false);
  hasSelectionRef.current = selection.selectedCount > 0;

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
            "data-vexel-node-row": item.id,
            "data-vexel-draggable": isDndEnabled ? "true" : undefined,
            onMouseDown: (event: MouseEvent<HTMLTableRowElement>) => {
              prevOnMouseDown?.(event);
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
              if (isCoarsePointer && !hasSelectionRef.current) {
                if (!isTrashView) {
                  if (item.type === "FOLDER") {
                    onOpenFolder(item);
                  } else {
                    onOpenFile(item);
                  }
                } else {
                  toggleRowSelection(item.id);
                }
                return;
              }
              toggleRowSelection(item.id, { shiftKey: event.shiftKey });
            },
          },
        };
      },
    }),
    [isCoarsePointer, isDndEnabled, isTrashView, onOpenFile, onOpenFolder, toggleRowSelection],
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
      selection: selectionPlugin,
      sort: sortPlugin,
      rowClick: rowClickPlugin,
      virtualScroll: virtualScrollPlugin,
    }),
    [
      columnResizePlugin,
      isPhoneViewport,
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
          activeDragIds={activeDragIds}
          selection={selection}
          onOpenFolder={onOpenFolder}
          onOpenFile={onOpenFile}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          onLoadMore={onLoadMore}
          scrollResetKey={scrollResetKey}
        />
      </Suspense>
    );
  }

  return (
    <Card
      data-vexel-drive-table=""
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

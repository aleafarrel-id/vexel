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
import { type NodeDto, type NodeSortField, type SortDirection, formatBytes } from "@vexel/shared";
import {
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useMemo,
  useState,
} from "react";
import { EmptyIllustration } from "../../components/EmptyIllustration";
import { FileIcon, FolderSolidIcon, ShieldIcon, StarSolidIcon } from "../../lib/icons";
import { getNodeDownloadUrl } from "../../lib/queries/nodes.queries";
import type { DriveViewMode } from "../../stores/view.store";
import { DriveTileGrid, DriveTileGridSkeleton } from "./DriveTileGrid";
import { type DriveDestination, formatNodeDate } from "./drive-destinations";
import type { DriveSelectionController } from "./use-drive-selection";

const INTERACTIVE_ROW_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [role="separator"], [data-vexel-node-open]';

const SKELETON_NAME_WIDTHS = [156, 204, 132, 180, 96];

function DriveFileListSkeleton({ isTrashView }: { readonly isTrashView: boolean }) {
  return (
    <Card data-vexel-drive-table="" variant="muted" padding={0} width="100%" aria-busy="true">
      <Table density="spacious" dividers="rows" textOverflow="truncate">
        <TableHeader>
          <TableRow>
            <TableHeaderCell>
              <Skeleton width={16} height={16} />
            </TableHeaderCell>
            <TableHeaderCell>
              <Skeleton width={16} height={16} />
            </TableHeaderCell>
            <TableHeaderCell>Name</TableHeaderCell>
            <TableHeaderCell>{isTrashView ? "Deleted" : "Modified"}</TableHeaderCell>
            <TableHeaderCell>File size</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {SKELETON_NAME_WIDTHS.map((nameWidth, rowIndex) => (
            <TableRow key={nameWidth}>
              <TableCell>
                <Skeleton width={16} height={16} index={rowIndex * 5} />
              </TableCell>
              <TableCell>
                <Skeleton width={24} height={24} index={rowIndex * 5 + 1} />
              </TableCell>
              <TableCell>
                <Skeleton width={nameWidth} height={16} index={rowIndex * 5 + 2} />
              </TableCell>
              <TableCell>
                <Skeleton width={96} height={16} index={rowIndex * 5 + 3} />
              </TableCell>
              <TableCell>
                <HStack width="100%" hAlign="end">
                  <Skeleton width={48} height={16} index={rowIndex * 5 + 4} />
                </HStack>
              </TableCell>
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
}

export function DriveFileList({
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
}: DriveFileListProps) {
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const columns = useMemo<TableColumn<NodeDto>[]>(
    () => [
      {
        key: "type",
        header: <Icon icon={FileIcon} color="secondary" size="md" label="File type" />,
        width: pixel(28),
        align: "center",
        sortable: false,
        renderCell: (node) => (
          <Icon
            icon={node.type === "FOLDER" ? FolderSolidIcon : FileIcon}
            color={node.type === "FOLDER" ? "yellow" : "secondary"}
            size={node.type === "FOLDER" ? "lg" : "md"}
            label={node.type === "FOLDER" ? "Folder" : "File"}
          />
        ),
      },
      {
        key: "name",
        header: "Name",
        width: proportional(2.5, { minWidth: 180 }),
        sortable: !isSearchActive,
        renderCell: (node) => {
          const name = isTrashView ? (
            <Text type="label">{node.name}</Text>
          ) : node.type === "FOLDER" ? (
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
              href={getNodeDownloadUrl(node.id)}
            />
          );

          return (
            <HStack vAlign="center" gap={2}>
              {name}
              {!isTrashView && node.isStarred && (
                <Icon icon={StarSolidIcon} color="yellow" size="xsm" />
              )}
            </HStack>
          );
        },
      },
      {
        key: "updatedAt",
        header: isTrashView ? "Deleted" : "Modified",
        sortable: !isSearchActive,
        width: proportional(0.75, { minWidth: 96 }),
        renderCell: (node) => (
          <Text type="supporting" hasTabularNumbers>
            {formatNodeDate(isTrashView && node.deletedAt ? node.deletedAt : node.updatedAt)}
          </Text>
        ),
      },
      {
        key: "size",
        header: "File size",
        sortable: !isSearchActive,
        width: proportional(0.6, { minWidth: 96 }),
        renderCell: (node) =>
          node.type === "FOLDER" ? (
            <Text type="supporting">-</Text>
          ) : (
            <Text type="supporting" hasTabularNumbers>
              {formatBytes(node.size)}
            </Text>
          ),
      },
    ],
    [isSearchActive, isTrashView, onOpenFolder],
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
      setColumnWidths((previous) => ({ ...previous, ...updates }));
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
        return {
          ...props,
          htmlProps: {
            ...props.htmlProps,
            "data-vexel-node-row": item.id,
            onClick: (event: MouseEvent<HTMLTableRowElement>) => {
              prevOnClick?.(event);
              const target = event.target;
              if (target instanceof Element && target.closest(INTERACTIVE_ROW_TARGET_SELECTOR)) {
                return;
              }
              selection.toggleItem(item.id, { shiftKey: event.shiftKey });
            },
          },
        };
      },
    }),
    [selection],
  );

  const plugins = useMemo(
    () => ({
      columnResize: columnResizePlugin,
      selection: selectionPlugin,
      sort: sortPlugin,
      rowClick: rowClickPlugin,
    }),
    [columnResizePlugin, rowClickPlugin, selectionPlugin, sortPlugin],
  );

  if (isLoading) {
    return viewMode === "tiles" ? (
      <DriveTileGridSkeleton />
    ) : (
      <DriveFileListSkeleton isTrashView={isTrashView} />
    );
  }

  if (error) {
    return (
      <VStack height="100%" vAlign="center" hAlign="center">
        <EmptyState
          headingLevel={2}
          title="Unable to load files"
          description={error.message || "Check your connection and try again."}
          icon={<Icon icon={ShieldIcon} size="lg" color="error" />}
          actions={<Button variant="primary" label="Try again" onClick={onRetry} />}
        />
      </VStack>
    );
  }

  if (items.length === 0) {
    return (
      <VStack height="100%" vAlign="center" hAlign="center">
        <EmptyState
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
      <DriveTileGrid
        items={items}
        isTrashView={isTrashView}
        selection={selection}
        onOpenFolder={onOpenFolder}
      />
    );
  }

  return (
    <Card
      data-vexel-drive-table=""
      variant="muted"
      padding={0}
      width="100%"
      onPointerDownCapture={captureResizePointer}
    >
      <Table<NodeDto>
        data={[...items]}
        columns={columns}
        idKey="id"
        density="spacious"
        dividers="rows"
        hasHover
        textOverflow="truncate"
        plugins={plugins}
      />
    </Card>
  );
}

import { Badge } from "@astryxdesign/core/Badge";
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
import type { ShareDto, SortDirection } from "@vexel/shared/core";
import {
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useMemo,
  useState,
} from "react";
import "../../styles/features/share-workspace.css";
import { EmptyIllustration } from "../../components/EmptyIllustration";
import { FileTypeIcon } from "../../components/FileTypeIcon";
import { MiddleTruncateName } from "../../components/MiddleTruncateName";
import { NodePreview } from "../../components/NodePreview";
import { copyTextToClipboard } from "../../lib/clipboard";
import { ErrorCircleIcon, FileIcon, LockIcon, RetryIcon } from "../../lib/icons";
import { useOwnerShares, useRevokeShares } from "../../lib/queries/shares.queries";
import { useAppToast } from "../../lib/toast";
import { useDesktopTooltip } from "../../lib/use-desktop-tooltip";
import { blurFocusedRowControl, useDriveSelection } from "../drive/browser/use-drive-selection";
import { ConfirmDeleteDialog } from "../drive/dialogs/DriveDialogs";
import type { DriveDestination } from "../drive/layout/drive-destinations";
import { ShareDialog, type ShareDialogTarget } from "./ShareDialog";
import { SharedLinksSelectionBar } from "./SharedLinksSelectionBar";
import {
  type ShareSortField,
  buildShareLinkUrl,
  formatShareDate,
  getShareStateLabel,
  sortOwnerShares,
} from "./share-form";

const INTERACTIVE_ROW_TARGET_SELECTOR =
  'button, a, input, label, [role="checkbox"], [role="separator"], [data-vexel-node-open]';

const KEEP_SELECTION_CLICK_SELECTOR =
  '[data-vexel-node-row], [data-vexel-selection-bar], [data-vexel-view-bar], thead, button, a, input, label, [role="checkbox"], [role="menu"], [role="dialog"]';

const SKELETON_NAME_WIDTHS = [164, 212, 140, 184];

function SharedLinksTableSkeleton({
  isPhoneViewport,
  isCompactViewport,
}: {
  readonly isPhoneViewport: boolean;
  readonly isCompactViewport: boolean;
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
                <TableHeaderCell>Access</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell>Downloads</TableHeaderCell>
              </>
            )}
            {!isCompactViewport && (
              <>
                <TableHeaderCell>Expires</TableHeaderCell>
                <TableHeaderCell>Created</TableHeaderCell>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {SKELETON_NAME_WIDTHS.map((nameWidth, rowIndex) => (
            <TableRow key={nameWidth}>
              <TableCell>
                <Skeleton width={16} height={16} index={rowIndex * 6} radius={1} />
              </TableCell>
              <TableCell>
                <Skeleton width={24} height={24} index={rowIndex * 6 + 1} />
              </TableCell>
              <TableCell>
                {isPhoneViewport ? (
                  <VStack gap={1}>
                    <Skeleton
                      width={Math.min(nameWidth, 160)}
                      height={14}
                      index={rowIndex * 6 + 2}
                    />
                    <Skeleton width={116} height={12} index={rowIndex * 6 + 3} />
                  </VStack>
                ) : (
                  <Skeleton width={nameWidth} height={16} index={rowIndex * 6 + 2} />
                )}
              </TableCell>
              {!isPhoneViewport && (
                <>
                  <TableCell>
                    <Skeleton width={64} height={16} index={rowIndex * 6 + 3} />
                  </TableCell>
                  <TableCell>
                    <Skeleton width={56} height={20} index={rowIndex * 6 + 4} />
                  </TableCell>
                  <TableCell>
                    <Skeleton width={40} height={16} index={rowIndex * 6 + 5} />
                  </TableCell>
                </>
              )}
              {!isCompactViewport && (
                <>
                  <TableCell>
                    <Skeleton width={76} height={16} index={rowIndex * 6 + 6} />
                  </TableCell>
                  <TableCell>
                    <Skeleton width={76} height={16} index={rowIndex * 6 + 7} />
                  </TableCell>
                </>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

export interface SharedLinksViewProps {
  readonly destination: DriveDestination;
  readonly onGoToMyFiles: () => void;
  readonly onNavigateFolder: (folderId: string | null) => void;
}

/**
 * Self-contained owner management view for `/drive?tab=shared`.
 * Lists every created share link with target item preview, access level, live status,
 * download usage, expiration, one-click link copy/settings, and batch revocation.
 */
export function SharedLinksView({
  destination,
  onGoToMyFiles,
  onNavigateFolder,
}: SharedLinksViewProps) {
  const showToast = useAppToast();
  const dt = useDesktopTooltip();
  const sharesQuery = useOwnerShares(true);
  const { mutate: revokeShares } = useRevokeShares();

  const [sortBy, setSortBy] = useState<ShareSortField>("createdAt");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [managingShareId, setManagingShareId] = useState<string | null>(null);
  const [revokingShares, setRevokingShares] = useState<readonly ShareDto[]>([]);
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const isCompactViewport = useMediaQuery("(max-width: 1023px)");
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");

  const sortedShares = useMemo(
    () => sortOwnerShares(sharesQuery.data ?? [], sortBy, sortDir),
    [sharesQuery.data, sortBy, sortDir],
  );

  const selection = useDriveSelection<ShareDto>(sortedShares);

  const managingTarget = useMemo<ShareDialogTarget | null>(() => {
    if (!managingShareId) return null;
    const share = sortedShares.find((item) => item.id === managingShareId);
    if (!share?.node || share.node.deletedAt !== null) return null;
    return {
      id: share.node.id,
      name: share.node.name,
      type: share.node.type,
      mimeType: share.node.mimeType,
      isShared: true,
    };
  }, [managingShareId, sortedShares]);

  const handleCopyShareLink = useCallback(
    async (share: ShareDto) => {
      const url = buildShareLinkUrl(share.token);
      const ok = await copyTextToClipboard(url);
      if (ok) {
        showToast({
          title: "Link copied",
          description: share.node ? `Copied share link for "${share.node.name}".` : undefined,
          uniqueID: "shared-links-copied",
        });
      } else {
        showToast({
          type: "error",
          title: "Could not copy link",
          description: "Open Settings to view and copy the link manually.",
        });
      }
    },
    [showToast],
  );

  const handleOpenShareLink = useCallback((share: ShareDto) => {
    const url = buildShareLinkUrl(share.token);
    window.open(url, "_blank", "noopener,noreferrer");
  }, []);

  const handleGoToItem = useCallback(
    (share: ShareDto) => {
      if (!share.node || share.node.deletedAt !== null) return;
      onNavigateFolder(share.node.type === "FOLDER" ? share.node.id : share.node.parentId);
    },
    [onNavigateFolder],
  );

  const handleConfirmRevoke = () => {
    if (revokingShares.length === 0) return;
    const targets = revokingShares;
    setRevokingShares([]);
    selection.clearSelection();
    revokeShares(
      targets.map((share) => share.id),
      {
        onSuccess: () => {
          showToast({
            title:
              targets.length === 1
                ? `Stopped sharing "${targets[0]?.node?.name ?? "item"}"`
                : `Stopped sharing ${targets.length} links`,
            uniqueID: "shared-links-revoked",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to stop sharing",
            description: err instanceof Error ? err.message : undefined,
          });
        },
      },
    );
  };

  const handleCanvasClick = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest(KEEP_SELECTION_CLICK_SELECTOR)) {
      return;
    }
    if (selection.selectedCount > 0) {
      selection.clearSelection();
    } else {
      blurFocusedRowControl();
    }
  };

  const columns = useMemo<TableColumn<ShareDto>[]>(
    () => [
      {
        key: "type",
        header: <Icon icon={FileIcon} color="secondary" size="md" label="Item type" />,
        width: pixel(28),
        align: "center",
        sortable: false,
        renderCell: (share) =>
          share.node ? (
            <NodePreview node={share.node} size="sm" />
          ) : (
            <FileTypeIcon fileName="Shared item" mimeType={null} size="sm" />
          ),
      },
      {
        key: "name",
        header: "Name",
        width: proportional(2.2, { minWidth: isPhoneViewport ? 120 : 180 }),
        sortable: true,
        renderCell: (share) => {
          const itemName = share.node?.name ?? "Unavailable item";
          const isInTrash = Boolean(share.node && share.node.deletedAt !== null);
          const state = getShareStateLabel(share);
          const accessLabel = `${share.permission === "EDITOR" ? "Can edit" : "Can view"}${
            !share.allowDownload ? " · View only" : ""
          }`;
          const downloadsLabel =
            share.maxDownloads !== null
              ? `${share.downloadCount}/${share.maxDownloads} downloads`
              : `${share.downloadCount} ${share.downloadCount === 1 ? "download" : "downloads"}`;

          return (
            <VStack data-vexel-name-cell-wrap="" gap={0.5} width="100%">
              <HStack data-vexel-name-cell="" vAlign="center" hAlign="between" gap={2} width="100%">
                <VStack data-vexel-truncate-wrap="" gap={0}>
                  {share.node && !isInTrash ? (
                    <Button
                      data-vexel-node-open=""
                      variant="ghost"
                      size="sm"
                      label={itemName}
                      onClick={() => setManagingShareId(share.id)}
                    >
                      <MiddleTruncateName name={itemName} isFolder={share.node.type === "FOLDER"} />
                    </Button>
                  ) : (
                    <MiddleTruncateName name={itemName} isFolder={share.node?.type === "FOLDER"} />
                  )}
                </VStack>
                {share.requiresPassword && (
                  <VStack
                    data-vexel-row-star=""
                    vAlign="center"
                    hAlign="center"
                    aria-label="Password protected"
                  >
                    <Icon icon={LockIcon} color="secondary" size="xsm" />
                  </VStack>
                )}
              </HStack>
              {isPhoneViewport && (
                <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers maxLines={1}>
                  {`${accessLabel} · ${state.label} · ${downloadsLabel}`}
                </Text>
              )}
            </VStack>
          );
        },
      },
      ...(!isPhoneViewport
        ? [
            {
              key: "access",
              header: "Access",
              sortable: false,
              width: proportional(0.7, { minWidth: 96 }),
              renderCell: (share: ShareDto) => (
                <Text type="supporting">
                  {share.permission === "EDITOR" ? "Can edit" : "Can view"}
                  {!share.allowDownload ? " · View only" : ""}
                </Text>
              ),
            } satisfies TableColumn<ShareDto>,
            {
              key: "status",
              header: "Status",
              sortable: false,
              width: proportional(0.7, { minWidth: 96 }),
              renderCell: (share: ShareDto) => {
                const state = getShareStateLabel(share);
                return (
                  <Badge
                    variant={state.tone === "active" ? "success" : "warning"}
                    label={state.label}
                  />
                );
              },
            } satisfies TableColumn<ShareDto>,
            {
              key: "downloads",
              header: "Downloads",
              sortable: true,
              width: proportional(0.75, { minWidth: 112 }),
              renderCell: (share: ShareDto) => (
                <Text type="supporting" hasTabularNumbers>
                  {share.maxDownloads !== null
                    ? `${share.downloadCount} / ${share.maxDownloads}`
                    : String(share.downloadCount)}
                </Text>
              ),
            } satisfies TableColumn<ShareDto>,
          ]
        : []),
      ...(!isCompactViewport
        ? [
            {
              key: "expiresAt",
              header: "Expires",
              sortable: true,
              width: proportional(0.75, { minWidth: 96 }),
              renderCell: (share: ShareDto) => (
                <Text type="supporting" hasTabularNumbers>
                  {share.expiresAt !== null ? formatShareDate(share.expiresAt) : "Never"}
                </Text>
              ),
            } satisfies TableColumn<ShareDto>,
            {
              key: "createdAt",
              header: "Created",
              sortable: true,
              width: proportional(0.75, { minWidth: 96 }),
              renderCell: (share: ShareDto) => (
                <Text type="supporting" hasTabularNumbers>
                  {formatShareDate(share.createdAt)}
                </Text>
              ),
            } satisfies TableColumn<ShareDto>,
          ]
        : []),
    ],
    [isCompactViewport, isPhoneViewport],
  );

  const resizeColumns = useMemo(
    () =>
      columns
        .filter(({ key }) => key !== "type")
        .map(({ key, header, width }) => ({ key, header, width })),
    [columns],
  );
  const columnResizePlugin = useTableColumnResize<ShareDto>({
    columns: resizeColumns,
    columnWidths,
    onColumnResizeEnd: (updates) => {
      setColumnWidths((prev) => ({ ...prev, ...updates }));
    },
  });

  const captureResizePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const handle = event.target.closest<HTMLElement>("[data-resize-handle]");
    if (handle && !handle.hasPointerCapture(event.pointerId)) {
      handle.setPointerCapture(event.pointerId);
    }
  }, []);

  const selectionPlugin = useTableSelection<ShareDto>({
    getIsItemSelected: (item) => selection.isItemSelected(item.id),
    onSelectItem: ({ item, isSelected }) => selection.setItemSelected(item.id, isSelected),
    onSelectAll: ({ isAllSelected }) => selection.setAllSelected(isAllSelected),
    getIsAllSelected: () => selection.isAllSelected,
    getIsIndeterminate: () => selection.isIndeterminate,
    getRowLabel: (item) => item.node?.name ?? "Shared link",
    hasRowHighlight: true,
  });

  const sortPlugin = useTableSortable<ShareDto, ShareSortField>({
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
      setSortBy(primary.sortKey);
      setSortDir(primary.direction === "ascending" ? "asc" : "desc");
    },
  });

  const toggleRowSelection = selection.toggleItem;

  const rowClickPlugin = useMemo<TablePlugin<ShareDto>>(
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
              toggleRowSelection(item.id, { shiftKey: event.shiftKey });
            },
          },
        };
      },
    }),
    [toggleRowSelection],
  );

  const scrollPlugin = useMemo<TablePlugin<ShareDto>>(
    () => ({
      rowModel: "flat",
      transformScrollWrapper: (props) => ({
        ...props,
        htmlProps: {
          ...props.htmlProps,
          "data-vexel-table-scroll": "",
        },
      }),
    }),
    [],
  );

  const plugins = useMemo(
    () => ({
      ...(isPhoneViewport ? {} : { columnResize: columnResizePlugin }),
      selection: selectionPlugin,
      sort: sortPlugin,
      rowClick: rowClickPlugin,
      scroll: scrollPlugin,
    }),
    [
      columnResizePlugin,
      isPhoneViewport,
      rowClickPlugin,
      scrollPlugin,
      selectionPlugin,
      sortPlugin,
    ],
  );

  const countLabel =
    sharesQuery.data === undefined
      ? null
      : sortedShares.length === 1
        ? "1 link"
        : `${sortedShares.length} links`;

  return (
    <VStack data-vexel-drive-canvas="" gap={3} height="100%" onClick={handleCanvasClick}>
      <VStack data-vexel-command-slot="" gap={0} width="100%">
        {selection.selectedCount > 0 ? (
          <SharedLinksSelectionBar
            selectedShares={selection.selectedNodes}
            isRevoking={false}
            onCopyLink={(share) => void handleCopyShareLink(share)}
            onManageShare={(share) => setManagingShareId(share.id)}
            onOpenLink={handleOpenShareLink}
            onGoToItem={handleGoToItem}
            onStopSharing={(shares) => setRevokingShares(shares)}
            onClearSelection={selection.clearSelection}
          />
        ) : (
          <HStack
            data-vexel-view-bar=""
            hAlign="between"
            vAlign="center"
            width="100%"
            paddingInline={1}
          >
            <Text type="supporting" size="xsm" hasTabularNumbers>
              {countLabel ?? "\u00A0"}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label="Refresh"
              tooltip={dt("Refresh")}
              isDisabled={sharesQuery.isFetching}
              icon={<Icon icon={RetryIcon} size="sm" />}
              onClick={() => void sharesQuery.refetch()}
            />
          </HStack>
        )}
      </VStack>

      <VStack data-vexel-drive-viewport="" gap={0} width="100%">
        {sharesQuery.isPending ? (
          <SharedLinksTableSkeleton
            isPhoneViewport={isPhoneViewport}
            isCompactViewport={isCompactViewport}
          />
        ) : sharesQuery.error ? (
          <VStack height="100%" vAlign="center" hAlign="center" paddingInline={4}>
            <EmptyState
              isCompact={isPhoneViewport}
              headingLevel={2}
              title="Unable to load shared links"
              description={
                sharesQuery.error instanceof Error
                  ? sharesQuery.error.message
                  : "Check your connection and try again."
              }
              icon={<Icon icon={ErrorCircleIcon} size="lg" color="error" />}
              actions={
                <Button
                  variant="primary"
                  label="Try again"
                  onClick={() => void sharesQuery.refetch()}
                />
              }
            />
          </VStack>
        ) : sortedShares.length === 0 ? (
          <VStack height="100%" vAlign="center" hAlign="center" paddingInline={4}>
            <EmptyState
              isCompact={isPhoneViewport}
              headingLevel={2}
              title={destination.emptyTitle}
              description={destination.emptyDescription}
              icon={<EmptyIllustration src={destination.illustrationSrc} />}
              actions={<Button variant="primary" label="Go to My Files" onClick={onGoToMyFiles} />}
            />
          </VStack>
        ) : (
          <Card
            data-vexel-drive-table=""
            variant="muted"
            padding={0}
            width="100%"
            onPointerDownCapture={isPhoneViewport ? undefined : captureResizePointer}
          >
            <Table<ShareDto>
              data={sortedShares}
              columns={columns}
              idKey="id"
              density="spacious"
              dividers="rows"
              hasHover={!isCoarsePointer}
              textOverflow="truncate"
              plugins={plugins}
            />
          </Card>
        )}
      </VStack>

      <ShareDialog
        node={managingTarget}
        shareId={managingShareId}
        onClose={() => setManagingShareId(null)}
      />

      <ConfirmDeleteDialog
        isOpen={revokingShares.length > 0}
        title={
          revokingShares.length === 1
            ? "Stop sharing?"
            : `Stop sharing ${revokingShares.length} links?`
        }
        description={
          revokingShares.length === 1
            ? `People with the link to "${revokingShares[0]?.node?.name ?? "this item"}" will immediately lose access.`
            : `People with these ${revokingShares.length} links will immediately lose access.`
        }
        confirmLabel="Stop sharing"
        isPending={false}
        onCancel={() => setRevokingShares([])}
        onConfirm={handleConfirmRevoke}
      />
    </VStack>
  );
}

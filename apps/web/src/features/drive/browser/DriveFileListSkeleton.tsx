import { Card } from "@astryxdesign/core/Card";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { VStack } from "@astryxdesign/core/Stack";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@astryxdesign/core/Table";

const SKELETON_NAME_WIDTHS = [156, 204, 132, 180, 96];
const SKELETON_TILE_KEYS = ["a", "b", "c", "d", "e", "f", "g", "h"];

/**
 * Loading placeholder grid matching the responsive Drive tile view layout.
 */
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

/**
 * Loading placeholder table matching the Drive list view columns and density.
 */
export function DriveFileListSkeleton({
  isTrashView,
  showSharingColumn,
  isSelectionEnabled = true,
  isPhoneViewport,
}: {
  readonly isTrashView: boolean;
  readonly showSharingColumn: boolean;
  readonly isSelectionEnabled?: boolean | undefined;
  readonly isPhoneViewport: boolean;
}) {
  return (
    <Card
      data-vexel-drive-table=""
      data-has-selection={isSelectionEnabled ? "true" : "false"}
      variant="muted"
      padding={0}
      width="100%"
      aria-busy="true"
    >
      <Table density="spacious" dividers="rows" textOverflow="truncate">
        <TableHeader>
          <TableRow>
            {isSelectionEnabled && (
              <TableHeaderCell>
                <Skeleton width={16} height={16} radius={1} />
              </TableHeaderCell>
            )}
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
              {isSelectionEnabled && (
                <TableCell>
                  <Skeleton width={16} height={16} index={rowIndex * 5} radius={1} />
                </TableCell>
              )}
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

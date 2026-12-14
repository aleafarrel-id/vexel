import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type ArchiveEntryDto, formatBytes } from "@vexel/shared/core";
import type { CSSProperties } from "react";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { FolderGlyph } from "../../../components/FolderGlyph";
import { MiddleTruncateName } from "../../../components/MiddleTruncateName";
import { ChevronRightIcon, DownloadIcon, LockIcon } from "../../../lib/icons";
import type { ArchiveDisplayRow } from "./archive-tree";

function getUnextractableReason(entry: ArchiveEntryDto): string {
  if (entry.isEncrypted) return "Password-protected";
  if (entry.isSymlink) return "Link";
  return "Download archive";
}

function formatFolderSummary(itemCount: number, totalSize: number): string {
  if (itemCount === 0) return "Empty folder";
  return `${itemCount} ${itemCount === 1 ? "file" : "files"} · ${formatBytes(totalSize)}`;
}

interface ArchiveEntryRowProps {
  readonly row: ArchiveDisplayRow;
  readonly rowStyle: CSSProperties;
  readonly isCompact: boolean;
  readonly isSearching: boolean;
  readonly allowDownload: boolean;
  readonly downloadingPath: string | null;
  readonly downloadTooltip: string | undefined;
  readonly onNavigateFolder: (folderPath: string) => void;
  readonly onExtractFile: (entry: ArchiveEntryDto) => void;
}

export function ArchiveEntryRow({
  row,
  rowStyle,
  isCompact,
  isSearching,
  allowDownload,
  downloadingPath,
  downloadTooltip,
  onNavigateFolder,
  onExtractFile,
}: ArchiveEntryRowProps) {
  if (row.kind === "folder") {
    const summary = formatFolderSummary(row.itemCount, row.totalSize);
    return (
      <HStack
        as="button"
        data-vexel-archive-row="folder"
        width="100%"
        vAlign="center"
        hAlign="between"
        gap={3}
        paddingInline={isCompact ? 3 : 4}
        style={rowStyle}
        onClick={() => onNavigateFolder(row.path)}
      >
        <HStack data-vexel-archive-row-main="" vAlign="center" gap={2}>
          <FolderGlyph size="sm" />
          <VStack data-vexel-archive-row-text="" gap={0}>
            <MiddleTruncateName name={row.name} isFolder />
            {isCompact && (
              <Text type="supporting" size="xsm" hasTabularNumbers>
                {summary}
              </Text>
            )}
          </VStack>
        </HStack>

        <HStack vAlign="center" gap={2} wrap="nowrap">
          {!isCompact && (
            <Text type="supporting" size="xsm" hasTabularNumbers>
              {summary}
            </Text>
          )}
          <Icon icon={ChevronRightIcon} size="sm" color="secondary" />
        </HStack>
      </HStack>
    );
  }

  const { entry } = row;
  const isBusy = downloadingPath === entry.path;
  return (
    <HStack
      data-vexel-archive-row="file"
      width="100%"
      vAlign="center"
      hAlign="between"
      gap={3}
      paddingInline={isCompact ? 3 : 4}
      style={rowStyle}
    >
      <HStack data-vexel-archive-row-main="" vAlign="center" gap={2}>
        <FileTypeIcon fileName={entry.name} size="sm" />
        <VStack data-vexel-archive-row-text="" gap={0}>
          <HStack vAlign="center" gap={1.5} wrap="nowrap">
            <MiddleTruncateName name={entry.name} />
            {entry.isEncrypted && (
              <Icon icon={LockIcon} size="xsm" color="secondary" label="Password-protected" />
            )}
          </HStack>
          {(isSearching && entry.parentPath) || isCompact ? (
            <Text type="supporting" size="xsm" maxLines={1} hasTabularNumbers>
              {isSearching && entry.parentPath
                ? `${entry.parentPath} · ${formatBytes(entry.size)}`
                : formatBytes(entry.size)}
            </Text>
          ) : null}
        </VStack>
      </HStack>

      <HStack vAlign="center" gap={2} wrap="nowrap">
        {!isCompact && (
          <Text type="supporting" size="xsm" hasTabularNumbers>
            {formatBytes(entry.size)}
          </Text>
        )}
        {allowDownload && entry.extractable ? (
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            isLoading={isBusy}
            label={`Download ${entry.name}`}
            tooltip={downloadTooltip}
            icon={<Icon icon={DownloadIcon} size="sm" />}
            onClick={() => onExtractFile(entry)}
          />
        ) : !entry.extractable ? (
          <Text type="supporting" size="xsm">
            {getUnextractableReason(entry)}
          </Text>
        ) : null}
      </HStack>
    </HStack>
  );
}

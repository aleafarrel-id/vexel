import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Divider } from "@astryxdesign/core/Divider";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type ArchiveEntryDto,
  type ArchivePreviewResponse,
  type NodeDto,
  formatBytes,
} from "@vexel/shared/core";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { FolderGlyph } from "../../../components/FolderGlyph";
import { MiddleTruncateName } from "../../../components/MiddleTruncateName";
import { ApiClientError, parseApiError } from "../../../lib/api-client";
import {
  ArrowBackIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  ErrorCircleIcon,
  FolderIcon,
  InfoIcon,
  LockIcon,
  RetryIcon,
  SearchIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { PreviewLoadingBar } from "../PreviewLoadingBar";
import {
  type ArchiveDisplayRow,
  buildArchiveFolderIndex,
  filterArchiveFiles,
  getArchiveBreadcrumbs,
} from "./archive-tree";

interface ArchiveErrorInfo {
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly canRetry: boolean;
}

const ARCHIVE_ROW_HEIGHT = 48;
const COMPACT_ROW_HEIGHT = 56;

function describeArchiveError(err: unknown): ArchiveErrorInfo {
  if (err instanceof ApiClientError) {
    if (err.code === "ARCHIVE_ENCRYPTED_HEADER") {
      return {
        code: err.code,
        title: "This archive is password-protected",
        description: "Download the archive to open it on your device with the password.",
        canRetry: false,
      };
    }
    if (err.code === "ARCHIVE_TOO_LARGE" || err.status === 413) {
      return {
        code: err.code,
        title: "Archive is too large to preview",
        description: "Download the full archive to browse its contents on your device.",
        canRetry: false,
      };
    }
    if (err.code === "ARCHIVE_FORMAT_DISABLED" || err.status === 501) {
      return {
        code: err.code,
        title: "Preview isn't enabled for this format",
        description: "You can still download the archive to open it on your device.",
        canRetry: false,
      };
    }
    if (err.code === "ARCHIVE_BUSY" || err.status === 503) {
      return {
        code: err.code,
        title: "Server is busy right now",
        description: "Too many archives are being opened at once. Please try again in a moment.",
        canRetry: true,
      };
    }
    if (err.code === "INVALID_ARCHIVE" || err.status === 422) {
      return {
        code: err.code,
        title: "Unable to read this archive",
        description: "The file appears damaged or uses an unsupported archive format.",
        canRetry: false,
      };
    }
  }

  return {
    code: "ARCHIVE_ERROR",
    title: "Couldn't open archive preview",
    description:
      err instanceof Error && err.message
        ? err.message
        : "Something went wrong while reading the archive.",
    canRetry: true,
  };
}

function getUnextractableReason(entry: ArchiveEntryDto): string {
  if (entry.isEncrypted) return "Password-protected";
  if (entry.isSymlink) return "Link";
  return "Download archive";
}

function formatFolderSummary(itemCount: number, totalSize: number): string {
  if (itemCount === 0) return "Empty folder";
  return `${itemCount} ${itemCount === 1 ? "file" : "files"} · ${formatBytes(totalSize)}`;
}

/**
 * Interactive virtualized archive browser for ZIP archives.
 * Features workspace-style collapsed breadcrumbs, responsive desktop/mobile search,
 * zero-latency virtual folder navigation, and single-file streaming downloads.
 */
export function ArchivePreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const isCompact = useMediaQuery("(max-width: 639px)");

  const [manifest, setManifest] = useState<ArchivePreviewResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorInfo, setErrorInfo] = useState<ArchiveErrorInfo | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  const [currentFolder, setCurrentFolder] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const downloadTimerRef = useRef<number | null>(null);

  const previewUrl = mediaSource.getArchivePreviewUrl(node.id);

  useEffect(() => {
    void reloadSeq;
    const controller = new AbortController();
    setIsLoading(true);
    setErrorInfo(null);
    setCurrentFolder("");
    setSearchQuery("");
    setIsMobileSearchOpen(false);

    void (async () => {
      try {
        const res = await fetch(previewUrl, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw await parseApiError(res, "Unable to inspect archive.");
        }
        const data = (await res.json()) as ArchivePreviewResponse;
        if (!controller.signal.aborted) {
          setManifest(data);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setManifest(null);
        setErrorInfo(describeArchiveError(err));
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [previewUrl, reloadSeq]);

  useEffect(() => {
    return () => {
      if (downloadTimerRef.current !== null) {
        window.clearTimeout(downloadTimerRef.current);
      }
    };
  }, []);

  const folderIndex = useMemo(
    () => (manifest ? buildArchiveFolderIndex(manifest.entries) : null),
    [manifest],
  );

  const trimmedSearch = searchQuery.trim();
  const isSearching = trimmedSearch.length > 0;

  const visibleRows = useMemo<readonly ArchiveDisplayRow[]>(() => {
    if (!folderIndex) return [];
    if (isSearching) {
      return filterArchiveFiles(folderIndex.allFiles, trimmedSearch);
    }
    return folderIndex.childrenByFolder.get(currentFolder) ?? [];
  }, [currentFolder, folderIndex, isSearching, trimmedSearch]);

  const breadcrumbs = useMemo(
    () => getArchiveBreadcrumbs(currentFolder, node.name),
    [currentFolder, node.name],
  );

  const handleNavigateFolder = useCallback((folderPath: string) => {
    setSearchQuery("");
    setCurrentFolder(folderPath);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, []);

  const handleGoUp = useCallback(() => {
    if (!currentFolder) return;
    const lastSlash = currentFolder.lastIndexOf("/");
    handleNavigateFolder(lastSlash >= 0 ? currentFolder.slice(0, lastSlash) : "");
  }, [currentFolder, handleNavigateFolder]);

  // Workspace-style breadcrumb collapsing: keep root + overflow menu + trailing segments
  const folderTrail = useMemo(() => breadcrumbs.slice(1), [breadcrumbs]);
  const maxTrailingBreadcrumbs = isCompact ? 1 : 2;
  const shouldCollapseBreadcrumbs = folderTrail.length > maxTrailingBreadcrumbs;
  const collapsedBreadcrumbs = useMemo(
    () =>
      shouldCollapseBreadcrumbs
        ? folderTrail.slice(0, folderTrail.length - maxTrailingBreadcrumbs)
        : [],
    [folderTrail, maxTrailingBreadcrumbs, shouldCollapseBreadcrumbs],
  );
  const trailingBreadcrumbs = useMemo(
    () =>
      shouldCollapseBreadcrumbs
        ? folderTrail.slice(folderTrail.length - maxTrailingBreadcrumbs)
        : folderTrail,
    [folderTrail, maxTrailingBreadcrumbs, shouldCollapseBreadcrumbs],
  );
  const collapsedBreadcrumbMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      collapsedBreadcrumbs.map((crumb) => ({
        label: crumb.label,
        icon: FolderIcon,
        onClick: () => handleNavigateFolder(crumb.path),
      })),
    [collapsedBreadcrumbs, handleNavigateFolder],
  );

  const handleExtractFile = useCallback(
    (entry: ArchiveEntryDto) => {
      if (!mediaSource.allowDownload || !entry.extractable || downloadingPath === entry.path) {
        return;
      }
      setDownloadingPath(entry.path);
      const extractUrl = mediaSource.getArchiveExtractUrl(node.id, entry.path);
      const link = document.createElement("a");
      link.href = extractUrl;
      link.rel = "noopener";
      link.download = entry.name;
      document.body.appendChild(link);
      link.click();
      link.remove();

      if (downloadTimerRef.current !== null) {
        window.clearTimeout(downloadTimerRef.current);
      }
      downloadTimerRef.current = window.setTimeout(() => {
        setDownloadingPath(null);
      }, 900);
    },
    [downloadingPath, mediaSource, node.id],
  );

  const rowHeight = isCompact ? COMPACT_ROW_HEIGHT : ARCHIVE_ROW_HEIGHT;
  const rowVirtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  });

  // Reset scroll position when search filter changes so filtered results start at top.
  useEffect(() => {
    void searchQuery;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [searchQuery]);

  // Re-measure virtualized rows when responsive row height changes.
  useEffect(() => {
    void rowHeight;
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  if (isLoading) {
    return <PreviewLoadingBar label="Reading archive contents…" placement="center" />;
  }

  if (errorInfo || !manifest) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <Card data-vexel-preview-card="" variant="default" padding={6} width={420}>
          <VStack hAlign="center" gap={4} width="100%">
            <Icon
              icon={errorInfo?.code === "ARCHIVE_ENCRYPTED_HEADER" ? LockIcon : ErrorCircleIcon}
              size="lg"
              color="secondary"
            />
            <VStack hAlign="center" gap={1} width="100%">
              <Text type="label" display="block" justify="center">
                {errorInfo?.title ?? "Couldn't open archive preview"}
              </Text>
              <Text type="supporting" display="block" justify="center">
                {errorInfo?.description ?? "Download the archive to view its files."}
              </Text>
            </VStack>
            <HStack gap={2} wrap="wrap" hAlign="center">
              {errorInfo?.canRetry && (
                <Button
                  variant="secondary"
                  label="Try again"
                  icon={<Icon icon={RetryIcon} size="sm" />}
                  onClick={() => setReloadSeq((seq) => seq + 1)}
                />
              )}
              {mediaSource.allowDownload && (
                <Button
                  variant="primary"
                  label="Download archive"
                  icon={<Icon icon={DownloadIcon} size="sm" />}
                  href={mediaSource.getDownloadUrl(node.id)}
                />
              )}
            </HStack>
          </VStack>
        </Card>
      </Center>
    );
  }

  const virtualItems = rowVirtualizer.getVirtualItems();
  const rootCrumbLabel = isCompact && folderTrail.length > 0 ? "Archive" : node.name;
  const showSearchInput = !isCompact || isMobileSearchOpen || isSearching;

  return (
    <VStack
      data-vexel-archive-shell=""
      width="100%"
      height="100%"
      padding={isCompact ? 2 : 5}
      hAlign="center"
    >
      <Card data-vexel-archive-card="" variant="default" width="100%" height="100%" padding={0}>
        <VStack width="100%" height="100%" gap={0}>
          <VStack
            data-vexel-archive-toolbar=""
            width="100%"
            paddingInline={isCompact ? 3 : 4}
            paddingBlock={isCompact ? 2 : 3}
            gap={2}
          >
            <HStack width="100%" vAlign="center" hAlign="between" gap={2} wrap="nowrap">
              <HStack data-vexel-archive-nav="" vAlign="center" gap={1.5} wrap="nowrap">
                {currentFolder && !isSearching && (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label="Go to parent folder"
                    tooltip={dt("Parent folder")}
                    icon={<Icon icon={ArrowBackIcon} size="sm" />}
                    onClick={handleGoUp}
                  />
                )}

                <VStack data-vexel-archive-breadcrumbs="" gap={0}>
                  <Breadcrumbs
                    label="Archive folder path"
                    separator={<Icon icon={ChevronRightIcon} size="sm" color="secondary" />}
                  >
                    <BreadcrumbItem
                      isCurrent={folderTrail.length === 0 && !isSearching}
                      onClick={
                        folderTrail.length === 0 && !isSearching
                          ? undefined
                          : () => handleNavigateFolder("")
                      }
                    >
                      {rootCrumbLabel}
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
                          key={crumb.path}
                          isCurrent={isLast && !isSearching}
                          onClick={
                            isLast && !isSearching
                              ? undefined
                              : () => handleNavigateFolder(crumb.path)
                          }
                        >
                          {crumb.label}
                        </BreadcrumbItem>
                      );
                    })}
                  </Breadcrumbs>
                </VStack>
              </HStack>

              {isCompact ? (
                <IconButton
                  variant={isMobileSearchOpen || isSearching ? "secondary" : "ghost"}
                  size="sm"
                  label={isMobileSearchOpen ? "Hide filter" : "Filter files"}
                  aria-pressed={isMobileSearchOpen}
                  icon={<Icon icon={SearchIcon} size="sm" />}
                  onClick={() => {
                    if (isMobileSearchOpen && searchQuery) {
                      setSearchQuery("");
                    }
                    setIsMobileSearchOpen((prev) => !prev);
                  }}
                />
              ) : (
                <HStack data-vexel-archive-search-wrap="" vAlign="center" gap={1} wrap="nowrap">
                  <TextInput
                    size="sm"
                    label="Filter files in archive"
                    isLabelHidden
                    placeholder="Filter files…"
                    value={searchQuery}
                    onChange={setSearchQuery}
                    width="100%"
                  />
                  {searchQuery && (
                    <IconButton
                      variant="ghost"
                      size="sm"
                      label="Clear filter"
                      icon={<Icon icon={CloseIcon} size="xsm" />}
                      onClick={() => setSearchQuery("")}
                    />
                  )}
                </HStack>
              )}
            </HStack>

            {isCompact && showSearchInput && (
              <HStack width="100%" vAlign="center" gap={1} wrap="nowrap">
                <TextInput
                  size="sm"
                  label="Filter files in archive"
                  isLabelHidden
                  placeholder="Filter files in archive…"
                  value={searchQuery}
                  onChange={setSearchQuery}
                  hasAutoFocus
                  width="100%"
                />
                {searchQuery && (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label="Clear filter"
                    icon={<Icon icon={CloseIcon} size="xsm" />}
                    onClick={() => setSearchQuery("")}
                  />
                )}
              </HStack>
            )}

            <HStack width="100%" vAlign="center" hAlign="between" gap={2} wrap="wrap">
              <Text type="supporting" size="xsm" hasTabularNumbers>
                {isSearching
                  ? `${visibleRows.length} matching ${visibleRows.length === 1 ? "file" : "files"}`
                  : isCompact
                    ? `${visibleRows.length} ${visibleRows.length === 1 ? "item" : "items"} · ${formatBytes(manifest.totalUncompressedSize)} total`
                    : `${visibleRows.length} ${visibleRows.length === 1 ? "item" : "items"} here · ${manifest.totalEntries} total · ${formatBytes(manifest.totalUncompressedSize)} unpacked`}
              </Text>
              {(manifest.truncated || manifest.isEncrypted) && (
                <HStack vAlign="center" gap={2} wrap="wrap">
                  {manifest.isEncrypted && (
                    <HStack data-vexel-archive-notice="" vAlign="center" gap={1}>
                      <Icon icon={LockIcon} size="xsm" color="secondary" />
                      <Text type="supporting" size="xsm">
                        Contains password-protected files
                      </Text>
                    </HStack>
                  )}
                  {manifest.truncated && (
                    <HStack data-vexel-archive-notice="" vAlign="center" gap={1}>
                      <Icon icon={InfoIcon} size="xsm" color="secondary" />
                      <Text type="supporting" size="xsm">
                        Showing first {manifest.entries.length} items
                      </Text>
                    </HStack>
                  )}
                </HStack>
              )}
            </HStack>
          </VStack>

          <Divider />

          {!isCompact && visibleRows.length > 0 && (
            <HStack
              data-vexel-archive-colhead=""
              width="100%"
              vAlign="center"
              hAlign="between"
              paddingInline={4}
              paddingBlock={1.5}
            >
              <Text type="supporting" size="xsm">
                Name
              </Text>
              <HStack data-vexel-archive-colhead-right="" vAlign="center" gap={2}>
                <Text type="supporting" size="xsm">
                  Size
                </Text>
              </HStack>
            </HStack>
          )}

          {visibleRows.length === 0 ? (
            <Center axis="both" height="100%" width="100%" padding={6}>
              <EmptyState
                title={isSearching ? "No matching files" : "This folder is empty"}
                description={
                  isSearching
                    ? "Try a different search term or clear the filter."
                    : "There are no files in this folder."
                }
              />
            </Center>
          ) : (
            <VStack ref={scrollContainerRef} data-vexel-archive-list="" width="100%">
              <VStack
                data-vexel-archive-virtual-canvas=""
                width="100%"
                height={rowVirtualizer.getTotalSize()}
              >
                {virtualItems.map((virtualRow) => {
                  const row = visibleRows[virtualRow.index];
                  if (!row) return null;
                  const rowStyle: CSSProperties = {
                    transform: `translateY(${virtualRow.start}px)`,
                  };

                  if (row.kind === "folder") {
                    const summary = formatFolderSummary(row.itemCount, row.totalSize);
                    return (
                      <HStack
                        as="button"
                        key={`dir:${row.path}`}
                        data-vexel-archive-row="folder"
                        width="100%"
                        vAlign="center"
                        hAlign="between"
                        gap={3}
                        paddingInline={isCompact ? 3 : 4}
                        style={rowStyle}
                        onClick={() => handleNavigateFolder(row.path)}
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
                      key={`file:${entry.path}`}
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
                              <Icon
                                icon={LockIcon}
                                size="xsm"
                                color="secondary"
                                label="Password-protected"
                              />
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
                        {mediaSource.allowDownload && entry.extractable ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            isLoading={isBusy}
                            label={`Download ${entry.name}`}
                            tooltip={dt("Download file")}
                            icon={<Icon icon={DownloadIcon} size="sm" />}
                            onClick={() => handleExtractFile(entry)}
                          />
                        ) : !entry.extractable ? (
                          <Text type="supporting" size="xsm">
                            {getUnextractableReason(entry)}
                          </Text>
                        ) : null}
                      </HStack>
                    </HStack>
                  );
                })}
              </VStack>
            </VStack>
          )}
        </VStack>
      </Card>
    </VStack>
  );
}

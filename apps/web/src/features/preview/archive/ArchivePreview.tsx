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
import { parseApiError } from "../../../lib/api-client";
import {
  ArrowBackIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  InfoIcon,
  LockIcon,
  SearchIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { PreviewLoadingBar } from "../PreviewLoadingBar";
import { ArchiveEntryRow } from "./ArchiveEntryRow";
import {
  type ArchiveErrorInfo,
  ArchivePreviewErrorCard,
  describeArchiveError,
} from "./ArchivePreviewErrorCard";
import {
  type ArchiveDisplayRow,
  buildArchiveFolderIndex,
  filterArchiveFiles,
  getArchiveBreadcrumbs,
} from "./archive-tree";

const ARCHIVE_ROW_HEIGHT = 48;
const COMPACT_ROW_HEIGHT = 56;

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
      <ArchivePreviewErrorCard
        errorInfo={errorInfo}
        allowDownload={mediaSource.allowDownload}
        downloadUrl={mediaSource.getDownloadUrl(node.id)}
        onRetry={() => setReloadSeq((seq) => seq + 1)}
      />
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
                  const key = row.kind === "folder" ? `dir:${row.path}` : `file:${row.entry.path}`;
                  return (
                    <ArchiveEntryRow
                      key={key}
                      row={row}
                      rowStyle={rowStyle}
                      isCompact={isCompact}
                      isSearching={isSearching}
                      allowDownload={mediaSource.allowDownload}
                      downloadingPath={downloadingPath}
                      downloadTooltip={dt("Download file")}
                      onNavigateFolder={handleNavigateFolder}
                      onExtractFile={handleExtractFile}
                    />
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

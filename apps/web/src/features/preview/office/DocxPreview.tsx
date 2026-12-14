import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { DocxDocument, DocxScrollViewer } from "@silurus/ooxml/docx";
import type { NodeDto } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CollapseSidebarIcon,
  DownloadIcon,
  ErrorCircleIcon,
  ExitFullscreenIcon,
  ExpandSidebarIcon,
  FitPageIcon,
  FullscreenIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { PreviewLoadingBar } from "../PreviewLoadingBar";
import { OfficeThumbSlot, paintImageBitmapToCanvas } from "./OfficeThumbSlot";
import {
  OFFICE_ZOOM_PRESETS,
  clampOfficeZoom,
  fetchOfficeBytesWithProgress,
  formatOfficePreviewError,
} from "./office-fetch";

const MIN_ZOOM_PERCENT = 50;
const MAX_ZOOM_PERCENT = 300;
const ZOOM_STEP_PERCENT = 15;
const THUMB_TARGET_WIDTH = 92;

/**
 * Read-only Word (.docx) document viewer powered by `@silurus/ooxml/docx`:
 * - Streams via same-origin `?proxy=1` with a 32 MiB client preview cap.
 * - Parses and rasterizes via Rust/WASM + HTML5 Canvas (Web Worker when supported).
 * - Preserves selectable text, safe hyperlinks, collapsible page thumbnails,
 *   editable zoom controls, fit-to-page, and native fullscreen.
 */
export function DocxPreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const isCompactToolbar = useMediaQuery("(max-width: 639px)");
  const isMobilePreview = useMediaQuery("(max-width: 767px)");
  const contentUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const [docxDoc, setDocxDoc] = useState<DocxDocument | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoomPercent, setZoomPercent] = useState(100);
  const [zoomInput, setZoomInput] = useState("100%");
  const [showThumbnails, setShowThumbnails] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 768,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [loadStageLabel, setLoadStageLabel] = useState("Loading document…");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  const [viewportHostEl, setViewportHostEl] = useState<HTMLElement | null>(null);
  const [sidebarEl, setSidebarEl] = useState<HTMLElement | null>(null);
  const viewerRef = useRef<Omit<DocxScrollViewer, "load"> | null>(null);
  const programmaticScrollUntilRef = useRef(0);
  const skipThumbSyncRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let loadedDoc: DocxDocument | null = null;

    setIsLoading(true);
    setLoadPercent(null);
    setLoadStageLabel("Loading document…");
    setErrorMessage(null);
    setDocxDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageInput("1");
    setZoomPercent(100);
    setZoomInput("100%");

    void fetchOfficeBytesWithProgress(
      node.id,
      node.size,
      controller.signal,
      (pct) => {
        if (!controller.signal.aborted) {
          setLoadPercent(pct);
          if (pct >= 100) {
            setLoadStageLabel("Preparing pages…");
          }
        }
      },
      "document",
      contentUrl,
    )
      .then(async (buffer) => {
        if (controller.signal.aborted) return;
        const doc = await DocxDocument.load(buffer, { mode: "worker" });
        if (controller.signal.aborted) {
          doc.destroy();
          return;
        }
        loadedDoc = doc;
        await doc.waitUntilLayoutComplete();
        if (controller.signal.aborted) {
          doc.destroy();
          loadedDoc = null;
          return;
        }
        setDocxDoc(doc);
        setNumPages(Math.max(1, doc.pageCount));
        setIsLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMessage(formatOfficePreviewError(err, "document"));
        setIsLoading(false);
      });

    return () => {
      controller.abort();
      if (viewerRef.current) {
        viewerRef.current.destroy();
        viewerRef.current = null;
      }
      if (loadedDoc) {
        loadedDoc.destroy();
        loadedDoc = null;
      }
    };
  }, [contentUrl, node.id, node.size]);

  useEffect(() => {
    if (!docxDoc || !viewportHostEl) return;

    const isMobile = typeof window !== "undefined" && window.innerWidth < 640;
    const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
    const pad = isMobile ? 12 : 24;

    const viewer = DocxScrollViewer.fromDocument(viewportHostEl, docxDoc, {
      dpr,
      overscan: isMobile ? 1 : 2,
      enableTextSelection: true,
      enableHyperlinks: true,
      background: "transparent",
      pageShadow: isMobile ? false : "0 4px 16px rgba(0, 0, 0, 0.22)",
      gap: isMobile ? 12 : 20,
      paddingTop: pad,
      paddingBottom: pad,
      paddingLeft: pad,
      paddingRight: pad,
      zoomMin: MIN_ZOOM_PERCENT / 100,
      zoomMax: MAX_ZOOM_PERCENT / 100,
      refitOnResize: true,
      onVisiblePageChange: (topIndex, total) => {
        if (total > 0) setNumPages(total);
        if (performance.now() < programmaticScrollUntilRef.current) return;
        const nextPage = Math.min(Math.max(1, topIndex + 1), Math.max(1, total));
        setCurrentPage(nextPage);
        setPageInput(String(nextPage));
      },
      onScaleChange: (scale) => {
        const pct = clampOfficeZoom(scale * 100, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
        setZoomPercent(pct);
        setZoomInput(`${pct}%`);
      },
      onError: (err) => {
        setErrorMessage(formatOfficePreviewError(err, "document"));
      },
    });
    viewerRef.current = viewer;

    const initialPct = clampOfficeZoom(viewer.getScale() * 100, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    setZoomPercent(initialPct);
    setZoomInput(`${initialPct}%`);

    return () => {
      if (viewerRef.current === viewer) {
        viewerRef.current = null;
        viewer.destroy();
      }
    };
  }, [docxDoc, viewportHostEl]);

  useEffect(() => {
    if (sidebarEl) {
      sidebarEl.inert = !showThumbnails;
    }
  }, [sidebarEl, showThumbnails]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      viewerRef.current?.relayout();
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!showThumbnails || !sidebarEl) return;
    if (skipThumbSyncRef.current) {
      skipThumbSyncRef.current = false;
      return;
    }
    const activeThumb = sidebarEl.querySelector<HTMLElement>(
      `[data-vexel-pdf-thumb-btn="${currentPage}"]`,
    );
    activeThumb?.scrollIntoView({ block: "nearest" });
  }, [currentPage, showThumbnails, sidebarEl]);

  const applyZoomPercent = useCallback((next: number) => {
    const clamped = clampOfficeZoom(next, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    setZoomPercent(clamped);
    setZoomInput(`${clamped}%`);
    viewerRef.current?.setScale(clamped / 100);
  }, []);

  const handleFitToPage = useCallback(() => {
    viewerRef.current?.fitPage();
  }, []);

  const handleFitToWidth = useCallback(() => {
    viewerRef.current?.fitWidth();
  }, []);

  const scrollToPage = useCallback(
    (targetPage: number, options?: { readonly fromThumb?: boolean }) => {
      const clamped = Math.min(Math.max(1, targetPage), Math.max(1, numPages));
      programmaticScrollUntilRef.current = performance.now() + 300;
      if (options?.fromThumb) {
        skipThumbSyncRef.current = true;
      }
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      viewerRef.current?.scrollToPage(clamped - 1, { behavior: "auto" });
    },
    [numPages],
  );

  const handleToggleFullscreen = () => {
    if (!rootRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void rootRef.current.requestFullscreen();
    }
  };

  const handleCommitPageInput = () => {
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numPages) {
      scrollToPage(parsed);
    } else {
      setPageInput(String(currentPage));
    }
  };

  const handleCommitZoomInput = () => {
    const digits = zoomInput.replace(/[^0-9.]/g, "");
    const parsed = Number.parseFloat(digits);
    if (Number.isFinite(parsed) && parsed > 0) {
      applyZoomPercent(parsed);
    } else {
      setZoomInput(`${zoomPercent}%`);
    }
  };

  const renderThumb = useCallback(
    async (canvas: HTMLCanvasElement, pageIndex: number, isCancelled: () => boolean) => {
      if (!docxDoc) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (docxDoc.mode === "worker") {
        const bitmap = await docxDoc.renderPageToBitmap(pageIndex, {
          width: THUMB_TARGET_WIDTH,
          dpr,
        });
        try {
          if (!isCancelled()) {
            paintImageBitmapToCanvas(canvas, bitmap);
          }
        } finally {
          bitmap.close();
        }
        return;
      }
      await docxDoc.renderPage(canvas, pageIndex, {
        width: THUMB_TARGET_WIDTH,
        dpr,
      });
    },
    [docxDoc],
  );

  const zoomPresetItems = useMemo<DropdownMenuOption[]>(
    () => [
      { label: "Fit to page", onClick: handleFitToPage },
      { label: "Fit to width", onClick: handleFitToWidth },
      { type: "divider" },
      ...OFFICE_ZOOM_PRESETS.map((preset) => ({
        label: `${preset}%`,
        onClick: () => applyZoomPercent(preset),
      })),
    ],
    [applyZoomPercent, handleFitToPage, handleFitToWidth],
  );

  const thumbPages = useMemo(() => {
    if (!docxDoc) return [];
    const total = Math.max(0, docxDoc.pageCount);
    return Array.from({ length: total }, (_, index) => {
      const size = docxDoc.pageSize(index);
      const widthPt = Math.max(size.widthPt || 595, 1);
      const heightPt = Math.max(size.heightPt || 842, 1);
      return {
        pageNum: index + 1,
        index,
        height: (heightPt / widthPt) * THUMB_TARGET_WIDTH,
      };
    });
  }, [docxDoc]);

  if (isLoading) {
    return <PreviewLoadingBar label={loadStageLabel} percent={loadPercent} placement="center" />;
  }

  if (errorMessage || !docxDoc) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to preview document"
          description={errorMessage ?? "Download the file to view it locally."}
          icon={<Icon icon={ErrorCircleIcon} size="lg" color="error" />}
          actions={
            mediaSource.allowDownload ? (
              <Button
                variant="primary"
                label="Download"
                icon={<Icon icon={DownloadIcon} size="sm" />}
                href={mediaSource.getDownloadUrl(node.id)}
              />
            ) : undefined
          }
        />
      </Center>
    );
  }

  return (
    <VStack ref={rootRef} data-vexel-pdf-reader="" height="100%" width="100%" gap={0}>
      <HStack
        data-vexel-pdf-toolbar=""
        hAlign="between"
        vAlign="center"
        paddingInline={3}
        paddingBlock={2}
        gap={isCompactToolbar ? 2 : 3}
        wrap="nowrap"
      >
        <HStack vAlign="center" gap={isCompactToolbar ? 1 : 2} wrap="nowrap">
          {!isMobilePreview && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label={showThumbnails ? "Hide page thumbnails" : "Show page thumbnails"}
              tooltip={dt(showThumbnails ? "Hide pages" : "Show pages")}
              icon={
                <Icon icon={showThumbnails ? CollapseSidebarIcon : ExpandSidebarIcon} size="sm" />
              }
              onClick={() => setShowThumbnails((v) => !v)}
            />
          )}

          <HStack vAlign="center" gap={1} wrap="nowrap">
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label="Previous page"
              tooltip={dt("Previous page")}
              isDisabled={currentPage <= 1}
              icon={<Icon icon={ChevronLeftIcon} size="sm" />}
              onClick={() => scrollToPage(currentPage - 1)}
            />
            {!isCompactToolbar && <Text type="supporting">Page</Text>}
            <VStack data-vexel-pdf-page-input="" gap={0}>
              <TextInput
                label="Page number"
                isLabelHidden
                size="sm"
                inputMode="numeric"
                value={pageInput}
                onChange={setPageInput}
                onEnter={handleCommitPageInput}
                width={isCompactToolbar ? 44 : 52}
              />
            </VStack>
            <Text type="supporting" hasTabularNumbers>
              / {numPages}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label="Next page"
              tooltip={dt("Next page")}
              isDisabled={currentPage >= numPages}
              icon={<Icon icon={ChevronRightIcon} size="sm" />}
              onClick={() => scrollToPage(currentPage + 1)}
            />
          </HStack>
        </HStack>

        <HStack vAlign="center" gap={isCompactToolbar ? 0.5 : 1} wrap="nowrap">
          {isCompactToolbar ? (
            <DropdownMenu
              renderTrigger={(triggerProps) => (
                <Button
                  {...triggerProps}
                  variant="ghost"
                  size="sm"
                  label={`${zoomPercent}%`}
                  tooltip={dt("Zoom presets")}
                  icon={<Icon icon={ChevronDownIcon} size="sm" />}
                />
              )}
              placement="below"
              alignment="end"
              menuWidth={124}
              items={zoomPresetItems}
            />
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label="Zoom out"
                tooltip={dt("Zoom out")}
                isDisabled={zoomPercent <= MIN_ZOOM_PERCENT}
                icon={<Icon icon={ZoomOutIcon} size="sm" />}
                onClick={() => applyZoomPercent(zoomPercent - ZOOM_STEP_PERCENT)}
              />
              <VStack data-vexel-pdf-zoom-input="" gap={0}>
                <TextInput
                  label="Zoom percentage"
                  isLabelHidden
                  size="sm"
                  inputMode="numeric"
                  value={zoomInput}
                  onChange={setZoomInput}
                  onEnter={handleCommitZoomInput}
                  width={68}
                />
              </VStack>
              <DropdownMenu
                renderTrigger={(triggerProps) => (
                  <Button
                    {...triggerProps}
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    label="Zoom presets"
                    tooltip={dt("Zoom presets")}
                    icon={<Icon icon={ChevronDownIcon} size="sm" />}
                  />
                )}
                placement="below"
                alignment="end"
                menuWidth={124}
                items={zoomPresetItems}
              />
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label="Zoom in"
                tooltip={dt("Zoom in")}
                isDisabled={zoomPercent >= MAX_ZOOM_PERCENT}
                icon={<Icon icon={ZoomInIcon} size="sm" />}
                onClick={() => applyZoomPercent(zoomPercent + ZOOM_STEP_PERCENT)}
              />
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label="Fit to page"
            tooltip={dt("Fit to page")}
            icon={<Icon icon={FitPageIcon} size="sm" />}
            onClick={handleFitToPage}
          />
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            tooltip={dt(isFullscreen ? "Exit fullscreen" : "Fullscreen")}
            icon={<Icon icon={isFullscreen ? ExitFullscreenIcon : FullscreenIcon} size="sm" />}
            onClick={handleToggleFullscreen}
          />
        </HStack>
      </HStack>

      <HStack data-vexel-pdf-workspace="" width="100%" gap={0}>
        {!isMobilePreview && (
          <VStack
            ref={setSidebarEl}
            data-vexel-pdf-sidebar=""
            data-collapsed={showThumbnails ? "false" : "true"}
            aria-hidden={!showThumbnails}
            gap={3}
            padding={3}
            isScrollable
          >
            {thumbPages.map((page) => {
              const isActive = page.pageNum === currentPage;
              return (
                <VStack
                  key={page.pageNum}
                  data-vexel-pdf-thumb-item=""
                  data-vexel-pdf-thumb-btn={page.pageNum}
                  data-active={isActive ? "true" : undefined}
                  hAlign="center"
                  gap={1}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    label={`Go to page ${page.pageNum}`}
                    data-vexel-pdf-thumb-trigger=""
                    data-active={isActive ? "true" : undefined}
                    onClick={() => scrollToPage(page.pageNum, { fromThumb: true })}
                  >
                    <OfficeThumbSlot
                      index={page.index}
                      width={THUMB_TARGET_WIDTH}
                      height={page.height}
                      scrollRoot={sidebarEl}
                      isEnabled={showThumbnails}
                      renderThumb={renderThumb}
                    />
                  </Button>
                  <Text
                    type="supporting"
                    size="xsm"
                    color={isActive ? "accent" : "secondary"}
                    hasTabularNumbers
                  >
                    {page.pageNum}
                  </Text>
                </VStack>
              );
            })}
          </VStack>
        )}

        <VStack ref={setViewportHostEl} data-vexel-office-scroll-host="" gap={0} />
      </HStack>
    </VStack>
  );
}

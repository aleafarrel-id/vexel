import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { type NodeDto, formatBytes } from "@vexel/shared/core";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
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
import { PdfPageSlot } from "./PdfPageSlot";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

const BASE_PDF_SCALE = 1.25;
const MIN_ZOOM_PERCENT = 25;
const MAX_ZOOM_PERCENT = 300;
const ZOOM_STEP_PERCENT = 15;
const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 250] as const;
const THUMB_TARGET_WIDTH = 92;
/** Upper bound for in-memory client PDF preview (64 MiB) to prevent browser tab OOM. */
const MAX_PDF_PREVIEW_BYTES = 64 * 1024 * 1024;

function clampZoomPercent(raw: number): number {
  return Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(raw)));
}

async function fetchPdfBytesWithProgress(
  contentUrl: string,
  expectedTotalBytes: number,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
): Promise<Uint8Array> {
  if (expectedTotalBytes > MAX_PDF_PREVIEW_BYTES) {
    throw new Error(
      `This PDF exceeds the ${formatBytes(MAX_PDF_PREVIEW_BYTES)} preview limit. Download it to view locally.`,
    );
  }

  const res = await fetch(contentUrl, {
    credentials: "include",
    signal,
  });
  if (!res.ok) {
    throw new Error("Unable to load PDF document.");
  }

  const headerLen = Number(res.headers.get("content-length") ?? 0);
  if (headerLen > MAX_PDF_PREVIEW_BYTES) {
    throw new Error(
      `This PDF exceeds the ${formatBytes(MAX_PDF_PREVIEW_BYTES)} preview limit. Download it to view locally.`,
    );
  }
  const totalBytes = headerLen > 0 ? headerLen : expectedTotalBytes;

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_PDF_PREVIEW_BYTES) {
      throw new Error(
        `This PDF exceeds the ${formatBytes(MAX_PDF_PREVIEW_BYTES)} preview limit. Download it to view locally.`,
      );
    }
    onProgress(100);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      loaded += value.byteLength;
      if (loaded > MAX_PDF_PREVIEW_BYTES) {
        await reader.cancel();
        throw new Error(
          `This PDF exceeds the ${formatBytes(MAX_PDF_PREVIEW_BYTES)} preview limit. Download it to view locally.`,
        );
      }
      chunks.push(value);
      if (totalBytes > 0) {
        onProgress(Math.min(99, Math.round((loaded / totalBytes) * 100)));
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress(100);
  return merged;
}

/**
 * OneDrive-inspired continuous PDF reader powered by headless Mozilla PDF.js:
 * - Zero-CORS same-origin streaming with determinate shimmer progress bar.
 * - Animated collapsible lazy-rendered left thumbnail rail.
 * - Deterministic scroll-position page tracking (zero page-number flickering).
 * - Editable manual zoom % input + quick presets + native fullscreen.
 */
export function PdfPreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const isCompactToolbar = useMediaQuery("(max-width: 639px)");
  const isMobilePreview = useMediaQuery("(max-width: 767px)");
  const contentUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [basePageSize, setBasePageSize] = useState({ width: 595, height: 842 });
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoomPercent, setZoomPercent] = useState(100);
  const [zoomInput, setZoomInput] = useState("100%");
  const [showThumbnails, setShowThumbnails] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 768,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  const [viewportEl, setViewportEl] = useState<HTMLElement | null>(null);
  const [sidebarEl, setSidebarEl] = useState<HTMLElement | null>(null);
  const programmaticScrollUntilRef = useRef(0);
  const skipThumbSyncRef = useRef(false);
  const hasAutoFittedRef = useRef(false);
  const isAutoFitWidthRef = useRef(false);
  const [isAutoFitWidth, setIsAutoFitWidth] = useState(false);

  const applyZoomPercent = useCallback((next: number, keepAutoFit = false) => {
    if (!keepAutoFit) {
      isAutoFitWidthRef.current = false;
      setIsAutoFitWidth(false);
    }
    const clamped = clampZoomPercent(next);
    setZoomPercent(clamped);
    setZoomInput(`${clamped}%`);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let activeTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;

    setIsLoading(true);
    setLoadPercent(null);
    setErrorMessage(null);
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageInput("1");
    setZoomPercent(100);
    setZoomInput("100%");
    hasAutoFittedRef.current = false;
    isAutoFitWidthRef.current = false;
    setIsAutoFitWidth(false);

    void fetchPdfBytesWithProgress(contentUrl, node.size, controller.signal, (pct) => {
      if (!controller.signal.aborted) setLoadPercent(pct);
    })
      .then((bytes) => {
        const loadingTask = pdfjsLib.getDocument({ data: bytes });
        activeTask = loadingTask;
        return loadingTask.promise;
      })
      .then(async (doc) => {
        const destroyOnce = () => {
          const task = activeTask;
          activeTask = null;
          if (task) void task.destroy();
        };
        if (controller.signal.aborted) {
          destroyOnce();
          return;
        }
        const firstPage = await doc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        if (controller.signal.aborted) {
          destroyOnce();
          return;
        }
        setBasePageSize({ width: vp.width, height: vp.height });
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setIsLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMessage(err instanceof Error ? err.message : "Unable to display PDF.");
        setIsLoading(false);
      });

    return () => {
      controller.abort();
      const task = activeTask;
      activeTask = null;
      if (task) {
        void task.destroy();
      }
    };
  }, [contentUrl, node.size]);

  useEffect(() => {
    if (sidebarEl) {
      sidebarEl.inert = !showThumbnails;
    }
  }, [sidebarEl, showThumbnails]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  // Deterministic rAF-throttled scroll tracker: picks the single page overlapping the
  // viewport's upper-center focal line so the page counter never flickers.
  useEffect(() => {
    if (!viewportEl || numPages <= 1) return;

    let rafId: number | null = null;

    const computeActivePage = () => {
      rafId = null;
      if (performance.now() < programmaticScrollUntilRef.current) return;

      const slots = viewportEl.querySelectorAll<HTMLElement>('[data-vexel-pdf-slot="page"]');
      if (slots.length === 0) return;

      const focalY = viewportEl.scrollTop + viewportEl.clientHeight * 0.35;
      let bestPage = 1;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (const slot of slots) {
        const top = slot.offsetTop;
        const bottom = top + slot.offsetHeight;
        const pageNum = Number(slot.dataset.pageNumber);
        if (!Number.isFinite(pageNum)) continue;

        if (focalY >= top && focalY <= bottom) {
          bestPage = pageNum;
          break;
        }
        const center = (top + bottom) / 2;
        const dist = Math.abs(center - focalY);
        if (dist < bestDistance) {
          bestDistance = dist;
          bestPage = pageNum;
        }
      }

      setCurrentPage((prev) => {
        if (prev !== bestPage) {
          setPageInput(String(bestPage));
          return bestPage;
        }
        return prev;
      });
    };

    const handleScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(computeActivePage);
      }
    };

    viewportEl.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      viewportEl.removeEventListener("scroll", handleScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [numPages, viewportEl]);

  const scrollToPage = useCallback(
    (targetPage: number, options?: { readonly fromThumb?: boolean }) => {
      const clamped = Math.min(Math.max(1, targetPage), Math.max(1, numPages));
      programmaticScrollUntilRef.current = performance.now() + 300;
      if (options?.fromThumb) {
        skipThumbSyncRef.current = true;
      }
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const targetEl = viewportEl?.querySelector<HTMLElement>(
        `[data-vexel-pdf-slot="page"][data-page-number="${clamped}"]`,
      );
      targetEl?.scrollIntoView({ behavior: "auto", block: "start" });
    },
    [numPages, viewportEl],
  );

  // Keep active thumbnail visible in the left rail as the main document scrolls.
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

  const handleFitToPage = useCallback(() => {
    if (!viewportEl) return;
    const availW = Math.max(200, viewportEl.clientWidth - 48);
    const availH = Math.max(200, viewportEl.clientHeight - 48);
    const fitScale = Math.min(availW / basePageSize.width, availH / basePageSize.height);
    applyZoomPercent((fitScale / BASE_PDF_SCALE) * 100);
  }, [applyZoomPercent, basePageSize.height, basePageSize.width, viewportEl]);

  const handleFitToWidth = useCallback(() => {
    if (!viewportEl) return;
    isAutoFitWidthRef.current = true;
    setIsAutoFitWidth(true);
    const padding = viewportEl.clientWidth < 640 ? 24 : 48;
    const availW = Math.max(120, viewportEl.clientWidth - padding);
    const fitScale = availW / Math.max(basePageSize.width, 1);
    applyZoomPercent((fitScale / BASE_PDF_SCALE) * 100, true);
  }, [applyZoomPercent, basePageSize.width, viewportEl]);

  useEffect(() => {
    if (isLoading || !pdfDoc || !viewportEl || basePageSize.width <= 0) {
      return;
    }

    const fitToAvailableWidth = () => {
      const width = viewportEl.clientWidth;
      if (width <= 0) return;
      const padding = width < 640 ? 24 : 48;
      const availW = Math.max(120, width - padding);
      const fitScale = availW / basePageSize.width;
      applyZoomPercent((fitScale / BASE_PDF_SCALE) * 100, true);
    };

    if (!hasAutoFittedRef.current) {
      hasAutoFittedRef.current = true;
      const width = viewportEl.clientWidth;
      const padding = width < 640 ? 24 : 48;
      const availW = Math.max(120, width - padding);
      if (basePageSize.width * BASE_PDF_SCALE > availW) {
        isAutoFitWidthRef.current = true;
        setIsAutoFitWidth(true);
        fitToAvailableWidth();
      }
    }

    // Only re-rasterize when the outer reader width changes (window resize / orientation),
    // never on sidebar open/close — CSS width: 100% scales the canvas smoothly at 60fps.
    const rootEl = rootRef.current;
    if (!rootEl) return;
    let lastRootWidth = rootEl.clientWidth;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (!isAutoFitWidthRef.current) return;
      const nextRootWidth = rootEl.clientWidth;
      if (Math.abs(nextRootWidth - lastRootWidth) < 24) return;
      lastRootWidth = nextRootWidth;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        fitToAvailableWidth();
      }, 200);
    });
    observer.observe(rootEl);

    return () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, [applyZoomPercent, basePageSize.width, isLoading, pdfDoc, viewportEl]);

  const zoomPresetItems = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "Fit to page",
        onClick: handleFitToPage,
      },
      {
        label: "Fit to width",
        onClick: handleFitToWidth,
      },
      { type: "divider" },
      ...ZOOM_PRESETS.map((preset) => ({
        label: `${preset}%`,
        onClick: () => applyZoomPercent(preset),
      })),
    ],
    [applyZoomPercent, handleFitToPage, handleFitToWidth],
  );

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, index) => index + 1),
    [numPages],
  );

  const scale = (zoomPercent / 100) * BASE_PDF_SCALE;
  const thumbScale = THUMB_TARGET_WIDTH / Math.max(basePageSize.width, 1);
  const thumbHeight = basePageSize.height * thumbScale;

  if (isLoading) {
    return <PreviewLoadingBar label="Loading document…" percent={loadPercent} placement="center" />;
  }

  if (errorMessage || !pdfDoc) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to preview PDF"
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
    <VStack
      ref={rootRef}
      data-vexel-pdf-reader=""
      data-fit-width={isAutoFitWidth ? "true" : undefined}
      height="100%"
      width="100%"
      gap={0}
    >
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
              menuWidth={112}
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
                menuWidth={112}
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
            {pageNumbers.map((pageNum) => {
              const isActive = pageNum === currentPage;
              return (
                <VStack
                  key={pageNum}
                  data-vexel-pdf-thumb-item=""
                  data-vexel-pdf-thumb-btn={pageNum}
                  data-active={isActive ? "true" : undefined}
                  hAlign="center"
                  gap={1}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    label={`Go to page ${pageNum}`}
                    data-vexel-pdf-thumb-trigger=""
                    data-active={isActive ? "true" : undefined}
                    onClick={() => scrollToPage(pageNum, { fromThumb: true })}
                  >
                    <PdfPageSlot
                      pdfDoc={pdfDoc}
                      pageNumber={pageNum}
                      scale={thumbScale}
                      placeholderWidth={THUMB_TARGET_WIDTH}
                      placeholderHeight={thumbHeight}
                      scrollRoot={sidebarEl}
                      rootMargin="250px 0px"
                      variant="thumb"
                      isEnabled={showThumbnails}
                    />
                  </Button>
                  <Text
                    type="supporting"
                    size="xsm"
                    color={isActive ? "accent" : "secondary"}
                    hasTabularNumbers
                  >
                    {pageNum}
                  </Text>
                </VStack>
              );
            })}
          </VStack>
        )}

        <VStack
          ref={setViewportEl}
          data-vexel-pdf-viewport=""
          hAlign="start"
          gap={isCompactToolbar ? 3 : 5}
          padding={isCompactToolbar ? 3 : 6}
          isScrollable
        >
          {pageNumbers.map((pageNum) => (
            <PdfPageSlot
              key={pageNum}
              pdfDoc={pdfDoc}
              pageNumber={pageNum}
              scale={scale}
              placeholderWidth={basePageSize.width * scale}
              placeholderHeight={basePageSize.height * scale}
              scrollRoot={viewportEl}
              rootMargin={isCompactToolbar ? "200px 0px" : "650px 0px"}
              variant="page"
            />
          ))}
        </VStack>
      </HStack>
    </VStack>
  );
}

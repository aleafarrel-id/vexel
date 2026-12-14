import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { PptxPresentation, PptxScrollViewer } from "@silurus/ooxml/pptx";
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
  RotateRightIcon,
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
const THUMB_TARGET_WIDTH = 96;

/**
 * Read-only PowerPoint (.pptx) presentation viewer powered by `@silurus/ooxml/pptx`:
 * - Streams via same-origin `?proxy=1` with a 32 MiB client preview cap.
 * - Parses and rasterizes slides via Rust/WASM + HTML5 Canvas (Web Worker when supported).
 * - Includes collapsible lazy-rendered slide thumbnails, continuous scroll + jump-to-slide,
 *   selectable text, safe hyperlinks, zoom presets, fit-to-screen, and fullscreen.
 */
export function PptxPreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const isCompactToolbar = useMediaQuery("(max-width: 639px)");
  const isMobilePreview = useMediaQuery("(max-width: 767px)");
  const [isLandscape, setIsLandscape] = useState(false);

  const handleToggleLandscape = useCallback(async () => {
    const orientation = window.screen.orientation as ScreenOrientation & {
      lock?: (orientation: "landscape" | "portrait") => Promise<void>;
      unlock?: () => void;
    };
    if (isLandscape) {
      orientation?.unlock?.();
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => undefined);
      }
      setIsLandscape(false);
      return;
    }
    try {
      if (!document.fullscreenElement && rootRef.current?.requestFullscreen) {
        await rootRef.current.requestFullscreen();
      }
      await orientation?.lock?.("landscape");
      setIsLandscape(true);
    } catch {
      setIsLandscape(Boolean(document.fullscreenElement));
    } finally {
      requestAnimationFrame(() => {
        void viewerRef.current?.relayout();
      });
    }
  }, [isLandscape]);
  const contentUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const [presentation, setPresentation] = useState<PptxPresentation | null>(null);
  const [numSlides, setNumSlides] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(1);
  const [slideInput, setSlideInput] = useState("1");
  const [zoomPercent, setZoomPercent] = useState(100);
  const [zoomInput, setZoomInput] = useState("100%");
  const [showThumbnails, setShowThumbnails] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 768,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [loadStageLabel, setLoadStageLabel] = useState("Loading presentation…");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  const [viewportHostEl, setViewportHostEl] = useState<HTMLElement | null>(null);
  const [sidebarEl, setSidebarEl] = useState<HTMLElement | null>(null);
  const viewerRef = useRef<Omit<PptxScrollViewer, "load"> | null>(null);
  const programmaticScrollUntilRef = useRef(0);
  const skipThumbSyncRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let loadedPres: PptxPresentation | null = null;

    setIsLoading(true);
    setLoadPercent(null);
    setLoadStageLabel("Loading presentation…");
    setErrorMessage(null);
    setPresentation(null);
    setNumSlides(0);
    setCurrentSlide(1);
    setSlideInput("1");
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
            setLoadStageLabel("Preparing slides…");
          }
        }
      },
      "presentation",
      contentUrl,
    )
      .then(async (buffer) => {
        if (controller.signal.aborted) return;
        const pres = await PptxPresentation.load(buffer, { mode: "worker" });
        if (controller.signal.aborted) {
          pres.destroy();
          return;
        }
        loadedPres = pres;
        await pres.waitUntilLayoutComplete();
        if (controller.signal.aborted) {
          pres.destroy();
          loadedPres = null;
          return;
        }
        setPresentation(pres);
        setNumSlides(Math.max(1, pres.slideCount));
        setIsLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMessage(formatOfficePreviewError(err, "presentation"));
        setIsLoading(false);
      });

    return () => {
      controller.abort();
      if (viewerRef.current) {
        viewerRef.current.destroy();
        viewerRef.current = null;
      }
      if (loadedPres) {
        loadedPres.destroy();
        loadedPres = null;
      }
    };
  }, [contentUrl, node.id, node.size]);

  useEffect(() => {
    if (!presentation || !viewportHostEl) return;

    const isMobile = typeof window !== "undefined" && window.innerWidth < 640;
    const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
    const pad = isMobile ? 12 : 24;

    const viewer = PptxScrollViewer.fromPresentation(viewportHostEl, presentation, {
      dpr,
      overscan: isMobile ? 1 : 2,
      enableTextSelection: true,
      enableHyperlinks: true,
      hiddenSlideMode: "dim",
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
      onVisibleSlideChange: (topIndex, total) => {
        if (total > 0) setNumSlides(total);
        if (performance.now() < programmaticScrollUntilRef.current) return;
        const nextSlide = Math.min(Math.max(1, topIndex + 1), Math.max(1, total));
        setCurrentSlide(nextSlide);
        setSlideInput(String(nextSlide));
      },
      onScaleChange: (scale) => {
        const pct = clampOfficeZoom(scale * 100, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
        setZoomPercent(pct);
        setZoomInput(`${pct}%`);
      },
      onError: (err) => {
        setErrorMessage(formatOfficePreviewError(err, "presentation"));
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
  }, [presentation, viewportHostEl]);

  useEffect(() => {
    const unlockOrientation = () => {
      try {
        (
          window.screen.orientation as ScreenOrientation & {
            unlock?: () => void;
          }
        )?.unlock?.();
      } catch {
        // Orientation unlock not supported or not locked
      }
    };
    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (!active) {
        unlockOrientation();
        setIsLandscape(false);
      }
      viewerRef.current?.relayout();
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      unlockOrientation();
    };
  }, []);

  useEffect(() => {
    if (sidebarEl) {
      sidebarEl.inert = !showThumbnails;
    }
  }, [sidebarEl, showThumbnails]);

  useEffect(() => {
    if (!showThumbnails || !sidebarEl) return;
    if (skipThumbSyncRef.current) {
      skipThumbSyncRef.current = false;
      return;
    }
    const activeThumb = sidebarEl.querySelector<HTMLElement>(
      `[data-vexel-pdf-thumb-btn="${currentSlide}"]`,
    );
    activeThumb?.scrollIntoView({ block: "nearest" });
  }, [currentSlide, showThumbnails, sidebarEl]);

  const applyZoomPercent = useCallback((next: number) => {
    const clamped = clampOfficeZoom(next, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    setZoomPercent(clamped);
    setZoomInput(`${clamped}%`);
    viewerRef.current?.setScale(clamped / 100);
  }, []);

  const handleFitToScreen = useCallback(() => {
    viewerRef.current?.fitPage();
  }, []);

  const handleFitToWidth = useCallback(() => {
    viewerRef.current?.fitWidth();
  }, []);

  const scrollToSlide = useCallback(
    (targetSlide: number, options?: { readonly fromThumb?: boolean }) => {
      const clamped = Math.min(Math.max(1, targetSlide), Math.max(1, numSlides));
      programmaticScrollUntilRef.current = performance.now() + 300;
      if (options?.fromThumb) {
        skipThumbSyncRef.current = true;
      }
      setCurrentSlide(clamped);
      setSlideInput(String(clamped));
      viewerRef.current?.scrollToSlide(clamped - 1, { behavior: "auto" });
    },
    [numSlides],
  );

  const handleToggleFullscreen = () => {
    if (!rootRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void rootRef.current.requestFullscreen();
    }
  };

  const handleCommitSlideInput = () => {
    const parsed = Number.parseInt(slideInput.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numSlides) {
      scrollToSlide(parsed);
    } else {
      setSlideInput(String(currentSlide));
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
    async (canvas: HTMLCanvasElement, slideIndex: number, isCancelled: () => boolean) => {
      if (!presentation) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (presentation.mode === "worker") {
        const bitmap = await presentation.renderSlideToBitmap(slideIndex, {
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
      await presentation.renderSlide(canvas, slideIndex, {
        width: THUMB_TARGET_WIDTH,
        dpr,
      });
    },
    [presentation],
  );

  const zoomPresetItems = useMemo<DropdownMenuOption[]>(
    () => [
      { label: "Fit to screen", onClick: handleFitToScreen },
      { label: "Fit to width", onClick: handleFitToWidth },
      { type: "divider" },
      ...OFFICE_ZOOM_PRESETS.map((preset) => ({
        label: `${preset}%`,
        onClick: () => applyZoomPercent(preset),
      })),
    ],
    [applyZoomPercent, handleFitToScreen, handleFitToWidth],
  );

  const thumbHeight = useMemo(() => {
    if (!presentation) return Math.round((THUMB_TARGET_WIDTH * 9) / 16);
    const w = Math.max(presentation.slideWidth || 960, 1);
    const h = Math.max(presentation.slideHeight || 540, 1);
    return (h / w) * THUMB_TARGET_WIDTH;
  }, [presentation]);

  const slideIndices = useMemo(
    () => Array.from({ length: numSlides }, (_, index) => index),
    [numSlides],
  );

  if (isLoading) {
    return <PreviewLoadingBar label={loadStageLabel} percent={loadPercent} placement="center" />;
  }

  if (errorMessage || !presentation) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to preview presentation"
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
              label={showThumbnails ? "Hide slide thumbnails" : "Show slide thumbnails"}
              tooltip={dt(showThumbnails ? "Hide slides" : "Show slides")}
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
              label="Previous slide"
              tooltip={dt("Previous slide")}
              isDisabled={currentSlide <= 1}
              icon={<Icon icon={ChevronLeftIcon} size="sm" />}
              onClick={() => scrollToSlide(currentSlide - 1)}
            />
            {!isCompactToolbar && <Text type="supporting">Slide</Text>}
            <VStack data-vexel-pdf-page-input="" gap={0}>
              <TextInput
                label="Slide number"
                isLabelHidden
                size="sm"
                inputMode="numeric"
                value={slideInput}
                onChange={setSlideInput}
                onEnter={handleCommitSlideInput}
                width={isCompactToolbar ? 44 : 52}
              />
            </VStack>
            <Text type="supporting" hasTabularNumbers>
              / {numSlides}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label="Next slide"
              tooltip={dt("Next slide")}
              isDisabled={currentSlide >= numSlides}
              icon={<Icon icon={ChevronRightIcon} size="sm" />}
              onClick={() => scrollToSlide(currentSlide + 1)}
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
          {isMobilePreview && (
            <Button
              variant={isLandscape ? "secondary" : "ghost"}
              size="sm"
              isIconOnly
              label={isLandscape ? "Exit horizontal view" : "Horizontal slide view"}
              tooltip={dt(isLandscape ? "Exit horizontal view" : "Horizontal view")}
              icon={<Icon icon={RotateRightIcon} size="sm" />}
              onClick={() => {
                void handleToggleLandscape();
              }}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label="Fit to screen"
            tooltip={dt("Fit to screen")}
            icon={<Icon icon={FitPageIcon} size="sm" />}
            onClick={handleFitToScreen}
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
            {slideIndices.map((index) => {
              const slideNum = index + 1;
              const isActive = slideNum === currentSlide;
              return (
                <VStack
                  key={slideNum}
                  data-vexel-pdf-thumb-item=""
                  data-vexel-pdf-thumb-btn={slideNum}
                  data-active={isActive ? "true" : undefined}
                  hAlign="center"
                  gap={1}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    label={`Go to slide ${slideNum}`}
                    data-vexel-pdf-thumb-trigger=""
                    data-active={isActive ? "true" : undefined}
                    onClick={() => scrollToSlide(slideNum, { fromThumb: true })}
                  >
                    <OfficeThumbSlot
                      index={index}
                      width={THUMB_TARGET_WIDTH}
                      height={thumbHeight}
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
                    {slideNum}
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

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { NodeDto } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  DownloadIcon,
  ErrorCircleIcon,
  ExitFullscreenIcon,
  FitPageIcon,
  FullscreenIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { PreviewLoadingBar } from "../PreviewLoadingBar";

const MIN_ZOOM_PERCENT = 25;
const MAX_ZOOM_PERCENT = 400;
const ZOOM_STEP_PERCENT = 25;
const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 300] as const;

export function ImagePreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const rootRef = useRef<HTMLDivElement>(null);
  const [viewportEl, setViewportEl] = useState<HTMLElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [isFitMode, setIsFitMode] = useState(true);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [zoomInput, setZoomInput] = useState("100%");
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const src = mediaSource.getContentUrl(node.id);

  const computeFitPercent = useCallback(
    (natW: number, natH: number) => {
      if (!viewportEl || natW <= 0 || natH <= 0) return 100;
      const availW = Math.max(160, viewportEl.clientWidth - 48);
      const availH = Math.max(160, viewportEl.clientHeight - 96);
      const ratio = Math.min(1, availW / natW, availH / natH);
      return Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(ratio * 100)));
    },
    [viewportEl],
  );

  const applyZoomPercent = useCallback((next: number) => {
    const clamped = Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(next)));
    setIsFitMode(false);
    setZoomPercent(clamped);
    setZoomInput(`${clamped}%`);
  }, []);

  const handleFitToScreen = useCallback(() => {
    setIsFitMode(true);
    if (naturalSize) {
      const fit = computeFitPercent(naturalSize.width, naturalSize.height);
      setZoomPercent(fit);
      setZoomInput(`${fit}%`);
    } else {
      setZoomPercent(100);
      setZoomInput("100%");
    }
  }, [computeFitPercent, naturalSize]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!isFitMode || !naturalSize || !viewportEl) return;
    const updateFit = () => {
      const fit = computeFitPercent(naturalSize.width, naturalSize.height);
      setZoomPercent(fit);
      setZoomInput(`${fit}%`);
    };
    updateFit();
    const observer = new ResizeObserver(updateFit);
    observer.observe(viewportEl);
    return () => observer.disconnect();
  }, [computeFitPercent, isFitMode, naturalSize, viewportEl]);

  const handleToggleFullscreen = () => {
    if (!rootRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void rootRef.current.requestFullscreen();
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

  const zoomPresetItems = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: "Fit to screen",
        onClick: handleFitToScreen,
      },
      { type: "divider" },
      ...ZOOM_PRESETS.map((preset) => ({
        label: `${preset}%`,
        onClick: () => applyZoomPercent(preset),
      })),
    ],
    [applyZoomPercent, handleFitToScreen],
  );

  if (hasError) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to display image"
          description={
            mediaSource.allowDownload
              ? "Download the file to view it locally."
              : "This image could not be loaded."
          }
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

  const zoomedStyle =
    !isFitMode && naturalSize
      ? {
          width: `${Math.round((naturalSize.width * zoomPercent) / 100)}px`,
          height: "auto",
        }
      : undefined;

  return (
    <VStack
      ref={rootRef}
      data-vexel-preview-stage=""
      height="100%"
      width="100%"
      gap={0}
      onContextMenu={(event) => {
        if (!mediaSource.allowDownload) {
          event.preventDefault();
        }
      }}
    >
      <VStack
        ref={setViewportEl}
        data-vexel-preview-scroll=""
        height="100%"
        width="100%"
        isScrollable
      >
        {!isLoaded && <PreviewLoadingBar label="Loading image…" placement="top" />}
        <Center
          data-vexel-preview-image-stage=""
          data-zoomed={!isFitMode ? "true" : "false"}
          axis="both"
          minHeight="100%"
          width="100%"
          padding={6}
        >
          <img
            data-vexel-preview-image=""
            data-loaded={isLoaded ? "true" : "false"}
            data-zoomed={!isFitMode ? "true" : "false"}
            src={src}
            alt={node.name}
            draggable={false}
            style={zoomedStyle}
            onLoad={(event) => {
              const img = event.currentTarget;
              const dims = { width: img.naturalWidth, height: img.naturalHeight };
              setNaturalSize(dims);
              const fit = computeFitPercent(dims.width, dims.height);
              setZoomPercent(fit);
              setZoomInput(`${fit}%`);
              setIsLoaded(true);
            }}
            onError={() => {
              setIsLoaded(true);
              setHasError(true);
            }}
          />
        </Center>
      </VStack>

      <Card
        data-vexel-preview-controls=""
        data-vexel-image-dock=""
        variant="default"
        elevation="med"
        padding={1.5}
      >
        <HStack vAlign="center" gap={2}>
          <HStack vAlign="center" gap={1}>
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
                width={66}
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
              placement="above"
              alignment="center"
              menuWidth={128}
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
          </HStack>

          <VStack data-vexel-dock-divider="" aria-hidden="true" />

          <HStack vAlign="center" gap={1}>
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
      </Card>
    </VStack>
  );
}

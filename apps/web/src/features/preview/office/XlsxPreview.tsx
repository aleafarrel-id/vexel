import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { XlsxSheetViewer, XlsxWorkbook } from "@silurus/ooxml/xlsx";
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
import {
  OFFICE_ZOOM_PRESETS,
  clampOfficeZoom,
  fetchOfficeBytesWithProgress,
  formatOfficePreviewError,
} from "./office-fetch";

const MIN_ZOOM_PERCENT = 50;
const MAX_ZOOM_PERCENT = 250;
const ZOOM_STEP_PERCENT = 15;

interface VisibleSheetEntry {
  readonly index: number;
  readonly name: string;
}

/**
 * Read-only Excel (.xlsx) workbook viewer powered by `@silurus/ooxml/xlsx`:
 * - Streams via same-origin `?proxy=1` with a 32 MiB client preview cap.
 * - Renders virtualized spreadsheet grids on HTML5 Canvas with native cell selection,
 *   keyboard navigation, Ctrl/Cmd+C clipboard copy, frozen panes, and resizable headers.
 * - Exposes Astryx zoom controls, fullscreen toggle, and a bottom worksheet tab bar.
 */
export function XlsxPreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const contentUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const [workbook, setWorkbook] = useState<XlsxWorkbook | null>(null);
  const [visibleSheets, setVisibleSheets] = useState<readonly VisibleSheetEntry[]>([]);
  const [activeSheetIndex, setActiveSheetIndex] = useState(0);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [zoomInput, setZoomInput] = useState("100%");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [loadStageLabel, setLoadStageLabel] = useState("Loading spreadsheet…");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  const [sheetHostEl, setSheetHostEl] = useState<HTMLElement | null>(null);
  const viewerRef = useRef<Omit<XlsxSheetViewer, "load"> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let loadedWorkbook: XlsxWorkbook | null = null;

    setIsLoading(true);
    setLoadPercent(null);
    setLoadStageLabel("Loading spreadsheet…");
    setErrorMessage(null);
    setWorkbook(null);
    setVisibleSheets([]);
    setActiveSheetIndex(0);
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
            setLoadStageLabel("Preparing workbook…");
          }
        }
      },
      "spreadsheet",
      contentUrl,
    )
      .then(async (buffer) => {
        if (controller.signal.aborted) return;
        const wb = await XlsxWorkbook.load(buffer, { mode: "worker" });
        if (controller.signal.aborted) {
          wb.destroy();
          return;
        }
        loadedWorkbook = wb;

        const sheets: VisibleSheetEntry[] = [];
        for (let i = 0; i < wb.sheetCount; i += 1) {
          if (!wb.isHidden(i)) {
            sheets.push({ index: i, name: wb.sheetNames[i] ?? `Sheet ${i + 1}` });
          }
        }
        // If all sheets are marked hidden, still surface the first sheet so preview isn't blank.
        if (sheets.length === 0 && wb.sheetCount > 0) {
          sheets.push({ index: 0, name: wb.sheetNames[0] ?? "Sheet 1" });
        }

        setWorkbook(wb);
        setVisibleSheets(sheets);
        setActiveSheetIndex(sheets[0]?.index ?? 0);
        setIsLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMessage(formatOfficePreviewError(err, "spreadsheet"));
        setIsLoading(false);
      });

    return () => {
      controller.abort();
      if (viewerRef.current) {
        viewerRef.current.destroy();
        viewerRef.current = null;
      }
      if (loadedWorkbook) {
        loadedWorkbook.destroy();
        loadedWorkbook = null;
      }
    };
  }, [contentUrl, node.id, node.size]);

  useEffect(() => {
    if (!workbook || !sheetHostEl) return;

    let cancelled = false;

    // Create the canvas imperatively so XlsxSheetViewer's DOM wrapper never clashes
    // with React's child reconciliation on unmount.
    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    sheetHostEl.appendChild(canvas);

    const viewer = XlsxSheetViewer.fromWorkbook(canvas, workbook, {
      showScrollbars: true,
      resizable: true,
      enableHyperlinks: true,
      hiddenSheetMode: "skip",
      zoomMin: MIN_ZOOM_PERCENT / 100,
      zoomMax: MAX_ZOOM_PERCENT / 100,
      onSheetChange: (index) => {
        setActiveSheetIndex(index);
      },
      onScaleChange: (scale) => {
        const pct = clampOfficeZoom(scale * 100, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
        setZoomPercent(pct);
        setZoomInput(`${pct}%`);
      },
      onError: (err) => {
        if (!cancelled) {
          setErrorMessage(formatOfficePreviewError(err, "spreadsheet"));
        }
      },
    });
    viewerRef.current = viewer;

    const initialPct = clampOfficeZoom(viewer.getScale() * 100, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    setZoomPercent(initialPct);
    setZoomInput(`${initialPct}%`);

    // XlsxSheetViewer.fromWorkbook() borrows an already-loaded workbook without
    // auto-activating a sheet, so navigate immediately to the first visible sheet.
    let initialSheetIndex = 0;
    for (let i = 0; i < workbook.sheetCount; i += 1) {
      if (!workbook.isHidden(i)) {
        initialSheetIndex = i;
        break;
      }
    }
    if (workbook.sheetCount > 0) {
      void viewer.goToSheet(initialSheetIndex).catch((err) => {
        if (!cancelled) {
          setErrorMessage(formatOfficePreviewError(err, "spreadsheet"));
        }
      });
    }

    return () => {
      cancelled = true;
      if (viewerRef.current === viewer) {
        viewerRef.current = null;
        viewer.destroy();
      }
      canvas.remove();
    };
  }, [sheetHostEl, workbook]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      void viewerRef.current?.relayout();
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const isCompactToolbar = useMediaQuery("(max-width: 639px)");

  const applyZoomPercent = useCallback((next: number) => {
    const clamped = clampOfficeZoom(next, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    setZoomPercent(clamped);
    setZoomInput(`${clamped}%`);
    viewerRef.current?.setScale(clamped / 100);
  }, []);

  const handleFitToWidth = useCallback(() => {
    viewerRef.current?.fitWidth();
  }, []);

  const handleSelectSheet = useCallback((sheetIndex: number) => {
    setActiveSheetIndex(sheetIndex);
    void viewerRef.current?.goToSheet(sheetIndex);
  }, []);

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
      { label: "Fit to width", onClick: handleFitToWidth },
      { type: "divider" },
      ...OFFICE_ZOOM_PRESETS.filter((preset) => preset <= MAX_ZOOM_PERCENT).map((preset) => ({
        label: `${preset}%`,
        onClick: () => applyZoomPercent(preset),
      })),
    ],
    [applyZoomPercent, handleFitToWidth],
  );

  const activeSheetName =
    visibleSheets.find((sheet) => sheet.index === activeSheetIndex)?.name ??
    visibleSheets[0]?.name ??
    "Sheet 1";

  if (isLoading) {
    return <PreviewLoadingBar label={loadStageLabel} percent={loadPercent} placement="center" />;
  }

  if (errorMessage || !workbook) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to preview spreadsheet"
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
        <HStack data-vexel-xlsx-sheet-title="" vAlign="center" gap={2} wrap="nowrap">
          <Text type="label" size="sm" maxLines={1}>
            {activeSheetName}
          </Text>
          {!isCompactToolbar && visibleSheets.length > 1 && (
            <Text type="supporting" size="xsm" hasTabularNumbers>
              {visibleSheets.length} sheets
            </Text>
          )}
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
            label="Fit to width"
            tooltip={dt("Fit to width")}
            icon={<Icon icon={FitPageIcon} size="sm" />}
            onClick={handleFitToWidth}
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

      <VStack ref={setSheetHostEl} data-vexel-office-sheet-host="" gap={0} />

      {visibleSheets.length > 0 && (
        <HStack
          data-vexel-office-sheetbar=""
          vAlign="center"
          gap={1}
          paddingInline={3}
          paddingBlock={1.5}
          role="tablist"
          aria-label="Worksheets"
        >
          {visibleSheets.map((sheet) => {
            const isActive = sheet.index === activeSheetIndex;
            return (
              <Button
                key={sheet.index}
                role="tab"
                aria-selected={isActive}
                variant={isActive ? "secondary" : "ghost"}
                size="sm"
                label={sheet.name}
                data-vexel-office-sheet-tab=""
                data-active={isActive ? "true" : undefined}
                onClick={() => handleSelectSheet(sheet.index)}
              />
            );
          })}
        </HStack>
      )}
    </VStack>
  );
}

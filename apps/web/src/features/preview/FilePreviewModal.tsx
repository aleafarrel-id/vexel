import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { type NodeDto, formatBytes } from "@vexel/shared/core";
import {
  Suspense,
  type TouchEvent,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileTypeIcon } from "../../components/FileTypeIcon";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, DownloadIcon } from "../../lib/icons";
import { useNodeMediaSource } from "../../lib/media-source";
import { useDesktopTooltip } from "../../lib/use-desktop-tooltip";
import { useDialogAutoFocus } from "../../lib/use-dialog-auto-focus";
import { triggerBrowserFileDownload } from "../drive/downloads/trigger-download";
import { formatNodeDate } from "../drive/layout/drive-destinations";
import "../../styles/features/file-preview.css";
import { PreviewLoadingBar } from "./PreviewLoadingBar";
import { resolvePreviewKind } from "./preview-kind";

const LazyImagePreview = lazy(() =>
  import("./image/ImagePreview").then((mod) => ({ default: mod.ImagePreview })),
);
const LazyTextPreview = lazy(() =>
  import("./text/TextPreview").then((mod) => ({ default: mod.TextPreview })),
);
const LazyPdfPreview = lazy(() =>
  import("./pdf/PdfPreview").then((mod) => ({ default: mod.PdfPreview })),
);
const LazyDocxPreview = lazy(() =>
  import("./office/DocxPreview").then((mod) => ({ default: mod.DocxPreview })),
);
const LazyXlsxPreview = lazy(() =>
  import("./office/XlsxPreview").then((mod) => ({ default: mod.XlsxPreview })),
);
const LazyPptxPreview = lazy(() =>
  import("./office/PptxPreview").then((mod) => ({ default: mod.PptxPreview })),
);
const LazyVideoPreview = lazy(() =>
  import("./media/VideoPreview").then((mod) => ({ default: mod.VideoPreview })),
);
const LazyAudioPreview = lazy(() =>
  import("./media/AudioPreview").then((mod) => ({ default: mod.AudioPreview })),
);
const LazyArchivePreview = lazy(() =>
  import("./archive/ArchivePreview").then((mod) => ({ default: mod.ArchivePreview })),
);

export interface FilePreviewModalProps {
  readonly node: NodeDto | null;
  readonly siblingFiles: readonly NodeDto[];
  readonly onSelectNode: (node: NodeDto) => void;
  readonly onClose: () => void;
}

/**
 * Fullscreen Astryx preview dialog supporting raster images, Mozilla PDF.js,
 * streaming HTML5 video/audio, escaped plain text/code, and clean binary fallback.
 */
export function FilePreviewModal({
  node,
  siblingFiles,
  onSelectNode,
  onClose,
}: FilePreviewModalProps) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const isCompactHeader = useMediaQuery("(max-width: 639px)");
  const [latchedNode, setLatchedNode] = useState<NodeDto | null>(null);
  const shellRef = useDialogAutoFocus<HTMLDivElement>(node !== null);
  const previewBodyRef = useRef<HTMLDivElement | null>(null);
  const prevSwipeRef = useRef<HTMLDivElement | null>(null);
  const nextSwipeRef = useRef<HTMLDivElement | null>(null);
  const swipeStateRef = useRef<{
    readonly x: number;
    readonly y: number;
    readonly blocked: boolean;
    direction: "pending" | "horizontal" | "vertical";
    lastDx: number;
    lastDy: number;
  } | null>(null);

  useEffect(() => {
    if (node) {
      setLatchedNode(node);
      return;
    }
    // Pause playing media immediately while keeping content visible during the 160ms close fade.
    const mediaEls = shellRef.current?.querySelectorAll<HTMLMediaElement>("audio, video");
    if (mediaEls) {
      for (const media of mediaEls) {
        if (!media.paused) media.pause();
      }
    }
    const timer = window.setTimeout(() => {
      setLatchedNode(null);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [node, shellRef]);

  const activeNode = node ?? latchedNode;

  const currentIndex = useMemo(
    () => (activeNode ? siblingFiles.findIndex((item) => item.id === activeNode.id) : -1),
    [activeNode, siblingFiles],
  );
  const prevFile = currentIndex > 0 ? siblingFiles[currentIndex - 1] : null;
  const nextFile =
    currentIndex >= 0 && currentIndex < siblingFiles.length - 1
      ? siblingFiles[currentIndex + 1]
      : null;

  const previewKind = activeNode
    ? resolvePreviewKind(activeNode.name, activeNode.mimeType)
    : "unsupported";
  const showEdgeNav = previewKind === "image";

  const imageSiblingFiles = useMemo(
    () => siblingFiles.filter((item) => resolvePreviewKind(item.name, item.mimeType) === "image"),
    [siblingFiles],
  );
  const currentImageIndex = useMemo(
    () => (activeNode ? imageSiblingFiles.findIndex((item) => item.id === activeNode.id) : -1),
    [activeNode, imageSiblingFiles],
  );
  const prevImage = currentImageIndex > 0 ? imageSiblingFiles[currentImageIndex - 1] : null;
  const nextImage =
    currentImageIndex >= 0 && currentImageIndex < imageSiblingFiles.length - 1
      ? imageSiblingFiles[currentImageIndex + 1]
      : null;

  const resetSwipeVisuals = useCallback(() => {
    if (previewBodyRef.current) {
      delete previewBodyRef.current.dataset.swiping;
    }
    for (const edge of [prevSwipeRef.current, nextSwipeRef.current]) {
      if (!edge) continue;
      delete edge.dataset.swiping;
      delete edge.dataset.ready;
      edge.style.transform = "";
      edge.style.opacity = "";
    }
  }, []);

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLElement>) => {
      if (event.touches.length !== 1 || !showEdgeNav || imageSiblingFiles.length <= 1) {
        swipeStateRef.current = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) {
        swipeStateRef.current = null;
        return;
      }
      // Leave a 24px OS edge-gesture margin so horizontal image swipes never fight
      // iOS Safari swipe-back or Android edge-back gestures.
      if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) {
        swipeStateRef.current = null;
        return;
      }
      const target = event.target as HTMLElement | null;
      const isZoomedImage = Boolean(target?.closest('[data-zoomed="true"]'));
      swipeStateRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        blocked: isZoomedImage,
        direction: "pending",
        lastDx: 0,
        lastDy: 0,
      };
    },
    [imageSiblingFiles.length, showEdgeNav],
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent<HTMLElement>) => {
      const state = swipeStateRef.current;
      if (!state || state.blocked || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;

      const dx = touch.clientX - state.x;
      const dy = touch.clientY - state.y;
      state.lastDx = dx;
      state.lastDy = dy;

      if (state.direction === "pending") {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dy) > Math.abs(dx) * 0.9) {
          state.direction = "vertical";
          resetSwipeVisuals();
          return;
        }
        state.direction = "horizontal";
      }

      if (state.direction !== "horizontal") return;

      const hasTarget = dx > 0 ? Boolean(prevImage) : Boolean(nextImage);
      const activeEdge = dx > 0 ? prevSwipeRef.current : nextSwipeRef.current;
      const inactiveEdge = dx > 0 ? nextSwipeRef.current : prevSwipeRef.current;
      if (inactiveEdge) {
        delete inactiveEdge.dataset.swiping;
        delete inactiveEdge.dataset.ready;
        inactiveEdge.style.transform = "";
        inactiveEdge.style.opacity = "";
      }
      if (activeEdge && hasTarget) {
        const absDx = Math.abs(dx);
        const progress = Math.min(1, absDx / 56);
        const scaleX = 0.35 + Math.min(0.85, (absDx / 56) * 0.65);
        if (previewBodyRef.current) {
          previewBodyRef.current.dataset.swiping = "true";
        }
        activeEdge.dataset.swiping = "true";
        activeEdge.dataset.ready = absDx >= 56 ? "true" : "false";
        activeEdge.style.transform = `translateY(-50%) scaleX(${scaleX.toFixed(2)})`;
        activeEdge.style.opacity = (0.45 + progress * 0.55).toFixed(2);
      } else if (activeEdge) {
        if (previewBodyRef.current) {
          delete previewBodyRef.current.dataset.swiping;
        }
        delete activeEdge.dataset.swiping;
        delete activeEdge.dataset.ready;
        activeEdge.style.transform = "";
        activeEdge.style.opacity = "";
      }
    },
    [nextImage, prevImage, resetSwipeVisuals],
  );

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLElement>) => {
      const state = swipeStateRef.current;
      swipeStateRef.current = null;
      resetSwipeVisuals();
      if (!state || state.blocked || state.direction !== "horizontal") return;
      const touch = event.changedTouches[0];
      const dx = touch ? touch.clientX - state.x : state.lastDx;
      const dy = touch ? touch.clientY - state.y : state.lastDy;
      if (Math.abs(dx) < 56 || Math.abs(dy) > Math.abs(dx) * 0.75) {
        return;
      }
      if (dx > 0 && prevImage) {
        onSelectNode(prevImage);
      } else if (dx < 0 && nextImage) {
        onSelectNode(nextImage);
      }
    },
    [nextImage, onSelectNode, prevImage, resetSwipeVisuals],
  );

  useEffect(() => {
    if (!node) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || previewKind === "xlsx") {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable ||
        Boolean(target?.closest('[role="slider"]'))
      ) {
        return;
      }
      if (event.key === "ArrowLeft" && prevFile) {
        event.preventDefault();
        onSelectNode(prevFile);
      } else if (event.key === "ArrowRight" && nextFile) {
        event.preventDefault();
        onSelectNode(nextFile);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [nextFile, node, onSelectNode, prevFile, previewKind]);

  return (
    <Dialog
      isOpen={node !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="fullscreen"
      purpose="info"
      padding={0}
      aria-label={activeNode ? `Preview ${activeNode.name}` : "File preview"}
    >
      {activeNode && (
        <VStack
          ref={shellRef}
          tabIndex={-1}
          data-vexel-preview-shell=""
          height="100%"
          width="100%"
          gap={0}
        >
          <output data-vexel-sr-only="" aria-live="polite" aria-atomic="true">
            {siblingFiles.length > 1
              ? `Previewing ${activeNode.name}, file ${currentIndex + 1} of ${siblingFiles.length}`
              : `Previewing ${activeNode.name}`}
          </output>
          <HStack
            data-vexel-preview-header=""
            hAlign="between"
            vAlign="center"
            wrap="nowrap"
            paddingInline={isCompactHeader ? 3 : 4}
            paddingBlock={3}
            gap={isCompactHeader ? 2 : 3}
          >
            <HStack vAlign="center" gap={2} wrap="nowrap" data-vexel-preview-title="">
              <FileTypeIcon fileName={activeNode.name} mimeType={activeNode.mimeType} size="sm" />
              <VStack gap={0} data-vexel-preview-meta="">
                <Text type="label" maxLines={1}>
                  {activeNode.name}
                </Text>
                <Text type="supporting" size="xsm" hasTabularNumbers maxLines={1}>
                  {formatBytes(activeNode.size)} · {formatNodeDate(activeNode.updatedAt)}
                </Text>
              </VStack>
            </HStack>

            <HStack
              data-vexel-preview-actions=""
              vAlign="center"
              gap={isCompactHeader ? 1 : 1.5}
              wrap="nowrap"
            >
              {siblingFiles.length > 1 && (
                <HStack data-vexel-preview-pager="" vAlign="center" gap={0.5} wrap="nowrap">
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    label="Previous file"
                    tooltip={dt("Previous file")}
                    isDisabled={!prevFile}
                    icon={<Icon icon={ChevronLeftIcon} size="sm" />}
                    onClick={() => {
                      if (prevFile) onSelectNode(prevFile);
                    }}
                  />
                  <Text
                    data-vexel-preview-counter=""
                    type="supporting"
                    size={isCompactHeader ? "xsm" : "sm"}
                    hasTabularNumbers
                  >
                    {currentIndex + 1} / {siblingFiles.length}
                  </Text>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    label="Next file"
                    tooltip={dt("Next file")}
                    isDisabled={!nextFile}
                    icon={<Icon icon={ChevronRightIcon} size="sm" />}
                    onClick={() => {
                      if (nextFile) onSelectNode(nextFile);
                    }}
                  />
                </HStack>
              )}

              {mediaSource.allowDownload && (
                <Button
                  variant="secondary"
                  size="sm"
                  isIconOnly={isCompactHeader}
                  label="Download"
                  tooltip={dt(isCompactHeader ? "Download" : undefined)}
                  icon={<Icon icon={DownloadIcon} size="sm" />}
                  onClick={() =>
                    triggerBrowserFileDownload(mediaSource.getDownloadUrl(activeNode.id))
                  }
                />
              )}
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label="Close preview"
                tooltip={dt("Close")}
                icon={<Icon icon={CloseIcon} size="md" />}
                onClick={onClose}
              />
            </HStack>
          </HStack>

          <VStack
            ref={previewBodyRef}
            data-vexel-preview-body=""
            width="100%"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
          >
            {showEdgeNav && prevImage && (
              <VStack
                ref={prevSwipeRef}
                data-vexel-preview-swipe-edge="prev"
                hAlign="center"
                vAlign="center"
                aria-hidden="true"
              >
                <svg data-vexel-swipe-notch="" viewBox="0 0 40 160" fill="none" aria-hidden="true">
                  <path
                    d="M0,0 C0,36 36,48 36,80 C36,112 0,124 0,160 Z"
                    fill="currentColor"
                    stroke="var(--color-border)"
                    strokeWidth="1.25"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                <VStack data-vexel-swipe-chevron="" hAlign="center" vAlign="center">
                  <Icon icon={ChevronLeftIcon} size="md" />
                </VStack>
              </VStack>
            )}
            {showEdgeNav && nextImage && (
              <VStack
                ref={nextSwipeRef}
                data-vexel-preview-swipe-edge="next"
                hAlign="center"
                vAlign="center"
                aria-hidden="true"
              >
                <svg data-vexel-swipe-notch="" viewBox="0 0 40 160" fill="none" aria-hidden="true">
                  <path
                    d="M40,0 C40,36 4,48 4,80 C4,112 40,124 40,160 Z"
                    fill="currentColor"
                    stroke="var(--color-border)"
                    strokeWidth="1.25"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                <VStack data-vexel-swipe-chevron="" hAlign="center" vAlign="center">
                  <Icon icon={ChevronRightIcon} size="md" />
                </VStack>
              </VStack>
            )}
            {showEdgeNav && prevImage && (
              <VStack data-vexel-preview-edge="prev" hAlign="start" vAlign="center">
                <Button
                  data-vexel-preview-edge-btn=""
                  variant="secondary"
                  size="lg"
                  isIconOnly
                  label="Previous image"
                  tooltip={dt("Previous image")}
                  icon={<Icon icon={ChevronLeftIcon} size="md" />}
                  onClick={() => onSelectNode(prevImage)}
                />
              </VStack>
            )}
            {showEdgeNav && nextImage && (
              <VStack data-vexel-preview-edge="next" hAlign="end" vAlign="center">
                <Button
                  data-vexel-preview-edge-btn=""
                  variant="secondary"
                  size="lg"
                  isIconOnly
                  label="Next image"
                  tooltip={dt("Next image")}
                  icon={<Icon icon={ChevronRightIcon} size="md" />}
                  onClick={() => onSelectNode(nextImage)}
                />
              </VStack>
            )}
            {previewKind === "image" && (
              <Suspense fallback={<PreviewLoadingBar label="Loading image…" placement="center" />}>
                <LazyImagePreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "pdf" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Preparing document…" placement="center" />}
              >
                <LazyPdfPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "docx" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Preparing document…" placement="center" />}
              >
                <LazyDocxPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "xlsx" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Preparing spreadsheet…" placement="center" />}
              >
                <LazyXlsxPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "pptx" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Preparing presentation…" placement="center" />}
              >
                <LazyPptxPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "video" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Loading video player…" placement="center" />}
              >
                <LazyVideoPreview key={activeNode.id} node={activeNode} isActive={node !== null} />
              </Suspense>
            )}
            {previewKind === "audio" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Loading audio player…" placement="center" />}
              >
                <LazyAudioPreview key={activeNode.id} node={activeNode} isActive={node !== null} />
              </Suspense>
            )}
            {previewKind === "text" && (
              <Suspense fallback={<PreviewLoadingBar label="Loading file…" placement="center" />}>
                <LazyTextPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "archive" && (
              <Suspense
                fallback={
                  <PreviewLoadingBar label="Reading archive contents…" placement="center" />
                }
              >
                <LazyArchivePreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "unsupported" && (
              <Center axis="both" height="100%" width="100%" padding={6}>
                <Card data-vexel-preview-card="" variant="default" padding={6} width={400}>
                  <VStack hAlign="center" gap={4} width="100%">
                    <FileTypeIcon
                      fileName={activeNode.name}
                      mimeType={activeNode.mimeType}
                      size="lg"
                    />
                    <VStack data-vexel-truncate-wrap="" hAlign="center" gap={1} width="100%">
                      <Text type="label" display="block" justify="center" maxLines={1}>
                        {activeNode.name}
                      </Text>
                      <Text type="supporting" display="block" justify="center">
                        Preview isn&apos;t available for this file type.
                      </Text>
                    </VStack>
                    {mediaSource.allowDownload && (
                      <Button
                        variant="primary"
                        label="Download"
                        icon={<Icon icon={DownloadIcon} size="sm" />}
                        onClick={() =>
                          triggerBrowserFileDownload(mediaSource.getDownloadUrl(activeNode.id))
                        }
                      />
                    )}
                  </VStack>
                </Card>
              </Center>
            )}
          </VStack>
        </VStack>
      )}
    </Dialog>
  );
}

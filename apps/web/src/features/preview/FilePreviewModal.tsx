import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { type NodeDto, formatBytes } from "@vexel/shared/core";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { FileTypeIcon } from "../../components/FileTypeIcon";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, DownloadIcon } from "../../lib/icons";
import { useNodeMediaSource } from "../../lib/media-source";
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
  const isCompactHeader = useMediaQuery("(max-width: 639px)");
  const [latchedNode, setLatchedNode] = useState<NodeDto | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);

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
  }, [node]);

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

  useEffect(() => {
    if (!node) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || previewKind === "xlsx") {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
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
        <VStack ref={shellRef} data-vexel-preview-shell="" height="100%" width="100%" gap={0}>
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
                    tooltip="Previous file"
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
                    tooltip="Next file"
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
                  tooltip={isCompactHeader ? "Download" : undefined}
                  icon={<Icon icon={DownloadIcon} size="sm" />}
                  href={mediaSource.getDownloadUrl(activeNode.id)}
                />
              )}
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label="Close preview"
                tooltip="Close"
                icon={<Icon icon={CloseIcon} size="md" />}
                onClick={onClose}
              />
            </HStack>
          </HStack>

          <VStack data-vexel-preview-body="" width="100%">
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
                <LazyVideoPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "audio" && (
              <Suspense
                fallback={<PreviewLoadingBar label="Loading audio player…" placement="center" />}
              >
                <LazyAudioPreview key={activeNode.id} node={activeNode} />
              </Suspense>
            )}
            {previewKind === "text" && (
              <Suspense fallback={<PreviewLoadingBar label="Loading file…" placement="center" />}>
                <LazyTextPreview key={activeNode.id} node={activeNode} />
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
                        href={mediaSource.getDownloadUrl(activeNode.id)}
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

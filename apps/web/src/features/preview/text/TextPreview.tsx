import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { type NodeDto, formatBytes } from "@vexel/shared/core";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyTextToClipboard } from "../../../lib/clipboard";
import {
  CheckCircleIcon,
  CloseIcon,
  CopyIcon,
  DetailsPaneIcon,
  DownloadIcon,
  ErrorCircleIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useAppToast } from "../../../lib/toast";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { PreviewLoadingBar } from "../PreviewLoadingBar";
import { isMarkdownFile } from "./markdown-safety";
import { highlightCode, resolvePrismLanguage } from "./prism-highlighter";

const MarkdownRenderedPane = lazy(() => import("./MarkdownRenderedPane"));

const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024; // 1 MiB cap for responsive rendering

async function fetchBoundedText(
  contentUrl: string,
  fileSize: number,
  signal: AbortSignal,
): Promise<string> {
  if (fileSize === 0) {
    return "";
  }
  // Always stream same-origin via ?proxy=1 so JS fetch() never triggers R2/S3 CORS errors
  // when credentials: "include" follows a 302 redirect.
  const res = await fetch(contentUrl, {
    credentials: "include",
    headers:
      fileSize > MAX_TEXT_PREVIEW_BYTES
        ? { Range: `bytes=0-${MAX_TEXT_PREVIEW_BYTES - 1}` }
        : undefined,
    signal,
  });
  if (!res.ok) {
    throw new Error("Unable to load file content.");
  }
  if (!res.body) {
    return (await res.text()).slice(0, MAX_TEXT_PREVIEW_BYTES);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_TEXT_PREVIEW_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = MAX_TEXT_PREVIEW_BYTES - total;
      if (value.byteLength >= remaining) {
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/**
 * Renders plain text, Markdown, JSON, SVG/HTML source, and code files strictly
 * as escaped text inside `<pre><code>` (zero live HTML/SVG execution).
 */
export function TextPreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const showToast = useAppToast();
  const dt = useDesktopTooltip();
  const isCompact = useMediaQuery("(max-width: 639px)");
  const [content, setContent] = useState<string>("");
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null);
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);
  const [hasOpenedMarkdownPreview, setHasOpenedMarkdownPreview] = useState(false);
  const [copiedJustNow, setCopiedJustNow] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const isTruncated = node.size > MAX_TEXT_PREVIEW_BYTES;
  const contentUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const isMarkdown = useMemo(
    () => isMarkdownFile(node.name, node.mimeType),
    [node.mimeType, node.name],
  );
  const prismLanguage = useMemo(
    () => resolvePrismLanguage(node.name, node.mimeType),
    [node.mimeType, node.name],
  );
  const lineCount = useMemo(
    () => (content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length),
    [content],
  );

  const clearCopiedTimer = useCallback(() => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearCopiedTimer, [clearCopiedTimer]);

  const handleCopyContent = useCallback(async () => {
    if (content.length === 0) return;
    const ok = await copyTextToClipboard(content);
    if (ok) {
      setCopiedJustNow(true);
      clearCopiedTimer();
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedJustNow(false);
        copiedTimerRef.current = null;
      }, 1800);
      showToast({
        title: isTruncated ? "Preview text copied" : "Copied to clipboard",
        description: isTruncated
          ? `Copied the first ${formatBytes(MAX_TEXT_PREVIEW_BYTES)} shown in preview.`
          : undefined,
        uniqueID: "text-preview-copied",
      });
    } else {
      showToast({
        type: "error",
        title: "Could not copy text",
        description: "Select the text manually to copy it.",
        uniqueID: "text-preview-copy-failed",
      });
    }
  }, [clearCopiedTimer, content, isTruncated, showToast]);

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    setErrorMessage(null);
    setShowMarkdownPreview(false);
    setHasOpenedMarkdownPreview(false);
    setCopiedJustNow(false);
    clearCopiedTimer();

    void fetchBoundedText(contentUrl, node.size, controller.signal)
      .then((text) => {
        if (controller.signal.aborted) return;
        setContent(text);
        setIsLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMessage(err instanceof Error ? err.message : "Unable to load preview.");
        setIsLoading(false);
      });

    return () => controller.abort();
  }, [clearCopiedTimer, contentUrl, node.size]);

  useEffect(() => {
    setHighlightedHtml(null);
    if (isLoading || errorMessage || !prismLanguage || content.length === 0) {
      return;
    }
    let cancelled = false;
    void highlightCode(content, prismLanguage)
      .then((html) => {
        if (!cancelled) {
          setHighlightedHtml(html);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHighlightedHtml(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [content, errorMessage, isLoading, prismLanguage]);

  if (isLoading) {
    return <PreviewLoadingBar label="Loading file…" placement="center" />;
  }

  if (errorMessage) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to preview file"
          description={errorMessage}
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
      data-vexel-text-preview-wrap=""
      height="100%"
      width="100%"
      padding={isCompact ? 3 : 6}
      gap={3}
    >
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
        {isTruncated ? (
          <Text type="supporting" size="xsm" hasTabularNumbers>
            Showing the first {formatBytes(MAX_TEXT_PREVIEW_BYTES)} of {formatBytes(node.size)}.
          </Text>
        ) : content.length === 0 ? (
          <Text type="supporting" size="xsm">
            Empty file
          </Text>
        ) : (
          <Text type="supporting" size="xsm" hasTabularNumbers>
            {isMarkdown
              ? `Markdown · ${lineCount.toLocaleString()} ${lineCount === 1 ? "line" : "lines"}`
              : `${lineCount.toLocaleString()} ${lineCount === 1 ? "line" : "lines"}`}
          </Text>
        )}
        <HStack vAlign="center" gap={2}>
          {isTruncated && mediaSource.allowDownload && (
            <Button
              variant="secondary"
              size="sm"
              label="Download full file"
              icon={<Icon icon={DownloadIcon} size="sm" />}
              href={mediaSource.getDownloadUrl(node.id)}
            />
          )}
          <Button
            variant="secondary"
            size="sm"
            label={copiedJustNow ? "Copied" : "Copy"}
            icon={<Icon icon={copiedJustNow ? CheckCircleIcon : CopyIcon} size="sm" />}
            isDisabled={content.length === 0}
            onClick={() => void handleCopyContent()}
          />
          {isMarkdown && (
            <Button
              variant={showMarkdownPreview ? "secondary" : "ghost"}
              size="sm"
              label={showMarkdownPreview ? "Hide preview" : "Preview"}
              icon={<Icon icon={DetailsPaneIcon} size="sm" />}
              onClick={() => {
                setHasOpenedMarkdownPreview(true);
                setShowMarkdownPreview((v) => !v);
              }}
            />
          )}
        </HStack>
      </HStack>
      <HStack data-vexel-text-split="" width="100%" gap={0}>
        <Card data-vexel-text-preview-card="" variant="default" padding={0} width="100%">
          <pre data-vexel-text-preview-pre="">
            {highlightedHtml && prismLanguage ? (
              <code
                className={`language-${prismLanguage}`}
                // biome-ignore lint/security/noDangerouslySetInnerHtml: Prism.highlight escapes all source HTML before wrapping tokens.
                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
              />
            ) : (
              <code>{content}</code>
            )}
          </pre>
        </Card>
        {isMarkdown && (
          <VStack
            data-vexel-md-panel=""
            data-open={showMarkdownPreview ? "true" : "false"}
            aria-hidden={!showMarkdownPreview}
            gap={0}
          >
            {hasOpenedMarkdownPreview && (
              <Card data-vexel-md-preview-card="" variant="default" padding={0} width="100%">
                <HStack
                  data-vexel-md-pane-header=""
                  hAlign="between"
                  vAlign="center"
                  paddingInline={isCompact ? 3 : 4}
                  paddingBlock={2}
                  gap={2}
                >
                  <Text type="supporting" size="xsm">
                    Rendered preview
                  </Text>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    label="Close rendered preview"
                    tooltip={dt("Close preview")}
                    icon={<Icon icon={CloseIcon} size="sm" />}
                    onClick={() => setShowMarkdownPreview(false)}
                  />
                </HStack>
                <Suspense
                  fallback={<PreviewLoadingBar label="Loading preview…" placement="center" />}
                >
                  <MarkdownRenderedPane content={content} />
                </Suspense>
              </Card>
            )}
          </VStack>
        )}
      </HStack>
    </VStack>
  );
}

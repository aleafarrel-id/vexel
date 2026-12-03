import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type NodeDto, formatBytes } from "@vexel/shared";
import { useEffect, useState } from "react";
import { DownloadIcon, ErrorCircleIcon } from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { PreviewLoadingBar } from "../PreviewLoadingBar";

const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024; // 1 MiB cap for responsive rendering

async function fetchBoundedText(contentUrl: string, signal: AbortSignal): Promise<string> {
  // Always stream same-origin via ?proxy=1 so JS fetch() never triggers R2/S3 CORS errors
  // when credentials: "include" follows a 302 redirect.
  const res = await fetch(contentUrl, {
    credentials: "include",
    headers: { Range: `bytes=0-${MAX_TEXT_PREVIEW_BYTES - 1}` },
    signal,
  });
  if (!res.ok) {
    throw new Error("Unable to load file content.");
  }
  return await res.text();
}

/**
 * Renders plain text, Markdown, JSON, SVG/HTML source, and code files strictly
 * as escaped text inside `<pre><code>` (zero live HTML/SVG execution).
 */
export function TextPreview({ node }: { readonly node: NodeDto }) {
  const mediaSource = useNodeMediaSource();
  const [content, setContent] = useState<string>("");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isTruncated = node.size > MAX_TEXT_PREVIEW_BYTES;
  const contentUrl = mediaSource.getContentUrl(node.id, { proxy: true });

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    setErrorMessage(null);

    void fetchBoundedText(contentUrl, controller.signal)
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
  }, [contentUrl]);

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
    <VStack data-vexel-text-preview-wrap="" height="100%" width="100%" padding={6} gap={3}>
      {isTruncated && (
        <HStack hAlign="between" vAlign="center" gap={2}>
          <Text type="supporting" hasTabularNumbers>
            Showing the first {formatBytes(MAX_TEXT_PREVIEW_BYTES)} of {formatBytes(node.size)}.
          </Text>
          {mediaSource.allowDownload && (
            <Button
              variant="secondary"
              size="sm"
              label="Download full file"
              icon={<Icon icon={DownloadIcon} size="sm" />}
              href={mediaSource.getDownloadUrl(node.id)}
            />
          )}
        </HStack>
      )}
      <Card data-vexel-text-preview-card="" variant="default" padding={0} width="100%">
        <pre data-vexel-text-preview-pre="">
          <code>{content}</code>
        </pre>
      </Card>
    </VStack>
  );
}

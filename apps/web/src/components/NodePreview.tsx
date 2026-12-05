import { VStack } from "@astryxdesign/core/Stack";
import type { NodeDto } from "@vexel/shared";
import { useEffect, useRef, useState } from "react";
import {
  canExtractVideoThumbnail,
  getCachedVideoThumbnailUrl,
  requestVideoThumbnail,
} from "../features/preview/media/video-thumbnail";
import { useNodeMediaSource } from "../lib/media-source";
import { FileTypeIcon } from "./FileTypeIcon";
import { FolderGlyph } from "./FolderGlyph";

export type NodePreviewItem = Pick<
  NodeDto,
  "id" | "type" | "name" | "mimeType" | "thumbnailStatus" | "deletedAt"
> & {
  readonly updatedAt?: number | undefined;
};

export interface NodePreviewProps {
  readonly node: NodePreviewItem;
  readonly size: "sm" | "lg";
}

/**
 * Renders a folder icon, a live WebP thumbnail when ready, a lazy browser-extracted
 * video poster (which auto-persists to the server as a 400x400 WebP), or a rounded
 * format-specific file icon fallback across both List and Tiles views.
 */
export function NodePreview({ node, size }: NodePreviewProps) {
  const mediaSource = useNodeMediaSource();
  const thumbKey = `${node.id}:${node.thumbnailStatus}`;
  const [failedThumbKey, setFailedThumbKey] = useState<string | null>(null);
  const [videoPosterUrl, setVideoPosterUrl] = useState<string | null>(() =>
    mediaSource.allowVideoThumbnailUpload ? getCachedVideoThumbnailUrl(node.id) : null,
  );
  const [isVisible, setIsVisible] = useState(false);
  const hostRef = useRef<HTMLElement | null>(null);

  const needsVideoPoster =
    mediaSource.allowVideoThumbnailUpload &&
    node.type === "FILE" &&
    node.deletedAt === null &&
    node.thumbnailStatus === "NONE" &&
    videoPosterUrl === null &&
    canExtractVideoThumbnail(node.name, node.mimeType);

  useEffect(() => {
    setVideoPosterUrl(
      mediaSource.allowVideoThumbnailUpload ? getCachedVideoThumbnailUrl(node.id) : null,
    );
  }, [mediaSource.allowVideoThumbnailUpload, node.id]);

  useEffect(() => {
    if (!needsVideoPoster) return;
    const el = hostRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsVisible(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: "160px 0px", threshold: 0.01 },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [needsVideoPoster]);

  useEffect(() => {
    if (!needsVideoPoster || !isVisible) return;
    let cancelled = false;
    void requestVideoThumbnail(node.id).then((url) => {
      if (!cancelled && url) {
        setVideoPosterUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isVisible, needsVideoPoster, node.id]);

  if (node.type === "FOLDER") {
    if (size === "lg") {
      return (
        <VStack data-vexel-tile-icon="" hAlign="center" vAlign="center">
          <FolderGlyph size="lg" label="Folder" />
        </VStack>
      );
    }
    return (
      <VStack gap={0} hAlign="center" vAlign="center">
        <FolderGlyph size="lg" label="Folder" />
      </VStack>
    );
  }

  const showServerThumb = node.thumbnailStatus === "READY" && failedThumbKey !== thumbKey;
  if (showServerThumb) {
    return (
      <img
        data-vexel-node-thumb={size}
        src={mediaSource.getThumbnailUrl(node.id, node.updatedAt)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailedThumbKey(thumbKey)}
      />
    );
  }

  if (videoPosterUrl) {
    return (
      <img
        data-vexel-node-thumb={size}
        src={videoPosterUrl}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setVideoPosterUrl(null)}
      />
    );
  }

  if (size === "lg") {
    return (
      <VStack ref={hostRef} data-vexel-tile-file-icon="" hAlign="center" vAlign="center">
        <FileTypeIcon fileName={node.name} mimeType={node.mimeType} size="lg" />
      </VStack>
    );
  }

  return (
    <VStack ref={hostRef} gap={0} hAlign="center" vAlign="center">
      <FileTypeIcon fileName={node.name} mimeType={node.mimeType} size="sm" />
    </VStack>
  );
}

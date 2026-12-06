import { VStack } from "@astryxdesign/core/Stack";
import { type NodeDto, isVideoThumbnailable } from "@vexel/shared/core";
import { memo, useEffect, useRef, useState } from "react";
import { useNodeMediaSource } from "../lib/media-source";
import { FileTypeIcon } from "./FileTypeIcon";
import { FolderGlyph } from "./FolderGlyph";

export type NodePreviewItem = Pick<
  NodeDto,
  "id" | "type" | "name" | "mimeType" | "thumbnailStatus" | "deletedAt"
> & {
  readonly thumbnailVersion?: string | null | undefined;
  readonly updatedAt?: number | undefined;
};

export interface NodePreviewProps {
  readonly node: NodePreviewItem;
  readonly size: "sm" | "lg";
}

interface NetworkInformationLike {
  readonly saveData?: boolean | undefined;
}

function isDataSaverEnabled(): boolean {
  if (typeof navigator === "undefined") return false;
  const connection = (navigator as Navigator & { readonly connection?: NetworkInformationLike })
    .connection;
  return Boolean(connection?.saveData);
}

// Single shared IntersectionObserver for all un-thumbnailed video nodes across List & Tiles views
// instead of allocating one observer per row/tile on mobile.
const videoVisibilityCallbacks = new Map<Element, () => void>();
let sharedVideoObserver: IntersectionObserver | null = null;

function getSharedVideoObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedVideoObserver) {
    sharedVideoObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = videoVisibilityCallbacks.get(entry.target);
          if (callback) {
            videoVisibilityCallbacks.delete(entry.target);
            sharedVideoObserver?.unobserve(entry.target);
            callback();
          }
        }
      },
      { rootMargin: "160px 0px", threshold: 0.01 },
    );
  }
  return sharedVideoObserver;
}

function observeVideoVisibility(el: Element, onVisible: () => void): () => void {
  const observer = getSharedVideoObserver();
  if (!observer) {
    onVisible();
    return () => undefined;
  }
  videoVisibilityCallbacks.set(el, onVisible);
  observer.observe(el);
  return () => {
    videoVisibilityCallbacks.delete(el);
    observer.unobserve(el);
  };
}

/**
 * Renders a folder icon, a live WebP thumbnail when ready, a lazy browser-extracted
 * video poster (which auto-persists to the server as a 400x400 WebP), or a rounded
 * format-specific file icon fallback across both List and Tiles views.
 */
export const NodePreview = memo(function NodePreview({ node, size }: NodePreviewProps) {
  const mediaSource = useNodeMediaSource();
  const thumbKey = `${node.id}:${node.thumbnailStatus}:${node.thumbnailVersion ?? ""}`;
  const [failedThumbKey, setFailedThumbKey] = useState<string | null>(null);
  const [videoPoster, setVideoPoster] = useState<{
    readonly nodeId: string;
    readonly url: string;
  } | null>(null);
  const [visibleNodeId, setVisibleNodeId] = useState<string | null>(null);
  const hostRef = useRef<HTMLElement | null>(null);

  const videoPosterUrl = videoPoster?.nodeId === node.id ? videoPoster.url : null;
  const isVisible = visibleNodeId === node.id;

  const needsVideoPoster =
    mediaSource.allowVideoThumbnailUpload &&
    node.type === "FILE" &&
    node.deletedAt === null &&
    node.thumbnailStatus === "NONE" &&
    videoPosterUrl === null &&
    !isDataSaverEnabled() &&
    isVideoThumbnailable(node.name, node.mimeType);

  useEffect(() => {
    if (!needsVideoPoster || isVisible) return;
    const el = hostRef.current;
    if (!el) return;
    return observeVideoVisibility(el, () => {
      setVisibleNodeId(node.id);
    });
  }, [isVisible, needsVideoPoster, node.id]);

  useEffect(() => {
    if (!needsVideoPoster || !isVisible) return;
    let cancelled = false;
    void import("../features/preview/media/video-thumbnail")
      .then((mod) => mod.requestVideoThumbnail(node.id))
      .then((url) => {
        if (!cancelled && url) {
          setVideoPoster({ nodeId: node.id, url });
        }
      })
      .catch(() => undefined);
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
        src={mediaSource.getThumbnailUrl(node.id, node.thumbnailVersion ?? undefined)}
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
        onError={() => setVideoPoster(null)}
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
});

import { VStack } from "@astryxdesign/core/Stack";
import {
  MAX_CLIENT_THUMBNAIL_SOURCE_BYTES,
  type NodeDto,
  isVideoThumbnailable,
  resolveDocumentThumbnailKind,
} from "@vexel/shared/core";
import { memo, useEffect, useRef, useState } from "react";
import { useNodeMediaSource } from "../lib/media-source";
import { FileTypeIcon } from "./FileTypeIcon";
import { FolderGlyph } from "./FolderGlyph";

export type NodePreviewItem = Pick<
  NodeDto,
  "id" | "type" | "name" | "mimeType" | "thumbnailStatus" | "deletedAt"
> & {
  readonly size?: number | undefined;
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

// Single shared IntersectionObserver for all un-thumbnailed media/document nodes across
// List & Tiles views instead of allocating one observer per row/tile.
const thumbVisibilityCallbacks = new Map<Element, () => void>();
let sharedThumbObserver: IntersectionObserver | null = null;

function getSharedThumbObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedThumbObserver) {
    sharedThumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = thumbVisibilityCallbacks.get(entry.target);
          if (callback) {
            thumbVisibilityCallbacks.delete(entry.target);
            sharedThumbObserver?.unobserve(entry.target);
            callback();
          }
        }
      },
      { rootMargin: "120px 0px", threshold: 0.01 },
    );
  }
  return sharedThumbObserver;
}

function observeThumbVisibility(el: Element, onVisible: () => void): () => void {
  const observer = getSharedThumbObserver();
  if (!observer) {
    onVisible();
    return () => undefined;
  }
  thumbVisibilityCallbacks.set(el, onVisible);
  observer.observe(el);
  return () => {
    thumbVisibilityCallbacks.delete(el);
    observer.unobserve(el);
  };
}

/**
 * Renders a folder icon, a server-cached WebP thumbnail when ready, a lazy
 * browser-extracted thumbnail (video frame in any view; PDF/DOCX/PPTX/XLSX first
 * page in Tiles/Details views, persisted once to the server as WebP), or a
 * crisp format-specific file icon fallback.
 */
export const NodePreview = memo(function NodePreview({ node, size }: NodePreviewProps) {
  const mediaSource = useNodeMediaSource();
  const thumbKey = `${node.id}:${node.thumbnailStatus}:${node.thumbnailVersion ?? ""}`;
  const [failedThumbKey, setFailedThumbKey] = useState<string | null>(null);
  const [clientPoster, setClientPoster] = useState<{
    readonly nodeId: string;
    readonly url: string;
  } | null>(null);
  const [visibleNodeId, setVisibleNodeId] = useState<string | null>(null);
  const hostRef = useRef<HTMLElement | null>(null);

  const isVideo = isVideoThumbnailable(node.name, node.mimeType);
  const docKind = isVideo ? null : resolveDocumentThumbnailKind(node.name, node.mimeType);
  const clientThumbKind = isVideo ? "video" : docKind;
  const isDocumentThumb = docKind !== null;
  const clientPosterUrl = clientPoster?.nodeId === node.id ? clientPoster.url : null;
  const isVisible = visibleNodeId === node.id;

  // Videos extract lazily in both List and Tiles views; PDF/Office documents extract in
  // `lg` views (Tiles & Details) so tiny 24x24 List icons do not download/parse documents
  // unnecessarily before the user views thumbnails or opens them. Once persisted as READY,
  // List view also displays the cached server WebP automatically.
  const canExtractForSize = isVideo || (isDocumentThumb && size === "lg");
  const isWithinClientSizeLimit =
    isVideo || node.size === undefined || node.size <= MAX_CLIENT_THUMBNAIL_SOURCE_BYTES;

  const needsClientThumbnail =
    mediaSource.allowClientThumbnailUpload &&
    node.type === "FILE" &&
    node.deletedAt === null &&
    node.thumbnailStatus === "NONE" &&
    clientThumbKind !== null &&
    canExtractForSize &&
    isWithinClientSizeLimit &&
    clientPosterUrl === null &&
    !isDataSaverEnabled();

  useEffect(() => {
    if (!needsClientThumbnail || isVisible) return;
    const el = hostRef.current;
    if (!el) return;
    return observeThumbVisibility(el, () => {
      setVisibleNodeId(node.id);
    });
  }, [isVisible, needsClientThumbnail, node.id]);

  useEffect(() => {
    if (!needsClientThumbnail || !isVisible || !clientThumbKind) return;
    const controller = new AbortController();
    void import("../features/preview/client-thumbnail")
      .then((mod) =>
        mod.requestClientThumbnail({
          nodeId: node.id,
          kind: clientThumbKind,
          expectedSize: node.size,
          signal: controller.signal,
        }),
      )
      .then((url) => {
        if (!controller.signal.aborted && url) {
          setClientPoster({ nodeId: node.id, url });
        }
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [clientThumbKind, isVisible, needsClientThumbnail, node.id, node.size]);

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

  // Prefer an already-decoded local session poster over swapping <img> src mid-session to
  // eliminate a 1-frame flicker when React Query patches thumbnailStatus -> READY.
  if (clientPosterUrl) {
    return (
      <img
        data-vexel-node-thumb={size}
        data-vexel-thumb-kind={isDocumentThumb ? "document" : undefined}
        src={clientPosterUrl}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setClientPoster(null)}
      />
    );
  }

  const showServerThumb = node.thumbnailStatus === "READY" && failedThumbKey !== thumbKey;
  if (showServerThumb) {
    return (
      <img
        data-vexel-node-thumb={size}
        data-vexel-thumb-kind={isDocumentThumb ? "document" : undefined}
        src={mediaSource.getThumbnailUrl(node.id, node.thumbnailVersion ?? undefined)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailedThumbKey(thumbKey)}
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

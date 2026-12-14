import { useParams } from "@tanstack/react-router";
import { useMemo } from "react";
import { RoutePendingFallback } from "../../components/RouteFeedback";
import { type NodeMediaSource, NodeMediaSourceProvider } from "../../lib/media-source";
import {
  getPublicShareArchiveExtractUrl,
  getPublicShareArchivePreviewUrl,
  getPublicShareContentUrl,
  getPublicShareDownloadUrl,
  getPublicShareThumbnailUrl,
  usePublicShareInfo,
} from "../../lib/queries/public-share.queries";
import { PublicShareErrorView, PublicSharePasswordGate } from "./PublicShareGate";
import { PublicShareWorkspace } from "./PublicShareWorkspace";

/**
 * Public capability route (`/s/$token`) for viewing or collaborating on shared files and folders.
 */
export function PublicSharePage() {
  const { token } = useParams({ from: "/s/$token" });
  const infoQuery = usePublicShareInfo(token);

  const allowDownload = infoQuery.data?.allowDownload ?? false;
  const mediaSource = useMemo<NodeMediaSource>(
    () => ({
      getContentUrl: (nodeId, options) => getPublicShareContentUrl(token, nodeId, options),
      getDownloadUrl: (nodeId) => getPublicShareDownloadUrl(token, nodeId),
      getThumbnailUrl: (nodeId, version) => getPublicShareThumbnailUrl(token, nodeId, version),
      getArchivePreviewUrl: (nodeId) => getPublicShareArchivePreviewUrl(token, nodeId),
      getArchiveExtractUrl: (nodeId, entryPath) =>
        getPublicShareArchiveExtractUrl(token, nodeId, entryPath),
      allowDownload,
      allowClientThumbnailUpload: false,
    }),
    [allowDownload, token],
  );

  if (infoQuery.isPending) {
    return <RoutePendingFallback />;
  }

  if (infoQuery.error || !infoQuery.data) {
    return (
      <PublicShareErrorView
        error={infoQuery.error}
        onRetry={() => {
          void infoQuery.refetch();
        }}
      />
    );
  }

  const info = infoQuery.data;
  if (info.requiresPassword && !info.isUnlocked) {
    return <PublicSharePasswordGate token={token} info={info} />;
  }

  return (
    <NodeMediaSourceProvider source={mediaSource}>
      <PublicShareWorkspace token={token} info={info} />
    </NodeMediaSourceProvider>
  );
}

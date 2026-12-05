import { type ReactNode, createContext, useContext } from "react";
import {
  getNodeContentUrl,
  getNodeDownloadUrl,
  getNodeThumbnailUrl,
} from "./queries/nodes.queries";

export interface NodeMediaSource {
  readonly getContentUrl: (nodeId: string, options?: { readonly proxy?: boolean }) => string;
  readonly getDownloadUrl: (nodeId: string) => string;
  readonly getThumbnailUrl: (nodeId: string, version?: string | number) => string;
  readonly allowDownload: boolean;
  readonly allowVideoThumbnailUpload: boolean;
}

const DEFAULT_MEDIA_SOURCE: NodeMediaSource = {
  getContentUrl: getNodeContentUrl,
  getDownloadUrl: getNodeDownloadUrl,
  getThumbnailUrl: getNodeThumbnailUrl,
  allowDownload: true,
  allowVideoThumbnailUpload: true,
};

const NodeMediaSourceContext = createContext<NodeMediaSource>(DEFAULT_MEDIA_SOURCE);

export function NodeMediaSourceProvider({
  source,
  children,
}: {
  readonly source: NodeMediaSource;
  readonly children: ReactNode;
}) {
  return (
    <NodeMediaSourceContext.Provider value={source}>{children}</NodeMediaSourceContext.Provider>
  );
}

export function useNodeMediaSource(): NodeMediaSource {
  return useContext(NodeMediaSourceContext);
}

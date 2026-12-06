import type { BreadcrumbItem, NodeDto, ShareDto } from "@vexel/shared/core";
import { resolveFileTypeVisual } from "../../../lib/file-types";
import { type DriveDestination, formatNodeDate } from "../layout/drive-destinations";

export function formatNodeTypeLabel(node: Pick<NodeDto, "type" | "name" | "mimeType">): string {
  if (node.type === "FOLDER") return "Folder";
  const visual = resolveFileTypeVisual(node.name, node.mimeType);
  if (visual.label) return `${visual.label} File`;
  return node.mimeType?.trim() || "File";
}

export function formatNodePathLabel(params: {
  readonly node: Pick<NodeDto, "name">;
  readonly destination: Pick<DriveDestination, "id" | "label">;
  readonly breadcrumbs: readonly BreadcrumbItem[];
  readonly isSearchActive: boolean;
}): string {
  const { node, destination, breadcrumbs, isSearchActive } = params;
  if (isSearchActive) {
    return `${destination.label} > Search > ${node.name}`;
  }
  if (destination.id !== "my-files" || breadcrumbs.length === 0) {
    return `${destination.label} > ${node.name}`;
  }
  return [destination.label, ...breadcrumbs.map((b) => b.name), node.name].join(" > ");
}

export function formatShareAccessSummary(
  node: Pick<NodeDto, "isShared">,
  isTrashView: boolean,
  shares: readonly ShareDto[] | undefined,
  now = Date.now(),
): { readonly headline: string; readonly detail: string | null } {
  if (isTrashView) {
    return {
      headline: "Access paused in Trash",
      detail: "Restore this item to resume sharing and downloads.",
    };
  }
  if (!node.isShared) {
    return {
      headline: "This item is not shared",
      detail: "Private - only you can access it.",
    };
  }
  if (!shares) {
    return {
      headline: "Shared via link",
      detail: "Checking active link settings…",
    };
  }
  const activeDirect = shares.filter(
    (s) =>
      (s.expiresAt === null || s.expiresAt > now) &&
      (s.maxDownloads === null || s.downloadCount < s.maxDownloads),
  );
  if (activeDirect.length === 0) {
    return {
      headline: "Shared via parent folder",
      detail: "Inherits access from an ancestor folder link.",
    };
  }
  const primary = activeDirect[0];
  if (!primary) {
    return { headline: "Shared via link", detail: null };
  }
  const parts: string[] = [primary.permission === "EDITOR" ? "Can edit" : "Can view"];
  if (!primary.allowDownload) parts.push("Downloads off");
  if (primary.requiresPassword) parts.push("Password protected");
  if (primary.expiresAt !== null) parts.push(`Expires ${formatNodeDate(primary.expiresAt)}`);
  return {
    headline:
      activeDirect.length === 1
        ? "Anyone with the link"
        : `${activeDirect.length} active share links`,
    detail: parts.join(" · "),
  };
}

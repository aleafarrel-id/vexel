import type { NodeDto, NodeSortField, SortDirection } from "@vexel/shared/core";
import { ApiClientError } from "../../lib/api-client";

export type PublicShareErrorKind = "not-found" | "expired" | "download-limit" | "error";

export interface PublicShareErrorPresentation {
  readonly kind: PublicShareErrorKind;
  readonly shellTitle: string;
  readonly shellSubtitle: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly canRetry: boolean;
}

export function classifyPublicShareError(error: unknown): PublicShareErrorPresentation {
  if (error instanceof ApiClientError) {
    if (error.code === "SHARE_EXPIRED") {
      return {
        kind: "expired",
        shellTitle: "Link expired",
        shellSubtitle: "This shared link is no longer active.",
        emptyTitle: "This link has expired",
        emptyDescription: "Ask the owner to create a new link if you still need access.",
        canRetry: false,
      };
    }

    if (error.code === "SHARE_DOWNLOAD_LIMIT_REACHED") {
      return {
        kind: "download-limit",
        shellTitle: "Download limit reached",
        shellSubtitle: "This shared link can no longer be downloaded.",
        emptyTitle: "Maximum downloads reached",
        emptyDescription: "Ask the owner to raise the limit or share a fresh link.",
        canRetry: false,
      };
    }

    if (error.code === "SHARE_NOT_FOUND" || error.status === 404) {
      return {
        kind: "not-found",
        shellTitle: "Link not found",
        shellSubtitle: "This shared item may have been removed or stopped sharing.",
        emptyTitle: "Shared item unavailable",
        emptyDescription: "Double-check the link or ask the owner to share it again.",
        canRetry: false,
      };
    }
  }

  return {
    kind: "error",
    shellTitle: "Unable to open link",
    shellSubtitle: "We could not load this shared item right now.",
    emptyTitle: "Connection issue",
    emptyDescription:
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : "Check your connection and try again.",
    canRetry: true,
  };
}

const naturalNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/**
 * Sorts shared folder children cleanly with folders always grouped before files.
 */
export function sortGuestNodes(
  items: readonly NodeDto[],
  sortBy: NodeSortField,
  sortDir: SortDirection,
): NodeDto[] {
  const dir = sortDir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    if (a.type !== b.type) {
      return a.type === "FOLDER" ? -1 : 1;
    }

    let cmp = 0;
    if (sortBy === "name") {
      cmp = naturalNameCollator.compare(a.name, b.name);
    } else if (sortBy === "size") {
      cmp = a.size - b.size;
    } else {
      cmp = a.updatedAt - b.updatedAt;
    }

    if (cmp !== 0) return cmp * dir;
    return a.id.localeCompare(b.id);
  });
}

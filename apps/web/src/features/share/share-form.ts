import type {
  CreateShareRequest,
  ShareDto,
  SharePermission,
  SortDirection,
  UpdateShareRequest,
} from "@vexel/shared/core";

export type ShareSortField = "name" | "downloads" | "expiresAt" | "createdAt";

export type ShareExpiryPreset = "keep" | "never" | "24h" | "7d" | "30d";

export interface ShareFormDraft {
  readonly permission: SharePermission;
  readonly allowDownload: boolean;
  readonly expiryPreset: ShareExpiryPreset;
  readonly hasPassword: boolean;
  readonly passwordInput: string;
  readonly hasDownloadLimit: boolean;
  readonly maxDownloadsInput: string;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function buildShareLinkUrl(token: string, origin?: string): string {
  const resolvedOrigin = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  return `${resolvedOrigin}/s/${encodeURIComponent(token)}`;
}

export function resolveExpiryTimestamp(
  preset: ShareExpiryPreset,
  nowMs = Date.now(),
): number | null | undefined {
  switch (preset) {
    case "keep":
      return undefined;
    case "never":
      return null;
    case "24h":
      return nowMs + 24 * HOUR_MS;
    case "7d":
      return nowMs + 7 * DAY_MS;
    case "30d":
      return nowMs + 30 * DAY_MS;
  }
}

export function createInitialShareDraft(share: ShareDto | null, isFolder: boolean): ShareFormDraft {
  if (!share) {
    return {
      permission: "VIEWER",
      allowDownload: true,
      expiryPreset: "never",
      hasPassword: false,
      passwordInput: "",
      hasDownloadLimit: false,
      maxDownloadsInput: "10",
    };
  }

  return {
    permission: isFolder ? share.permission : "VIEWER",
    allowDownload: share.allowDownload,
    expiryPreset: share.expiresAt !== null ? "keep" : "never",
    hasPassword: share.requiresPassword,
    passwordInput: "",
    hasDownloadLimit: share.maxDownloads !== null,
    maxDownloadsInput: share.maxDownloads !== null ? String(share.maxDownloads) : "10",
  };
}

export function parseMaxDownloads(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000_000) return null;
  return parsed;
}

export function validateShareDraft(
  draft: ShareFormDraft,
  existingShare: ShareDto | null,
): string | null {
  const needsNewPassword = draft.hasPassword && (!existingShare || !existingShare.requiresPassword);
  if (needsNewPassword && draft.passwordInput.trim().length === 0) {
    return "Enter a password or turn off password protection.";
  }
  if (draft.passwordInput.length > 128) {
    return "Password must be 128 characters or fewer.";
  }
  if (draft.hasDownloadLimit && parseMaxDownloads(draft.maxDownloadsInput) === null) {
    return "Enter a valid limit (1 or higher).";
  }
  return null;
}

export function buildCreateSharePayload(
  nodeId: string,
  draft: ShareFormDraft,
  isFolder: boolean,
  nowMs = Date.now(),
): CreateShareRequest {
  const expiresAt = resolveExpiryTimestamp(draft.expiryPreset, nowMs);
  const maxDownloads = draft.hasDownloadLimit ? parseMaxDownloads(draft.maxDownloadsInput) : null;
  const trimmedPassword = draft.passwordInput.trim();

  return {
    nodeId,
    permission: isFolder ? draft.permission : "VIEWER",
    allowDownload: draft.allowDownload,
    ...(draft.hasPassword && trimmedPassword.length > 0 ? { password: trimmedPassword } : {}),
    ...(typeof expiresAt === "number" ? { expiresAt } : {}),
    ...(maxDownloads !== null ? { maxDownloads } : {}),
  };
}

/**
 * Computes a minimal PATCH payload for an existing share link.
 * Returns `null` when no settings have changed.
 */
export function buildUpdateSharePayload(
  existing: ShareDto,
  draft: ShareFormDraft,
  isFolder: boolean,
  nowMs = Date.now(),
): UpdateShareRequest | null {
  const patch: Record<string, unknown> = {};

  const effectivePermission: SharePermission = isFolder ? draft.permission : "VIEWER";
  if (effectivePermission !== existing.permission) {
    patch.permission = effectivePermission;
  }

  if (draft.allowDownload !== existing.allowDownload) {
    patch.allowDownload = draft.allowDownload;
  }

  if (draft.expiryPreset !== "keep") {
    const nextExpiry = resolveExpiryTimestamp(draft.expiryPreset, nowMs);
    if (nextExpiry === null && existing.expiresAt !== null) {
      patch.expiresAt = null;
    } else if (typeof nextExpiry === "number") {
      patch.expiresAt = nextExpiry;
    }
  }

  const trimmedPassword = draft.passwordInput.trim();
  if (!draft.hasPassword && existing.requiresPassword) {
    patch.password = null;
  } else if (draft.hasPassword && trimmedPassword.length > 0) {
    patch.password = trimmedPassword;
  }

  const nextMaxDownloads = draft.hasDownloadLimit
    ? parseMaxDownloads(draft.maxDownloadsInput)
    : null;
  if (nextMaxDownloads !== existing.maxDownloads) {
    patch.maxDownloads = nextMaxDownloads;
  }

  return Object.keys(patch).length > 0 ? (patch as UpdateShareRequest) : null;
}

export function getShareStateLabel(
  share: ShareDto,
  nowMs = Date.now(),
): { readonly label: string; readonly tone: "active" | "inactive" } {
  if (share.node && share.node.deletedAt !== null) {
    return { label: "In Trash", tone: "inactive" };
  }
  if (share.expiresAt !== null && share.expiresAt <= nowMs) {
    return { label: "Expired", tone: "inactive" };
  }
  if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) {
    return { label: "Limit reached", tone: "inactive" };
  }
  return { label: "Active", tone: "active" };
}

const shareNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function sortOwnerShares(
  shares: readonly ShareDto[],
  sortBy: ShareSortField,
  sortDir: SortDirection,
): ShareDto[] {
  const dir = sortDir === "asc" ? 1 : -1;
  return [...shares].sort((a, b) => {
    let cmp = 0;
    if (sortBy === "name") {
      const nameA = a.node?.name ?? "";
      const nameB = b.node?.name ?? "";
      cmp = shareNameCollator.compare(nameA, nameB);
    } else if (sortBy === "downloads") {
      cmp = a.downloadCount - b.downloadCount;
    } else if (sortBy === "expiresAt") {
      const expA = a.expiresAt ?? Number.POSITIVE_INFINITY;
      const expB = b.expiresAt ?? Number.POSITIVE_INFINITY;
      cmp = expA - expB;
    } else {
      cmp = a.createdAt - b.createdAt;
    }
    if (cmp !== 0) return cmp * dir;
    return a.id.localeCompare(b.id);
  });
}

const shareDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatShareDate(timestampMs: number): string {
  return shareDateFormatter.format(new Date(timestampMs));
}

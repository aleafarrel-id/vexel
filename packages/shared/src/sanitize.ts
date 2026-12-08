import { MAX_NODE_NAME_LENGTH } from "./constants";

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional security check against ASCII control bytes
const CONTROL_OR_SEPARATOR_REGEX = /[\x00-\x1F\x7F/\\]/;

export type SanitizeNameResult =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Normalizes a file or folder display name to Unicode NFC and rejects illegal OS/path characters.
 */
export function sanitizeNodeName(rawName: string): SanitizeNameResult {
  const normalized = rawName.normalize("NFC").trim();

  if (normalized.length === 0) {
    return { ok: false, reason: "Name cannot be empty." };
  }
  if (normalized.length > MAX_NODE_NAME_LENGTH) {
    return {
      ok: false,
      reason: `Name cannot exceed ${MAX_NODE_NAME_LENGTH} characters.`,
    };
  }
  if (normalized === "." || normalized === "..") {
    return { ok: false, reason: "Reserved relative path names are not allowed." };
  }
  if (CONTROL_OR_SEPARATOR_REGEX.test(normalized)) {
    return {
      ok: false,
      reason: "Name cannot contain slashes or control characters.",
    };
  }

  return { ok: true, name: normalized };
}

/**
 * Splits a file name into its editable stem and locked trailing extension
 * (e.g. `"report.pdf"` -> `{ stem: "report", extension: ".pdf" }`).
 * Dotfiles (`".env"`) and extensionless names (`"README"`) return an empty extension.
 */
export function splitFileNameExtension(fileName: string): {
  readonly stem: string;
  readonly extension: string;
} {
  const normalized = fileName.normalize("NFC").trim();
  const lastDot = normalized.lastIndexOf(".");
  if (lastDot <= 0 || lastDot >= normalized.length - 1) {
    return { stem: normalized, extension: "" };
  }
  return {
    stem: normalized.slice(0, lastDot),
    extension: normalized.slice(lastDot),
  };
}

function stripTrailingDots(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

/**
 * Enforces that renaming a file can never strip or alter its original extension.
 * If the caller omits or changes the extension, the original extension is re-appended.
 */
export function preserveFileExtension(originalName: string, requestedName: string): string {
  const { extension } = splitFileNameExtension(originalName);
  const trimmed = requestedName.normalize("NFC").trim();
  if (!extension || trimmed.length === 0) {
    return trimmed;
  }

  const lowerTrimmed = trimmed.toLowerCase();
  const lowerExt = extension.toLowerCase();
  if (lowerTrimmed.endsWith(lowerExt) && trimmed.length > extension.length) {
    const stem = trimmed.slice(0, trimmed.length - extension.length).trimEnd();
    return stem.length > 0 ? `${stem}${extension}` : trimmed;
  }

  const strippedTrailingDots = stripTrailingDots(trimmed).trimEnd();
  const safeStem = strippedTrailingDots.length > 0 ? strippedTrailingDots : trimmed;
  return `${safeStem}${extension}`;
}

/**
 * Verifies that a target node lies within a root node's Materialized Path subtree.
 * Both rootPath and targetPath must follow the canonical `/<ancestor_id>/<node_id>/` format.
 */
export function isWithinMaterializedPath(params: {
  rootId: string;
  rootPath: string;
  targetId: string;
  targetPath: string;
}): boolean {
  if (!params.rootPath.startsWith("/") || !params.rootPath.endsWith("/")) {
    return false;
  }
  if (!params.targetPath.startsWith("/") || !params.targetPath.endsWith("/")) {
    return false;
  }
  return params.targetId === params.rootId || params.targetPath.startsWith(params.rootPath);
}

export function formatBytes(bytes: number): string {
  if (bytes < 0) return "Unlimited";
  if (bytes === 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"] as const;
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const unit = units[exponent] ?? "B";
  return `${exponent === 0 ? value.toString() : value.toFixed(1)} ${unit}`;
}

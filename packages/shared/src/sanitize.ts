import { MAX_NODE_NAME_LENGTH } from "./constants";

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional security check against ASCII control bytes
const CONTROL_OR_SEPARATOR_REGEX = /[\x00-\x1F\x7F/\\]/;
// Unicode C1 control chars and BiDi override/isolate/directional mark chars (RTLO spoofing defense)
const BIDI_OR_C1_CONTROL_REGEX = /[\u0080-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
// Windows-illegal filename characters (also prevents drive-relative paths like `C:evil.txt` in ZIPs)
const WINDOWS_ILLEGAL_CHAR_REGEX = /[<>:"|?*]/;
// Windows reserved device names (with or without extensions, e.g. `CON`, `NUL.txt`, `COM1`)
const WINDOWS_RESERVED_NAME_REGEX = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/**
 * Returns true if `value` contains any unpaired UTF-16 surrogate code unit (`0xD800`–`0xDFFF`).
 */
export function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1; // valid surrogate pair
      } else {
        return true; // lone high surrogate
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true; // lone low surrogate
    }
  }
  return false;
}

/**
 * Replaces any unpaired UTF-16 surrogate code unit with U+FFFD so `encodeURIComponent`
 * and UTF-8 encoders never throw `URIError` on legacy or malformed strings.
 */
export function toWellFormedUtf16(value: string): string {
  if (!hasUnpairedSurrogate(value)) return value;
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.slice(i, i + 2);
        i += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += value.charAt(i);
    }
  }
  return out;
}

/**
 * Slices a string to at most `maxCodeUnits` UTF-16 code units without splitting
 * a surrogate pair (e.g. 4-byte emoji), preventing malformed UTF-16 output.
 */
export function sliceUtf16Safe(value: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0) return "";
  if (value.length <= maxCodeUnits) return value;
  let end = maxCodeUnits;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return value.slice(0, end);
}

export type SanitizeNameResult =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Normalizes a file or folder display name to Unicode NFC and rejects illegal OS/path/BiDi characters.
 */
export function sanitizeNodeName(rawName: string): SanitizeNameResult {
  if (hasUnpairedSurrogate(rawName)) {
    return { ok: false, reason: "Name contains invalid Unicode surrogate characters." };
  }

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
  if (BIDI_OR_C1_CONTROL_REGEX.test(normalized)) {
    return {
      ok: false,
      reason: "Name cannot contain bidirectional override or invisible control characters.",
    };
  }
  if (WINDOWS_ILLEGAL_CHAR_REGEX.test(normalized)) {
    return {
      ok: false,
      reason: 'Name cannot contain any of the following characters: < > : " | ? *',
    };
  }
  if (normalized.endsWith(".")) {
    return {
      ok: false,
      reason: "Name cannot end with a period.",
    };
  }
  if (WINDOWS_RESERVED_NAME_REGEX.test(normalized)) {
    return {
      ok: false,
      reason: "Reserved system device names are not allowed.",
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
  if (strippedTrailingDots.length === 0) {
    // Reject dots-only stems (e.g. `"..."`) by letting `sanitizeNodeName` fail on trailing dots
    return trimmed;
  }
  return `${strippedTrailingDots}${extension}`;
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

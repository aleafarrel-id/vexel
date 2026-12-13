import { defaultSchema } from "rehype-sanitize";

const SAFE_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

/**
 * GitHub-compatible HTML sanitization schema for `rehype-sanitize`.
 * Allows layout/formatting tags like `<div align="center">`, `<details>`, `<kbd>`
 * while stripping `<script>`, `<iframe>`, `style`, and all `on*` event handlers.
 */
export const MARKDOWN_SANITIZE_SCHEMA: typeof defaultSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    p: [...(defaultSchema.attributes?.p ?? []), "align"],
    h1: [...(defaultSchema.attributes?.h1 ?? []), "align"],
    h2: [...(defaultSchema.attributes?.h2 ?? []), "align"],
    h3: [...(defaultSchema.attributes?.h3 ?? []), "align"],
    h4: [...(defaultSchema.attributes?.h4 ?? []), "align"],
    h5: [...(defaultSchema.attributes?.h5 ?? []), "align"],
    h6: [...(defaultSchema.attributes?.h6 ?? []), "align"],
    img: [...(defaultSchema.attributes?.img ?? []), "align", "width", "height"],
  },
};

/**
 * Returns true when the file is a Markdown document eligible for split rendered preview.
 */
export function isMarkdownFile(fileName: string, mimeType?: string | null): boolean {
  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith(".md") || lowerName.endsWith(".mdx")) {
    return true;
  }
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime === "text/markdown" || mime === "text/x-markdown";
}

/**
 * Strict URL sanitizer for react-markdown links and images.
 * Blocks `javascript:`, `vbscript:`, `data:`, `file:`, and protocol-relative `//` URLs.
 */
export function safeMarkdownUrlTransform(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return "";
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return "";
    }
  }
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.startsWith("\\")) {
    return "";
  }
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return SAFE_URL_PROTOCOLS.has(parsed.protocol) ? trimmed : "";
  } catch {
    // Relative path without leading `./` or `/` (e.g. `docs/guide.md`) — safe if it has no scheme colon.
    return trimmed.includes(":") ? "" : trimmed;
  }
}

/**
 * Case-insensitive check for external HTTP(S) Markdown links so uppercase schemes
 * like `HTTPS://example.com` still receive `target="_blank"` and `noopener noreferrer nofollow`.
 */
export function isExternalMarkdownUrl(safeUrl: string): boolean {
  return /^https?:\/\//i.test(safeUrl);
}

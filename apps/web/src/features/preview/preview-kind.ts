export type FilePreviewKind =
  | "image"
  | "pdf"
  | "docx"
  | "xlsx"
  | "pptx"
  | "video"
  | "audio"
  | "text"
  | "unsupported";

const DOCX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const XLSX_MIMES = new Set(["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
const PPTX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

const SAFE_RASTER_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif"]);
const SAFE_RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const VIDEO_EXTS = new Set(["mp4", "webm", "m4v", "mov"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime"]);

const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"]);
const AUDIO_MIMES = new Set([
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
  "audio/aac",
  "audio/flac",
  "audio/webm",
]);

/**
 * Text/code formats rendered strictly as escaped plain text inside `<pre><code>`
 * (never executed as live HTML/SVG/JS, preserving Vexel's Anti-XSS rule).
 */
const TEXT_PREVIEW_EXTS = new Set([
  "txt",
  "md",
  "mdx",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "log",
  "csv",
  "tsv",
  "xml",
  "svg",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "py",
  "go",
  "rs",
  "java",
  "kt",
  "c",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "rb",
  "swift",
  "dart",
  "lua",
  "sql",
  "graphql",
  "gql",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "bat",
  "vue",
  "svelte",
  "astro",
  "srt",
  "vtt",
  "dockerfile",
]);

const TEXT_SPECIAL_NAMES = new Set(["dockerfile", "makefile", ".env", ".gitignore", "readme"]);

function getLowerExtension(fileName: string): string | null {
  const lower = fileName.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot <= 0 || dot === lower.length - 1) return null;
  return lower.slice(dot + 1);
}

/**
 * Classifies a file into its safest supported inline preview renderer.
 */
export function resolvePreviewKind(fileName: string, mimeType?: string | null): FilePreviewKind {
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const lowerName = fileName.trim().toLowerCase();
  const ext = getLowerExtension(lowerName);

  if (mime === "application/pdf" || ext === "pdf") {
    return "pdf";
  }

  if (DOCX_MIMES.has(mime) || ext === "docx") {
    return "docx";
  }

  if (XLSX_MIMES.has(mime) || ext === "xlsx") {
    return "xlsx";
  }

  if (PPTX_MIMES.has(mime) || ext === "pptx") {
    return "pptx";
  }

  if (SAFE_RASTER_IMAGE_MIMES.has(mime) || (ext !== null && SAFE_RASTER_IMAGE_EXTS.has(ext))) {
    return "image";
  }

  if (VIDEO_MIMES.has(mime) || (ext !== null && VIDEO_EXTS.has(ext))) {
    return "video";
  }

  if (AUDIO_MIMES.has(mime) || (ext !== null && AUDIO_EXTS.has(ext))) {
    return "audio";
  }

  if (
    TEXT_SPECIAL_NAMES.has(lowerName) ||
    (ext !== null && TEXT_PREVIEW_EXTS.has(ext)) ||
    mime === "text/plain" ||
    mime === "application/json" ||
    mime === "text/markdown" ||
    mime === "text/csv"
  ) {
    return "text";
  }

  return "unsupported";
}

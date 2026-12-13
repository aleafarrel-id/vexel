export type FilePreviewKind =
  | "image"
  | "pdf"
  | "docx"
  | "xlsx"
  | "pptx"
  | "video"
  | "audio"
  | "text"
  | "archive"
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

const ARCHIVE_EXTS = new Set(["zip", "rar"]);
const ARCHIVE_MIMES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/vnd.rar",
  "application/x-rar-compressed",
]);

/**
 * Text/code formats rendered strictly as escaped plain text inside `<pre><code>`
 * (never executed as live HTML/SVG/JS, preserving Vexel's Anti-XSS rule).
 */
const TEXT_PREVIEW_EXTS = new Set([
  "txt",
  "md",
  "mdx",
  "rst",
  "adoc",
  "asciidoc",
  "org",
  "nfo",
  "tex",
  "latex",
  "bib",
  "json",
  "jsonc",
  "json5",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "plist",
  "env",
  "log",
  "csv",
  "tsv",
  "xml",
  "xsl",
  "xslt",
  "xsd",
  "dtd",
  "rss",
  "atom",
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
  "mts",
  "cts",
  "webmanifest",
  "map",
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
  "prisma",
  "proto",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ksh",
  "csh",
  "ps1",
  "bat",
  "awk",
  "sed",
  "pl",
  "pm",
  "tcl",
  "vb",
  "vbs",
  "asm",
  "s",
  "f90",
  "r",
  "rmd",
  "jl",
  "ex",
  "exs",
  "erl",
  "hrl",
  "hs",
  "elm",
  "clj",
  "cljs",
  "scala",
  "groovy",
  "gradle",
  "zig",
  "nix",
  "tf",
  "tfvars",
  "hcl",
  "cmake",
  "mk",
  "glsl",
  "wgsl",
  "hlsl",
  "sol",
  "vue",
  "svelte",
  "astro",
  "lrc",
  "srt",
  "vtt",
  "ass",
  "ssa",
  "sub",
  "ics",
  "vcf",
  "reg",
  "diff",
  "patch",
  "lock",
  "dockerfile",
  "csproj",
  "fsproj",
  "vbproj",
  "sln",
]);

const TEXT_SPECIAL_NAMES = new Set([
  "dockerfile",
  "makefile",
  "caddyfile",
  "justfile",
  "procfile",
  "gemfile",
  "rakefile",
  "readme",
  "license",
  "licence",
  "changelog",
  "authors",
  "contributing",
  "cname",
  ".env",
  ".gitignore",
  ".gitattributes",
  ".gitkeep",
  ".dockerignore",
  ".editorconfig",
  ".prettierrc",
  ".eslintrc",
  ".babelrc",
  ".npmrc",
  ".nvmrc",
  ".htaccess",
]);

const TEXT_PREVIEW_MIMES = new Set([
  "application/json",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
  "application/x-httpd-php",
  "image/svg+xml",
]);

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

  if (ARCHIVE_MIMES.has(mime) || (ext !== null && ARCHIVE_EXTS.has(ext))) {
    return "archive";
  }

  if (
    TEXT_SPECIAL_NAMES.has(lowerName) ||
    lowerName.startsWith(".env.") ||
    (ext !== null && TEXT_PREVIEW_EXTS.has(ext)) ||
    mime.startsWith("text/") ||
    TEXT_PREVIEW_MIMES.has(mime) ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  ) {
    return "text";
  }

  return "unsupported";
}

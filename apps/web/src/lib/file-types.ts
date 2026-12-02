export type FileBadgeTone =
  | "blue"
  | "green"
  | "orange"
  | "red"
  | "sky"
  | "purple"
  | "violet"
  | "pink"
  | "amber"
  | "teal"
  | "indigo"
  | "slate"
  | "neutral";

export interface FileTypeVisual {
  readonly label: string;
  readonly tone: FileBadgeTone;
}

const EXTENSION_MAP: Readonly<Record<string, FileTypeVisual>> = {
  // Documents
  doc: { label: "DOC", tone: "blue" },
  docx: { label: "DOCX", tone: "blue" },
  odt: { label: "ODT", tone: "blue" },
  rtf: { label: "RTF", tone: "blue" },
  pages: { label: "PAGE", tone: "blue" },

  // Spreadsheets & tabular data
  xls: { label: "XLS", tone: "green" },
  xlsx: { label: "XLSX", tone: "green" },
  xlsm: { label: "XLSM", tone: "green" },
  ods: { label: "ODS", tone: "green" },
  numbers: { label: "NUM", tone: "green" },
  csv: { label: "CSV", tone: "green" },
  tsv: { label: "TSV", tone: "green" },

  // Presentations
  ppt: { label: "PPT", tone: "orange" },
  pptx: { label: "PPTX", tone: "orange" },
  odp: { label: "ODP", tone: "orange" },
  key: { label: "KEY", tone: "orange" },

  // PDF & eBooks
  pdf: { label: "PDF", tone: "red" },
  epub: { label: "EPUB", tone: "red" },
  mobi: { label: "MOBI", tone: "red" },
  azw3: { label: "AZW3", tone: "red" },

  // Raster images
  png: { label: "PNG", tone: "sky" },
  jpg: { label: "JPG", tone: "sky" },
  jpeg: { label: "JPG", tone: "sky" },
  webp: { label: "WEBP", tone: "sky" },
  gif: { label: "GIF", tone: "sky" },
  avif: { label: "AVIF", tone: "sky" },
  bmp: { label: "BMP", tone: "sky" },
  ico: { label: "ICO", tone: "sky" },
  heic: { label: "HEIC", tone: "sky" },
  heif: { label: "HEIF", tone: "sky" },
  tif: { label: "TIFF", tone: "sky" },
  tiff: { label: "TIFF", tone: "sky" },
  raw: { label: "RAW", tone: "sky" },
  dng: { label: "DNG", tone: "sky" },
  cr2: { label: "CR2", tone: "sky" },
  nef: { label: "NEF", tone: "sky" },

  // Vector & design tools
  svg: { label: "SVG", tone: "purple" },
  psd: { label: "PSD", tone: "purple" },
  ai: { label: "AI", tone: "purple" },
  eps: { label: "EPS", tone: "purple" },
  fig: { label: "FIG", tone: "purple" },
  sketch: { label: "SKCH", tone: "purple" },
  xd: { label: "XD", tone: "purple" },
  indd: { label: "INDD", tone: "purple" },
  blend: { label: "3D", tone: "purple" },

  // Video
  mp4: { label: "MP4", tone: "violet" },
  mkv: { label: "MKV", tone: "violet" },
  mov: { label: "MOV", tone: "violet" },
  webm: { label: "WEBM", tone: "violet" },
  avi: { label: "AVI", tone: "violet" },
  wmv: { label: "WMV", tone: "violet" },
  flv: { label: "FLV", tone: "violet" },
  m4v: { label: "M4V", tone: "violet" },
  "3gp": { label: "3GP", tone: "violet" },
  mpeg: { label: "MPEG", tone: "violet" },
  mpg: { label: "MPG", tone: "violet" },

  // Audio
  mp3: { label: "MP3", tone: "pink" },
  wav: { label: "WAV", tone: "pink" },
  flac: { label: "FLAC", tone: "pink" },
  aac: { label: "AAC", tone: "pink" },
  ogg: { label: "OGG", tone: "pink" },
  m4a: { label: "M4A", tone: "pink" },
  opus: { label: "OPUS", tone: "pink" },
  wma: { label: "WMA", tone: "pink" },
  aiff: { label: "AIFF", tone: "pink" },
  mid: { label: "MIDI", tone: "pink" },
  midi: { label: "MIDI", tone: "pink" },

  // Archives & disk images
  zip: { label: "ZIP", tone: "amber" },
  rar: { label: "RAR", tone: "amber" },
  "7z": { label: "7Z", tone: "amber" },
  tar: { label: "TAR", tone: "amber" },
  gz: { label: "GZ", tone: "amber" },
  tgz: { label: "TGZ", tone: "amber" },
  bz2: { label: "BZ2", tone: "amber" },
  xz: { label: "XZ", tone: "amber" },
  zst: { label: "ZST", tone: "amber" },
  iso: { label: "ISO", tone: "amber" },
  dmg: { label: "DMG", tone: "amber" },
  img: { label: "IMG", tone: "amber" },

  // Code, markup & structured config
  ts: { label: "TS", tone: "teal" },
  tsx: { label: "TSX", tone: "teal" },
  js: { label: "JS", tone: "teal" },
  jsx: { label: "JSX", tone: "teal" },
  mjs: { label: "MJS", tone: "teal" },
  cjs: { label: "CJS", tone: "teal" },
  html: { label: "HTML", tone: "teal" },
  htm: { label: "HTML", tone: "teal" },
  css: { label: "CSS", tone: "teal" },
  scss: { label: "SCSS", tone: "teal" },
  sass: { label: "SASS", tone: "teal" },
  less: { label: "LESS", tone: "teal" },
  json: { label: "JSON", tone: "teal" },
  jsonc: { label: "JSON", tone: "teal" },
  xml: { label: "XML", tone: "teal" },
  yaml: { label: "YAML", tone: "teal" },
  yml: { label: "YML", tone: "teal" },
  toml: { label: "TOML", tone: "teal" },
  sql: { label: "SQL", tone: "teal" },
  graphql: { label: "GQL", tone: "teal" },
  gql: { label: "GQL", tone: "teal" },
  py: { label: "PY", tone: "teal" },
  go: { label: "GO", tone: "teal" },
  rs: { label: "RS", tone: "teal" },
  java: { label: "JAVA", tone: "teal" },
  kt: { label: "KT", tone: "teal" },
  kts: { label: "KTS", tone: "teal" },
  c: { label: "C", tone: "teal" },
  cpp: { label: "CPP", tone: "teal" },
  cc: { label: "CPP", tone: "teal" },
  h: { label: "H", tone: "teal" },
  hpp: { label: "HPP", tone: "teal" },
  cs: { label: "CS", tone: "teal" },
  php: { label: "PHP", tone: "teal" },
  rb: { label: "RB", tone: "teal" },
  swift: { label: "SWFT", tone: "teal" },
  dart: { label: "DART", tone: "teal" },
  lua: { label: "LUA", tone: "teal" },
  r: { label: "R", tone: "teal" },
  sh: { label: "SH", tone: "teal" },
  bash: { label: "SH", tone: "teal" },
  zsh: { label: "SH", tone: "teal" },
  ps1: { label: "PS1", tone: "teal" },
  bat: { label: "BAT", tone: "teal" },
  cmd: { label: "CMD", tone: "teal" },
  vue: { label: "VUE", tone: "teal" },
  svelte: { label: "SVLT", tone: "teal" },
  astro: { label: "ASTR", tone: "teal" },
  env: { label: "ENV", tone: "teal" },
  dockerfile: { label: "DKR", tone: "teal" },

  // Plain text, docs & subtitles
  txt: { label: "TXT", tone: "slate" },
  md: { label: "MD", tone: "slate" },
  mdx: { label: "MDX", tone: "slate" },
  log: { label: "LOG", tone: "slate" },
  ini: { label: "INI", tone: "slate" },
  cfg: { label: "CFG", tone: "slate" },
  conf: { label: "CONF", tone: "slate" },
  srt: { label: "SRT", tone: "slate" },
  vtt: { label: "VTT", tone: "slate" },
  tex: { label: "TEX", tone: "slate" },

  // Executables, installers & binaries
  exe: { label: "EXE", tone: "indigo" },
  msi: { label: "MSI", tone: "indigo" },
  apk: { label: "APK", tone: "indigo" },
  aab: { label: "AAB", tone: "indigo" },
  ipa: { label: "IPA", tone: "indigo" },
  deb: { label: "DEB", tone: "indigo" },
  rpm: { label: "RPM", tone: "indigo" },
  appimage: { label: "APP", tone: "indigo" },
  pkg: { label: "PKG", tone: "indigo" },
  jar: { label: "JAR", tone: "indigo" },
  wasm: { label: "WASM", tone: "indigo" },
  dll: { label: "DLL", tone: "indigo" },

  // Fonts
  ttf: { label: "TTF", tone: "slate" },
  otf: { label: "OTF", tone: "slate" },
  woff: { label: "WOFF", tone: "slate" },
  woff2: { label: "WOF2", tone: "slate" },
};

const SPECIAL_FILENAMES: Readonly<Record<string, FileTypeVisual>> = {
  dockerfile: { label: "DKR", tone: "teal" },
  makefile: { label: "MAKE", tone: "teal" },
  ".env": { label: "ENV", tone: "teal" },
  ".gitignore": { label: "GIT", tone: "slate" },
};

function extractExtension(fileName: string): string | null {
  const trimmed = fileName.trim().toLowerCase();
  if (!trimmed) return null;

  if (trimmed.endsWith(".tar.gz")) return "tgz";
  if (trimmed.endsWith(".tar.bz2")) return "bz2";
  if (trimmed.endsWith(".tar.xz")) return "xz";

  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return null;
  return trimmed.slice(lastDot + 1);
}

function fallbackFromMime(mimeType: string | null | undefined): FileTypeVisual | null {
  if (!mimeType) return null;
  const normalized = mimeType.toLowerCase().trim();
  if (normalized === "application/pdf") return { label: "PDF", tone: "red" };
  if (normalized === "image/svg+xml") return { label: "SVG", tone: "purple" };
  if (normalized.startsWith("image/")) return { label: "IMG", tone: "sky" };
  if (normalized.startsWith("video/")) return { label: "VID", tone: "violet" };
  if (normalized.startsWith("audio/")) return { label: "AUD", tone: "pink" };
  if (normalized.includes("spreadsheet") || normalized.includes("excel")) {
    return { label: "XLS", tone: "green" };
  }
  if (normalized.includes("presentation") || normalized.includes("powerpoint")) {
    return { label: "PPT", tone: "orange" };
  }
  if (normalized.includes("wordprocessing") || normalized.includes("msword")) {
    return { label: "DOC", tone: "blue" };
  }
  if (
    normalized.includes("zip") ||
    normalized.includes("compressed") ||
    normalized.includes("tar")
  ) {
    return { label: "ZIP", tone: "amber" };
  }
  if (normalized.startsWith("text/")) return { label: "TXT", tone: "slate" };
  return null;
}

/**
 * Resolves a consistent rounded file badge label and color tone from a filename
 * (with MIME fallback for extensionless files).
 */
export function resolveFileTypeVisual(fileName: string, mimeType?: string | null): FileTypeVisual {
  const lowerName = fileName.trim().toLowerCase();
  const special = SPECIAL_FILENAMES[lowerName];
  if (special) return special;

  const ext = extractExtension(lowerName);
  if (ext) {
    // Distinguish MPEG transport-stream video from TypeScript source via MIME.
    if (ext === "ts" && mimeType?.toLowerCase().startsWith("video/")) {
      return { label: "TS", tone: "violet" };
    }
    const mapped = EXTENSION_MAP[ext];
    if (mapped) return mapped;
  }

  return fallbackFromMime(mimeType) ?? { label: "", tone: "neutral" };
}

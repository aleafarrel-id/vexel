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
  // Documents, mail & calendar
  doc: { label: "DOC", tone: "blue" },
  docx: { label: "DOCX", tone: "blue" },
  odt: { label: "ODT", tone: "blue" },
  rtf: { label: "RTF", tone: "blue" },
  pages: { label: "PAGE", tone: "blue" },
  eml: { label: "EML", tone: "blue" },
  msg: { label: "MSG", tone: "blue" },
  ics: { label: "ICS", tone: "blue" },
  vcf: { label: "VCF", tone: "blue" },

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

  // PDF, eBooks & comics
  pdf: { label: "PDF", tone: "red" },
  epub: { label: "EPUB", tone: "red" },
  mobi: { label: "MOBI", tone: "red" },
  azw3: { label: "AZW3", tone: "red" },
  cbz: { label: "CBZ", tone: "red" },
  cbr: { label: "CBR", tone: "red" },
  fb2: { label: "FB2", tone: "red" },
  djvu: { label: "DJVU", tone: "red" },
  lit: { label: "LIT", tone: "red" },
  ps: { label: "PS", tone: "red" },

  // Certificates, keys & security
  pem: { label: "PEM", tone: "red" },
  crt: { label: "CRT", tone: "red" },
  cer: { label: "CER", tone: "red" },
  der: { label: "DER", tone: "red" },
  p12: { label: "P12", tone: "red" },
  pfx: { label: "PFX", tone: "red" },
  pub: { label: "PUB", tone: "red" },
  ppk: { label: "PPK", tone: "red" },
  asc: { label: "ASC", tone: "red" },
  gpg: { label: "GPG", tone: "red" },
  ovpn: { label: "OVPN", tone: "red" },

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
  cr3: { label: "CR3", tone: "sky" },
  nef: { label: "NEF", tone: "sky" },
  arw: { label: "ARW", tone: "sky" },
  orf: { label: "ORF", tone: "sky" },
  rw2: { label: "RW2", tone: "sky" },
  sr2: { label: "SR2", tone: "sky" },
  raf: { label: "RAF", tone: "sky" },
  pef: { label: "PEF", tone: "sky" },

  // Vector, design & 3D/CAD
  svg: { label: "SVG", tone: "purple" },
  psd: { label: "PSD", tone: "purple" },
  psb: { label: "PSB", tone: "purple" },
  ai: { label: "AI", tone: "purple" },
  eps: { label: "EPS", tone: "purple" },
  fig: { label: "FIG", tone: "purple" },
  sketch: { label: "SKCH", tone: "purple" },
  xd: { label: "XD", tone: "purple" },
  indd: { label: "INDD", tone: "purple" },
  xcf: { label: "XCF", tone: "purple" },
  kra: { label: "KRA", tone: "purple" },
  cdr: { label: "CDR", tone: "purple" },
  blend: { label: "3D", tone: "purple" },
  obj: { label: "OBJ", tone: "purple" },
  stl: { label: "STL", tone: "purple" },
  fbx: { label: "FBX", tone: "purple" },
  glb: { label: "GLB", tone: "purple" },
  gltf: { label: "GLTF", tone: "purple" },
  dwg: { label: "DWG", tone: "purple" },
  dxf: { label: "DXF", tone: "purple" },
  step: { label: "STEP", tone: "purple" },
  stp: { label: "STP", tone: "purple" },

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
  vob: { label: "VOB", tone: "violet" },
  ogv: { label: "OGV", tone: "violet" },
  mts: { label: "MTS", tone: "violet" },
  m2ts: { label: "M2TS", tone: "violet" },
  rmvb: { label: "RMVB", tone: "violet" },
  divx: { label: "DIVX", tone: "violet" },
  f4v: { label: "F4V", tone: "violet" },
  asf: { label: "ASF", tone: "violet" },

  // Audio & playlists
  mp3: { label: "MP3", tone: "pink" },
  wav: { label: "WAV", tone: "pink" },
  flac: { label: "FLAC", tone: "pink" },
  aac: { label: "AAC", tone: "pink" },
  ogg: { label: "OGG", tone: "pink" },
  m4a: { label: "M4A", tone: "pink" },
  opus: { label: "OPUS", tone: "pink" },
  wma: { label: "WMA", tone: "pink" },
  aiff: { label: "AIFF", tone: "pink" },
  alac: { label: "ALAC", tone: "pink" },
  ape: { label: "APE", tone: "pink" },
  wv: { label: "WV", tone: "pink" },
  dsf: { label: "DSF", tone: "pink" },
  amr: { label: "AMR", tone: "pink" },
  caf: { label: "CAF", tone: "pink" },
  mid: { label: "MIDI", tone: "pink" },
  midi: { label: "MIDI", tone: "pink" },
  m3u: { label: "M3U", tone: "pink" },
  m3u8: { label: "M3U8", tone: "pink" },
  pls: { label: "PLS", tone: "pink" },

  // Archives, disk images & torrents
  zip: { label: "ZIP", tone: "amber" },
  rar: { label: "RAR", tone: "amber" },
  "7z": { label: "7Z", tone: "amber" },
  tar: { label: "TAR", tone: "amber" },
  gz: { label: "GZ", tone: "amber" },
  tgz: { label: "TGZ", tone: "amber" },
  tbz: { label: "TBZ", tone: "amber" },
  tbz2: { label: "TBZ2", tone: "amber" },
  txz: { label: "TXZ", tone: "amber" },
  bz2: { label: "BZ2", tone: "amber" },
  xz: { label: "XZ", tone: "amber" },
  zst: { label: "ZST", tone: "amber" },
  lz: { label: "LZ", tone: "amber" },
  lzma: { label: "LZMA", tone: "amber" },
  cab: { label: "CAB", tone: "amber" },
  ace: { label: "ACE", tone: "amber" },
  arj: { label: "ARJ", tone: "amber" },
  z: { label: "Z", tone: "amber" },
  cpio: { label: "CPIO", tone: "amber" },
  iso: { label: "ISO", tone: "amber" },
  dmg: { label: "DMG", tone: "amber" },
  img: { label: "IMG", tone: "amber" },
  vhd: { label: "VHD", tone: "amber" },
  vhdx: { label: "VHDX", tone: "amber" },
  vmdk: { label: "VMDK", tone: "amber" },
  ova: { label: "OVA", tone: "amber" },
  ovf: { label: "OVF", tone: "amber" },
  qcow2: { label: "QCOW", tone: "amber" },
  bin: { label: "BIN", tone: "amber" },
  cue: { label: "CUE", tone: "amber" },
  nrg: { label: "NRG", tone: "amber" },
  mdf: { label: "MDF", tone: "amber" },
  torrent: { label: "TRNT", tone: "amber" },
  nzb: { label: "NZB", tone: "amber" },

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

  // Plain text, docs, lyrics, subtitles & checksums
  txt: { label: "TXT", tone: "slate" },
  md: { label: "MD", tone: "slate" },
  mdx: { label: "MDX", tone: "slate" },
  log: { label: "LOG", tone: "slate" },
  nfo: { label: "NFO", tone: "slate" },
  ini: { label: "INI", tone: "slate" },
  cfg: { label: "CFG", tone: "slate" },
  conf: { label: "CONF", tone: "slate" },
  srt: { label: "SRT", tone: "slate" },
  vtt: { label: "VTT", tone: "slate" },
  ass: { label: "ASS", tone: "slate" },
  ssa: { label: "SSA", tone: "slate" },
  sub: { label: "SUB", tone: "slate" },
  idx: { label: "IDX", tone: "slate" },
  sbv: { label: "SBV", tone: "slate" },
  smi: { label: "SMI", tone: "slate" },
  lrc: { label: "LRC", tone: "slate" },
  tex: { label: "TEX", tone: "slate" },
  sfv: { label: "SFV", tone: "slate" },
  md5: { label: "MD5", tone: "slate" },
  sha256: { label: "SHA", tone: "slate" },
  bak: { label: "BAK", tone: "slate" },

  // Executables, packages, databases & binaries
  exe: { label: "EXE", tone: "indigo" },
  msi: { label: "MSI", tone: "indigo" },
  apk: { label: "APK", tone: "indigo" },
  xapk: { label: "XAPK", tone: "indigo" },
  apkm: { label: "APKM", tone: "indigo" },
  aab: { label: "AAB", tone: "indigo" },
  ipa: { label: "IPA", tone: "indigo" },
  deb: { label: "DEB", tone: "indigo" },
  rpm: { label: "RPM", tone: "indigo" },
  appimage: { label: "APP", tone: "indigo" },
  pkg: { label: "PKG", tone: "indigo" },
  crx: { label: "CRX", tone: "indigo" },
  xpi: { label: "XPI", tone: "indigo" },
  vsix: { label: "VSIX", tone: "indigo" },
  whl: { label: "WHL", tone: "indigo" },
  jar: { label: "JAR", tone: "indigo" },
  war: { label: "WAR", tone: "indigo" },
  wasm: { label: "WASM", tone: "indigo" },
  dll: { label: "DLL", tone: "indigo" },
  so: { label: "SO", tone: "indigo" },
  sys: { label: "SYS", tone: "indigo" },
  db: { label: "DB", tone: "indigo" },
  sqlite: { label: "SQLT", tone: "indigo" },
  sqlite3: { label: "SQLT", tone: "indigo" },
  mdb: { label: "MDB", tone: "indigo" },
  accdb: { label: "ACDB", tone: "indigo" },

  // Fonts
  ttf: { label: "TTF", tone: "slate" },
  otf: { label: "OTF", tone: "slate" },
  woff: { label: "WOFF", tone: "slate" },
  woff2: { label: "WOF2", tone: "slate" },
  eot: { label: "EOT", tone: "slate" },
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
  if (trimmed.endsWith(".tar.bz2")) return "tbz2";
  if (trimmed.endsWith(".tar.xz")) return "txz";
  if (trimmed.endsWith(".tar.zst")) return "zst";

  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return null;
  return trimmed.slice(lastDot + 1);
}

function fallbackFromMime(mimeType: string | null | undefined): FileTypeVisual | null {
  if (!mimeType) return null;
  const normalized = mimeType.toLowerCase().trim();
  if (normalized === "application/pdf") return { label: "PDF", tone: "red" };
  if (normalized === "application/x-bittorrent") return { label: "TRNT", tone: "amber" };
  if (normalized === "application/x-iso9660-image") return { label: "ISO", tone: "amber" };
  if (normalized === "application/vnd.rar" || normalized === "application/x-rar-compressed") {
    return { label: "RAR", tone: "amber" };
  }
  if (normalized === "application/x-7z-compressed") return { label: "7Z", tone: "amber" };
  if (normalized === "application/x-subrip") return { label: "SRT", tone: "slate" };
  if (normalized === "text/vtt") return { label: "VTT", tone: "slate" };
  if (normalized === "application/json" || normalized === "application/ld+json") {
    return { label: "JSON", tone: "teal" };
  }
  if (normalized === "application/xml" || normalized === "text/xml") {
    return { label: "XML", tone: "teal" };
  }
  if (normalized === "application/sql") return { label: "SQL", tone: "teal" };
  if (normalized === "image/svg+xml") return { label: "SVG", tone: "purple" };
  if (normalized.startsWith("image/")) return { label: "IMG", tone: "sky" };
  if (normalized.startsWith("video/")) return { label: "VID", tone: "violet" };
  if (normalized.startsWith("audio/")) return { label: "AUD", tone: "pink" };
  if (normalized.startsWith("font/")) return { label: "FONT", tone: "slate" };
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

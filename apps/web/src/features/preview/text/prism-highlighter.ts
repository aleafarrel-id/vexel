import type PrismNamespace from "prismjs";

/** Upper bound for client-side syntax highlighting to keep the main thread responsive on minified files. */
const MAX_HIGHLIGHT_CHARS = 250_000;

const EXT_TO_PRISM: Readonly<Record<string, string>> = {
  // Web & JS/TS
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  html: "markup",
  htm: "markup",
  xml: "markup",
  xsl: "markup",
  xslt: "markup",
  xsd: "markup",
  dtd: "markup",
  rss: "markup",
  atom: "markup",
  svg: "markup",
  vue: "markup",
  svelte: "markup",
  astro: "markup",
  css: "css",
  scss: "scss",
  sass: "sass",
  less: "less",
  // Data & Config
  json: "json",
  jsonc: "json",
  jsonl: "json",
  ndjson: "json",
  webmanifest: "json",
  map: "json",
  json5: "json5",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  env: "ini",
  properties: "properties",
  plist: "markup",
  csv: "csv",
  // Docs & Markup
  md: "markdown",
  mdx: "markdown",
  adoc: "asciidoc",
  asciidoc: "asciidoc",
  tex: "latex",
  latex: "latex",
  bib: "latex",
  // Backend & Systems Languages
  py: "python",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  rb: "ruby",
  swift: "swift",
  dart: "dart",
  lua: "lua",
  sql: "sql",
  graphql: "graphql",
  gql: "graphql",
  proto: "protobuf",
  prisma: "graphql",
  r: "r",
  rmd: "r",
  jl: "julia",
  ex: "elixir",
  exs: "elixir",
  erl: "erlang",
  hrl: "erlang",
  hs: "haskell",
  elm: "elm",
  clj: "clojure",
  cljs: "clojure",
  scala: "scala",
  groovy: "groovy",
  gradle: "groovy",
  zig: "zig",
  pl: "perl",
  pm: "perl",
  sol: "solidity",
  wgsl: "wgsl",
  glsl: "glsl",
  // Shell, Infra & Diffs
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  ksh: "bash",
  csh: "bash",
  ps1: "powershell",
  bat: "batch",
  dockerfile: "docker",
  mk: "makefile",
  cmake: "cmake",
  tf: "hcl",
  tfvars: "hcl",
  hcl: "hcl",
  nix: "nix",
  diff: "diff",
  patch: "diff",
  log: "log",
};

const SPECIAL_NAME_TO_PRISM: Readonly<Record<string, string>> = {
  dockerfile: "docker",
  makefile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  caddyfile: "nginx",
  ".env": "ini",
  ".gitignore": "ignore",
  ".gitattributes": "ignore",
  ".dockerignore": "ignore",
  ".editorconfig": "editorconfig",
  ".prettierrc": "json",
  ".eslintrc": "json",
  ".babelrc": "json",
  ".npmrc": "ini",
};

const MIME_TO_PRISM: Readonly<Record<string, string>> = {
  "application/json": "json",
  "application/javascript": "javascript",
  "application/x-javascript": "javascript",
  "text/javascript": "javascript",
  "application/typescript": "typescript",
  "text/typescript": "typescript",
  "text/html": "markup",
  "application/xml": "markup",
  "text/xml": "markup",
  "image/svg+xml": "markup",
  "text/css": "css",
  "text/markdown": "markdown",
  "application/yaml": "yaml",
  "application/x-yaml": "yaml",
  "text/yaml": "yaml",
  "application/toml": "toml",
  "application/sql": "sql",
  "text/csv": "csv",
  "application/x-sh": "bash",
  "application/x-httpd-php": "php",
  "text/x-python": "python",
};

/** Built-in grammars bundled with `prismjs` core entry. */
const CORE_LANGUAGES = new Set(["markup", "css", "clike", "javascript"]);

/** Peer grammar dependencies required before importing a Prism language component. */
const LANGUAGE_DEPS: Readonly<Record<string, readonly string[]>> = {
  jsx: ["markup", "javascript"],
  typescript: ["javascript"],
  tsx: ["jsx", "typescript"],
  scss: ["css"],
  sass: ["css"],
  less: ["css"],
  markdown: ["markup"],
  json5: ["json"],
  c: ["clike"],
  cpp: ["c"],
  csharp: ["clike"],
  java: ["clike"],
  kotlin: ["clike"],
  go: ["clike"],
  dart: ["clike"],
  scala: ["java"],
  groovy: ["clike"],
  solidity: ["clike"],
  glsl: ["c"],
  php: ["markup-templating", "clike"],
};

const LANGUAGE_LOADERS: Readonly<Record<string, () => Promise<unknown>>> = {
  asciidoc: () => import("prismjs/components/prism-asciidoc"),
  bash: () => import("prismjs/components/prism-bash"),
  batch: () => import("prismjs/components/prism-batch"),
  c: () => import("prismjs/components/prism-c"),
  clojure: () => import("prismjs/components/prism-clojure"),
  cmake: () => import("prismjs/components/prism-cmake"),
  cpp: () => import("prismjs/components/prism-cpp"),
  csharp: () => import("prismjs/components/prism-csharp"),
  csv: () => import("prismjs/components/prism-csv"),
  dart: () => import("prismjs/components/prism-dart"),
  diff: () => import("prismjs/components/prism-diff"),
  docker: () => import("prismjs/components/prism-docker"),
  editorconfig: () => import("prismjs/components/prism-editorconfig"),
  elixir: () => import("prismjs/components/prism-elixir"),
  elm: () => import("prismjs/components/prism-elm"),
  erlang: () => import("prismjs/components/prism-erlang"),
  glsl: () => import("prismjs/components/prism-glsl"),
  go: () => import("prismjs/components/prism-go"),
  graphql: () => import("prismjs/components/prism-graphql"),
  groovy: () => import("prismjs/components/prism-groovy"),
  haskell: () => import("prismjs/components/prism-haskell"),
  hcl: () => import("prismjs/components/prism-hcl"),
  ignore: () => import("prismjs/components/prism-ignore"),
  ini: () => import("prismjs/components/prism-ini"),
  java: () => import("prismjs/components/prism-java"),
  json: () => import("prismjs/components/prism-json"),
  json5: () => import("prismjs/components/prism-json5"),
  jsx: () => import("prismjs/components/prism-jsx"),
  julia: () => import("prismjs/components/prism-julia"),
  kotlin: () => import("prismjs/components/prism-kotlin"),
  latex: () => import("prismjs/components/prism-latex"),
  less: () => import("prismjs/components/prism-less"),
  log: () => import("prismjs/components/prism-log"),
  lua: () => import("prismjs/components/prism-lua"),
  makefile: () => import("prismjs/components/prism-makefile"),
  markdown: () => import("prismjs/components/prism-markdown"),
  "markup-templating": () => import("prismjs/components/prism-markup-templating"),
  nginx: () => import("prismjs/components/prism-nginx"),
  nix: () => import("prismjs/components/prism-nix"),
  perl: () => import("prismjs/components/prism-perl"),
  php: () => import("prismjs/components/prism-php"),
  powershell: () => import("prismjs/components/prism-powershell"),
  properties: () => import("prismjs/components/prism-properties"),
  protobuf: () => import("prismjs/components/prism-protobuf"),
  python: () => import("prismjs/components/prism-python"),
  r: () => import("prismjs/components/prism-r"),
  ruby: () => import("prismjs/components/prism-ruby"),
  rust: () => import("prismjs/components/prism-rust"),
  sass: () => import("prismjs/components/prism-sass"),
  scala: () => import("prismjs/components/prism-scala"),
  scss: () => import("prismjs/components/prism-scss"),
  solidity: () => import("prismjs/components/prism-solidity"),
  sql: () => import("prismjs/components/prism-sql"),
  swift: () => import("prismjs/components/prism-swift"),
  toml: () => import("prismjs/components/prism-toml"),
  tsx: () => import("prismjs/components/prism-tsx"),
  typescript: () => import("prismjs/components/prism-typescript"),
  wgsl: () => import("prismjs/components/prism-wgsl"),
  yaml: () => import("prismjs/components/prism-yaml"),
  zig: () => import("prismjs/components/prism-zig"),
};

let prismCorePromise: Promise<typeof PrismNamespace> | null = null;
const loadedLanguages = new Map<string, Promise<void>>();

async function getPrismCore(): Promise<typeof PrismNamespace> {
  if (!prismCorePromise) {
    prismCorePromise = import("prismjs")
      .then((mod) => {
        const prism = mod.default;
        // Prism language components register onto globalThis.Prism on evaluation.
        (globalThis as { Prism?: typeof PrismNamespace }).Prism = prism;
        return prism;
      })
      .catch((err) => {
        prismCorePromise = null;
        throw err;
      });
  }
  return prismCorePromise;
}

async function ensureLanguageLoaded(language: string): Promise<void> {
  if (CORE_LANGUAGES.has(language)) return;
  const cached = loadedLanguages.get(language);
  if (cached) return cached;

  const task = (async () => {
    const deps = LANGUAGE_DEPS[language];
    if (deps) {
      for (const dep of deps) {
        await ensureLanguageLoaded(dep);
      }
    }
    const loader = LANGUAGE_LOADERS[language];
    if (loader) {
      await loader();
    }
  })().catch((err) => {
    if (loadedLanguages.get(language) === task) {
      loadedLanguages.delete(language);
    }
    throw err;
  });

  loadedLanguages.set(language, task);
  return task;
}

/**
 * Resolves a filename and optional MIME type to a Prism grammar ID, or `null`
 * for plain prose/lyrics/ASCII files that should render without syntax tokens.
 */
export function resolvePrismLanguage(fileName: string, mimeType?: string | null): string | null {
  const lowerName = fileName.trim().toLowerCase();
  if (lowerName in SPECIAL_NAME_TO_PRISM) {
    return SPECIAL_NAME_TO_PRISM[lowerName] ?? null;
  }
  if (lowerName.startsWith(".env.")) {
    return "ini";
  }

  const dot = lowerName.lastIndexOf(".");
  if (dot > 0 && dot < lowerName.length - 1) {
    const ext = lowerName.slice(dot + 1);
    if (ext in EXT_TO_PRISM) {
      return EXT_TO_PRISM[ext] ?? null;
    }
  }

  const mime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime in MIME_TO_PRISM) {
    return MIME_TO_PRISM[mime] ?? null;
  }
  if (mime.endsWith("+json")) return "json";
  if (mime.endsWith("+xml")) return "markup";
  return null;
}

/**
 * Lazily loads PrismJS + the target grammar and returns escaped highlighted HTML,
 * or `null` if the file is empty, too large, or lacks a grammar.
 */
export async function highlightCode(content: string, language: string): Promise<string | null> {
  if (content.length === 0 || content.length > MAX_HIGHLIGHT_CHARS) {
    return null;
  }
  const prism = await getPrismCore();
  await ensureLanguageLoaded(language);
  const grammar = prism.languages[language];
  if (!grammar) {
    return null;
  }
  return prism.highlight(content, grammar, language);
}

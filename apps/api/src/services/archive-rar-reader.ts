import { createWriteStream, existsSync } from "node:fs";
import { readdir, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArchiveEntryDto } from "@vexel/shared";
import type { Subprocess } from "bun";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import { LocalDiskAdapter } from "../storage/local.adapter";
import {
  type ArchiveSecurityLimits,
  createByteLimitTransformStream,
  isSuspiciousCompressionRatio,
  normalizeArchiveEntryPath,
} from "./archive-security";

export const ARCHIVE_TEMP_FILE_PREFIX = "vexel-arch-";
export const ARCHIVE_TEMP_FILE_SUFFIX = ".tmp";
export const DEFAULT_ARCHIVE_TEMP_ORPHAN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_SLT_STDOUT_BYTES = 16 * 1024 * 1024; // 16 MiB cap for `7zz l -slt` text output
const MAX_STDERR_BYTES = 64 * 1024; // 64 KiB cap for subprocess stderr (anti-OOM)
const HEADER_SIZE_SLACK_BYTES = 64 * 1024; // 64 KiB slack for live byte-limit counter

/**
 * Builds a minimal sanitized environment for `7zz` child processes so sensitive Vexel
 * credentials (`DATABASE_URL`, `APP_SECRET`, `S3_SECRET_ACCESS_KEY`) are never exposed
 * in subprocess memory or `/proc/<pid>/environ`.
 */
export function buildSanitizedSubprocessEnv(tempDir: string): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? process.env.Path ?? "/usr/local/bin:/usr/bin:/bin",
    LANG: "C.UTF-8",
    TZ: "UTC",
    TMPDIR: tempDir,
    TEMP: tempDir,
    TMP: tempDir,
  };
  if (process.platform === "win32") {
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    if (process.env.ComSpec) env.ComSpec = process.env.ComSpec;
    if (process.env.PATHEXT) env.PATHEXT = process.env.PATHEXT;
    if (process.env.USERPROFILE) env.USERPROFILE = process.env.USERPROFILE;
    if (process.env.SYSTEMDRIVE) env.SYSTEMDRIVE = process.env.SYSTEMDRIVE;
  }
  return env;
}

export interface ParsedRarEntry {
  readonly dto: ArchiveEntryDto;
  /** Exact path string reported by 7z (validated against `-`/`@` injection before extraction). */
  readonly rawPath: string;
}

export interface ParsedRarManifest {
  readonly format: "rar";
  readonly isEncrypted: boolean;
  readonly headerEncrypted: boolean;
  readonly totalEntries: number;
  readonly totalUncompressedSize: number;
  readonly truncated: boolean;
  readonly entries: readonly ParsedRarEntry[];
  readonly entriesByPath: ReadonlyMap<string, ParsedRarEntry>;
  readonly approxBytes: number;
}

/**
 * Prevents 7-Zip CLI option injection (`-foo`) and `@listfile` arbitrary filesystem reads.
 */
export function isSafe7zEntryArg(rawPath: string): boolean {
  if (!rawPath || rawPath.length > 1024) return false;
  if (rawPath.startsWith("-") || rawPath.startsWith("@")) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional CLI argument safety check
  if (/[\u0000-\u001F\u007F]/.test(rawPath)) return false;
  return true;
}

/**
 * Atomically tracks aggregate temporary disk usage per container so concurrent S3 RAR
 * staging operations can never exhaust host `/tmp` or tmpfs on shared multi-container hosts.
 */
export class TempDiskQuotaManager {
  private usedBytes = 0;

  public constructor(private readonly maxTotalBytes: number) {}

  public get currentUsedBytes(): number {
    return this.usedBytes;
  }

  public reserve(bytes: number): () => void {
    const required = Math.max(0, Math.floor(bytes));
    if (required > this.maxTotalBytes || this.usedBytes + required > this.maxTotalBytes) {
      throw new AppError(
        "ARCHIVE_BUSY",
        503,
        "Archive staging space is currently busy. Please try again in a moment.",
        { retryAfterSec: 5 },
      );
    }
    this.usedBytes += required;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.usedBytes = Math.max(0, this.usedBytes - required);
    };
  }
}

/**
 * Multi-container-safe orphan sweeper for temporary RAR staging files.
 * Uses `mtime` age thresholds instead of blind deletion so even if replicas share a temp volume,
 * in-flight files belonging to sibling containers are never disturbed.
 */
export async function sweepOrphanArchiveTempFiles(
  tempDir: string,
  ttlMs = DEFAULT_ARCHIVE_TEMP_ORPHAN_TTL_MS,
  nowMs = Date.now(),
): Promise<number> {
  let deleted = 0;
  let entries: string[];
  try {
    entries = await readdir(tempDir);
  } catch {
    return 0;
  }

  const cutoffMs = nowMs - Math.max(0, ttlMs);
  for (const name of entries) {
    if (!name.startsWith(ARCHIVE_TEMP_FILE_PREFIX) || !name.endsWith(ARCHIVE_TEMP_FILE_SUFFIX)) {
      continue;
    }
    const fullPath = join(tempDir, name);
    try {
      const info = await stat(fullPath);
      if (info.isFile() && info.mtimeMs <= cutoffMs) {
        await unlink(fullPath);
        deleted += 1;
      }
    } catch {
      // Ignore ENOENT / races with active cleanup
    }
  }
  return deleted;
}

/**
 * Resolves a modern 7-Zip binary (`7zz` preferred over `7z`, plus standard Windows install paths).
 * Returns `null` if unavailable.
 */
export function resolveRarBinary(explicitBin?: string | undefined): string | null {
  if (explicitBin) {
    const resolved = Bun.which(explicitBin);
    if (resolved) return resolved;
    return explicitBin;
  }
  const onPath = Bun.which("7zz") ?? Bun.which("7z");
  if (onPath) return onPath;

  if (process.platform === "win32") {
    for (const candidate of [
      "C:\\Program Files\\7-Zip\\7z.exe",
      "C:\\Program Files (x86)\\7-Zip\\7z.exe",
    ]) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function parse7zTimestamp(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // Format: "2026-12-13 10:15:30" or "2026-12-13 10:15:30.1234567"
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(trimmed);
  if (!match) return null;
  const iso = `${match[1]}T${match[2]}Z`;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function is7zEncryptedStderr(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes("wrong password") ||
    lower.includes("can not open encrypted archive") ||
    lower.includes("cannot open encrypted archive") ||
    lower.includes("enter password")
  );
}

/**
 * Parses `7zz l -slt` technical listing output into a strictly validated `ParsedRarManifest`.
 */
export function parse7zSltOutput(
  stdout: string,
  limits: ArchiveSecurityLimits,
  archiveFileSize?: number,
): ParsedRarManifest {
  const lines = stdout.split(/\r?\n/);
  // Skip archive header block up to the `----------` separator if present
  const separatorIdx = lines.findIndex((line) => line.trim() === "----------");
  const startIdx = separatorIdx >= 0 ? separatorIdx + 1 : 0;

  const entries: ParsedRarEntry[] = [];
  const entriesByPath = new Map<string, ParsedRarEntry>();
  let currentBlock: Record<string, string> = {};
  let anyEncrypted = false;
  let hasSolidEntry = false;
  let totalUncompressedSize = 0;
  let approxBytes = 256;
  let truncated = false;
  let totalObservedEntries = 0;

  const flushBlock = () => {
    const block = currentBlock;
    currentBlock = {};
    const rawPath = block.Path;
    if (!rawPath) return;

    totalObservedEntries += 1;
    if (entries.length >= limits.maxEntries) {
      truncated = true;
      return;
    }

    const normalized = normalizeArchiveEntryPath(rawPath, limits);
    if (!normalized) {
      return;
    }

    const attrs = block.Attributes ?? "";
    const isSymlink =
      Boolean(block["Symbolic Link"]) ||
      Boolean(block["Hard Link"]) ||
      attrs.toLowerCase().includes("symbolic") ||
      /(?:^|\s)l[rwx-]{9}/.test(attrs) ||
      /(?:^|\s)L[A-Z_]*\b/.test(attrs) ||
      /\b[D_]*L\b/.test(attrs) ||
      /\bl\b/.test(attrs);
    const isDirectory =
      !isSymlink &&
      (block.Folder === "+" ||
        normalized.isTrailingSlashDirectory ||
        attrs.startsWith("D") ||
        attrs.startsWith("d"));
    const isEncrypted = block.Encrypted === "+";
    if (isEncrypted) {
      anyEncrypted = true;
    }

    const rawSize = Number.parseInt(block.Size ?? "0", 10);
    const rawPacked = Number.parseInt(block["Packed Size"] ?? "0", 10);
    const size = Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : 0;
    const compressedSize = Number.isFinite(rawPacked) && rawPacked >= 0 ? rawPacked : 0;

    if (!isDirectory && !isSymlink && compressedSize === 0 && size > 0) {
      hasSolidEntry = true;
    }

    // For solid RAR archives, 7z may leave Packed Size blank (0) on subsequent entries;
    // compare against the full archive size as a conservative upper bound on compressed size.
    const effectiveCompressedSize = compressedSize > 0 ? compressedSize : (archiveFileSize ?? 0);
    const suspiciousRatio =
      effectiveCompressedSize > 0
        ? isSuspiciousCompressionRatio(size, effectiveCompressedSize, limits.maxCompressionRatio)
        : size > limits.maxExtractBytes;

    const extractable =
      !isDirectory && !isSymlink && !isEncrypted && !suspiciousRatio && isSafe7zEntryArg(rawPath);

    const dto: ArchiveEntryDto = {
      path: normalized.path,
      name: normalized.name,
      parentPath: normalized.parentPath,
      isDirectory,
      isSymlink,
      size: isDirectory ? 0 : size,
      compressedSize: isDirectory ? 0 : compressedSize,
      isEncrypted,
      extractable,
      lastModified: parse7zTimestamp(block.Modified),
    };

    const existing = entriesByPath.get(dto.path);
    if (existing) {
      // RAR supports duplicate/versioned entry paths; `7zz e -so` concatenates all matching
      // entries back-to-back into stdout, so mark duplicate paths non-extractable.
      if (existing.dto.extractable) {
        const updated: ParsedRarEntry = {
          ...existing,
          dto: { ...existing.dto, extractable: false },
        };
        entriesByPath.set(dto.path, updated);
        const idx = entries.indexOf(existing);
        if (idx >= 0) entries[idx] = updated;
      }
      return;
    }

    if (!isDirectory && !isSymlink) {
      totalUncompressedSize += size;
    }
    const parsed: ParsedRarEntry = { dto, rawPath };
    entriesByPath.set(dto.path, parsed);
    entries.push(parsed);
    approxBytes += dto.path.length * 2 + rawPath.length * 2 + 192;
  };

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      flushBlock();
      continue;
    }
    const eqIdx = line.indexOf(" = ");
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      const val = line.slice(eqIdx + 3);
      currentBlock[key] = val;
    }
  }
  flushBlock();

  // For solid RAR archives, individual entries can stay under the ratio cap while the
  // aggregate unpacked size across all entries forms a decompression bomb.
  if (
    hasSolidEntry &&
    archiveFileSize !== undefined &&
    archiveFileSize > 0 &&
    isSuspiciousCompressionRatio(totalUncompressedSize, archiveFileSize, limits.maxCompressionRatio)
  ) {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!entry || !entry.dto.extractable) continue;
      const updated: ParsedRarEntry = {
        rawPath: entry.rawPath,
        dto: { ...entry.dto, extractable: false },
      };
      entries[i] = updated;
      entriesByPath.set(updated.dto.path, updated);
    }
  }

  return {
    format: "rar",
    isEncrypted: anyEncrypted,
    headerEncrypted: false,
    totalEntries: Math.max(entries.length, totalObservedEntries),
    totalUncompressedSize,
    truncated,
    entries,
    entriesByPath,
    approxBytes,
  };
}

export interface ArchiveRarReaderConfig {
  readonly enabled: boolean;
  readonly maxRarBytes: number;
  readonly tempTotalMaxBytes: number;
  readonly tempDir?: string | undefined;
  readonly binaryPath?: string | undefined;
  readonly instanceId: string;
  readonly listTimeoutMs?: number | undefined;
  readonly extractTimeoutMs?: number | undefined;
}

interface StagedArchiveHandle {
  readonly filePath: string;
  readonly cleanup: () => Promise<void>;
}

/**
 * Hardened, multi-container-safe RAR4/RAR5 reader powered by `7zz`/`7z` subprocesses.
 * - Zero shell execution (`Bun.spawn` arg arrays only).
 * - `-p` + `stdin: "ignore"` prevents encrypted-header hangs.
 * - `-bd -spd --` + prefix rejection blocks option & `@listfile` injection.
 * - Aggregate temp disk quota + zero-copy local disk read + orphan sweeper.
 */
export class ArchiveRarReader {
  private readonly enabled: boolean;
  private readonly maxRarBytes: number;
  private readonly tempDir: string;
  private readonly instanceId: string;
  private readonly listTimeoutMs: number;
  private readonly extractTimeoutMs: number;
  private readonly binaryPath: string | null;
  private readonly tempQuota: TempDiskQuotaManager;
  private readonly activeProcs = new Set<Subprocess>();
  private readonly activeTempCleanups = new Set<() => Promise<void>>();

  public constructor(
    private readonly storage: StorageAdapter,
    config: ArchiveRarReaderConfig,
  ) {
    this.enabled = config.enabled;
    this.maxRarBytes = config.maxRarBytes;
    this.tempDir = config.tempDir ?? tmpdir();
    this.instanceId = config.instanceId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "node";
    this.listTimeoutMs = config.listTimeoutMs ?? 15_000;
    this.extractTimeoutMs = config.extractTimeoutMs ?? 120_000;
    // Always detect binary at startup so toggling RAR on/off in Admin Settings works immediately without restart
    this.binaryPath = resolveRarBinary(config.binaryPath);
    this.tempQuota = new TempDiskQuotaManager(config.tempTotalMaxBytes);
  }

  public hasBinary(): boolean {
    return this.binaryPath !== null;
  }

  public isAvailable(enabledOverride?: boolean): boolean {
    const effectiveEnabled = enabledOverride ?? this.enabled;
    return effectiveEnabled && this.binaryPath !== null;
  }

  public get tempDirectory(): string {
    return this.tempDir;
  }

  public async sweepOrphans(ttlMs = DEFAULT_ARCHIVE_TEMP_ORPHAN_TTL_MS): Promise<number> {
    return sweepOrphanArchiveTempFiles(this.tempDir, ttlMs);
  }

  public abortAll(): void {
    for (const proc of this.activeProcs) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
    this.activeProcs.clear();
    for (const cleanup of this.activeTempCleanups) {
      void cleanup().catch(() => undefined);
    }
    this.activeTempCleanups.clear();
  }

  private assertReady(
    fileSize: number,
    options?: {
      readonly enabledOverride?: boolean | undefined;
      readonly maxRarBytesOverride?: number | undefined;
    },
  ): string {
    const effectiveEnabled = options?.enabledOverride ?? this.enabled;
    const effectiveMaxRarBytes = options?.maxRarBytesOverride ?? this.maxRarBytes;
    if (!effectiveEnabled || !this.binaryPath) {
      throw new AppError(
        "ARCHIVE_FORMAT_DISABLED",
        501,
        "RAR archive preview is not enabled on this server. Download the archive to view its contents.",
      );
    }
    if (fileSize > effectiveMaxRarBytes) {
      throw new AppError(
        "ARCHIVE_TOO_LARGE",
        413,
        "This RAR archive exceeds the maximum preview size limit. Download the full archive instead.",
      );
    }
    return this.binaryPath;
  }

  private async stageArchiveFile(
    storageKey: string,
    fileSize: number,
    signal?: AbortSignal,
  ): Promise<StagedArchiveHandle> {
    // Zero-copy fast path for LocalDiskAdapter: read directly from validated sharded blob
    if (this.storage instanceof LocalDiskAdapter) {
      const localPath = this.storage.resolveShardedPath(storageKey);
      return {
        filePath: localPath,
        cleanup: async () => undefined,
      };
    }

    // S3/R2 multi-container cloud path: reserve aggregate temp quota and stream to unique temp file
    const releaseQuota = this.tempQuota.reserve(fileSize);
    const tempFilePath = join(
      this.tempDir,
      `${ARCHIVE_TEMP_FILE_PREFIX}${this.instanceId}-${crypto.randomUUID()}${ARCHIVE_TEMP_FILE_SUFFIX}`,
    );

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      this.activeTempCleanups.delete(cleanup);
      try {
        await unlink(tempFilePath);
      } catch {
        // already removed
      } finally {
        releaseQuota();
      }
    };
    this.activeTempCleanups.add(cleanup);

    try {
      const { stream } = await this.storage.getStream({ key: storageKey, knownSize: fileSize });
      const reader = stream.getReader();
      const writer = createWriteStream(tempFilePath, { flags: "wx", mode: 0o600 });
      let written = 0;

      const onAbort = () => {
        void reader.cancel().catch(() => undefined);
        writer.destroy(new DOMException("Archive staging aborted.", "AbortError"));
      };
      if (signal?.aborted) {
        onAbort();
        throw new DOMException("Archive staging aborted.", "AbortError");
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          written += value.byteLength;
          if (written > fileSize + HEADER_SIZE_SLACK_BYTES) {
            throw new AppError("ARCHIVE_TOO_LARGE", 413, "Archive exceeded expected size.");
          }
          if (!writer.write(value)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => {
                writer.off("error", onErr);
                resolve();
              };
              const onErr = (err: Error) => {
                writer.off("drain", onDrain);
                reject(err);
              };
              writer.once("drain", onDrain);
              writer.once("error", onErr);
            });
          }
        }
        await new Promise<void>((resolve, reject) => {
          writer.end(() => resolve());
          writer.once("error", reject);
        });
      } catch (err) {
        writer.destroy();
        throw err;
      } finally {
        signal?.removeEventListener("abort", onAbort);
        try {
          reader.releaseLock();
        } catch {
          // already released
        }
      }

      return { filePath: tempFilePath, cleanup };
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  public async inspectRarArchive(params: {
    readonly storageKey: string;
    readonly fileSize: number;
    readonly limits: ArchiveSecurityLimits;
    readonly enabledOverride?: boolean | undefined;
    readonly maxRarBytesOverride?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ParsedRarManifest> {
    const bin = this.assertReady(params.fileSize, {
      enabledOverride: params.enabledOverride,
      maxRarBytesOverride: params.maxRarBytesOverride,
    });
    const staged = await this.stageArchiveFile(params.storageKey, params.fileSize, params.signal);

    try {
      if (params.signal?.aborted) {
        throw new DOMException("Archive inspection aborted.", "AbortError");
      }
      const proc = Bun.spawn([bin, "l", "-slt", "-bd", "-spd", "-p", "--", staged.filePath], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: buildSanitizedSubprocessEnv(this.tempDir),
      });
      this.activeProcs.add(proc);

      let timedOut = false;
      const killProc = () => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // already dead
        }
      };

      const timeoutId = setTimeout(() => {
        timedOut = true;
        killProc();
      }, this.listTimeoutMs);

      const onAbort = () => killProc();
      params.signal?.addEventListener("abort", onAbort, { once: true });

      try {
        const [stdoutBytes, stderrBytes, exitCode] = await Promise.all([
          readBoundedStream(proc.stdout, MAX_SLT_STDOUT_BYTES, killProc),
          readBoundedStreamBestEffort(proc.stderr, MAX_STDERR_BYTES),
          proc.exited,
        ]);
        const stderrText = new TextDecoder("utf-8", { fatal: false }).decode(stderrBytes);

        if (params.signal?.aborted) {
          throw new DOMException("Archive inspection aborted.", "AbortError");
        }
        if (timedOut) {
          throw new AppError("ARCHIVE_BUSY", 503, "Archive inspection timed out.", {
            retryAfterSec: 5,
          });
        }

        if (exitCode !== 0) {
          if (is7zEncryptedStderr(stderrText)) {
            throw new AppError(
              "ARCHIVE_ENCRYPTED_HEADER",
              422,
              "This archive has encrypted headers and cannot be previewed without a password.",
            );
          }
          throw new AppError("INVALID_ARCHIVE", 422, "This file is not a valid RAR archive.");
        }

        const stdoutText = new TextDecoder("utf-8", { fatal: false }).decode(stdoutBytes);
        return parse7zSltOutput(stdoutText, params.limits, params.fileSize);
      } finally {
        clearTimeout(timeoutId);
        params.signal?.removeEventListener("abort", onAbort);
        this.activeProcs.delete(proc);
      }
    } finally {
      await staged.cleanup();
    }
  }

  public async extractRarEntryStream(params: {
    readonly storageKey: string;
    readonly fileSize: number;
    readonly entry: ParsedRarEntry;
    readonly limits: ArchiveSecurityLimits;
    readonly enabledOverride?: boolean | undefined;
    readonly maxRarBytesOverride?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ReadableStream<Uint8Array>> {
    const bin = this.assertReady(params.fileSize, {
      enabledOverride: params.enabledOverride,
      maxRarBytesOverride: params.maxRarBytesOverride,
    });
    const { dto, rawPath } = params.entry;

    if (dto.isDirectory || dto.isSymlink) {
      throw new AppError(
        "UNSUPPORTED_ARCHIVE_ENTRY",
        422,
        "Directories and symbolic links cannot be extracted.",
      );
    }
    if (dto.isEncrypted) {
      throw new AppError(
        "UNSUPPORTED_ARCHIVE_ENTRY",
        422,
        "Encrypted archive entries cannot be extracted online. Download the full archive instead.",
      );
    }
    if (!dto.extractable || !isSafe7zEntryArg(rawPath)) {
      throw new AppError(
        "UNSUPPORTED_ARCHIVE_ENTRY",
        422,
        "This entry cannot be extracted individually. Download the full archive instead.",
      );
    }
    if (dto.size > params.limits.maxExtractBytes) {
      throw new AppError(
        "ARCHIVE_TOO_LARGE",
        413,
        "This file exceeds the maximum single-file extraction limit. Download the full archive instead.",
      );
    }

    const staged = await this.stageArchiveFile(params.storageKey, params.fileSize, params.signal);
    const maxAllowedBytes = Math.min(
      dto.size + HEADER_SIZE_SLACK_BYTES,
      params.limits.maxExtractBytes,
    );

    if (params.signal?.aborted) {
      await staged.cleanup();
      throw new DOMException("Archive extraction aborted.", "AbortError");
    }

    let proc: Subprocess<"ignore", "pipe", "pipe">;
    try {
      proc = Bun.spawn(
        [bin, "e", "-so", "-bd", "-spd", "-mmt1", "-p", "--", staged.filePath, rawPath],
        {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          env: buildSanitizedSubprocessEnv(this.tempDir),
        },
      );
    } catch (err) {
      await staged.cleanup();
      throw err;
    }
    this.activeProcs.add(proc);

    let finalized = false;
    let timedOut = false;
    let aborted = false;
    const finalize = (kill = false) => {
      if (finalized) return;
      finalized = true;
      clearTimeout(timeoutId);
      params.signal?.removeEventListener("abort", onAbort);
      if (kill) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // already exited
        }
      }
      void proc.exited
        .catch(() => undefined)
        .finally(() => {
          this.activeProcs.delete(proc);
          void staged.cleanup();
        });
    };

    const timeoutId = setTimeout(() => {
      timedOut = true;
      finalize(true);
    }, this.extractTimeoutMs);
    const onAbort = () => {
      aborted = true;
      finalize(true);
    };
    params.signal?.addEventListener("abort", onAbort, { once: true });

    // Drain stderr without buffering in RAM so a noisy/corrupt RAR can never stall pipes or cause OOM
    void drainAndDiscardStream(proc.stderr);

    const stdoutReader = proc.stdout.getReader();
    let cancelled = false;
    const guardedStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await stdoutReader.read();
          if (done) {
            stdoutReader.releaseLock();
            const exitCode = await proc.exited.catch(() => -1);
            finalize(false);
            if (cancelled) {
              return;
            }
            if (timedOut) {
              controller.error(
                new AppError("ARCHIVE_BUSY", 503, "Archive extraction timed out.", {
                  retryAfterSec: 5,
                }),
              );
              return;
            }
            if (aborted) {
              controller.error(new DOMException("Archive extraction aborted.", "AbortError"));
              return;
            }
            if (exitCode !== 0) {
              controller.error(
                new AppError("INVALID_ARCHIVE", 422, "Failed to extract entry from archive."),
              );
              return;
            }
            controller.close();
            return;
          }
          if (!cancelled && value && value.byteLength > 0) {
            controller.enqueue(value);
          }
        } catch (err) {
          try {
            stdoutReader.releaseLock();
          } catch {
            // already released
          }
          finalize(true);
          if (!cancelled) {
            controller.error(err);
          }
        }
      },
      cancel() {
        cancelled = true;
        void stdoutReader.cancel().catch(() => undefined);
        finalize(true);
      },
    });

    return guardedStream.pipeThrough(
      createByteLimitTransformStream(maxAllowedBytes, () => finalize(true)),
    );
  }
}

async function readBoundedStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onExceed: () => void,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        onExceed();
        await reader.cancel().catch(() => undefined);
        throw new AppError("ARCHIVE_TOO_LARGE", 413, "Archive metadata listing exceeded limit.");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Reads at most `maxBytes` from a diagnostic stream, discarding any excess to prevent OOM. */
async function readBoundedStreamBestEffort(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let kept = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (kept < maxBytes) {
        const remaining = maxBytes - kept;
        const slice = value.byteLength <= remaining ? value : value.subarray(0, remaining);
        chunks.push(slice);
        kept += slice.byteLength;
      }
    }
  } catch {
    // best-effort diagnostic capture
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }

  const out = new Uint8Array(kept);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Drains a subprocess pipe with zero memory retention so the child process never blocks on full pipe buffers. */
async function drainAndDiscardStream(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
  } catch {
    // ignore pipe errors on kill
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}

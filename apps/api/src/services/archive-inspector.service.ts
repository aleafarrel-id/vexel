import type { ArchiveCapabilities, ArchivePreviewResponse } from "@vexel/shared";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import { ArchiveRarReader, type ParsedRarManifest } from "./archive-rar-reader";
import {
  type ArchiveSecurityLimits,
  DEFAULT_ARCHIVE_SECURITY_LIMITS,
  detectArchiveMagicFormat,
  normalizeArchiveEntryPath,
} from "./archive-security";
import {
  type ParsedZipManifest,
  extractZipEntryStream,
  inspectZipArchive,
} from "./archive-zip-reader";

type ParsedArchiveManifest = ParsedZipManifest | ParsedRarManifest;

export interface ArchiveExtractStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly fileName: string;
  readonly declaredSize: number;
}

export interface ArchiveInspectorConfig {
  readonly limits?: Partial<ArchiveSecurityLimits> | undefined;
  readonly zipConcurrency?: number | undefined;
  readonly zipMaxQueue?: number | undefined;
  readonly rarConcurrency?: number | undefined;
  readonly rarMaxQueue?: number | undefined;
  readonly cacheMaxBytes?: number | undefined;
  readonly cacheMaxItems?: number | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly rarEnabled?: boolean | undefined;
  readonly maxRarBytes?: number | undefined;
  readonly tempTotalMaxBytes?: number | undefined;
  readonly tempDir?: string | undefined;
  readonly rarBinaryPath?: string | undefined;
  readonly instanceId?: string | undefined;
  readonly listTimeoutMs?: number | undefined;
  readonly extractTimeoutMs?: number | undefined;
}

interface ManifestCacheEntry {
  readonly manifest: ParsedArchiveManifest;
  readonly expiresAt: number;
}

class BoundedSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  public constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueue: number,
  ) {}

  public async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new DOMException("Archive operation aborted.", "AbortError");
    }

    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return this.createReleaser();
    }

    if (this.waiters.length >= this.maxQueue) {
      throw new AppError(
        "ARCHIVE_BUSY",
        503,
        "Archive inspection is currently busy. Please try again in a moment.",
        { retryAfterSec: 3 },
      );
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.waiters.indexOf(wake);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new DOMException("Archive operation aborted.", "AbortError"));
      };
      const wake = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) {
          reject(new DOMException("Archive operation aborted.", "AbortError"));
          return;
        }
        this.active += 1;
        resolve();
      };
      this.waiters.push(wake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });

    return this.createReleaser();
  }

  private createReleaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      while (this.waiters.length > 0 && this.active < this.maxConcurrent) {
        const next = this.waiters.shift();
        if (next) next();
      }
    };
  }
}

/**
 * Stateless, multi-container-safe archive inspection & single-file streaming orchestrator.
 * - Zero database writes (bounded in-memory LRU keyed by `storageKey:fileSize`).
 * - Singleflight deduplication prevents duplicate R2/S3 range reads under concurrent load.
 * - Fail-fast bounded concurrency semaphore protects shared host RAM/CPU across replicas.
 */
interface InFlightManifestEntry {
  readonly promise: Promise<ParsedArchiveManifest>;
  readonly controller: AbortController;
  waiters: number;
}

export class ArchiveInspectorService {
  private readonly limits: ArchiveSecurityLimits;
  private readonly zipSemaphore: BoundedSemaphore;
  private readonly rarSemaphore: BoundedSemaphore;
  private readonly rarReader: ArchiveRarReader;
  private readonly cache = new Map<string, ManifestCacheEntry>();
  private readonly inFlight = new Map<string, InFlightManifestEntry>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly cacheMaxBytes: number;
  private readonly cacheMaxItems: number;
  private readonly cacheTtlMs: number;
  private readonly rarEnabled: boolean;
  private readonly maxRarBytes: number;
  private cacheBytes = 0;
  private draining = false;

  public constructor(
    private readonly storage: StorageAdapter,
    config?: ArchiveInspectorConfig,
  ) {
    this.limits = {
      ...DEFAULT_ARCHIVE_SECURITY_LIMITS,
      ...(config?.limits ?? {}),
    };
    this.zipSemaphore = new BoundedSemaphore(
      Math.max(1, config?.zipConcurrency ?? 6),
      Math.max(0, config?.zipMaxQueue ?? 12),
    );
    this.rarSemaphore = new BoundedSemaphore(
      Math.max(1, config?.rarConcurrency ?? 2),
      Math.max(0, config?.rarMaxQueue ?? 4),
    );
    this.cacheMaxBytes = Math.max(64 * 1024, config?.cacheMaxBytes ?? 16 * 1024 * 1024);
    this.cacheMaxItems = Math.max(1, config?.cacheMaxItems ?? 200);
    this.cacheTtlMs = Math.max(1_000, config?.cacheTtlMs ?? 15 * 60 * 1000);
    this.rarEnabled = Boolean(config?.rarEnabled);
    this.maxRarBytes = Math.max(0, config?.maxRarBytes ?? 100 * 1024 * 1024);
    this.rarReader = new ArchiveRarReader(storage, {
      enabled: this.rarEnabled,
      maxRarBytes: this.maxRarBytes,
      tempTotalMaxBytes: config?.tempTotalMaxBytes ?? 200 * 1024 * 1024,
      tempDir: config?.tempDir,
      binaryPath: config?.rarBinaryPath,
      instanceId: config?.instanceId ?? "vexel",
      listTimeoutMs: config?.listTimeoutMs,
      extractTimeoutMs: config?.extractTimeoutMs,
    });
  }

  public hasRarBinary(): boolean {
    return this.rarReader.hasBinary();
  }

  public getCapabilities(overrides?: {
    readonly maxExtractBytes?: number | undefined;
    readonly rarEnabled?: boolean | undefined;
    readonly maxRarBytes?: number | undefined;
  }): ArchiveCapabilities {
    return {
      zip: true,
      rar: this.rarReader.isAvailable(overrides?.rarEnabled),
      maxRarBytes: this.resolveEffectiveMaxRarBytes(overrides?.maxRarBytes),
      maxExtractBytes: this.resolveEffectiveMaxExtractBytes(overrides?.maxExtractBytes),
    };
  }

  private resolveEffectiveMaxRarBytes(override?: number): number {
    if (typeof override === "number" && Number.isFinite(override) && override > 0) {
      return Math.min(200 * 1024 * 1024, Math.max(1024 * 1024, Math.floor(override)));
    }
    return this.maxRarBytes;
  }

  public async sweepOrphanTempFiles(): Promise<number> {
    return this.rarReader.sweepOrphans();
  }

  private resolveEffectiveMaxExtractBytes(override?: number): number {
    if (typeof override === "number" && Number.isFinite(override) && override > 0) {
      return Math.min(4 * 1024 * 1024 * 1024, Math.max(1024 * 1024, Math.floor(override)));
    }
    return this.limits.maxExtractBytes;
  }

  public clearCache(): void {
    this.cache.clear();
    this.cacheBytes = 0;
  }

  /** Cancels every active archive read/extraction and RAR subprocess during graceful container shutdown. */
  public abortAll(): void {
    this.draining = true;
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
    this.inFlight.clear();
    this.rarReader.abortAll();
    this.clearCache();
  }

  private getCachedManifest(cacheKey: string): ParsedArchiveManifest | null {
    const entry = this.cache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(cacheKey);
      this.cacheBytes = Math.max(0, this.cacheBytes - entry.manifest.approxBytes);
      return null;
    }
    // Refresh LRU order
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, entry);
    return entry.manifest;
  }

  private setCachedManifest(cacheKey: string, manifest: ParsedArchiveManifest): void {
    if (manifest.approxBytes > this.cacheMaxBytes) {
      return;
    }
    const existing = this.cache.get(cacheKey);
    if (existing) {
      this.cache.delete(cacheKey);
      this.cacheBytes = Math.max(0, this.cacheBytes - existing.manifest.approxBytes);
    }

    while (
      this.cache.size >= this.cacheMaxItems ||
      this.cacheBytes + manifest.approxBytes > this.cacheMaxBytes
    ) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (oldest) {
        this.cacheBytes = Math.max(0, this.cacheBytes - oldest.manifest.approxBytes);
      }
    }

    this.cache.set(cacheKey, {
      manifest,
      expiresAt: Date.now() + this.cacheTtlMs,
    });
    this.cacheBytes += manifest.approxBytes;
  }

  private awaitWithSignal(
    cacheKey: string,
    entry: InFlightManifestEntry,
    signal?: AbortSignal,
  ): Promise<ParsedArchiveManifest> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException("Archive inspection aborted.", "AbortError"));
    }

    entry.waiters += 1;
    let released = false;
    const releaseWaiter = (shouldAbortIfLast: boolean) => {
      if (released) return;
      released = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (shouldAbortIfLast && entry.waiters === 0) {
        if (this.inFlight.get(cacheKey) === entry) {
          this.inFlight.delete(cacheKey);
        }
        entry.controller.abort();
      }
    };

    if (!signal) {
      return entry.promise.finally(() => releaseWaiter(false));
    }

    return new Promise<ParsedArchiveManifest>((resolve, reject) => {
      const onAbort = () => {
        releaseWaiter(true);
        reject(new DOMException("Archive inspection aborted.", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });

      entry.promise.then(
        (manifest) => {
          signal.removeEventListener("abort", onAbort);
          releaseWaiter(false);
          resolve(manifest);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          releaseWaiter(false);
          reject(err);
        },
      );
    });
  }

  private async resolveManifest(params: {
    readonly storageKey: string;
    readonly fileSize: number;
    readonly rarEnabled?: boolean | undefined;
    readonly maxRarBytes?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ParsedArchiveManifest> {
    if (params.signal?.aborted) {
      throw new DOMException("Archive inspection aborted.", "AbortError");
    }

    const cacheKey = `${params.storageKey}:${params.fileSize}`;
    const cached = this.getCachedManifest(cacheKey);
    if (cached) {
      if (cached.format === "rar") {
        if (!this.rarReader.isAvailable(params.rarEnabled)) {
          throw new AppError(
            "ARCHIVE_FORMAT_DISABLED",
            501,
            "RAR archive preview is not enabled on this server. Download the full archive instead.",
          );
        }
        const effectiveMaxRarBytes = this.resolveEffectiveMaxRarBytes(params.maxRarBytes);
        if (params.fileSize > effectiveMaxRarBytes) {
          throw new AppError(
            "ARCHIVE_TOO_LARGE",
            413,
            "This RAR archive exceeds the maximum preview size limit. Download the full archive instead.",
          );
        }
      }
      return cached;
    }

    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight && !existingFlight.controller.signal.aborted) {
      return this.awaitWithSignal(cacheKey, existingFlight, params.signal);
    }

    const internalController = new AbortController();
    this.activeControllers.add(internalController);

    const flightPromise = (async (): Promise<ParsedArchiveManifest> => {
      let releaseZip: (() => void) | null = null;
      let releaseRar: (() => void) | null = null;
      try {
        releaseZip = await this.zipSemaphore.acquire(internalController.signal);
        if (params.fileSize < 4) {
          throw new AppError("INVALID_ARCHIVE", 422, "This file is not a valid archive.");
        }
        const head = await this.storage.readRange({
          key: params.storageKey,
          range: { start: 0, end: Math.min(7, params.fileSize - 1) },
          knownSize: params.fileSize,
          signal: internalController.signal,
        });
        const detectedFormat = detectArchiveMagicFormat(head);
        if (detectedFormat === "rar") {
          // Immediately free the ZIP slot before acquiring the isolated RAR slot
          releaseZip();
          releaseZip = null;
          if (!this.rarReader.isAvailable(params.rarEnabled)) {
            throw new AppError(
              "ARCHIVE_FORMAT_DISABLED",
              501,
              "RAR archive preview is not enabled on this server. Download the full archive instead.",
            );
          }
          releaseRar = await this.rarSemaphore.acquire(internalController.signal);
          const manifest = await this.rarReader.inspectRarArchive({
            storageKey: params.storageKey,
            fileSize: params.fileSize,
            limits: this.limits,
            enabledOverride: params.rarEnabled,
            maxRarBytesOverride: this.resolveEffectiveMaxRarBytes(params.maxRarBytes),
            signal: internalController.signal,
          });
          this.setCachedManifest(cacheKey, manifest);
          return manifest;
        }
        if (detectedFormat !== "zip") {
          throw new AppError("INVALID_ARCHIVE", 422, "This file is not a valid ZIP archive.");
        }

        const manifest = await inspectZipArchive({
          storage: this.storage,
          storageKey: params.storageKey,
          fileSize: params.fileSize,
          limits: this.limits,
          preverifiedHead: head,
          signal: internalController.signal,
        });
        this.setCachedManifest(cacheKey, manifest);
        return manifest;
      } finally {
        releaseZip?.();
        releaseRar?.();
        if (this.inFlight.get(cacheKey)?.controller === internalController) {
          this.inFlight.delete(cacheKey);
        }
        this.activeControllers.delete(internalController);
      }
    })();

    // Prevent unhandled rejection if all waiters abort before the background promise settles
    flightPromise.catch(() => undefined);

    const entry: InFlightManifestEntry = {
      promise: flightPromise,
      controller: internalController,
      waiters: 0,
    };
    this.inFlight.set(cacheKey, entry);
    return this.awaitWithSignal(cacheKey, entry, params.signal);
  }

  public async inspectArchive(params: {
    readonly nodeId: string;
    readonly fileName: string;
    readonly storageKey: string;
    readonly fileSize: number;
    readonly maxExtractBytes?: number | undefined;
    readonly rarEnabled?: boolean | undefined;
    readonly maxRarBytes?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ArchivePreviewResponse> {
    if (this.draining) {
      throw new AppError("ARCHIVE_BUSY", 503, "Server is shutting down.", { retryAfterSec: 5 });
    }
    const manifest = await this.resolveManifest({
      storageKey: params.storageKey,
      fileSize: params.fileSize,
      rarEnabled: params.rarEnabled,
      maxRarBytes: params.maxRarBytes,
      signal: params.signal,
    });
    const effectiveMaxExtractBytes = this.resolveEffectiveMaxExtractBytes(params.maxExtractBytes);

    return {
      nodeId: params.nodeId,
      fileName: params.fileName,
      format: manifest.format,
      isEncrypted: manifest.isEncrypted,
      headerEncrypted: manifest.headerEncrypted,
      totalEntries: manifest.totalEntries,
      totalUncompressedSize: manifest.totalUncompressedSize,
      truncated: manifest.truncated,
      entries: manifest.entries.map((entry) => ({
        ...entry.dto,
        extractable: entry.dto.extractable && entry.dto.size <= effectiveMaxExtractBytes,
      })),
    };
  }

  /**
   * Validates an archive entry for `HEAD /archive-extract` probes without acquiring
   * an extraction semaphore slot, spawning `7zz`, or opening a content stream.
   */
  public async headArchiveEntry(params: {
    readonly storageKey: string;
    readonly fileSize: number;
    readonly entryPath: string;
    readonly maxExtractBytes?: number | undefined;
    readonly rarEnabled?: boolean | undefined;
    readonly maxRarBytes?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<{
    readonly fileName: string;
    readonly declaredSize: number;
  }> {
    if (this.draining) {
      throw new AppError("ARCHIVE_BUSY", 503, "Server is shutting down.", { retryAfterSec: 5 });
    }
    const normalized = normalizeArchiveEntryPath(params.entryPath, this.limits);
    if (!normalized) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid archive entry path.");
    }

    const manifest = await this.resolveManifest({
      storageKey: params.storageKey,
      fileSize: params.fileSize,
      rarEnabled: params.rarEnabled,
      maxRarBytes: params.maxRarBytes,
      signal: params.signal,
    });

    const entry = manifest.entriesByPath.get(normalized.path);
    if (!entry) {
      throw new AppError("NODE_NOT_FOUND", 404, "Requested file was not found inside the archive.");
    }

    const effectiveMaxExtractBytes = this.resolveEffectiveMaxExtractBytes(params.maxExtractBytes);
    const { dto } = entry;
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
    if (
      manifest.format === "zip" &&
      "compressionMethod" in entry &&
      entry.compressionMethod !== 0 &&
      entry.compressionMethod !== 8
    ) {
      throw new AppError(
        "UNSUPPORTED_ARCHIVE_ENTRY",
        422,
        "This entry uses an unsupported compression method. Download the full archive instead.",
      );
    }
    if (!dto.extractable) {
      throw new AppError(
        manifest.format === "zip" ? "ARCHIVE_TOO_LARGE" : "UNSUPPORTED_ARCHIVE_ENTRY",
        manifest.format === "zip" ? 413 : 422,
        "This entry cannot be extracted individually. Download the full archive instead.",
      );
    }
    if (dto.size > effectiveMaxExtractBytes) {
      throw new AppError(
        "ARCHIVE_TOO_LARGE",
        413,
        "This file exceeds the maximum single-file extraction limit. Download the full archive instead.",
      );
    }

    return {
      fileName: dto.name,
      declaredSize: dto.size,
    };
  }

  public async extractArchiveEntry(params: {
    readonly storageKey: string;
    readonly fileSize: number;
    readonly entryPath: string;
    readonly maxExtractBytes?: number | undefined;
    readonly rarEnabled?: boolean | undefined;
    readonly maxRarBytes?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<{
    readonly stream: ReadableStream<Uint8Array>;
    readonly fileName: string;
    readonly declaredSize: number;
  }> {
    if (this.draining) {
      throw new AppError("ARCHIVE_BUSY", 503, "Server is shutting down.", { retryAfterSec: 5 });
    }
    const normalized = normalizeArchiveEntryPath(params.entryPath, this.limits);
    if (!normalized) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid archive entry path.");
    }

    // Stateless lookup: if cache is cold on another replica, resolveManifest rebuilds it transparently.
    const manifest = await this.resolveManifest({
      storageKey: params.storageKey,
      fileSize: params.fileSize,
      rarEnabled: params.rarEnabled,
      maxRarBytes: params.maxRarBytes,
      signal: params.signal,
    });

    const entry = manifest.entriesByPath.get(normalized.path);
    if (!entry) {
      throw new AppError("NODE_NOT_FOUND", 404, "Requested file was not found inside the archive.");
    }

    if (params.signal?.aborted) {
      throw new DOMException("Archive extraction aborted.", "AbortError");
    }

    const internalController = new AbortController();
    this.activeControllers.add(internalController);
    const onExternalAbort = () => internalController.abort();
    params.signal?.addEventListener("abort", onExternalAbort, { once: true });

    let release: (() => void) | null = null;
    let handedOff = false;

    try {
      const effectiveMaxExtractBytes = this.resolveEffectiveMaxExtractBytes(params.maxExtractBytes);
      const effectiveLimits = { ...this.limits, maxExtractBytes: effectiveMaxExtractBytes };

      let rawStream: ReadableStream<Uint8Array>;
      if (manifest.format === "rar") {
        const rarEntry = manifest.entriesByPath.get(normalized.path);
        if (!rarEntry) {
          throw new AppError(
            "NODE_NOT_FOUND",
            404,
            "Requested file was not found inside the archive.",
          );
        }
        release = await this.rarSemaphore.acquire(internalController.signal);
        rawStream = await this.rarReader.extractRarEntryStream({
          storageKey: params.storageKey,
          fileSize: params.fileSize,
          entry: rarEntry,
          limits: effectiveLimits,
          enabledOverride: params.rarEnabled,
          maxRarBytesOverride: this.resolveEffectiveMaxRarBytes(params.maxRarBytes),
          signal: internalController.signal,
        });
      } else {
        const zipEntry = manifest.entriesByPath.get(normalized.path);
        if (!zipEntry) {
          throw new AppError(
            "NODE_NOT_FOUND",
            404,
            "Requested file was not found inside the archive.",
          );
        }
        release = await this.zipSemaphore.acquire(internalController.signal);
        rawStream = await extractZipEntryStream({
          storage: this.storage,
          storageKey: params.storageKey,
          fileSize: params.fileSize,
          entry: zipEntry,
          limits: effectiveLimits,
          signal: internalController.signal,
        });
      }

      const releaseSlot = release;
      let cleanedUp = false;
      let started = false;
      let unreadTimer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (unreadTimer !== null) {
          clearTimeout(unreadTimer);
          unreadTimer = null;
        }
        releaseSlot();
        this.activeControllers.delete(internalController);
        params.signal?.removeEventListener("abort", onExternalAbort);
      };

      // Wrap stream so semaphore slot is released as soon as streaming finishes, errors, or cancels
      const reader = rawStream.getReader();
      handedOff = true;

      // Defense-in-depth: if the caller aborts or drops the ReadableStream without ever
      // reading from it, guarantee the semaphore slot and underlying reader are released.
      const abortUnreadStream = () => {
        if (cleanedUp) return;
        internalController.abort();
        void reader.cancel().catch(() => undefined);
        cleanup();
      };
      internalController.signal.addEventListener("abort", abortUnreadStream, { once: true });
      unreadTimer = setTimeout(() => {
        if (!started) abortUnreadStream();
      }, 30_000);
      unreadTimer.unref?.();

      const managedStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!started) {
            started = true;
            if (unreadTimer !== null) {
              clearTimeout(unreadTimer);
              unreadTimer = null;
            }
          }
          try {
            const { done, value } = await reader.read();
            if (done) {
              reader.releaseLock();
              cleanup();
              controller.close();
              return;
            }
            if (value && value.byteLength > 0) {
              controller.enqueue(value);
            }
          } catch (err) {
            try {
              reader.releaseLock();
            } catch {
              // already released
            }
            cleanup();
            controller.error(err);
          }
        },
        cancel(reason) {
          void reader.cancel(reason).catch(() => undefined);
          cleanup();
        },
      });

      return {
        stream: managedStream,
        fileName: entry.dto.name,
        declaredSize: entry.dto.size,
      };
    } catch (err) {
      if (!handedOff) {
        release?.();
        this.activeControllers.delete(internalController);
        params.signal?.removeEventListener("abort", onExternalAbort);
      }
      throw err;
    }
  }
}

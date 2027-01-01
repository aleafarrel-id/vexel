import { detectRasterImageMagicBytes, isThumbnailableMime } from "@vexel/shared";
import type { Logger } from "pino";
import sharp from "sharp";
import type { Repositories } from "../db";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import type { ThumbnailCache } from "../storage/thumbnail-cache";

/** Maximum source image byte size eligible for in-process decoding (anti-OOM). */
const MAX_THUMBNAIL_SOURCE_BYTES = 50 * 1024 * 1024; // 50 MiB
/** Pixel-bomb protection for background full-size photos: ~100 megapixels max decoded pixel area. */
const MAX_INPUT_PIXELS = 100_000_000;
/**
 * Stricter pixel-bomb cap for client-uploaded poster frames (browsers extract <= 400x400 = 160k px).
 * 2 MP gives >10x headroom while bounding RGBA decode RAM to ~8 MiB instead of ~400 MiB.
 */
const MAX_CLIENT_THUMBNAIL_PIXELS = 2_000_000;
const THUMBNAIL_DIMENSION_PX = 400;
const THUMBNAIL_WEBP_QUALITY = 78;
const DEFAULT_MAX_QUEUE_SIZE = 500;
export const THUMBNAIL_LEASE_MS = 2 * 60 * 1000; // 2-minute atomic processing lease
export const MAX_THUMBNAIL_ATTEMPTS = 3;

export interface ThumbnailJob {
  readonly nodeId: string;
  readonly ownerId: string;
  readonly storageKey: string;
  readonly mimeType: string;
}

export interface ThumbnailServiceDeps {
  readonly repos: Repositories;
  readonly storage: StorageAdapter;
  readonly logger: Logger;
  readonly maxConcurrency: number;
  readonly maxQueueSize?: number | undefined;
  readonly cache?: ThumbnailCache | undefined;
}

/**
 * Bounded in-process thumbnail worker generating 400x400 WebP thumbnails via `sharp`.
 * Enforces concurrency limits, queue-size caps, decompression-bomb pixel caps, and
 * orphan cleanup if the source node is deleted while queued.
 */
export class ThumbnailService {
  private readonly repos: Repositories;
  private readonly storage: StorageAdapter;
  private readonly logger: Logger;
  private readonly maxConcurrency: number;
  private readonly maxQueueSize: number;
  private readonly cache: ThumbnailCache | undefined;

  private readonly queue: ThumbnailJob[] = [];
  private readonly queuedIds = new Set<string>();
  private activeCount = 0;
  private activeClientThumbnails = 0;
  private stopped = false;
  private idleWaiters: Array<() => void> = [];

  constructor(deps: ThumbnailServiceDeps) {
    this.repos = deps.repos;
    this.storage = deps.storage;
    this.logger = deps.logger;
    this.maxConcurrency = Math.max(1, deps.maxConcurrency);
    this.maxQueueSize = deps.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
    this.cache = deps.cache;
  }

  public getQueueDepth(): number {
    return this.queue.length + this.activeCount;
  }

  public enqueue(job: ThumbnailJob): boolean {
    if (this.stopped) return false;
    if (!isThumbnailableMime(job.mimeType)) return false;
    if (this.queuedIds.has(job.nodeId)) return false;
    if (this.queue.length >= this.maxQueueSize) {
      this.logger.warn(
        { nodeId: job.nodeId, queueLength: this.queue.length },
        "Thumbnail queue at capacity; dropping thumbnail job",
      );
      return false;
    }

    this.queuedIds.add(job.nodeId);
    this.queue.push(job);
    this.pump();
    return true;
  }

  /**
   * Resolves once all currently queued and active thumbnail jobs have completed.
   */
  public waitForIdle(): Promise<void> {
    if (this.queue.length === 0 && this.activeCount === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  /**
   * Sanitizes and persists a client-extracted raster poster frame (e.g. from a
   * browser-decoded video) by always re-encoding through `sharp` as a bounded
   * 400x400 WebP thumbnail. Never stores raw client bytes directly.
   */
  public async saveClientThumbnail(params: {
    readonly ownerId: string;
    readonly nodeId: string;
    readonly sourceBytes: Uint8Array;
  }): Promise<{ readonly thumbnailStatus: "READY"; readonly thumbnailKey: string }> {
    if (!detectRasterImageMagicBytes(params.sourceBytes)) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid or unsupported thumbnail image format.");
    }

    const existingNode = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!existingNode || existingNode.deletedAt !== null || existingNode.type !== "FILE") {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    const maxClientConcurrency = Math.max(2, this.maxConcurrency);
    if (this.activeClientThumbnails >= maxClientConcurrency) {
      throw new AppError(
        "RATE_LIMITED",
        429,
        "Thumbnail processing is busy. Please try again shortly.",
        {
          retryAfterSec: 2,
        },
      );
    }

    this.activeClientThumbnails += 1;
    let webpBuffer: Buffer;
    try {
      webpBuffer = await sharp(params.sourceBytes, {
        limitInputPixels: MAX_CLIENT_THUMBNAIL_PIXELS,
        sequentialRead: true,
        failOn: "error",
      })
        .rotate()
        .resize(THUMBNAIL_DIMENSION_PX, THUMBNAIL_DIMENSION_PX, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: THUMBNAIL_WEBP_QUALITY })
        .toBuffer();
    } catch {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid thumbnail image.");
    } finally {
      this.activeClientThumbnails = Math.max(0, this.activeClientThumbnails - 1);
    }

    const webpUint8 = new Uint8Array(
      webpBuffer.buffer,
      webpBuffer.byteOffset,
      webpBuffer.byteLength,
    );
    const contentHash = new Bun.CryptoHasher("sha256").update(webpUint8).digest("hex").slice(0, 8);
    const thumbKey = `thumbs/${params.nodeId}-${contentHash}.webp`;

    await this.storage.putStream({
      key: thumbKey,
      contentLength: webpUint8.byteLength,
      mimeType: "image/webp",
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(webpUint8);
          controller.close();
        },
      }),
    });

    const updated = await this.repos.nodes.updateThumbnailState({
      ownerId: params.ownerId,
      nodeId: params.nodeId,
      thumbnailStatus: "READY",
      thumbnailKey: thumbKey,
    });

    if (!updated) {
      await this.storage.delete(thumbKey).catch(() => undefined);
      await this.cache?.delete(thumbKey).catch(() => undefined);
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    await this.cache?.put(thumbKey, webpUint8).catch(() => undefined);
    // Guard against concurrent client thumbnail uploads racing on different content hashes:
    // if a newer write already superseded `thumbKey`, delete our losing blob immediately.
    const latestNode = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (latestNode?.thumbnailKey && latestNode.thumbnailKey !== thumbKey) {
      await this.cache?.delete(thumbKey).catch(() => undefined);
      await this.storage.delete(thumbKey).catch(() => undefined);
      return { thumbnailStatus: "READY", thumbnailKey: latestNode.thumbnailKey };
    }
    if (existingNode.thumbnailKey && existingNode.thumbnailKey !== thumbKey) {
      await this.cache?.delete(existingNode.thumbnailKey).catch(() => undefined);
      await this.storage.delete(existingNode.thumbnailKey).catch(() => undefined);
    }
    return { thumbnailStatus: "READY", thumbnailKey: thumbKey };
  }

  /**
   * Re-enqueues active FILE nodes that were left in `PENDING` state across a
   * hard process restart (`SIGKILL` / power loss). Non-thumbnailable or
   * keyless rows are transitioned to `FAILED` so they do not linger forever.
   */
  public async recoverPendingJobs(limit = 500): Promise<number> {
    if (this.stopped) return 0;
    const pendingNodes = await this.repos.nodes.listPendingThumbnails(limit);
    let recovered = 0;

    for (const node of pendingNodes) {
      if (this.stopped) break;
      if (!node.storageKey || !node.mimeType || !isThumbnailableMime(node.mimeType)) {
        await this.repos.nodes
          .updateThumbnailState({
            ownerId: node.ownerId,
            nodeId: node.id,
            thumbnailStatus: "FAILED",
          })
          .catch(() => undefined);
        continue;
      }

      if (
        this.enqueue({
          nodeId: node.id,
          ownerId: node.ownerId,
          storageKey: node.storageKey,
          mimeType: node.mimeType,
        })
      ) {
        recovered += 1;
      }
    }

    if (recovered > 0) {
      this.logger.info({ recovered }, "Recovered pending thumbnail jobs on startup");
    }

    return recovered;
  }

  /**
   * Stops accepting new jobs and waits for in-flight workers to finish cleanly
   * (optionally bounded by `timeoutMs` for graceful container shutdown).
   */
  public async stop(timeoutMs?: number): Promise<void> {
    this.stopped = true;
    this.queue.length = 0;
    this.queuedIds.clear();
    if (timeoutMs !== undefined && timeoutMs > 0) {
      await Promise.race([this.waitForIdle(), Bun.sleep(timeoutMs)]);
      return;
    }
    await this.waitForIdle();
  }

  private pump(): void {
    while (!this.stopped && this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      this.activeCount += 1;
      void this.runJob(next).finally(() => {
        this.activeCount -= 1;
        this.queuedIds.delete(next.nodeId);
        this.pump();
        this.notifyIfIdle();
      });
    }
    this.notifyIfIdle();
  }

  private notifyIfIdle(): void {
    if (this.queue.length === 0 && this.activeCount === 0 && this.idleWaiters.length > 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private async runJob(job: ThumbnailJob): Promise<void> {
    const thumbKey = `thumbs/${job.nodeId}.webp`;
    let claimedAttempts = 0;
    try {
      const claim = await this.repos.nodes.claimThumbnailJob({
        ownerId: job.ownerId,
        nodeId: job.nodeId,
        leaseMs: THUMBNAIL_LEASE_MS,
        maxAttempts: MAX_THUMBNAIL_ATTEMPTS,
      });
      if (!claim.claimed) {
        if (claim.exhausted) {
          this.logger.warn(
            { nodeId: job.nodeId, attempts: claim.attempts },
            "Thumbnail job exceeded retry limit and was marked FAILED",
          );
        }
        return;
      }
      claimedAttempts = claim.attempts;

      const existing = await this.repos.nodes.findByIdForOwner(job.ownerId, job.nodeId);
      if (!existing || existing.deletedAt !== null || existing.type !== "FILE") {
        return;
      }

      const stat = await this.storage.stat(job.storageKey);
      if (!stat || stat.size === 0 || stat.size > MAX_THUMBNAIL_SOURCE_BYTES) {
        await this.repos.nodes.updateThumbnailState({
          ownerId: job.ownerId,
          nodeId: job.nodeId,
          thumbnailStatus: "FAILED",
          onlyFromStatuses: ["PROCESSING"],
          expectedAttempts: claimedAttempts,
        });
        return;
      }

      const { stream } = await this.storage.getStream({
        key: job.storageKey,
        knownSize: stat.size,
      });
      const sourceBytes = await readBoundedStream(stream, MAX_THUMBNAIL_SOURCE_BYTES);

      if (!detectRasterImageMagicBytes(sourceBytes)) {
        await this.repos.nodes.updateThumbnailState({
          ownerId: job.ownerId,
          nodeId: job.nodeId,
          thumbnailStatus: "FAILED",
          onlyFromStatuses: ["PROCESSING"],
          expectedAttempts: claimedAttempts,
        });
        return;
      }

      const webpBuffer = await sharp(sourceBytes, {
        limitInputPixels: MAX_INPUT_PIXELS,
        sequentialRead: true,
        failOn: "error",
      })
        .rotate()
        .resize(THUMBNAIL_DIMENSION_PX, THUMBNAIL_DIMENSION_PX, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: THUMBNAIL_WEBP_QUALITY })
        .toBuffer();

      const webpUint8 = new Uint8Array(
        webpBuffer.buffer,
        webpBuffer.byteOffset,
        webpBuffer.byteLength,
      );

      await this.storage.putStream({
        key: thumbKey,
        contentLength: webpUint8.byteLength,
        mimeType: "image/webp",
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(webpUint8);
            controller.close();
          },
        }),
      });

      const updated = await this.repos.nodes.updateThumbnailState({
        ownerId: job.ownerId,
        nodeId: job.nodeId,
        thumbnailStatus: "READY",
        thumbnailKey: thumbKey,
        onlyFromStatuses: ["PROCESSING"],
        expectedAttempts: claimedAttempts,
      });

      // Clean up orphaned thumbnail if node was trashed/deleted concurrently during generation
      if (!updated) {
        await this.storage.delete(thumbKey).catch(() => undefined);
        await this.cache?.delete(thumbKey).catch(() => undefined);
      } else {
        await this.cache?.put(thumbKey, webpUint8).catch(() => undefined);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isDeterministicDecodeFailure =
        /input buffer|unsupported image format|corrupt|premature end|pixel limit|exceeds pixel limit|vips|bad seek|exceeded maximum allowed/i.test(
          msg,
        );
      const nextStatus =
        isDeterministicDecodeFailure || claimedAttempts >= MAX_THUMBNAIL_ATTEMPTS
          ? "FAILED"
          : "PENDING";
      this.logger.warn(
        {
          err,
          nodeId: job.nodeId,
          mimeType: job.mimeType,
          attempts: claimedAttempts,
          isDeterministicDecodeFailure,
          nextStatus,
        },
        "Thumbnail generation failed",
      );
      await this.repos.nodes
        .updateThumbnailState({
          ownerId: job.ownerId,
          nodeId: job.nodeId,
          thumbnailStatus: nextStatus,
          onlyFromStatuses: ["PROCESSING"],
          expectedAttempts: claimedAttempts,
        })
        .catch(() => undefined);
    }
  }
}

async function readBoundedStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Source image exceeded maximum allowed ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 1 && chunks[0]) {
    return chunks[0];
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

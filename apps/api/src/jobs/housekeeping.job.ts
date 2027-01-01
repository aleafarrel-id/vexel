import { isThumbnailableMime } from "@vexel/shared";
import type { Logger } from "pino";
import type { DatabaseBackupOptions, Repositories } from "../db";
import { UPLOAD_SESSION_TTL_MS } from "../db/repositories/upload-session.repo";
import type { ThumbnailService } from "../services/thumbnail.service";
import type { StorageAdapter } from "../storage/adapter";
import type { ThumbnailCache } from "../storage/thumbnail-cache";

const DEFAULT_INTERVAL_MS = 60 * 60 * 1000; // Hourly
const DEFAULT_LEASE_TTL_MS = 5 * 60 * 1000; // 5-minute lease in job_locks
const DEFAULT_STUCK_PENDING_AGE_MS = 10 * 60 * 1000; // 10 minutes
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const HOUSEKEEPING_LOCK_NAME = "housekeeping";

export interface HousekeepingJobDeps {
  readonly repos: Repositories;
  readonly storage: StorageAdapter;
  readonly logger: Logger;
  readonly trashRetentionDays: number;
  readonly instanceId?: string | undefined;
  readonly leaseTtlMs?: number | undefined;
  readonly stuckPendingAgeMs?: number | undefined;
  readonly thumbnailService?: ThumbnailService | undefined;
  readonly thumbnailCache?: ThumbnailCache | undefined;
  readonly intervalMs?: number | undefined;
  readonly backupDatabase?:
    | ((options?: DatabaseBackupOptions) => Promise<string | null>)
    | undefined;
  readonly sweepArchiveTempFiles?: (() => Promise<number>) | undefined;
}

export interface HousekeepingStartOptions {
  /** Optional delay (ms) before running an initial non-blocking housekeeping sweep after startup. */
  readonly initialDelayMs?: number | undefined;
}

export interface HousekeepingRunSummary {
  readonly skipped: boolean;
  readonly expiredSessionsDeleted: number;
  readonly expiredInvitesDeleted: number;
  readonly expiredRateLimitsPurged: number;
  readonly staleUploadsPurged: number;
  readonly trashedNodesPurged: number;
  readonly freedBytes: number;
  readonly thumbnailsRecovered: number;
  readonly thumbnailsFailed: number;
  readonly backupCreatedPath: string | null;
}

/**
 * Periodic idempotent housekeeping job coordinated across multi-container replicas via
 * the database lease table `job_locks` (no Redis, no PG session advisory locks):
 * 1. Expired authentication sessions
 * 2. Expired registration & password-reset invites
 * 3. Stale active multipart upload sessions (+ temporary disk parts / S3 multipart uploads)
 * 4. Soft-deleted Trash subtrees older than `TRASH_RETENTION_DAYS` (+ blob deletion & quota refund)
 * 5. Stuck `PENDING` / expired `PROCESSING` thumbnail recovery
 * 6. Rolling online SQLite WAL backups (`VACUUM INTO`) when enabled
 */
export class HousekeepingJob {
  private readonly repos: Repositories;
  private readonly storage: StorageAdapter;
  private readonly logger: Logger;
  private readonly trashRetentionDays: number;
  private readonly instanceId: string;
  private readonly leaseTtlMs: number;
  private readonly stuckPendingAgeMs: number;
  private readonly thumbnailService: ThumbnailService | undefined;
  private readonly thumbnailCache: ThumbnailCache | undefined;
  private readonly intervalMs: number;
  private readonly backupDatabase:
    | ((options?: DatabaseBackupOptions) => Promise<string | null>)
    | undefined;
  private readonly sweepArchiveTempFiles: (() => Promise<number>) | undefined;

  private timer: ReturnType<typeof setInterval> | null = null;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private activeRunPromise: Promise<HousekeepingRunSummary> | null = null;

  constructor(deps: HousekeepingJobDeps) {
    this.repos = deps.repos;
    this.storage = deps.storage;
    this.logger = deps.logger;
    this.trashRetentionDays = Math.max(1, deps.trashRetentionDays);
    this.instanceId = deps.instanceId ?? Bun.randomUUIDv7();
    this.leaseTtlMs = Math.max(10_000, deps.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS);
    this.stuckPendingAgeMs = Math.max(
      1_000,
      deps.stuckPendingAgeMs ?? DEFAULT_STUCK_PENDING_AGE_MS,
    );
    this.thumbnailService = deps.thumbnailService;
    this.thumbnailCache = deps.thumbnailCache;
    this.intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.backupDatabase = deps.backupDatabase;
    this.sweepArchiveTempFiles = deps.sweepArchiveTempFiles;
  }

  public start(options?: HousekeepingStartOptions): void {
    if (this.timer) return;
    if (options?.initialDelayMs !== undefined && options.initialDelayMs >= 0) {
      this.initialTimer = setTimeout(() => {
        this.initialTimer = null;
        void this.runOnce().catch((err: unknown) => {
          this.logger.error({ err }, "Initial startup housekeeping tick failed");
        });
      }, options.initialDelayMs);
      if (typeof this.initialTimer.unref === "function") {
        this.initialTimer.unref();
      }
    }
    this.timer = setInterval(() => {
      void this.runOnce().catch((err: unknown) => {
        this.logger.error({ err }, "Scheduled housekeeping tick failed");
      });
    }, this.intervalMs);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  public async stop(timeoutMs?: number): Promise<void> {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.activeRunPromise) return;
    if (timeoutMs !== undefined && timeoutMs > 0) {
      await Promise.race([this.activeRunPromise.catch(() => undefined), Bun.sleep(timeoutMs)]);
      return;
    }
    await this.activeRunPromise.catch(() => undefined);
  }

  public async runOnce(now = Date.now()): Promise<HousekeepingRunSummary> {
    const emptySummary = (skipped: boolean): HousekeepingRunSummary => ({
      skipped,
      expiredSessionsDeleted: 0,
      expiredInvitesDeleted: 0,
      expiredRateLimitsPurged: 0,
      staleUploadsPurged: 0,
      trashedNodesPurged: 0,
      freedBytes: 0,
      thumbnailsRecovered: 0,
      thumbnailsFailed: 0,
      backupCreatedPath: null,
    });

    if (this.running) {
      return emptySummary(true);
    }

    this.running = true;
    const runPromise = this.executeRunOnce(now, emptySummary);
    this.activeRunPromise = runPromise;
    try {
      return await runPromise;
    } finally {
      this.running = false;
      if (this.activeRunPromise === runPromise) {
        this.activeRunPromise = null;
      }
    }
  }

  private async executeRunOnce(
    now: number,
    emptySummary: (skipped: boolean) => HousekeepingRunSummary,
  ): Promise<HousekeepingRunSummary> {
    const acquired = await this.repos.jobLocks.tryAcquireLease(
      HOUSEKEEPING_LOCK_NAME,
      this.instanceId,
      this.leaseTtlMs,
      now,
    );
    if (!acquired) {
      return emptySummary(true);
    }

    let leaseLost = false;
    const renewIntervalMs = Math.max(10_000, Math.floor(this.leaseTtlMs / 3));
    const renewTimer = setInterval(() => {
      void this.repos.jobLocks
        .renewLease(HOUSEKEEPING_LOCK_NAME, this.instanceId, this.leaseTtlMs)
        .then((renewed) => {
          if (!renewed && !leaseLost) {
            leaseLost = true;
            this.logger.warn(
              { instanceId: this.instanceId },
              "Housekeeping job lease lost during execution; stopping remaining phases",
            );
          }
        })
        .catch((err: unknown) => {
          this.logger.warn(
            { err, instanceId: this.instanceId },
            "Failed to renew housekeeping job lease",
          );
        });
    }, renewIntervalMs);
    if (typeof renewTimer.unref === "function") {
      renewTimer.unref();
    }

    try {
      const expiredSessionsDeleted = await this.repos.sessions.deleteExpired(now);
      const expiredInvitesDeleted = await this.repos.invites.deleteExpired(now);
      const expiredRateLimitsPurged = await this.repos.rateLimits.purgeExpired(now);

      const expiredUploads = await this.repos.uploadSessions.purgeExpired(now);
      const abortedProviderIds = new Set<string>();
      for (const upload of expiredUploads) {
        if (!upload.providerUploadId) continue;
        abortedProviderIds.add(upload.providerUploadId);
        await this.storage
          .abortMultipartUpload({
            key: upload.storageKey,
            providerUploadId: upload.providerUploadId,
          })
          .catch((err: unknown) => {
            this.logger.warn(
              { err, uploadId: upload.id, key: upload.storageKey },
              "Failed to abort expired multipart upload during housekeeping",
            );
          });
      }

      // Sweep any orphaned provider multipart uploads older than UPLOAD_SESSION_TTL_MS
      // (e.g. from crash mid-init, tab force-close before abort, or prior transient S3 error).
      let orphanedUploadsAborted = 0;
      if (this.storage.listStaleMultipartUploads) {
        try {
          const orphaned = await this.storage.listStaleMultipartUploads(
            now - UPLOAD_SESSION_TTL_MS,
          );
          for (const item of orphaned) {
            if (abortedProviderIds.has(item.providerUploadId)) continue;
            await this.storage
              .abortMultipartUpload({
                key: item.key,
                providerUploadId: item.providerUploadId,
              })
              .then(() => {
                orphanedUploadsAborted += 1;
              })
              .catch((err: unknown) => {
                this.logger.warn(
                  { err, key: item.key, providerUploadId: item.providerUploadId },
                  "Failed to abort orphaned multipart upload during housekeeping",
                );
              });
          }
        } catch (err) {
          this.logger.warn({ err }, "Failed to list stale multipart uploads during housekeeping");
        }
      }

      const cutoffMs = now - this.trashRetentionDays * MS_PER_DAY;
      const expiredTrashRoots = leaseLost
        ? []
        : await this.repos.nodes.listExpiredTrashedRoots(cutoffMs, 200);
      const rootsByOwner = new Map<string, { ids: string[]; paths: string[] }>();
      for (const root of expiredTrashRoots) {
        const entry = rootsByOwner.get(root.ownerId);
        if (entry) {
          entry.ids.push(root.id);
          entry.paths.push(root.path);
        } else {
          rootsByOwner.set(root.ownerId, { ids: [root.id], paths: [root.path] });
        }
      }

      let trashedNodesPurged = 0;
      let freedBytes = 0;
      const blobsToDelete: string[] = [];

      for (const [ownerId, group] of rootsByOwner.entries()) {
        if (leaseLost) break;
        // Claim active uploads ONLY inside still-trashed subtrees before deleting expired trash.
        const abortedUploads = await this.repos.uploadSessions.claimActiveForNodeSubtrees(
          ownerId,
          group.paths,
          { onlyTrashed: true },
        );
        for (const upload of abortedUploads) {
          if (!upload.providerUploadId) continue;
          await this.storage
            .abortMultipartUpload({
              key: upload.storageKey,
              providerUploadId: upload.providerUploadId,
            })
            .catch(() => undefined);
        }

        // Enforce `requireTrashed: true` and `deletedBeforeMs: cutoffMs` atomically inside the tx
        // so any folder concurrently restored by the user is NEVER deleted.
        const outcome = await this.repos.nodes.permanentlyDeleteSubtrees({
          ownerId,
          nodeIds: group.ids,
          rootPaths: group.paths,
          requireTrashed: true,
          deletedBeforeMs: cutoffMs,
          now,
        });
        trashedNodesPurged += outcome.deletedCount;
        freedBytes += outcome.freedBytes;
        blobsToDelete.push(...outcome.blobKeysToDelete);
      }

      if (blobsToDelete.length > 0) {
        await this.storage.deleteMany(blobsToDelete).catch((err: unknown) => {
          this.logger.warn(
            { err, blobCount: blobsToDelete.length },
            "Failed to remove some expired trash blobs during housekeeping",
          );
        });
        if (this.thumbnailCache) {
          await Promise.all(
            blobsToDelete
              .filter((key) => key.startsWith("thumbs/"))
              .map((key) => this.thumbnailCache?.delete(key).catch(() => undefined)),
          );
        }
      }

      let thumbnailsRecovered = 0;
      let thumbnailsFailed = 0;
      const recovery = await this.repos.nodes.recoverStuckThumbnails({
        pendingBeforeMs: now - this.stuckPendingAgeMs,
        now,
      });
      thumbnailsFailed = recovery.failedCount;
      for (const node of recovery.requeued) {
        if (!node.storageKey || !node.mimeType || !isThumbnailableMime(node.mimeType)) {
          await this.repos.nodes
            .updateThumbnailState({
              ownerId: node.ownerId,
              nodeId: node.id,
              thumbnailStatus: "FAILED",
            })
            .catch(() => undefined);
          thumbnailsFailed += 1;
          continue;
        }
        if (
          this.thumbnailService?.enqueue({
            nodeId: node.id,
            ownerId: node.ownerId,
            storageKey: node.storageKey,
            mimeType: node.mimeType,
          })
        ) {
          thumbnailsRecovered += 1;
        }
      }

      let backupCreatedPath: string | null = null;
      if (this.backupDatabase && !leaseLost) {
        try {
          backupCreatedPath = await this.backupDatabase({ now });
          if (backupCreatedPath) {
            this.logger.info({ backupCreatedPath }, "Created rolling SQLite WAL backup");
          }
        } catch (err: unknown) {
          this.logger.warn({ err }, "Rolling SQLite backup failed during housekeeping");
        }
      }

      if (this.sweepArchiveTempFiles) {
        await this.sweepArchiveTempFiles().catch((err: unknown) => {
          this.logger.warn({ err }, "Failed to sweep orphaned archive temp files");
        });
      }

      const summary: HousekeepingRunSummary = {
        skipped: false,
        expiredSessionsDeleted,
        expiredInvitesDeleted,
        expiredRateLimitsPurged,
        staleUploadsPurged: expiredUploads.length + orphanedUploadsAborted,
        trashedNodesPurged,
        freedBytes,
        thumbnailsRecovered,
        thumbnailsFailed,
        backupCreatedPath,
      };

      if (
        expiredSessionsDeleted > 0 ||
        expiredInvitesDeleted > 0 ||
        expiredRateLimitsPurged > 0 ||
        expiredUploads.length > 0 ||
        orphanedUploadsAborted > 0 ||
        trashedNodesPurged > 0 ||
        thumbnailsRecovered > 0 ||
        thumbnailsFailed > 0 ||
        backupCreatedPath !== null
      ) {
        this.logger.info(summary, "Housekeeping sweep completed");
      }

      return summary;
    } finally {
      clearInterval(renewTimer);
      await this.repos.jobLocks.releaseLease(HOUSEKEEPING_LOCK_NAME, this.instanceId).catch(() => {
        // Best-effort release; lease TTL guarantees eventual expiry on DB hiccup
      });
    }
  }
}

import type { Logger } from "pino";
import type { Repositories } from "../db";
import type { StorageAdapter } from "../storage/adapter";

const DEFAULT_INTERVAL_MS = 60 * 60 * 1000; // Hourly
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface HousekeepingJobDeps {
  readonly repos: Repositories;
  readonly storage: StorageAdapter;
  readonly logger: Logger;
  readonly trashRetentionDays: number;
  readonly intervalMs?: number | undefined;
}

export interface HousekeepingRunSummary {
  readonly skipped: boolean;
  readonly expiredSessionsDeleted: number;
  readonly expiredInvitesDeleted: number;
  readonly staleUploadsPurged: number;
  readonly trashedNodesPurged: number;
  readonly freedBytes: number;
}

/**
 * Periodic idempotent housekeeping job that purges:
 * 1. Expired authentication sessions
 * 2. Expired registration & password-reset invites
 * 3. Stale active multipart upload sessions (+ temporary disk parts / S3 multipart uploads)
 * 4. Soft-deleted Trash subtrees older than `TRASH_RETENTION_DAYS` (+ blob deletion & quota refund)
 */
export class HousekeepingJob {
  private readonly repos: Repositories;
  private readonly storage: StorageAdapter;
  private readonly logger: Logger;
  private readonly trashRetentionDays: number;
  private readonly intervalMs: number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(deps: HousekeepingJobDeps) {
    this.repos = deps.repos;
    this.storage = deps.storage;
    this.logger = deps.logger;
    this.trashRetentionDays = Math.max(1, deps.trashRetentionDays);
    this.intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((err: unknown) => {
        this.logger.error({ err }, "Scheduled housekeeping tick failed");
      });
    }, this.intervalMs);
    // Allow graceful process shutdown without waiting for next hourly tick
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async runOnce(now = Date.now()): Promise<HousekeepingRunSummary> {
    if (this.running) {
      return {
        skipped: true,
        expiredSessionsDeleted: 0,
        expiredInvitesDeleted: 0,
        staleUploadsPurged: 0,
        trashedNodesPurged: 0,
        freedBytes: 0,
      };
    }

    this.running = true;
    try {
      const expiredSessionsDeleted = await this.repos.sessions.deleteExpired(now);
      const expiredInvitesDeleted = await this.repos.invites.deleteExpired(now);

      const expiredUploads = await this.repos.uploadSessions.purgeExpired(now);
      for (const upload of expiredUploads) {
        if (!upload.providerUploadId) continue;
        await this.storage
          .abortMultipartUpload({
            key: upload.storageKey,
            providerUploadId: upload.providerUploadId,
          })
          .catch((err: unknown) => {
            this.logger.warn(
              { err, uploadId: upload.id, storageKey: upload.storageKey },
              "Failed to abort stale multipart upload in storage adapter",
            );
          });
      }

      const trashCutoff = now - this.trashRetentionDays * MS_PER_DAY;
      const expiredTrash = await this.repos.nodes.listExpiredTrashedRoots(trashCutoff);

      const pathsByOwner = new Map<string, string[]>();
      for (const entry of expiredTrash) {
        const list = pathsByOwner.get(entry.ownerId);
        if (list) {
          list.push(entry.path);
        } else {
          pathsByOwner.set(entry.ownerId, [entry.path]);
        }
      }

      let trashedNodesPurged = 0;
      let freedBytes = 0;
      for (const [ownerId, rootPaths] of pathsByOwner.entries()) {
        const outcome = await this.repos.nodes.permanentlyDeleteSubtrees({
          ownerId,
          rootPaths,
          now,
        });
        trashedNodesPurged += outcome.deletedCount;
        freedBytes += outcome.freedBytes;
        if (outcome.blobKeysToDelete.length > 0) {
          await this.storage.deleteMany(outcome.blobKeysToDelete).catch((err: unknown) => {
            this.logger.warn(
              { err, ownerId, count: outcome.blobKeysToDelete.length },
              "Failed to delete some purged trash blobs from storage",
            );
          });
        }
      }

      const summary: HousekeepingRunSummary = {
        skipped: false,
        expiredSessionsDeleted,
        expiredInvitesDeleted,
        staleUploadsPurged: expiredUploads.length,
        trashedNodesPurged,
        freedBytes,
      };

      const totalTouched =
        expiredSessionsDeleted + expiredInvitesDeleted + expiredUploads.length + trashedNodesPurged;
      if (totalTouched > 0) {
        this.logger.info(summary, "Housekeeping cycle completed");
      }

      return summary;
    } finally {
      this.running = false;
    }
  }
}

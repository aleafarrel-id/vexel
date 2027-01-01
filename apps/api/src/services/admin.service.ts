import type {
  AdminActivityPointDto,
  AdminBackupEntryDto,
  AdminBackupsListResponse,
  AdminInviteDto,
  AdminOverviewDto,
  AdminSettingsDto,
  AdminUserDto,
  CreateInviteRequest,
  CreateInviteResponseDto,
  DeleteAdminUserRequest,
  ListAdminUsersQuery,
  ResetLinkResponseDto,
  RestoreAdminBackupResponse,
  UpdateAdminSettingsRequest,
  UpdateAdminUserRequest,
} from "@vexel/shared";
import type { Logger } from "pino";
import type { AppEnv } from "../config/env";
import type { DatabaseContext } from "../db";
import type { DailyUploadActivityRow } from "../db/repositories/node.repo";
import type { InviteRow, SystemSettingsMap, UserRow } from "../db/schema/types";
import type { SqliteBackupDownloadHandle, SqliteBackupManager } from "../db/sqlite-backup";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import type { ThumbnailCache } from "../storage/thumbnail-cache";
import type { ArchiveInspectorService } from "./archive-inspector.service";
import { cleanupDeletedUserStorage, generateOpaqueToken } from "./auth.service";
import type { ThumbnailService } from "./thumbnail.service";

const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour per spec
const OVERVIEW_ACTIVITY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function formatUtcDayKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

/**
 * Produces a continuous UTC daily series for the last `days` calendar days,
 * zero-filling days without file writes so time-series charts render cleanly.
 */
export function buildDailyActivitySeries(
  rows: readonly DailyUploadActivityRow[],
  days = OVERVIEW_ACTIVITY_DAYS,
  nowMs = Date.now(),
): AdminActivityPointDto[] {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const todayUtcStartMs = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate(),
  );

  const series: AdminActivityPointDto[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const dayKey = formatUtcDayKey(todayUtcStartMs - offset * DAY_MS);
    const existing = byDate.get(dayKey);
    series.push({
      date: dayKey,
      filesAdded: existing?.filesAdded ?? 0,
      bytesAdded: existing?.bytesAdded ?? 0,
    });
  }
  return series;
}

export function toAdminUserDto(row: UserRow): AdminUserDto {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isActive: row.isActive,
    storageQuota: row.storageQuota,
    storageUsed: row.storageUsed,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toAdminSettingsDto(
  settings: SystemSettingsMap,
  storageDriver: "local" | "s3",
  archiveRarBinaryAvailable = false,
): AdminSettingsDto {
  return {
    setupCompleted: settings.setup_completed,
    instanceName: settings.instance_name,
    registrationMode: settings.registration_mode,
    defaultQuotaBytes: settings.default_quota_bytes,
    maxFileSizeBytes: settings.max_file_size_bytes,
    storagePlanBytes: settings.storage_plan_bytes,
    archiveMaxExtractBytes: settings.archive_max_extract_bytes,
    archiveRarEnabled: settings.archive_rar_enabled,
    archiveRarMaxBytes: settings.archive_rar_max_bytes,
    archiveRarBinaryAvailable,
    storageDriver,
  };
}

export function toAdminInviteDto(row: InviteRow): AdminInviteDto {
  return {
    id: row.id,
    type: row.type,
    targetUserId: row.targetUserId,
    createdBy: row.createdBy,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

export interface AdminServiceDeps {
  readonly env: AppEnv;
  readonly db: DatabaseContext;
  readonly storage: StorageAdapter;
  readonly thumbnailService: ThumbnailService;
  readonly thumbnailCache?: ThumbnailCache | undefined;
  readonly archiveInspector?: ArchiveInspectorService | undefined;
  readonly logger?: Logger | undefined;
}

export class AdminService {
  private readonly env: AppEnv;
  private readonly db: DatabaseContext;
  private readonly storage: StorageAdapter;
  private readonly thumbnailService: ThumbnailService;
  private readonly thumbnailCache?: ThumbnailCache | undefined;
  private readonly archiveInspector?: ArchiveInspectorService | undefined;
  private readonly logger?: Logger | undefined;

  constructor(deps: AdminServiceDeps) {
    this.env = deps.env;
    this.db = deps.db;
    this.storage = deps.storage;
    this.thumbnailService = deps.thumbnailService;
    this.thumbnailCache = deps.thumbnailCache;
    this.archiveInspector = deps.archiveInspector;
    this.logger = deps.logger;
  }

  private getPublicBaseUrl(): string {
    return (this.env.FRONTEND_URL ?? this.env.APP_URL).replace(/\/+$/, "");
  }

  public async getOverview(): Promise<AdminOverviewDto> {
    const nowMs = Date.now();
    const todayUtcStartMs = Date.UTC(
      new Date(nowMs).getUTCFullYear(),
      new Date(nowMs).getUTCMonth(),
      new Date(nowMs).getUTCDate(),
    );
    const sinceMs = todayUtcStartMs - (OVERVIEW_ACTIVITY_DAYS - 1) * DAY_MS;

    const [userStats, nodeStats, storagePlanBytes, dailyRows] = await Promise.all([
      this.db.repos.users.getAdminStats(),
      this.db.repos.nodes.getAdminNodeStats(),
      this.db.repos.settings.get("storage_plan_bytes"),
      this.db.repos.nodes.getDailyUploadActivity(sinceMs),
    ]);

    return {
      totalUsers: userStats.totalUsers,
      activeUsers: userStats.activeUsers,
      totalFiles: nodeStats.totalFiles,
      totalFolders: nodeStats.totalFolders,
      totalStorageUsed: userStats.totalStorageUsed,
      storagePlanBytes,
      dbDriver: this.db.driver,
      storageDriver: this.storage.driverName,
      thumbnailQueueDepth: this.thumbnailService.getQueueDepth(),
      activity: buildDailyActivitySeries(dailyRows, OVERVIEW_ACTIVITY_DAYS, nowMs),
      backup: this.db.getBackupStatus?.(nowMs) ?? { mode: "external" },
    };
  }

  public async listUsers(
    query: ListAdminUsersQuery,
  ): Promise<{ users: AdminUserDto[]; total: number }> {
    const { users, total } = await this.db.repos.users.listUsers({
      search: query.q,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      users: users.map(toAdminUserDto),
      total,
    };
  }

  public async updateUser(params: {
    actorUserId: string;
    targetUserId: string;
    input: UpdateAdminUserRequest;
  }): Promise<AdminUserDto> {
    const existing = await this.db.repos.users.findById(params.targetUserId);
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "User account not found.");
    }

    const wouldRemoveAdminAccess =
      existing.role === "ADMIN" &&
      existing.isActive &&
      (params.input.role === "USER" || params.input.isActive === false);

    if (params.actorUserId === params.targetUserId && wouldRemoveAdminAccess) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "You cannot suspend or remove administrator privileges from your own account.",
      );
    }

    const outcome = await this.db.repos.users.updateUserAdmin({
      userId: params.targetUserId,
      role: params.input.role,
      storageQuota: params.input.storageQuota,
      isActive: params.input.isActive,
    });
    if (!outcome.ok) {
      if (outcome.reason === "LAST_ACTIVE_ADMIN") {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          "Cannot suspend or demote the last active administrator.",
        );
      }
      throw new AppError("NOT_FOUND", 404, "User account not found.");
    }

    return toAdminUserDto(outcome.user);
  }

  public async deleteUser(params: {
    actorUserId: string;
    targetUserId: string;
    input: DeleteAdminUserRequest;
  }): Promise<void> {
    if (params.actorUserId === params.targetUserId) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Use account deletion in Login & security to delete your own account.",
      );
    }

    const target = await this.db.repos.users.findById(params.targetUserId);
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "User account not found.");
    }

    if (params.input.confirmEmail !== target.email.toLowerCase()) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Confirmation email does not match the selected user account.",
      );
    }

    const outcome = await this.db.repos.users.deleteUserAccount(params.targetUserId);
    if (!outcome.ok) {
      if (outcome.reason === "LAST_ACTIVE_ADMIN") {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          "Cannot delete the last active administrator account.",
        );
      }
      throw new AppError("NOT_FOUND", 404, "User account not found.");
    }

    await cleanupDeletedUserStorage({
      storage: this.storage,
      thumbnailCache: this.thumbnailCache,
      logger: this.logger,
      userId: params.targetUserId,
      storageKeys: outcome.storageKeys,
      thumbnailKeys: outcome.thumbnailKeys,
      activeUploads: outcome.activeUploads,
    });
  }

  public async createPasswordResetLink(params: {
    actorUserId: string;
    targetUserId: string;
  }): Promise<ResetLinkResponseDto> {
    const target = await this.db.repos.users.findById(params.targetUserId);
    if (!target) {
      throw new AppError("NOT_FOUND", 404, "User account not found.");
    }

    const { rawToken, tokenHash } = generateOpaqueToken(32);
    const expiresAt = Date.now() + PASSWORD_RESET_TTL_MS;

    await this.db.repos.invites.create({
      tokenHash,
      type: "PASSWORD_RESET",
      targetUserId: target.id,
      createdBy: params.actorUserId,
      maxUses: 1,
      expiresAt,
    });

    const resetUrl = `${this.getPublicBaseUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
    return { resetUrl, expiresAt };
  }

  public async getSettings(): Promise<AdminSettingsDto> {
    const settings = await this.db.repos.settings.getAll();
    return toAdminSettingsDto(
      settings,
      this.storage.driverName,
      this.archiveInspector?.hasRarBinary() ?? false,
    );
  }

  public async updateSettings(input: UpdateAdminSettingsRequest): Promise<AdminSettingsDto> {
    const updates: Array<Promise<void>> = [];
    if (input.instanceName !== undefined) {
      updates.push(this.db.repos.settings.set("instance_name", input.instanceName));
    }
    if (input.registrationMode !== undefined) {
      updates.push(this.db.repos.settings.set("registration_mode", input.registrationMode));
    }
    if (input.defaultQuotaBytes !== undefined) {
      updates.push(this.db.repos.settings.set("default_quota_bytes", input.defaultQuotaBytes));
    }
    if (input.maxFileSizeBytes !== undefined) {
      updates.push(this.db.repos.settings.set("max_file_size_bytes", input.maxFileSizeBytes));
    }
    if (input.storagePlanBytes !== undefined) {
      updates.push(this.db.repos.settings.set("storage_plan_bytes", input.storagePlanBytes));
    }
    if (input.archiveMaxExtractBytes !== undefined) {
      updates.push(
        this.db.repos.settings.set("archive_max_extract_bytes", input.archiveMaxExtractBytes),
      );
    }
    if (input.archiveRarEnabled !== undefined) {
      updates.push(this.db.repos.settings.set("archive_rar_enabled", input.archiveRarEnabled));
    }
    if (input.archiveRarMaxBytes !== undefined) {
      updates.push(this.db.repos.settings.set("archive_rar_max_bytes", input.archiveRarMaxBytes));
    }
    await Promise.all(updates);

    const refreshed = await this.db.repos.settings.getAll();
    return toAdminSettingsDto(
      refreshed,
      this.storage.driverName,
      this.archiveInspector?.hasRarBinary() ?? false,
    );
  }

  public async listInvites(): Promise<AdminInviteDto[]> {
    const rows = await this.db.repos.invites.listByType("REGISTRATION_INVITE");
    return rows.map(toAdminInviteDto);
  }

  public async createInvite(
    actorUserId: string,
    input: CreateInviteRequest,
  ): Promise<CreateInviteResponseDto> {
    const { rawToken, tokenHash } = generateOpaqueToken(32);
    const expiresAt = Date.now() + input.expiresInHours * 60 * 60 * 1000;

    const row = await this.db.repos.invites.create({
      tokenHash,
      type: "REGISTRATION_INVITE",
      targetUserId: null,
      createdBy: actorUserId,
      maxUses: input.maxUses,
      expiresAt,
    });

    const inviteUrl = `${this.getPublicBaseUrl()}/register?invite=${encodeURIComponent(rawToken)}`;
    return {
      invite: toAdminInviteDto(row),
      inviteUrl,
    };
  }

  public async deleteInvite(inviteId: string): Promise<void> {
    const deleted = await this.db.repos.invites.deleteById(inviteId);
    if (!deleted) {
      throw new AppError("NOT_FOUND", 404, "Invite token not found.");
    }
  }

  // ---- Backups & Staged SQLite Restore -------------------------------------

  private requireSqliteBackups(): SqliteBackupManager {
    if (!this.db.sqliteBackups) {
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "Built-in database backups are only available in SQLite mode. PostgreSQL workspaces are backed up externally.",
      );
    }
    return this.db.sqliteBackups;
  }

  public listBackups(): AdminBackupsListResponse {
    if (!this.db.sqliteBackups) {
      return { mode: "external" };
    }
    return {
      mode: "sqlite",
      status: this.db.sqliteBackups.getStatus(),
      snapshots: this.db.sqliteBackups.list(),
    };
  }

  public async createBackup(): Promise<AdminBackupEntryDto> {
    const manager = this.requireSqliteBackups();
    const created = await manager.create({ force: true, origin: "snapshot" });
    if (!created) {
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "Database backups are unavailable for in-memory SQLite instances.",
      );
    }
    return created;
  }

  public statBackupDownload(name: string): {
    readonly fileName: string;
    readonly sizeBytes: number;
  } {
    return this.requireSqliteBackups().statDownload(name);
  }

  public openBackupDownload(name: string): SqliteBackupDownloadHandle {
    return this.requireSqliteBackups().openDownload(name);
  }

  public async deleteBackup(name: string): Promise<void> {
    await this.requireSqliteBackups().delete(name);
  }

  public async uploadBackup(params: {
    readonly stream: ReadableStream<Uint8Array>;
    readonly contentLength?: number | undefined;
  }): Promise<AdminBackupEntryDto> {
    return this.requireSqliteBackups().importStream(params);
  }

  public async scheduleBackupRestore(params: {
    readonly actorUserId: string;
    readonly name: string;
    readonly currentPassword: string;
  }): Promise<RestoreAdminBackupResponse> {
    const manager = this.requireSqliteBackups();
    const actor = await this.db.repos.users.findById(params.actorUserId);
    if (!actor || !actor.isActive || actor.role !== "ADMIN") {
      throw new AppError("FORBIDDEN", 403, "Administrator access is required.");
    }

    const passwordValid = await Bun.password.verify(params.currentPassword, actor.passwordHash);
    if (!passwordValid) {
      throw new AppError("INVALID_CREDENTIALS", 401, "Current password is incorrect.");
    }

    const { preRestoreBackupName } = await manager.scheduleRestore(params.name);
    return {
      status: "restore_scheduled",
      preRestoreBackupName,
      restartRequired: true,
    };
  }
}

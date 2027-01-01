import { z } from "zod";
import { INVITE_TYPES, REGISTRATION_MODES, USER_ROLES } from "../constants";
import { UUID_V7_REGEX } from "../ids";
import { EmailSchema } from "./auth.schema";

// ---------------------------------------------------------------------------
// Admin overview
// ---------------------------------------------------------------------------

export const AdminActivityPointDtoSchema = z.object({
  date: z.string(),
  filesAdded: z.number().int().min(0),
  bytesAdded: z.number().int().min(0),
});
export type AdminActivityPointDto = z.infer<typeof AdminActivityPointDtoSchema>;

export const BACKUP_FILENAME_REGEX =
  /^vexel-(?:(pre-restore|uploaded)-)?\d{8}-\d{6}-\d{3}\.sqlite$/;

export const BackupOriginSchema = z.enum(["snapshot", "pre-restore", "uploaded"]);
export type BackupOrigin = z.infer<typeof BackupOriginSchema>;

export const AdminBackupEntryDtoSchema = z.object({
  name: z.string().regex(BACKUP_FILENAME_REGEX, "Invalid backup filename."),
  sizeBytes: z.number().int().min(0),
  createdAt: z.number().int().min(0),
  origin: BackupOriginSchema,
});
export type AdminBackupEntryDto = z.infer<typeof AdminBackupEntryDtoSchema>;

export const AdminBackupStatusDtoSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("sqlite"),
    enabled: z.boolean(),
    intervalHours: z.number().int().min(1),
    retentionCount: z.number().int().min(1),
    snapshotCount: z.number().int().min(0),
    latestSnapshotAt: z.number().int().min(0).nullable(),
    latestSnapshotBytes: z.number().int().min(0).nullable(),
    overdue: z.boolean(),
    lastRunOk: z.boolean(),
    restoreScheduled: z.boolean().optional(),
  }),
  z.object({
    mode: z.literal("external"),
  }),
]);
export type AdminBackupStatusDto = z.infer<typeof AdminBackupStatusDtoSchema>;

export const AdminBackupsListResponseSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("sqlite"),
    status: AdminBackupStatusDtoSchema,
    snapshots: z.array(AdminBackupEntryDtoSchema),
  }),
  z.object({
    mode: z.literal("external"),
  }),
]);
export type AdminBackupsListResponse = z.infer<typeof AdminBackupsListResponseSchema>;

export const AdminBackupNameParamSchema = z.object({
  name: z.string().regex(BACKUP_FILENAME_REGEX, "Invalid backup filename."),
});

export const RestoreAdminBackupRequestSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required.").max(256),
});
export type RestoreAdminBackupRequest = z.infer<typeof RestoreAdminBackupRequestSchema>;

export const RestoreAdminBackupResponseSchema = z.object({
  status: z.literal("restore_scheduled"),
  preRestoreBackupName: z.string().nullable(),
  restartRequired: z.literal(true),
});
export type RestoreAdminBackupResponse = z.infer<typeof RestoreAdminBackupResponseSchema>;

export const AdminOverviewDtoSchema = z.object({
  totalUsers: z.number().int().min(0),
  activeUsers: z.number().int().min(0),
  totalFiles: z.number().int().min(0),
  totalFolders: z.number().int().min(0),
  totalStorageUsed: z.number().int().min(0),
  storagePlanBytes: z.number().int().min(-1),
  dbDriver: z.enum(["sqlite", "postgres"]),
  storageDriver: z.enum(["local", "s3"]),
  thumbnailQueueDepth: z.number().int().min(0),
  activity: z.array(AdminActivityPointDtoSchema),
  backup: AdminBackupStatusDtoSchema,
});
export type AdminOverviewDto = z.infer<typeof AdminOverviewDtoSchema>;

// ---------------------------------------------------------------------------
// Admin users management
// ---------------------------------------------------------------------------

export const AdminUserIdParamSchema = z.object({
  id: z.string().regex(UUID_V7_REGEX, "Invalid user ID."),
});

export const ListAdminUsersQuerySchema = z.object({
  q: z.string().trim().max(255).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListAdminUsersQuery = z.infer<typeof ListAdminUsersQuerySchema>;

export const UpdateAdminUserSchema = z
  .object({
    role: z.enum(USER_ROLES).optional(),
    /** Quota in bytes; -1 denotes unlimited quota. */
    storageQuota: z.number().int().min(-1).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one field must be updated.",
  });
export type UpdateAdminUserRequest = z.infer<typeof UpdateAdminUserSchema>;

export const DeleteAdminUserRequestSchema = z.object({
  confirmEmail: EmailSchema,
});
export type DeleteAdminUserRequest = z.infer<typeof DeleteAdminUserRequestSchema>;

export const AdminUserDtoSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string(),
  role: z.enum(USER_ROLES),
  isActive: z.boolean(),
  storageQuota: z.number(),
  storageUsed: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type AdminUserDto = z.infer<typeof AdminUserDtoSchema>;

export const ResetLinkResponseDtoSchema = z.object({
  resetUrl: z.string().url(),
  expiresAt: z.number(),
});
export type ResetLinkResponseDto = z.infer<typeof ResetLinkResponseDtoSchema>;

// ---------------------------------------------------------------------------
// Admin system settings
// ---------------------------------------------------------------------------

export const AdminSettingsDtoSchema = z.object({
  setupCompleted: z.boolean(),
  instanceName: z.string(),
  registrationMode: z.enum(REGISTRATION_MODES),
  defaultQuotaBytes: z.number(),
  maxFileSizeBytes: z.number(),
  storagePlanBytes: z.number(),
  archiveMaxExtractBytes: z.number(),
  archiveRarEnabled: z.boolean(),
  archiveRarMaxBytes: z.number(),
  archiveRarBinaryAvailable: z.boolean(),
  storageDriver: z.enum(["local", "s3"]),
});
export type AdminSettingsDto = z.infer<typeof AdminSettingsDtoSchema>;

export const UpdateAdminSettingsSchema = z
  .object({
    instanceName: z.string().trim().min(1, "Instance name cannot be empty.").max(100).optional(),
    registrationMode: z.enum(REGISTRATION_MODES).optional(),
    /** Default quota for newly registered users in bytes; -1 = unlimited. */
    defaultQuotaBytes: z.number().int().min(-1).optional(),
    /** Maximum single file upload size in bytes (>= 1 KiB). */
    maxFileSizeBytes: z.number().int().min(1024).optional(),
    /** Optional cloud bucket plan capacity in bytes (S3 / R2); -1 = unset/unlimited. */
    storagePlanBytes: z.number().int().min(-1).optional(),
    /** Maximum decompressed bytes allowed when extracting a single file from an archive (1 MiB - 4 GiB). */
    archiveMaxExtractBytes: z
      .number()
      .int()
      .min(1024 * 1024)
      .max(4 * 1024 * 1024 * 1024)
      .optional(),
    /** Whether RAR4/RAR5 archive preview is enabled across the workspace (default: true). */
    archiveRarEnabled: z.boolean().optional(),
    /** Maximum RAR archive size allowed for server-side preview (1 MiB - 200 MiB, safely under 256m tmpfs). */
    archiveRarMaxBytes: z
      .number()
      .int()
      .min(1024 * 1024)
      .max(200 * 1024 * 1024)
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "At least one setting must be updated.",
  });
export type UpdateAdminSettingsRequest = z.infer<typeof UpdateAdminSettingsSchema>;

// ---------------------------------------------------------------------------
// Admin invite tokens
// ---------------------------------------------------------------------------

export const InviteIdParamSchema = z.object({
  id: z.string().regex(UUID_V7_REGEX, "Invalid invite ID."),
});

export const CreateInviteSchema = z.object({
  maxUses: z.number().int().min(1).max(1000).default(1),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .default(72),
});
export type CreateInviteRequest = z.infer<typeof CreateInviteSchema>;

export const AdminInviteDtoSchema = z.object({
  id: z.string(),
  type: z.enum(INVITE_TYPES),
  targetUserId: z.string().nullable(),
  createdBy: z.string(),
  maxUses: z.number(),
  usedCount: z.number(),
  expiresAt: z.number(),
  createdAt: z.number(),
});
export type AdminInviteDto = z.infer<typeof AdminInviteDtoSchema>;

export const CreateInviteResponseDtoSchema = z.object({
  invite: AdminInviteDtoSchema,
  inviteUrl: z.string().url(),
});
export type CreateInviteResponseDto = z.infer<typeof CreateInviteResponseDtoSchema>;

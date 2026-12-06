import { z } from "zod";
import { REGISTRATION_MODES, USER_ROLES } from "../constants";

export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address.")
  .max(254);

export const PasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(128, "Password cannot exceed 128 characters.");

export const DisplayNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required.")
  .max(100, "Name cannot exceed 100 characters.");

export const SetupRequestSchema = z.object({
  name: DisplayNameSchema,
  email: EmailSchema,
  password: PasswordSchema,
});
export type SetupRequest = z.infer<typeof SetupRequestSchema>;

export const RegisterRequestSchema = z.object({
  name: DisplayNameSchema,
  email: EmailSchema,
  password: PasswordSchema,
  inviteToken: z.string().trim().min(1).max(256).optional(),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, "Password is required.").max(128),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const ResetPasswordRequestSchema = z.object({
  token: z.string().trim().min(16, "Invalid reset token.").max(256),
  newPassword: PasswordSchema,
});
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;

export const UpdateProfileRequestSchema = z.object({
  name: DisplayNameSchema,
});
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required.").max(128),
  newPassword: PasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;

export const DeleteAccountRequestSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required.").max(128),
  confirmEmail: EmailSchema,
});
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;

export const PublicUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.enum(USER_ROLES),
  storageQuota: z.number(),
  storageUsed: z.number(),
  createdAt: z.number(),
});
export type PublicUser = z.infer<typeof PublicUserSchema>;

export const SystemStatusSchema = z.object({
  needsSetup: z.boolean(),
  instanceName: z.string(),
  registrationMode: z.enum(REGISTRATION_MODES),
  maxUploadSizeBytes: z.number(),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;

export const DiskSpaceSchema = z.object({
  totalBytes: z.number().int().nonnegative(),
  availableBytes: z.number().int().nonnegative(),
  freeBytes: z.number().int().nonnegative(),
  usedBytes: z.number().int().nonnegative(),
});
export type DiskSpace = z.infer<typeof DiskSpaceSchema>;

export const SystemStorageStatusSchema = z.object({
  driver: z.enum(["local", "s3"]),
  disk: DiskSpaceSchema.nullable(),
  planCapacityBytes: z.number().int().positive().nullable().optional(),
  workspaceStorageUsed: z.number().int().nonnegative().nullable().optional(),
});
export type SystemStorageStatus = z.infer<typeof SystemStorageStatusSchema>;

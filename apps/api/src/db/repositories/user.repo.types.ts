import type { UserRole } from "@vexel/shared";
import type { NewSessionInput, NewUserInput, SessionRow, UserRow } from "../schema/types";

export type SetupFirstAdminOutcome =
  | { readonly ok: true; readonly user: UserRow; readonly session: SessionRow }
  | { readonly ok: false; readonly reason: "SETUP_ALREADY_COMPLETED" };

export type RegisterUserOutcome =
  | { readonly ok: true; readonly user: UserRow; readonly session: SessionRow }
  | {
      readonly ok: false;
      readonly reason: "EMAIL_ALREADY_EXISTS" | "INVALID_INVITE_TOKEN";
    };

export interface AdminUserStats {
  readonly totalUsers: number;
  readonly activeUsers: number;
  readonly totalStorageUsed: number;
}

export interface UpdateUserAdminParams {
  readonly userId: string;
  readonly role?: UserRole | undefined;
  readonly storageQuota?: number | undefined;
  readonly isActive?: boolean | undefined;
  readonly now?: number | undefined;
}

export interface ActiveUploadRef {
  readonly id: string;
  readonly storageKey: string;
  readonly providerUploadId: string | null;
}

export type DeleteUserAccountOutcome =
  | {
      readonly ok: true;
      readonly deletedUser: UserRow;
      readonly storageKeys: readonly string[];
      readonly thumbnailKeys: readonly string[];
      readonly activeUploads: readonly ActiveUploadRef[];
    }
  | { readonly ok: false; readonly reason: "NOT_FOUND" | "LAST_ACTIVE_ADMIN" };

export type UpdateUserAdminOutcome =
  | { readonly ok: true; readonly user: UserRow }
  | { readonly ok: false; readonly reason: "NOT_FOUND" | "LAST_ACTIVE_ADMIN" };

export interface UserRepository {
  countUsers(): Promise<number>;
  countActiveAdmins(): Promise<number>;
  getAdminStats(): Promise<AdminUserStats>;
  listUsers(params: {
    search?: string | undefined;
    limit: number;
    offset: number;
  }): Promise<{ users: UserRow[]; total: number }>;
  findById(id: string): Promise<UserRow | null>;
  findByEmail(email: string): Promise<UserRow | null>;
  createFirstAdminWithSession(params: {
    user: NewUserInput;
    session: Omit<NewSessionInput, "userId">;
  }): Promise<SetupFirstAdminOutcome>;
  registerUserWithSession(params: {
    user: NewUserInput;
    session: Omit<NewSessionInput, "userId">;
    inviteTokenHash?: string | undefined;
  }): Promise<RegisterUserOutcome>;
  updateUserAdmin(params: UpdateUserAdminParams): Promise<UpdateUserAdminOutcome>;
  updateProfileName(userId: string, name: string, now?: number): Promise<UserRow | null>;
  updatePasswordAndRevokeOtherSessions(params: {
    userId: string;
    newPasswordHash: string;
    keepSessionId?: string | undefined;
    now?: number;
  }): Promise<boolean>;
  tryIncrementStorageUsed(userId: string, deltaBytes: number): Promise<boolean>;
  decrementStorageUsed(userId: string, deltaBytes: number): Promise<void>;
  deleteUserAccount(userId: string): Promise<DeleteUserAccountOutcome>;
}

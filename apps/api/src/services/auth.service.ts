import { randomBytes } from "node:crypto";
import type {
  ChangePasswordRequest,
  DeleteAccountRequest,
  LoginRequest,
  PublicUser,
  RegisterRequest,
  ResetPasswordRequest,
  SetupRequest,
  SystemStatus,
  UpdateProfileRequest,
} from "@vexel/shared";
import type { Logger } from "pino";
import type { Repositories } from "../db";
import type { ActiveUploadRef } from "../db/repositories/user.repo";
import type { UserRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import type { ThumbnailCache } from "../storage/thumbnail-cache";

export const SESSION_COOKIE_NAME = "vexel_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
const SESSION_DURATION_MS = SESSION_MAX_AGE_SECONDS * 1000;

const ARGON2_OPTIONS = {
  algorithm: "argon2id" as const,
  memoryCost: 19456, // 19 MiB per OWASP recommendation
  timeCost: 2,
};

export function hashOpaqueToken(rawToken: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(rawToken);
  return hasher.digest("hex");
}

export function generateOpaqueToken(byteLength = 32): {
  readonly rawToken: string;
  readonly tokenHash: string;
} {
  const rawToken = randomBytes(byteLength).toString("base64url");
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken),
  };
}

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    storageQuota: user.storageQuota,
    storageUsed: user.storageUsed,
    createdAt: user.createdAt,
  };
}

export interface RequestClientMeta {
  readonly ipAddress?: string | null | undefined;
  readonly userAgent?: string | null | undefined;
}

export interface AuthSessionResult {
  readonly user: PublicUser;
  readonly rawSessionToken: string;
}

export async function cleanupDeletedUserStorage(params: {
  readonly storage?: StorageAdapter | undefined;
  readonly thumbnailCache?: ThumbnailCache | undefined;
  readonly logger?: Logger | undefined;
  readonly userId: string;
  readonly storageKeys: readonly string[];
  readonly thumbnailKeys: readonly string[];
  readonly activeUploads: readonly ActiveUploadRef[];
}): Promise<void> {
  const { storage, thumbnailCache, logger, userId, storageKeys, thumbnailKeys, activeUploads } =
    params;

  if (storage && activeUploads.length > 0) {
    await Promise.allSettled(
      activeUploads.map(async (upload) => {
        if (!upload.providerUploadId) return;
        try {
          await storage.abortMultipartUpload({
            key: upload.storageKey,
            providerUploadId: upload.providerUploadId,
          });
        } catch (err) {
          logger?.warn(
            { err, userId, uploadId: upload.id },
            "Failed to abort active upload during user account deletion",
          );
        }
      }),
    );
  }

  const allKeys = [...new Set([...storageKeys, ...thumbnailKeys])];
  if (storage && allKeys.length > 0) {
    try {
      await storage.deleteMany(allKeys);
    } catch (err) {
      logger?.warn(
        { err, userId, count: allKeys.length },
        "Failed to purge some storage blobs during user account deletion",
      );
    }
  }

  if (thumbnailCache && thumbnailKeys.length > 0) {
    await Promise.allSettled(thumbnailKeys.map((key) => thumbnailCache.delete(key)));
  }
}

export class AuthService {
  private readonly repos: Repositories;
  private readonly storage?: StorageAdapter | undefined;
  private readonly thumbnailCache?: ThumbnailCache | undefined;
  private readonly logger?: Logger | undefined;
  private dummyPasswordHashPromise: Promise<string> | null = null;

  constructor(
    repos: Repositories,
    deps?: {
      readonly storage?: StorageAdapter | undefined;
      readonly thumbnailCache?: ThumbnailCache | undefined;
      readonly logger?: Logger | undefined;
    },
  ) {
    this.repos = repos;
    this.storage = deps?.storage;
    this.thumbnailCache = deps?.thumbnailCache;
    this.logger = deps?.logger;
  }

  private getDummyPasswordHash(): Promise<string> {
    if (!this.dummyPasswordHashPromise) {
      this.dummyPasswordHashPromise = Bun.password.hash(
        "vexel-dummy-timing-equalizer-password",
        ARGON2_OPTIONS,
      );
    }
    return this.dummyPasswordHashPromise;
  }

  public async getSystemStatus(): Promise<SystemStatus> {
    const [userCount, settings] = await Promise.all([
      this.repos.users.countUsers(),
      this.repos.settings.getAll(),
    ]);

    return {
      needsSetup: userCount === 0,
      instanceName: settings.instance_name,
      registrationMode: settings.registration_mode,
      maxUploadSizeBytes: settings.max_file_size_bytes,
    };
  }

  public async setupFirstAdmin(
    input: SetupRequest,
    meta: RequestClientMeta,
  ): Promise<AuthSessionResult> {
    const existingCount = await this.repos.users.countUsers();
    if (existingCount > 0) {
      throw new AppError(
        "SETUP_ALREADY_COMPLETED",
        403,
        "Initial setup has already been completed.",
      );
    }

    const passwordHash = await Bun.password.hash(input.password, ARGON2_OPTIONS);
    const { rawToken, tokenHash } = generateOpaqueToken(32);

    const outcome = await this.repos.users.createFirstAdminWithSession({
      user: {
        email: input.email,
        name: input.name,
        passwordHash,
        role: "ADMIN",
        storageQuota: -1,
      },
      session: {
        tokenHash,
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        expiresAt: Date.now() + SESSION_DURATION_MS,
      },
    });

    if (!outcome.ok) {
      throw new AppError(
        "SETUP_ALREADY_COMPLETED",
        403,
        "Initial setup has already been completed.",
      );
    }

    return {
      user: toPublicUser(outcome.user),
      rawSessionToken: rawToken,
    };
  }

  public async register(
    input: RegisterRequest,
    meta: RequestClientMeta,
  ): Promise<AuthSessionResult> {
    const [userCount, settings] = await Promise.all([
      this.repos.users.countUsers(),
      this.repos.settings.getAll(),
    ]);

    if (userCount === 0) {
      throw new AppError(
        "SETUP_REQUIRED",
        403,
        "Complete the initial administrator setup before creating accounts.",
      );
    }

    if (settings.registration_mode === "CLOSED") {
      throw new AppError("REGISTRATION_CLOSED", 403, "Public registration is currently disabled.");
    }

    let inviteTokenHash: string | undefined;
    if (settings.registration_mode === "INVITE_ONLY") {
      if (!input.inviteToken) {
        throw new AppError(
          "INVALID_INVITE_TOKEN",
          400,
          "An invitation code is required to create an account.",
        );
      }
      inviteTokenHash = hashOpaqueToken(input.inviteToken);
    }

    const passwordHash = await Bun.password.hash(input.password, ARGON2_OPTIONS);
    const { rawToken, tokenHash } = generateOpaqueToken(32);

    const outcome = await this.repos.users.registerUserWithSession({
      user: {
        email: input.email,
        name: input.name,
        passwordHash,
        role: "USER",
        storageQuota: settings.default_quota_bytes,
      },
      session: {
        tokenHash,
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
        expiresAt: Date.now() + SESSION_DURATION_MS,
      },
      inviteTokenHash,
    });

    if (!outcome.ok) {
      if (outcome.reason === "INVALID_INVITE_TOKEN") {
        throw new AppError(
          "INVALID_INVITE_TOKEN",
          400,
          "This invitation code is invalid or has expired.",
        );
      }
      throw new AppError(
        "VALIDATION_ERROR",
        409,
        "Unable to register with the provided email address.",
      );
    }

    return {
      user: toPublicUser(outcome.user),
      rawSessionToken: rawToken,
    };
  }

  public async login(input: LoginRequest, meta: RequestClientMeta): Promise<AuthSessionResult> {
    const user = await this.repos.users.findByEmail(input.email);
    if (!user) {
      // Equalize Argon2id verification latency to prevent email enumeration via timing
      const dummyHash = await this.getDummyPasswordHash();
      await Bun.password.verify(input.password, dummyHash);
      throw new AppError("INVALID_CREDENTIALS", 401, "Invalid email or password.");
    }

    const passwordValid = await Bun.password.verify(input.password, user.passwordHash);
    if (!passwordValid) {
      throw new AppError("INVALID_CREDENTIALS", 401, "Invalid email or password.");
    }

    if (!user.isActive) {
      throw new AppError(
        "ACCOUNT_SUSPENDED",
        403,
        "This account has been suspended. Contact your administrator.",
      );
    }

    // Always issue a fresh random session token on login to prevent session fixation
    const { rawToken, tokenHash } = generateOpaqueToken(32);
    await this.repos.sessions.create({
      userId: user.id,
      tokenHash,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
      expiresAt: Date.now() + SESSION_DURATION_MS,
    });

    return {
      user: toPublicUser(user),
      rawSessionToken: rawToken,
    };
  }

  public async logout(rawSessionToken: string | undefined): Promise<void> {
    if (!rawSessionToken) return;
    const tokenHash = hashOpaqueToken(rawSessionToken);
    await this.repos.sessions.deleteByTokenHash(tokenHash);
  }

  public async resetPassword(input: ResetPasswordRequest): Promise<{ readonly userId: string }> {
    const tokenHash = hashOpaqueToken(input.token);
    const newPasswordHash = await Bun.password.hash(input.newPassword, ARGON2_OPTIONS);

    const outcome = await this.repos.invites.consumePasswordReset({
      tokenHash,
      newPasswordHash,
    });

    if (!outcome.ok) {
      throw new AppError(
        "INVALID_INVITE_TOKEN",
        400,
        "This password reset link is invalid or has already been used.",
      );
    }

    return { userId: outcome.userId };
  }

  public async updateProfile(userId: string, input: UpdateProfileRequest): Promise<PublicUser> {
    const updated = await this.repos.users.updateProfileName(userId, input.name);
    if (!updated) {
      throw new AppError("UNAUTHORIZED", 401, "Account not found.");
    }
    return toPublicUser(updated);
  }

  public async changePassword(params: {
    userId: string;
    currentSessionId: string;
    input: ChangePasswordRequest;
    meta?: RequestClientMeta;
  }): Promise<{ readonly rawSessionToken: string }> {
    const user = await this.repos.users.findById(params.userId);
    if (!user) {
      throw new AppError("UNAUTHORIZED", 401, "Account not found.");
    }
    const valid = await Bun.password.verify(params.input.currentPassword, user.passwordHash);
    if (!valid) {
      throw new AppError("INVALID_CREDENTIALS", 401, "Current password is incorrect.");
    }
    const newPasswordHash = await Bun.password.hash(params.input.newPassword, ARGON2_OPTIONS);
    // Revoke ALL prior sessions (including the current one) and mint a fresh rotated session
    // so any previously stolen cookie is immediately invalidated.
    await this.repos.users.updatePasswordAndRevokeOtherSessions({
      userId: params.userId,
      newPasswordHash,
    });
    const { rawToken, tokenHash } = generateOpaqueToken();
    await this.repos.sessions.create({
      userId: params.userId,
      tokenHash,
      ipAddress: params.meta?.ipAddress ?? null,
      userAgent: params.meta?.userAgent ?? null,
      expiresAt: Date.now() + SESSION_DURATION_MS,
    });
    return { rawSessionToken: rawToken };
  }

  public async deleteOwnAccount(params: {
    userId: string;
    input: DeleteAccountRequest;
  }): Promise<void> {
    const user = await this.repos.users.findById(params.userId);
    if (!user) {
      throw new AppError("UNAUTHORIZED", 401, "Account not found.");
    }

    if (params.input.confirmEmail !== user.email.toLowerCase()) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Confirmation email does not match your account email.",
      );
    }

    const validPassword = await Bun.password.verify(
      params.input.currentPassword,
      user.passwordHash,
    );
    if (!validPassword) {
      throw new AppError("INVALID_CREDENTIALS", 401, "Current password is incorrect.");
    }

    const outcome = await this.repos.users.deleteUserAccount(user.id);
    if (!outcome.ok) {
      if (outcome.reason === "LAST_ACTIVE_ADMIN") {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          "Cannot delete the last active administrator account. Promote another member to Admin first.",
        );
      }
      throw new AppError("NOT_FOUND", 404, "Account not found.");
    }

    await cleanupDeletedUserStorage({
      storage: this.storage,
      thumbnailCache: this.thumbnailCache,
      logger: this.logger,
      userId: user.id,
      storageKeys: outcome.storageKeys,
      thumbnailKeys: outcome.thumbnailKeys,
      activeUploads: outcome.activeUploads,
    });
  }
}

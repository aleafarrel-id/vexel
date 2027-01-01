import type { Logger } from "pino";

export type AuditActorType = "user" | "admin" | "guest" | "anonymous";

export type AuditAction =
  | "auth.setup"
  | "auth.register"
  | "auth.login.success"
  | "auth.login.failed"
  | "auth.logout"
  | "auth.password_changed"
  | "auth.password_reset"
  | "auth.account_deleted"
  | "admin.user.updated"
  | "admin.user.deleted"
  | "admin.password_reset_issued"
  | "admin.settings.updated"
  | "admin.invite.created"
  | "admin.invite.revoked"
  | "admin.backup.created"
  | "admin.backup.uploaded"
  | "admin.backup.downloaded"
  | "admin.backup.deleted"
  | "admin.backup.restore_scheduled"
  | "share.created"
  | "share.updated"
  | "share.revoked"
  | "share.unlock.failed"
  | "share.guest.folder_created"
  | "share.guest.upload_completed"
  | "share.guest.node_renamed"
  | "share.guest.node_deleted"
  | "node.trashed"
  | "node.restored"
  | "node.permanently_deleted"
  | "node.trash_emptied";

export interface AuditEventInput {
  readonly action: AuditAction;
  readonly actorType: AuditActorType;
  /** Authenticated user/admin ID when available. */
  readonly actorId?: string | undefined;
  /** Opaque share UUID (never the secret capability token!). */
  readonly shareId?: string | undefined;
  /** Primary affected node, user, share, or invite ID. */
  readonly targetId?: string | undefined;
  /** Number of affected items for batch operations (trash, restore, permanent delete, empty trash). */
  readonly targetCount?: number | undefined;
  /** Resolved client IP address. */
  readonly ip?: string | undefined;
  /** Correlated X-Request-Id from observability middleware. */
  readonly requestId?: string | undefined;
  /** Small non-secret metadata (e.g. role change, permission tier, freedBytes). Never include passwords or tokens. */
  readonly meta?: Readonly<Record<string, string | number | boolean | null>> | undefined;
}

const WARN_AUDIT_ACTIONS = new Set<AuditAction>(["auth.login.failed", "share.unlock.failed"]);

/**
 * Emits a lightweight, zero-DB-overhead structured `pino` audit event (`audit: true`)
 * for security-sensitive actions, destructive mutations, admin operations, and guest
 * `EDITOR` share activity. Designed for `docker logs`, Loki, Datadog, or journald
 * without impacting read/listing/streaming hot paths or growing database storage.
 */
export function emitAuditEvent(logger: Logger | undefined, event: AuditEventInput): void {
  if (!logger) return;

  const payload: Record<string, unknown> = {
    audit: true,
    action: event.action,
    actorType: event.actorType,
  };
  if (event.actorId) payload.actorId = event.actorId;
  if (event.shareId) payload.shareId = event.shareId;
  if (event.targetId) payload.targetId = event.targetId;
  if (event.targetCount !== undefined) payload.targetCount = event.targetCount;
  if (event.ip) payload.ip = event.ip;
  if (event.requestId) payload.requestId = event.requestId;
  if (event.meta && Object.keys(event.meta).length > 0) payload.meta = event.meta;

  if (WARN_AUDIT_ACTIONS.has(event.action)) {
    logger.warn(payload, `audit:${event.action}`);
  } else {
    logger.info(payload, `audit:${event.action}`);
  }
}

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { FileInput } from "@astryxdesign/core/FileInput";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { type AdminBackupEntryDto, formatBytes } from "@vexel/shared/core";
import { useEffect, useId, useState } from "react";
import {
  CloudIcon,
  DownloadIcon,
  FileIcon,
  KeyIcon,
  RestoreIcon,
  RetryIcon,
  StorageIcon,
  TrashIcon,
  UploadIcon,
} from "../../../lib/icons";
import {
  getAdminBackupDownloadUrl,
  useAdminBackups,
  useCreateAdminBackup,
  useDeleteAdminBackup,
} from "../../../lib/queries/admin.queries";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../../lib/use-dialog-auto-focus";
import { triggerBrowserFileDownload } from "../../drive/downloads/trigger-download";
import { SettingsCard, SettingsRow } from "../SettingsPrimitives";
import { formatSettingsDateTime } from "../settings-registry";
import { RestoreBackupDialog, type RestoreTarget } from "./RestoreBackupDialog";

const PG_DUMP_SNIPPET = `pg_dump --format=custom --no-owner --file="vexel-$(date -u +%Y%m%d).dump" "$DIRECT_DATABASE_URL"`;
const PG_RESTORE_SNIPPET = `pg_restore --clean --if-exists --no-owner --dbname="$DIRECT_DATABASE_URL" vexel-YYYYMMDD.dump`;

function getOriginBadge(
  origin: AdminBackupEntryDto["origin"],
  isLatest: boolean,
): { readonly label: string; readonly color: "green" | "blue" | "orange" } | null {
  if (origin === "pre-restore") return { label: "Pre-restore", color: "orange" };
  if (origin === "uploaded") return { label: "Uploaded", color: "blue" };
  if (isLatest) return { label: "Latest", color: "green" };
  return null;
}

export function AdminBackupsPanel() {
  const dt = useDesktopTooltip();
  const deleteTitleId = useId();
  const backupsQuery = useAdminBackups(true);
  const createBackup = useCreateAdminBackup();
  const deleteBackup = useDeleteAdminBackup();

  const [actionBanner, setActionBanner] = useState<{
    readonly status: "success" | "error";
    readonly title: string;
    readonly description?: string | undefined;
  } | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminBackupEntryDto | null>(null);
  const [latchedDeleteTarget, setLatchedDeleteTarget] = useState<AdminBackupEntryDto | null>(null);
  const cancelDeleteRef = useDialogAutoFocus<HTMLButtonElement>(deleteTarget !== null);

  useEffect(() => {
    if (deleteTarget) setLatchedDeleteTarget(deleteTarget);
  }, [deleteTarget]);

  const isBusy = createBackup.isPending || deleteBackup.isPending;

  const handleCreateBackup = async () => {
    setActionBanner(null);
    try {
      const created = await createBackup.mutateAsync();
      setActionBanner({
        status: "success",
        title: "Database backup saved",
        description: `${created.name} (${formatBytes(created.sizeBytes)}) passed integrity verification.`,
      });
    } catch (err) {
      setActionBanner({
        status: "error",
        title: "Unable to create backup",
        description:
          err instanceof Error ? err.message : "Please check server logs and disk space.",
      });
    }
  };

  const handleDownload = (name: string) => {
    triggerBrowserFileDownload(getAdminBackupDownloadUrl(name));
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setActionBanner(null);
    try {
      await deleteBackup.mutateAsync(target.name);
      setDeleteTarget(null);
      setActionBanner({
        status: "success",
        title: "Snapshot deleted",
        description: `${target.name} has been removed from local backup storage.`,
      });
    } catch (err) {
      setDeleteTarget(null);
      setActionBanner({
        status: "error",
        title: "Unable to delete snapshot",
        description: err instanceof Error ? err.message : "Please try again.",
      });
    }
  };

  if (backupsQuery.isPending) {
    return (
      <VStack gap={4} width="100%" aria-busy="true">
        <Skeleton width="100%" height={116} />
        <Skeleton width="100%" height={160} index={1} />
      </VStack>
    );
  }

  if (backupsQuery.error || !backupsQuery.data) {
    return (
      <Banner
        status="error"
        title="Unable to load backups"
        description={
          backupsQuery.error instanceof Error
            ? backupsQuery.error.message
            : "Check your connection and try again."
        }
        endContent={
          <Button
            variant="secondary"
            size="sm"
            label="Try again"
            onClick={() => void backupsQuery.refetch()}
          />
        }
      />
    );
  }

  if (backupsQuery.data.mode === "external") {
    return (
      <VStack gap={5} width="100%">
        <SettingsCard title="Backup status">
          <SettingsRow
            title="External database & object storage"
            titleAccessory={<Token label="Managed externally" size="sm" color="blue" />}
            description="This workspace runs on PostgreSQL, so database backups are managed outside Vexel via your database provider or standard PostgreSQL tools."
            icon={CloudIcon}
            control={<Text type="supporting">External</Text>}
          />
        </SettingsCard>

        <SettingsCard title="PostgreSQL commands">
          <VStack padding={4} gap={3} width="100%">
            <CodeBlock
              title="Create a backup (pg_dump)"
              language="bash"
              size="sm"
              width="100%"
              hasCopyButton
              isWrapped
              code={PG_DUMP_SNIPPET}
            />
            <CodeBlock
              title="Restore a backup (pg_restore)"
              language="bash"
              size="sm"
              width="100%"
              hasCopyButton
              isWrapped
              code={PG_RESTORE_SNIPPET}
            />
          </VStack>
        </SettingsCard>

        <SettingsCard title="Object storage & secrets">
          <SettingsRow
            title="AWS S3 / Backblaze B2 / MinIO"
            description="Enable Bucket Versioning with a 30–90 day noncurrent-version lifecycle rule to protect against permanent deletions."
            icon={CloudIcon}
          />
          <SettingsRow
            title="Cloudflare R2"
            description="R2 does not provide native bucket versioning. Pair Vexel's 30-day Trash retention with scheduled off-site rclone or restic copies if you need recovery after permanent deletion."
            icon={CloudIcon}
          />
          <SettingsRow
            title="Application secret"
            description="Keep a secure copy of APP_SECRET in your secret manager alongside your environment configuration."
            icon={KeyIcon}
          />
        </SettingsCard>
      </VStack>
    );
  }

  const { status, snapshots } = backupsQuery.data;
  const sqliteStatus = status.mode === "sqlite" ? status : null;

  const statusToken = !sqliteStatus?.enabled
    ? ({ label: "Disabled", color: "default" } as const)
    : !sqliteStatus.lastRunOk
      ? ({ label: "Attention needed", color: "red" } as const)
      : sqliteStatus.overdue
        ? ({ label: "Overdue", color: "orange" } as const)
        : sqliteStatus.snapshotCount === 0
          ? ({ label: "Pending first run", color: "blue" } as const)
          : ({ label: "Healthy", color: "green" } as const);

  const statusDescription = !sqliteStatus?.enabled
    ? "Scheduled snapshots are turned off. You can still run a manual backup below or restore from a saved file."
    : sqliteStatus.latestSnapshotAt !== null
      ? `Last saved ${formatSettingsDateTime(sqliteStatus.latestSnapshotAt)} · ${sqliteStatus.snapshotCount} saved (auto-keeps ${sqliteStatus.retentionCount}, every ${sqliteStatus.intervalHours}h). Download or sync copies off-site for drive-failure protection.`
      : `Scheduled every ${sqliteStatus.intervalHours}h (keeps ${sqliteStatus.retentionCount} automatic snapshots). Download or sync copies off-site for drive-failure protection.`;

  return (
    <VStack gap={5} width="100%">
      {actionBanner && (
        <Banner
          status={actionBanner.status}
          title={actionBanner.title}
          description={actionBanner.description}
          isDismissable
          onDismiss={() => setActionBanner(null)}
        />
      )}

      <SettingsCard title="Snapshot status">
        <SettingsRow
          title="Automatic database snapshots"
          titleAccessory={<Token label={statusToken.label} size="sm" color={statusToken.color} />}
          description={statusDescription}
          icon={StorageIcon}
          control={
            <Button
              variant="primary"
              size="sm"
              label="Back up now"
              icon={<Icon icon={StorageIcon} size="sm" />}
              isLoading={createBackup.isPending}
              isDisabled={isBusy}
              onClick={() => void handleCreateBackup()}
            />
          }
          detail={
            sqliteStatus?.enabled && (!sqliteStatus.lastRunOk || sqliteStatus.overdue) ? (
              <Banner
                status={!sqliteStatus.lastRunOk ? "error" : "warning"}
                title={
                  !sqliteStatus.lastRunOk
                    ? "Latest database backup failed"
                    : "Database backup is overdue"
                }
                description="Use Back up now to run a fresh snapshot, or check server logs and free disk space on your data volume."
              />
            ) : undefined
          }
        />
      </SettingsCard>

      <SettingsCard
        title="Saved snapshots"
        action={
          <Button
            variant="ghost"
            size="sm"
            label="Refresh"
            icon={<Icon icon={RetryIcon} size="sm" />}
            isLoading={backupsQuery.isFetching}
            onClick={() => void backupsQuery.refetch()}
          />
        }
      >
        {snapshots.length === 0 ? (
          <VStack padding={4} width="100%">
            <EmptyState
              isCompact
              icon={<Icon icon={StorageIcon} size="lg" color="secondary" />}
              title="No snapshots yet"
              description="Use Back up now above to save your first verified database snapshot."
            />
          </VStack>
        ) : (
          snapshots.map((snapshot, index) => {
            const badge = getOriginBadge(snapshot.origin, index === 0);
            return (
              <SettingsRow
                key={snapshot.name}
                title={formatSettingsDateTime(snapshot.createdAt)}
                titleAccessory={
                  badge ? <Token label={badge.label} size="sm" color={badge.color} /> : undefined
                }
                description={`${formatBytes(snapshot.sizeBytes)} · ${snapshot.name}`}
                icon={FileIcon}
                control={
                  <HStack gap={1.5} vAlign="center" wrap="wrap">
                    <Button
                      variant="secondary"
                      size="sm"
                      label="Download"
                      icon={<Icon icon={DownloadIcon} size="sm" />}
                      isDisabled={isBusy}
                      onClick={() => handleDownload(snapshot.name)}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      label="Restore"
                      icon={<Icon icon={RestoreIcon} size="sm" />}
                      isDisabled={isBusy}
                      onClick={() => setRestoreTarget({ kind: "snapshot", snapshot })}
                    />
                    <IconButton
                      variant="ghost"
                      size="sm"
                      label={`Delete snapshot ${snapshot.name}`}
                      tooltip={dt("Delete")}
                      icon={<Icon icon={TrashIcon} size="sm" color="error" />}
                      isDisabled={isBusy}
                      onClick={() => setDeleteTarget(snapshot)}
                    />
                  </HStack>
                }
              />
            );
          })
        )}
      </SettingsCard>

      <SettingsCard title="Restore from file">
        <SettingsRow
          title="Upload a saved snapshot"
          description="Restore from a .sqlite or .db backup file stored on your device. Vexel validates integrity and schema compatibility before applying it."
          icon={UploadIcon}
          detail={
            <HStack gap={2} vAlign="center" width="100%" wrap="wrap">
              <VStack data-vexel-settings-flex-input="" gap={0}>
                <FileInput
                  mode="input"
                  label="Backup file"
                  isLabelHidden
                  placeholder="Choose .sqlite or .db file"
                  accept=".sqlite,.db"
                  value={selectedFile}
                  isDisabled={isBusy}
                  onChange={(files) => {
                    const next = Array.isArray(files) ? (files[0] ?? null) : files;
                    setSelectedFile(next);
                  }}
                  width="100%"
                />
              </VStack>
              <Button
                variant="secondary"
                size="sm"
                label="Restore file"
                icon={<Icon icon={RestoreIcon} size="sm" />}
                isDisabled={!selectedFile || isBusy}
                onClick={() => {
                  if (!selectedFile) return;
                  setRestoreTarget({ kind: "upload", file: selectedFile });
                }}
              />
            </HStack>
          }
        />
      </SettingsCard>

      <RestoreBackupDialog
        target={restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onUploadSucceeded={() => setSelectedFile(null)}
      />

      <Dialog
        isOpen={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBackup.isPending) setDeleteTarget(null);
        }}
        purpose="required"
        width={420}
        padding={5}
        aria-labelledby={deleteTitleId}
      >
        <VStack gap={4} width="100%">
          <VStack gap={1} width="100%">
            <Heading id={deleteTitleId} level={2}>
              Delete backup snapshot?
            </Heading>
            <Text type="supporting" size="sm" color="secondary" hasTabularNumbers>
              {(deleteTarget ?? latchedDeleteTarget)
                ? `${(deleteTarget ?? latchedDeleteTarget)?.name} (${formatBytes((deleteTarget ?? latchedDeleteTarget)?.sizeBytes ?? 0)}) will be permanently removed from local backup storage.`
                : ""}
            </Text>
          </VStack>
          <Divider variant="subtle" />
          <HStack hAlign="end" gap={2} width="100%" onKeyDown={handleDialogActionsKeyDown}>
            <Button
              ref={cancelDeleteRef}
              variant="secondary"
              size="sm"
              label="Cancel"
              isDisabled={deleteBackup.isPending}
              onClick={() => setDeleteTarget(null)}
            />
            <Button
              variant="destructive"
              size="sm"
              label="Delete snapshot"
              isLoading={deleteBackup.isPending}
              onClick={() => void handleConfirmDelete()}
            />
          </HStack>
        </VStack>
      </Dialog>
    </VStack>
  );
}

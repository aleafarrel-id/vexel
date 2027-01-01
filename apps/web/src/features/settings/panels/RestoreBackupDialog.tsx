import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Spinner } from "@astryxdesign/core/Spinner";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { type AdminBackupEntryDto, formatBytes } from "@vexel/shared/core";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { LockIcon, RestoreIcon } from "../../../lib/icons";
import { useRestoreAdminBackup, useUploadAdminBackup } from "../../../lib/queries/admin.queries";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../../lib/use-dialog-auto-focus";
import { formatSettingsDateTime } from "../settings-registry";

export type RestoreTarget =
  | { readonly kind: "snapshot"; readonly snapshot: AdminBackupEntryDto }
  | { readonly kind: "upload"; readonly file: File };

export interface RestoreBackupDialogProps {
  readonly target: RestoreTarget | null;
  readonly onClose: () => void;
  readonly onUploadSucceeded?: () => void;
}

const POLL_INITIAL_DELAY_MS = 1_500;
const POLL_INTERVAL_MS = 1_500;
const POLL_TIMEOUT_MS = 35_000;

export function RestoreBackupDialog({
  target,
  onClose,
  onUploadSucceeded,
}: RestoreBackupDialogProps) {
  const titleId = useId();
  const cancelPollRef = useRef(false);
  const uploadedSnapshotNameRef = useRef<string | null>(null);

  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [phase, setPhase] = useState<"confirm" | "restarting" | "timeout">("confirm");

  const uploadBackup = useUploadAdminBackup();
  const restoreBackup = useRestoreAdminBackup();
  const isSubmitting = uploadBackup.isPending || restoreBackup.isPending;
  const isOpen = target !== null;

  const passwordInputRef = useDialogAutoFocus(isOpen && phase === "confirm");

  useEffect(() => {
    if (!isOpen) {
      cancelPollRef.current = true;
      uploadedSnapshotNameRef.current = null;
      setPassword("");
      setErrorMessage(null);
      setPhase("confirm");
    } else {
      cancelPollRef.current = false;
      uploadedSnapshotNameRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      cancelPollRef.current = true;
    };
  }, []);

  const pollUntilReady = useCallback(async () => {
    const startedAt = Date.now();
    await new Promise((r) => setTimeout(r, POLL_INITIAL_DELAY_MS));

    while (!cancelPollRef.current && Date.now() - startedAt < POLL_TIMEOUT_MS) {
      try {
        const res = await fetch("/api/health/ready", {
          cache: "no-store",
          signal: AbortSignal.timeout(4_000),
        });
        if (res.ok) {
          window.location.reload();
          return;
        }
      } catch {
        // Expected while container/server is restarting
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }

    if (!cancelPollRef.current) {
      setPhase("timeout");
    }
  }, []);

  const handleConfirm = async () => {
    if (!target || isSubmitting) return;
    if (password.length === 0) {
      setErrorMessage("Enter your current password to confirm.");
      return;
    }
    setErrorMessage(null);

    try {
      let snapshotName: string;
      if (target.kind === "upload") {
        if (uploadedSnapshotNameRef.current) {
          snapshotName = uploadedSnapshotNameRef.current;
        } else {
          const uploaded = await uploadBackup.mutateAsync(target.file);
          if (cancelPollRef.current) return;
          uploadedSnapshotNameRef.current = uploaded.name;
          onUploadSucceeded?.();
          snapshotName = uploaded.name;
        }
      } else {
        snapshotName = target.snapshot.name;
      }

      await restoreBackup.mutateAsync({
        name: snapshotName,
        currentPassword: password,
      });
      if (cancelPollRef.current) return;

      setPhase("restarting");
      void pollUntilReady();
    } catch (err) {
      if (cancelPollRef.current) return;
      setErrorMessage(err instanceof Error ? err.message : "Unable to restore this backup.");
    }
  };

  const targetSummary = target
    ? target.kind === "snapshot"
      ? `Snapshot from ${formatSettingsDateTime(target.snapshot.createdAt)} · ${formatBytes(target.snapshot.sizeBytes)}`
      : `${target.file.name} · ${formatBytes(target.file.size)}`
    : "";

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && phase === "confirm" && !isSubmitting) {
      onClose();
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={handleOpenChange}
      purpose="required"
      width={480}
      padding={5}
      aria-labelledby={titleId}
    >
      {phase === "confirm" ? (
        <VStack gap={4} width="100%">
          <HStack gap={3} vAlign="start" width="100%">
            <Icon icon={RestoreIcon} size="lg" color="warning" />
            <VStack gap={1} width="100%">
              <Heading id={titleId} level={2}>
                Restore workspace database?
              </Heading>
              <Text type="supporting" size="sm" color="secondary" hasTabularNumbers>
                {targetSummary}
              </Text>
            </VStack>
          </HStack>

          <Banner
            status="warning"
            title="Current database state will be replaced"
            description="Vexel automatically saves a safety backup before restoring and restarts briefly. Only database records are restored - files permanently purged from Trash cannot be recovered."
          />

          <TextInput
            ref={passwordInputRef}
            hasAutoFocus
            type="password"
            size="md"
            label="Current password"
            isLabelHidden
            placeholder="Enter your password to confirm"
            startIcon={LockIcon}
            value={password}
            isDisabled={isSubmitting}
            status={errorMessage ? { type: "error", message: errorMessage } : undefined}
            onChange={(val) => {
              setPassword(val);
              if (errorMessage) setErrorMessage(null);
            }}
            onEnter={() => void handleConfirm()}
            width="100%"
          />

          <Divider variant="subtle" />

          <HStack hAlign="end" gap={2} width="100%" onKeyDown={handleDialogActionsKeyDown}>
            <Button
              variant="secondary"
              size="sm"
              label="Cancel"
              isDisabled={isSubmitting}
              onClick={onClose}
            />
            <Button
              variant="destructive"
              size="sm"
              label="Restore & restart"
              icon={<Icon icon={RestoreIcon} size="sm" />}
              isLoading={isSubmitting}
              isDisabled={password.length === 0 || isSubmitting}
              onClick={() => void handleConfirm()}
            />
          </HStack>
        </VStack>
      ) : phase === "restarting" ? (
        <VStack gap={3} paddingBlock={5} hAlign="center" width="100%">
          <Spinner size="lg" label="Restoring & restarting…" />
          <Heading id={titleId} level={2}>
            Restoring database…
          </Heading>
          <Text type="supporting" size="sm" color="secondary">
            Waiting for Vexel to come back online. This usually takes a few seconds, and you may be
            asked to sign in again.
          </Text>
        </VStack>
      ) : (
        <VStack gap={4} width="100%">
          <Heading id={titleId} level={2}>
            Restart Vexel to finish restoring
          </Heading>
          <Banner
            status="info"
            title="Restore is staged and ready"
            description="Vexel did not restart automatically (for example when running outside Docker auto-restart). Start your Vexel server or container, then reload this page."
            endContent={
              <Button
                variant="primary"
                size="sm"
                label="Reload page"
                onClick={() => window.location.reload()}
              />
            }
          />
        </VStack>
      )}
    </Dialog>
  );
}

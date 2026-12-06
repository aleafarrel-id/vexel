import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import { useNavigate } from "@tanstack/react-router";
import type { PublicUser } from "@vexel/shared/core";
import { useCallback, useState } from "react";
import { DesktopIcon, KeyIcon, LockIcon, TrashIcon } from "../../../lib/icons";
import { useChangePassword, useDeleteOwnAccount } from "../../../lib/queries/auth.queries";
import { useAppToast } from "../../../lib/toast";
import { DeleteAccountDialog } from "../DeleteAccountDialog";
import { SETTINGS_CONTROL_WIDTH, SettingsCard, SettingsRow } from "../SettingsPrimitives";

export interface SecurityPanelProps {
  readonly user: PublicUser;
  readonly isLoggingOut: boolean;
  readonly onSignOut: () => void;
  readonly onAccountDeleted?: () => void;
}

export function SecurityPanel({
  user,
  isLoggingOut,
  onSignOut,
  onAccountDeleted,
}: SecurityPanelProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<{
    readonly field: "current" | "new" | "confirm" | "form";
    readonly message: string;
  } | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { mutate: changePassword, isPending } = useChangePassword();
  const { mutateAsync: deleteOwnAccount, isPending: isDeletingAccount } = useDeleteOwnAccount();
  const navigate = useNavigate();
  const showToast = useAppToast();

  const clearDeleteError = useCallback(() => {
    setDeleteError(null);
  }, []);

  const handleConfirmDeleteAccount = async (payload: {
    readonly confirmEmail: string;
    readonly currentPassword?: string | undefined;
  }) => {
    if (!payload.currentPassword) return;
    setDeleteError(null);
    try {
      await deleteOwnAccount({
        confirmEmail: payload.confirmEmail,
        currentPassword: payload.currentPassword,
      });
      setIsDeleteDialogOpen(false);
      if (onAccountDeleted) {
        onAccountDeleted();
      } else {
        showToast({
          title: "Account deleted",
          description: "Your account and all stored files have been permanently removed.",
          uniqueID: "settings-account-deleted",
        });
        void navigate({ to: "/login", replace: true });
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Unable to delete your account.");
    }
  };

  const handleSubmit = () => {
    if (!currentPassword) {
      setPasswordError({ field: "current", message: "Enter your current password." });
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError({ field: "new", message: "New password must be at least 8 characters." });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError({
        field: "confirm",
        message: "New password and confirmation do not match.",
      });
      return;
    }

    setPasswordError(null);
    changePassword(
      { currentPassword, newPassword },
      {
        onSuccess: () => {
          setCurrentPassword("");
          setNewPassword("");
          setConfirmPassword("");
          showToast({
            title: "Password updated",
            description: "All other active sessions have been signed out.",
            uniqueID: "settings-password-changed",
          });
        },
        onError: (err) => {
          const message = err instanceof Error ? err.message : "Unable to update password.";
          const field = /current password|incorrect/i.test(message)
            ? "current"
            : /new password|different/i.test(message)
              ? "new"
              : "form";
          setPasswordError({ field, message });
        },
      },
    );
  };

  return (
    <VStack gap={5} width="100%">
      {passwordError?.field === "form" && <Banner status="error" title={passwordError.message} />}

      <SettingsCard title="Password">
        <SettingsRow
          title="Current password"
          description="Verify your identity before changing your password."
          icon={LockIcon}
          control={
            <TextInput
              type="password"
              label="Current password"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              placeholder="Enter current password"
              value={currentPassword}
              isDisabled={isPending}
              status={
                passwordError?.field === "current"
                  ? { type: "error", message: passwordError.message }
                  : undefined
              }
              onChange={(val) => {
                setCurrentPassword(val);
                if (passwordError) setPasswordError(null);
              }}
            />
          }
        />

        <SettingsRow
          title="New password"
          description="Use at least 8 characters. Updating signs out all other devices."
          icon={KeyIcon}
          control={
            <TextInput
              type="password"
              label="New password"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              placeholder="At least 8 characters"
              value={newPassword}
              isDisabled={isPending}
              status={
                passwordError?.field === "new"
                  ? { type: "error", message: passwordError.message }
                  : undefined
              }
              onChange={(val) => {
                setNewPassword(val);
                if (passwordError) setPasswordError(null);
              }}
            />
          }
        />

        <SettingsRow
          title="Confirm new password"
          description="Re-enter your new password to confirm."
          icon={KeyIcon}
          control={
            <TextInput
              type="password"
              label="Confirm new password"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              placeholder="Repeat new password"
              value={confirmPassword}
              isDisabled={isPending}
              status={
                passwordError?.field === "confirm"
                  ? { type: "error", message: passwordError.message }
                  : undefined
              }
              onChange={(val) => {
                setConfirmPassword(val);
                if (passwordError) setPasswordError(null);
              }}
              onEnter={handleSubmit}
            />
          }
          detail={
            <HStack hAlign="end" width="100%" paddingBlockStart={1}>
              <Button
                variant="primary"
                size="sm"
                label="Update password"
                isLoading={isPending}
                isDisabled={!currentPassword || !newPassword || !confirmPassword}
                onClick={handleSubmit}
              />
            </HStack>
          }
        />
      </SettingsCard>

      <SettingsCard title="Active session">
        <SettingsRow
          title="Current browser session"
          titleAccessory={<Token label="This device" size="sm" color="green" />}
          description="Sign out from this browser and return to the login screen."
          icon={DesktopIcon}
          control={
            <Button
              variant="secondary"
              size="sm"
              label={isLoggingOut ? "Signing out…" : "Sign out"}
              isLoading={isLoggingOut}
              onClick={onSignOut}
            />
          }
        />
      </SettingsCard>

      <VStack data-vexel-danger-zone="" width="100%" gap={0}>
        <SettingsCard title="Danger zone">
          <SettingsRow
            title="Delete account"
            description="Permanently delete your account, all uploaded files and folders, and every shared link you created. This cannot be undone."
            icon={TrashIcon}
            control={
              <Button
                variant="destructive"
                size="sm"
                label="Delete account"
                icon={<Icon icon={TrashIcon} size="sm" />}
                onClick={() => setIsDeleteDialogOpen(true)}
              />
            }
          />
        </SettingsCard>
      </VStack>

      <DeleteAccountDialog
        isOpen={isDeleteDialogOpen}
        mode="self"
        targetName={user.name}
        targetEmail={user.email}
        isPending={isDeletingAccount}
        errorMessage={deleteError}
        onClearError={clearDeleteError}
        onCancel={() => setIsDeleteDialogOpen(false)}
        onConfirm={handleConfirmDeleteAccount}
      />
    </VStack>
  );
}

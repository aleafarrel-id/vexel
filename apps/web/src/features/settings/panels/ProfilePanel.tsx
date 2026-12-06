import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import { type PublicUser, formatBytes } from "@vexel/shared/core";
import { useEffect, useState } from "react";
import { MailIcon, ShieldIcon, StorageIcon, UserIcon } from "../../../lib/icons";
import { useUpdateProfile } from "../../../lib/queries/auth.queries";
import { useAppToast } from "../../../lib/toast";
import type { StorageMeterState } from "../../drive/layout/storage-meter";
import { SETTINGS_CONTROL_WIDTH, SettingsCard, SettingsRow } from "../SettingsPrimitives";
import { formatSettingsDate } from "../settings-registry";

export interface ProfilePanelProps {
  readonly user: PublicUser;
  readonly storageMeter: StorageMeterState;
}

export function ProfilePanel({ user, storageMeter }: ProfilePanelProps) {
  const [name, setName] = useState(user.name);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: updateProfile, isPending } = useUpdateProfile();
  const showToast = useAppToast();

  useEffect(() => {
    setName(user.name);
  }, [user.name]);

  const trimmedName = name.trim();
  const isDirty = trimmedName.length > 0 && trimmedName !== user.name;

  const handleSaveName = () => {
    if (!trimmedName) {
      setErrorMessage("Display name cannot be empty.");
      return;
    }
    if (trimmedName === user.name) return;

    setErrorMessage(null);
    updateProfile(
      { name: trimmedName },
      {
        onSuccess: () => {
          showToast({ title: "Profile updated", uniqueID: "settings-profile-saved" });
        },
        onError: (err) => {
          setErrorMessage(err instanceof Error ? err.message : "Unable to update profile.");
        },
      },
    );
  };

  return (
    <VStack gap={5} width="100%">
      {errorMessage && <Banner status="error" title={errorMessage} />}

      <SettingsCard title="Identity">
        <SettingsRow
          title="Display name"
          description="Shown in the workspace sidebar and shared item ownership."
          icon={UserIcon}
          control={
            <HStack vAlign="center" gap={2} width="100%">
              <VStack data-vexel-settings-flex-input="" gap={0}>
                <TextInput
                  label="Display name"
                  isLabelHidden
                  size="sm"
                  width={SETTINGS_CONTROL_WIDTH}
                  value={name}
                  isDisabled={isPending}
                  onChange={(val) => {
                    setName(val);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  onEnter={handleSaveName}
                />
              </VStack>
              {isDirty && (
                <Button
                  variant="primary"
                  size="sm"
                  label="Save"
                  isLoading={isPending}
                  onClick={handleSaveName}
                />
              )}
            </HStack>
          }
        />

        <SettingsRow
          title="Email address"
          description="Used to sign in to this workspace."
          icon={MailIcon}
          control={
            <Text type="supporting" color="primary">
              {user.email}
            </Text>
          }
        />

        <SettingsRow
          title="Workspace role"
          titleAccessory={
            <Token
              label={user.role === "ADMIN" ? "Administrator" : "Member"}
              size="sm"
              color={user.role === "ADMIN" ? "blue" : "default"}
            />
          }
          description={`Member since ${formatSettingsDate(user.createdAt)}`}
          icon={ShieldIcon}
        />
      </SettingsCard>

      <SettingsCard title="Personal storage">
        <SettingsRow
          title="Storage usage"
          description={
            user.storageQuota < 0
              ? `${formatBytes(user.storageUsed)} used · Unlimited account quota`
              : `${formatBytes(user.storageUsed)} of ${formatBytes(user.storageQuota)} used`
          }
          icon={StorageIcon}
          control={
            <Text type="supporting" hasTabularNumbers>
              {storageMeter.label}
            </Text>
          }
          detail={
            <ProgressBar
              label="Account storage usage"
              isLabelHidden
              value={storageMeter.value}
              max={storageMeter.max}
            />
          }
        />
      </SettingsCard>
    </VStack>
  );
}

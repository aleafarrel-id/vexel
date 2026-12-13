import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import { type RegistrationMode, formatBytes } from "@vexel/shared/core";
import { useEffect, useMemo, useState } from "react";
import { CloudIcon, DownloadIcon, PeopleIcon, SettingsIcon, StorageIcon } from "../../../lib/icons";
import { useAdminSettings, useUpdateAdminSettings } from "../../../lib/queries/admin.queries";
import { useAppToast } from "../../../lib/toast";
import { SETTINGS_CONTROL_WIDTH, SettingsCard, SettingsRow } from "../SettingsPrimitives";
import {
  ARCHIVE_EXTRACT_LIMIT_PRESET_OPTIONS,
  ARCHIVE_RAR_MAX_PRESET_OPTIONS,
  LOCAL_STORAGE_LIMIT_PRESET_OPTIONS,
  MAX_FILE_SIZE_PRESET_OPTIONS,
  QUOTA_PRESET_OPTIONS,
  STORAGE_PLAN_PRESET_OPTIONS,
  buildByteSelectorOptions,
} from "../settings-registry";

export function AdminWorkspacePanel() {
  const settingsQuery = useAdminSettings(true);
  const { mutate: updateSettings, isPending: isSaving } = useUpdateAdminSettings();
  const showToast = useAppToast();

  const [instanceName, setInstanceName] = useState("");
  const [registrationMode, setRegistrationMode] = useState<RegistrationMode>("INVITE_ONLY");
  const [defaultQuotaBytes, setDefaultQuotaBytes] = useState<number>(10 * 1024 * 1024 * 1024);
  const [maxFileSizeBytes, setMaxFileSizeBytes] = useState<number>(1024 * 1024 * 1024);
  const [storagePlanBytes, setStoragePlanBytes] = useState<number>(-1);
  const [archiveMaxExtractBytes, setArchiveMaxExtractBytes] = useState<number>(256 * 1024 * 1024);
  const [archiveRarEnabled, setArchiveRarEnabled] = useState<boolean>(true);
  const [archiveRarMaxBytes, setArchiveRarMaxBytes] = useState<number>(100 * 1024 * 1024);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const serverSettings = settingsQuery.data;

  useEffect(() => {
    if (!serverSettings) return;
    setInstanceName(serverSettings.instanceName);
    setRegistrationMode(serverSettings.registrationMode);
    setDefaultQuotaBytes(serverSettings.defaultQuotaBytes);
    setMaxFileSizeBytes(serverSettings.maxFileSizeBytes);
    setStoragePlanBytes(serverSettings.storagePlanBytes);
    setArchiveMaxExtractBytes(serverSettings.archiveMaxExtractBytes);
    setArchiveRarEnabled(serverSettings.archiveRarEnabled);
    setArchiveRarMaxBytes(serverSettings.archiveRarMaxBytes);
  }, [serverSettings]);

  const quotaOptions = useMemo(
    () =>
      buildByteSelectorOptions(QUOTA_PRESET_OPTIONS, defaultQuotaBytes, (bytes) =>
        bytes < 0 ? "Unlimited" : formatBytes(bytes),
      ),
    [defaultQuotaBytes],
  );

  const maxUploadOptions = useMemo(
    () =>
      buildByteSelectorOptions(MAX_FILE_SIZE_PRESET_OPTIONS, maxFileSizeBytes, (bytes) =>
        formatBytes(bytes),
      ),
    [maxFileSizeBytes],
  );

  const archiveExtractOptions = useMemo(
    () =>
      buildByteSelectorOptions(
        ARCHIVE_EXTRACT_LIMIT_PRESET_OPTIONS,
        archiveMaxExtractBytes,
        (bytes) => formatBytes(bytes),
      ),
    [archiveMaxExtractBytes],
  );

  const archiveRarMaxOptions = useMemo(
    () =>
      buildByteSelectorOptions(ARCHIVE_RAR_MAX_PRESET_OPTIONS, archiveRarMaxBytes, (bytes) =>
        formatBytes(bytes),
      ),
    [archiveRarMaxBytes],
  );

  const isS3Driver = serverSettings?.storageDriver === "s3";

  const storagePlanOptions = useMemo(
    () =>
      buildByteSelectorOptions(
        isS3Driver ? STORAGE_PLAN_PRESET_OPTIONS : LOCAL_STORAGE_LIMIT_PRESET_OPTIONS,
        storagePlanBytes,
        (bytes) =>
          bytes < 0
            ? isS3Driver
              ? "Not set (Unlimited)"
              : "Auto (Full host disk)"
            : formatBytes(bytes),
      ),
    [isS3Driver, storagePlanBytes],
  );

  if (settingsQuery.isPending) {
    return (
      <VStack gap={4} width="100%">
        <Skeleton width="100%" height={132} />
        <Skeleton width="100%" height={132} index={1} />
      </VStack>
    );
  }

  if (settingsQuery.error || !serverSettings) {
    return (
      <Banner
        status="error"
        title="Unable to load workspace settings"
        description={
          settingsQuery.error instanceof Error ? settingsQuery.error.message : "Please try again."
        }
        endContent={
          <Button
            variant="secondary"
            size="sm"
            label="Try again"
            onClick={() => void settingsQuery.refetch()}
          />
        }
      />
    );
  }

  const trimmedName = instanceName.trim();
  const isDirty =
    trimmedName !== serverSettings.instanceName ||
    registrationMode !== serverSettings.registrationMode ||
    defaultQuotaBytes !== serverSettings.defaultQuotaBytes ||
    maxFileSizeBytes !== serverSettings.maxFileSizeBytes ||
    storagePlanBytes !== serverSettings.storagePlanBytes ||
    archiveMaxExtractBytes !== serverSettings.archiveMaxExtractBytes ||
    archiveRarEnabled !== serverSettings.archiveRarEnabled ||
    archiveRarMaxBytes !== serverSettings.archiveRarMaxBytes;

  const handleReset = () => {
    setInstanceName(serverSettings.instanceName);
    setRegistrationMode(serverSettings.registrationMode);
    setDefaultQuotaBytes(serverSettings.defaultQuotaBytes);
    setMaxFileSizeBytes(serverSettings.maxFileSizeBytes);
    setStoragePlanBytes(serverSettings.storagePlanBytes);
    setArchiveMaxExtractBytes(serverSettings.archiveMaxExtractBytes);
    setArchiveRarEnabled(serverSettings.archiveRarEnabled);
    setArchiveRarMaxBytes(serverSettings.archiveRarMaxBytes);
    setErrorMessage(null);
  };

  const handleSave = () => {
    if (!trimmedName) {
      setErrorMessage("Workspace name cannot be empty.");
      return;
    }

    setErrorMessage(null);
    updateSettings(
      {
        ...(trimmedName !== serverSettings.instanceName ? { instanceName: trimmedName } : {}),
        ...(registrationMode !== serverSettings.registrationMode ? { registrationMode } : {}),
        ...(defaultQuotaBytes !== serverSettings.defaultQuotaBytes ? { defaultQuotaBytes } : {}),
        ...(maxFileSizeBytes !== serverSettings.maxFileSizeBytes ? { maxFileSizeBytes } : {}),
        ...(storagePlanBytes !== serverSettings.storagePlanBytes ? { storagePlanBytes } : {}),
        ...(archiveMaxExtractBytes !== serverSettings.archiveMaxExtractBytes
          ? { archiveMaxExtractBytes }
          : {}),
        ...(archiveRarEnabled !== serverSettings.archiveRarEnabled ? { archiveRarEnabled } : {}),
        ...(archiveRarMaxBytes !== serverSettings.archiveRarMaxBytes ? { archiveRarMaxBytes } : {}),
      },
      {
        onSuccess: () => {
          showToast({
            title: "Workspace settings saved",
            uniqueID: "admin-settings-saved",
          });
        },
        onError: (err) => {
          setErrorMessage(err instanceof Error ? err.message : "Unable to save settings.");
        },
      },
    );
  };

  return (
    <VStack gap={5} width="100%">
      {errorMessage && <Banner status="error" title={errorMessage} />}

      <SettingsCard title="General">
        <SettingsRow
          title="Workspace name"
          description="Displayed in the sidebar header and authentication pages."
          icon={SettingsIcon}
          control={
            <TextInput
              label="Workspace name"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={instanceName}
              isDisabled={isSaving}
              onChange={(val) => {
                setInstanceName(val);
                if (errorMessage) setErrorMessage(null);
              }}
            />
          }
        />

        <SettingsRow
          title="New member registration"
          description="Control whether new accounts require an invite link, are open to anyone, or are closed."
          icon={PeopleIcon}
          control={
            <SegmentedControl
              label="Registration mode"
              size="sm"
              value={registrationMode}
              isDisabled={isSaving}
              onChange={(val) => setRegistrationMode(val as RegistrationMode)}
            >
              <SegmentedControlItem value="INVITE_ONLY" label="Invite only" />
              <SegmentedControlItem value="OPEN" label="Open" />
              <SegmentedControlItem value="CLOSED" label="Closed" />
            </SegmentedControl>
          }
        />
      </SettingsCard>

      <SettingsCard title="Storage & upload limits">
        <SettingsRow
          title={isS3Driver ? "Cloud storage plan" : "Workspace storage limit"}
          titleAccessory={
            <Token label={isS3Driver ? "S3 / R2" : "Local disk"} size="sm" color="blue" />
          }
          description={
            isS3Driver
              ? "Monthly capacity for your connected object storage bucket. Powers the sidebar meter and prevents exceeding your plan."
              : "Automatically detects and uses the full host disk when set to Auto, or set a fixed cap so Vexel only uses part of your server's storage."
          }
          icon={isS3Driver ? CloudIcon : StorageIcon}
          control={
            <Selector
              label={isS3Driver ? "Cloud storage plan" : "Workspace storage limit"}
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={String(storagePlanBytes)}
              isDisabled={isSaving}
              options={storagePlanOptions}
              onChange={(val) => {
                if (val !== null) setStoragePlanBytes(Number(val));
              }}
            />
          }
        />

        <SettingsRow
          title="Default member quota"
          description="Starting storage limit assigned to newly registered accounts."
          icon={StorageIcon}
          control={
            <Selector
              label="Default member quota"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={String(defaultQuotaBytes)}
              isDisabled={isSaving}
              options={quotaOptions}
              onChange={(val) => {
                if (val !== null) setDefaultQuotaBytes(Number(val));
              }}
            />
          }
        />

        <SettingsRow
          title="Maximum upload file size"
          description="Largest single file allowed during uploads across the workspace."
          icon={CloudIcon}
          control={
            <Selector
              label="Maximum upload file size"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={String(maxFileSizeBytes)}
              isDisabled={isSaving}
              options={maxUploadOptions}
              onChange={(val) => {
                if (val !== null) setMaxFileSizeBytes(Number(val));
              }}
            />
          }
        />
      </SettingsCard>

      <SettingsCard title="Archive preview">
        <SettingsRow
          title="RAR archive preview"
          titleAccessory={
            <Token
              label={serverSettings.archiveRarBinaryAvailable ? "Ready" : "Unavailable"}
              size="sm"
              color={serverSettings.archiveRarBinaryAvailable ? "green" : "gray"}
            />
          }
          description={
            serverSettings.archiveRarBinaryAvailable
              ? "Allow browsing and extracting individual files from RAR archives in Drive and shared links."
              : "Requires 7-Zip (7zz) on the server. Included automatically in the official Vexel Docker image."
          }
          icon={SettingsIcon}
          control={
            <Switch
              label="Enable RAR archive preview"
              isLabelHidden
              size="sm"
              value={archiveRarEnabled}
              isDisabled={isSaving}
              onChange={setArchiveRarEnabled}
            />
          }
        />

        <SettingsRow
          title="Maximum RAR preview size"
          description="Largest RAR archive that can be opened for in-browser preview."
          icon={StorageIcon}
          control={
            <Selector
              label="Maximum RAR preview size"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={String(archiveRarMaxBytes)}
              isDisabled={isSaving || !archiveRarEnabled}
              options={archiveRarMaxOptions}
              onChange={(val) => {
                if (val !== null) setArchiveRarMaxBytes(Number(val));
              }}
            />
          }
        />

        <SettingsRow
          title="Maximum archive file extract size"
          description="Largest individual file that can be downloaded directly from an archive preview."
          icon={DownloadIcon}
          control={
            <Selector
              label="Maximum archive file extract size"
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={String(archiveMaxExtractBytes)}
              isDisabled={isSaving}
              options={archiveExtractOptions}
              onChange={(val) => {
                if (val !== null) setArchiveMaxExtractBytes(Number(val));
              }}
            />
          }
        />
      </SettingsCard>

      {isDirty && (
        <HStack hAlign="end" vAlign="center" gap={2} width="100%">
          <Button
            variant="primary"
            label="Save changes"
            isLoading={isSaving}
            onClick={handleSave}
          />
          <Button variant="secondary" label="Reset" isDisabled={isSaving} onClick={handleReset} />
        </HStack>
      )}
    </VStack>
  );
}

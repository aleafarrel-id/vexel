import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import type { ShareDto, SharePermission } from "@vexel/shared/core";
import { type ShareExpiryPreset, type ShareFormDraft, formatShareDate } from "./share-form";

export interface ShareLinkSettingsFormProps {
  readonly isFolder: boolean;
  readonly existingShare: ShareDto | null;
  readonly draft: ShareFormDraft;
  readonly isDisabled?: boolean;
  readonly onChange: (patch: Partial<ShareFormDraft>) => void;
}

/**
 * Calm, progressive-disclosure link settings shared between "Create link"
 * and "Edit existing link" states inside `ShareDialog`.
 */
export function ShareLinkSettingsForm({
  isFolder,
  existingShare,
  draft,
  isDisabled = false,
  onChange,
}: ShareLinkSettingsFormProps) {
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const hasExistingExpiry =
    existingShare?.expiresAt !== null && existingShare?.expiresAt !== undefined;

  return (
    <VStack gap={4} width="100%">
      {/* Access Level */}
      <VStack gap={1.5} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label">Link access</Text>
          {!isFolder && (
            <Text type="supporting" size="xsm">
              View only for single files
            </Text>
          )}
        </HStack>
        <SegmentedControl
          label="Link access level"
          size="md"
          layout="fill"
          value={isFolder ? draft.permission : "VIEWER"}
          isDisabled={isDisabled || !isFolder}
          disabledMessage={!isFolder ? "Edit access is available for folders only." : undefined}
          onChange={(val) => onChange({ permission: val as SharePermission })}
        >
          <SegmentedControlItem value="VIEWER" label="Can view" />
          <SegmentedControlItem value="EDITOR" label="Can edit" />
        </SegmentedControl>
      </VStack>

      {/* Allow Downloads */}
      <Switch
        label="Allow downloads"
        description={
          draft.allowDownload
            ? "People with the link can download a copy."
            : "Hides download options. People can still preview supported files in their browser."
        }
        labelPosition="start"
        labelSpacing="spread"
        size="sm"
        width="100%"
        value={draft.allowDownload}
        isDisabled={isDisabled}
        onChange={(checked) => onChange({ allowDownload: checked })}
      />

      {/* Expiration */}
      <VStack gap={1.5} width="100%">
        <HStack hAlign="between" vAlign="center" width="100%">
          <Text type="label">Expiration</Text>
          {hasExistingExpiry && existingShare?.expiresAt && draft.expiryPreset === "keep" && (
            <Text type="supporting" size="xsm" hasTabularNumbers>
              Ends {formatShareDate(existingShare.expiresAt)}
            </Text>
          )}
        </HStack>
        <SegmentedControl
          label="Link expiration"
          size="md"
          layout="fill"
          value={draft.expiryPreset}
          isDisabled={isDisabled}
          onChange={(val) => onChange({ expiryPreset: val as ShareExpiryPreset })}
        >
          {hasExistingExpiry && <SegmentedControlItem value="keep" label="Keep" />}
          <SegmentedControlItem value="never" label="Never" />
          <SegmentedControlItem value="24h" label={isPhoneViewport ? "24h" : "24 hours"} />
          <SegmentedControlItem value="7d" label={isPhoneViewport ? "7d" : "7 days"} />
          <SegmentedControlItem value="30d" label={isPhoneViewport ? "30d" : "30 days"} />
        </SegmentedControl>
      </VStack>

      {/* Password Protection */}
      <VStack gap={2} width="100%">
        <Switch
          label="Password protection"
          description={
            existingShare?.requiresPassword && draft.hasPassword
              ? "A password is set. Enter a new one below to replace it."
              : "Require a password before anyone can open this link."
          }
          labelPosition="start"
          labelSpacing="spread"
          size="sm"
          width="100%"
          value={draft.hasPassword}
          isDisabled={isDisabled}
          onChange={(checked) =>
            onChange({
              hasPassword: checked,
              ...(checked ? {} : { passwordInput: "" }),
            })
          }
        />
        {draft.hasPassword && (
          <TextInput
            type="password"
            size="md"
            label="Link password"
            isLabelHidden
            placeholder={
              existingShare?.requiresPassword ? "Enter new password (optional)" : "Enter a password"
            }
            value={draft.passwordInput}
            isDisabled={isDisabled}
            onChange={(value) => onChange({ passwordInput: value })}
            width="100%"
          />
        )}
      </VStack>

      {/* View & Download Limit */}
      <VStack gap={2} width="100%">
        <Switch
          label="View & download limit"
          description={
            draft.allowDownload
              ? "Stop previews and downloads after a set number of opens."
              : "Stop file previews after a set number of opens."
          }
          labelPosition="start"
          labelSpacing="spread"
          size="sm"
          width="100%"
          value={draft.hasDownloadLimit}
          isDisabled={isDisabled}
          onChange={(checked) => onChange({ hasDownloadLimit: checked })}
        />
        {draft.hasDownloadLimit && (
          <TextInput
            size="md"
            inputMode="numeric"
            label="Maximum views and downloads"
            isLabelHidden
            placeholder="e.g. 10"
            value={draft.maxDownloadsInput}
            isDisabled={isDisabled}
            onChange={(value) => onChange({ maxDownloadsInput: value })}
            width="100%"
          />
        )}
      </VStack>
    </VStack>
  );
}

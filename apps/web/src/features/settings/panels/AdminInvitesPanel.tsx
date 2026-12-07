import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import { useState } from "react";
import { copyTextToClipboard } from "../../../lib/clipboard";
import {
  CheckCircleIcon,
  CopyIcon,
  LinkIcon,
  PeopleIcon,
  SettingsIcon,
  TrashIcon,
  UserPlusIcon,
} from "../../../lib/icons";
import {
  useAdminInvites,
  useAdminSettings,
  useCreateAdminInvite,
  useDeleteAdminInvite,
} from "../../../lib/queries/admin.queries";
import { useAppToast } from "../../../lib/toast";
import { SettingsCard, SettingsRow } from "../SettingsPrimitives";
import { formatSettingsDateTime, getInviteStatus } from "../settings-registry";

export interface AdminInvitesPanelProps {
  readonly onOpenWorkspaceSettings: () => void;
}

export function AdminInvitesPanel({ onOpenWorkspaceSettings }: AdminInvitesPanelProps) {
  const invitesQuery = useAdminInvites(true);
  const settingsQuery = useAdminSettings(true);
  const { mutate: createInvite, isPending: isCreating } = useCreateAdminInvite();
  const { mutate: deleteInvite, isPending: isDeleting } = useDeleteAdminInvite();
  const showToast = useAppToast();

  const [maxUses, setMaxUses] = useState("1");
  const [expiresInHours, setExpiresInHours] = useState("72");
  const [latestInviteUrl, setLatestInviteUrl] = useState<string | null>(null);
  const [copiedLatest, setCopiedLatest] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const registrationMode = settingsQuery.data?.registrationMode;

  const handleCreateInvite = () => {
    setErrorMessage(null);
    createInvite(
      {
        maxUses: Number(maxUses),
        expiresInHours: Number(expiresInHours),
      },
      {
        onSuccess: (result) => {
          setLatestInviteUrl(result.inviteUrl);
          void copyTextToClipboard(result.inviteUrl).then((ok) => {
            setCopiedLatest(ok);
            showToast({
              title: ok ? "Invite link created and copied" : "Invite link created",
              description: "Share this link with the new member to let them sign up.",
              uniqueID: "admin-invite-created",
            });
          });
        },
        onError: (err) => {
          setErrorMessage(err instanceof Error ? err.message : "Unable to create invite link.");
        },
      },
    );
  };

  const handleCopyLatest = async () => {
    if (!latestInviteUrl) return;
    const ok = await copyTextToClipboard(latestInviteUrl);
    if (ok) {
      setCopiedLatest(true);
      showToast({ title: "Invite link copied", uniqueID: "admin-invite-copied" });
    }
  };

  const handleRevoke = (inviteId: string) => {
    setRevokingId(inviteId);
    deleteInvite(inviteId, {
      onSuccess: () => {
        showToast({ title: "Invite revoked", uniqueID: "admin-invite-revoked" });
      },
      onError: (err) => {
        showToast({
          type: "error",
          title: "Unable to revoke invite",
          description: err instanceof Error ? err.message : undefined,
        });
      },
      onSettled: () => {
        setRevokingId(null);
      },
    });
  };

  const invites = invitesQuery.data ?? [];

  return (
    <VStack gap={5} width="100%">
      {registrationMode === "CLOSED" && (
        <Banner
          status="warning"
          title="Registration is currently closed"
          description="Switch registration mode to Invite only in Workspace settings so new members can use invite links."
          endContent={
            <Button
              variant="secondary"
              size="sm"
              label="Workspace settings"
              onClick={onOpenWorkspaceSettings}
            />
          }
        />
      )}

      {registrationMode === "OPEN" && (
        <Banner
          status="info"
          title="Registration is currently open to anyone"
          description="New members can sign up without an invite link. Switch to Invite only if you want registration restricted to invited users."
          endContent={
            <Button
              variant="secondary"
              size="sm"
              label="Change policy"
              onClick={onOpenWorkspaceSettings}
            />
          }
        />
      )}

      {errorMessage && <Banner status="error" title={errorMessage} />}

      <SettingsCard title="Create invite link">
        <SettingsRow
          title="Maximum uses"
          description="How many accounts can be created using this invite link."
          icon={PeopleIcon}
          control={
            <SegmentedControl
              label="Maximum invite uses"
              size="sm"
              value={maxUses}
              isDisabled={isCreating}
              onChange={setMaxUses}
            >
              <SegmentedControlItem value="1" label="1" />
              <SegmentedControlItem value="5" label="5" />
              <SegmentedControlItem value="10" label="10" />
              <SegmentedControlItem value="25" label="25" />
            </SegmentedControl>
          }
        />

        <SettingsRow
          title="Expiration"
          description="Invite links automatically stop working once expired."
          icon={SettingsIcon}
          control={
            <SegmentedControl
              label="Invite expiration"
              size="sm"
              value={expiresInHours}
              isDisabled={isCreating}
              onChange={setExpiresInHours}
            >
              <SegmentedControlItem value="24" label="24h" />
              <SegmentedControlItem value="72" label="3d" />
              <SegmentedControlItem value="168" label="7d" />
              <SegmentedControlItem value="720" label="30d" />
            </SegmentedControl>
          }
          detail={
            <HStack hAlign="end" width="100%" paddingBlockStart={1}>
              <Button
                variant="primary"
                size="sm"
                label="Create invite link"
                icon={<Icon icon={UserPlusIcon} size="sm" />}
                isLoading={isCreating}
                onClick={handleCreateInvite}
              />
            </HStack>
          }
        />
      </SettingsCard>

      {latestInviteUrl && (
        <Card variant="muted" padding={4} width="100%">
          <VStack gap={2} width="100%">
            <HStack vAlign="center" gap={2} wrap="wrap">
              <Token label="New invite" size="sm" color="green" />
              <Text type="supporting" size="xsm">
                Copy and share this link now - for security, the full link is shown only once.
              </Text>
            </HStack>
            <HStack vAlign="center" gap={2} width="100%">
              <VStack data-vexel-settings-flex-input="" gap={0}>
                <TextInput
                  label="Generated invite link"
                  isLabelHidden
                  size="sm"
                  isReadOnly
                  value={latestInviteUrl}
                  width="100%"
                />
              </VStack>
              <Button
                variant="primary"
                size="sm"
                label={copiedLatest ? "Copied" : "Copy link"}
                icon={<Icon icon={copiedLatest ? CheckCircleIcon : CopyIcon} size="sm" />}
                onClick={() => void handleCopyLatest()}
              />
            </HStack>
          </VStack>
        </Card>
      )}

      <SettingsCard title="Existing invites">
        {invitesQuery.isPending ? (
          <VStack padding={4} gap={2} width="100%">
            <Skeleton width="100%" height={40} />
            <Skeleton width="100%" height={40} index={1} />
          </VStack>
        ) : invitesQuery.error ? (
          <VStack padding={4}>
            <Banner
              status="error"
              title="Unable to load invites"
              description={
                invitesQuery.error instanceof Error
                  ? invitesQuery.error.message
                  : "Please try again."
              }
              endContent={
                <Button
                  variant="secondary"
                  size="sm"
                  label="Try again"
                  onClick={() => void invitesQuery.refetch()}
                />
              }
            />
          </VStack>
        ) : invites.length === 0 ? (
          <VStack padding={4}>
            <Text type="supporting">
              No invite links yet. Create one above to onboard new workspace members.
            </Text>
          </VStack>
        ) : (
          invites.map((invite) => {
            const status = getInviteStatus(invite);
            return (
              <SettingsRow
                key={invite.id}
                title={`Invite · ${invite.usedCount} / ${invite.maxUses} used`}
                titleAccessory={
                  <Token
                    label={status.label}
                    size="sm"
                    color={status.tone === "active" ? "green" : "orange"}
                  />
                }
                description={`Created ${formatSettingsDateTime(invite.createdAt)} · Expires ${formatSettingsDateTime(invite.expiresAt)}`}
                icon={LinkIcon}
                control={
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Revoke"
                    icon={<Icon icon={TrashIcon} size="sm" />}
                    isLoading={isDeleting && revokingId === invite.id}
                    isDisabled={isDeleting && revokingId !== invite.id}
                    onClick={() => handleRevoke(invite.id)}
                  />
                }
              />
            );
          })
        )}
      </SettingsCard>
    </VStack>
  );
}

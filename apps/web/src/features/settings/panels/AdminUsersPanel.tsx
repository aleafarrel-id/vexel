import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Divider } from "@astryxdesign/core/Divider";
import { Icon } from "@astryxdesign/core/Icon";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import { type AdminUserDto, type UserRole, formatBytes } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { copyTextToClipboard } from "../../../lib/clipboard";
import {
  CheckCircleIcon,
  CopyIcon,
  KeyIcon,
  SearchIcon,
  TrashIcon,
  UserIcon,
} from "../../../lib/icons";
import {
  useAdminUsers,
  useCreatePasswordResetLink,
  useDeleteAdminUser,
  useUpdateAdminUser,
} from "../../../lib/queries/admin.queries";
import { useAppToast } from "../../../lib/toast";
import { DeleteAccountDialog } from "../DeleteAccountDialog";
import { SETTINGS_CONTROL_WIDTH, SettingsCard, SettingsRow } from "../SettingsPrimitives";
import {
  QUOTA_PRESET_OPTIONS,
  buildByteSelectorOptions,
  formatSettingsDate,
  formatSettingsDateTime,
} from "../settings-registry";

interface AdminUserRowProps {
  readonly member: AdminUserDto;
  readonly isSelf: boolean;
  readonly isExpanded: boolean;
  readonly isDeletingAnyUser: boolean;
  readonly onToggleExpand: () => void;
  readonly onRequestDelete: (member: AdminUserDto) => void;
}

function AdminUserRow({
  member,
  isSelf,
  isExpanded,
  isDeletingAnyUser,
  onToggleExpand,
  onRequestDelete,
}: AdminUserRowProps) {
  const showToast = useAppToast();
  const { mutate: updateUser, isPending: isUpdating } = useUpdateAdminUser();
  const { mutate: createResetLink, isPending: isGeneratingReset } = useCreatePasswordResetLink();

  const [role, setRole] = useState<UserRole>(member.role);
  const [storageQuota, setStorageQuota] = useState<number>(member.storageQuota);
  const [isActive, setIsActive] = useState<boolean>(member.isActive);
  const [resetResult, setResetResult] = useState<{
    readonly resetUrl: string;
    readonly expiresAt: number;
  } | null>(null);
  const [copiedReset, setCopiedReset] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  useEffect(() => {
    setRole(member.role);
    setStorageQuota(member.storageQuota);
    setIsActive(member.isActive);
  }, [member.isActive, member.role, member.storageQuota]);

  const quotaOptions = useMemo(
    () =>
      buildByteSelectorOptions(QUOTA_PRESET_OPTIONS, storageQuota, (bytes) =>
        bytes < 0 ? "Unlimited" : formatBytes(bytes),
      ),
    [storageQuota],
  );

  const isDirty =
    role !== member.role || storageQuota !== member.storageQuota || isActive !== member.isActive;

  const handleSave = () => {
    setRowError(null);
    updateUser(
      {
        userId: member.id,
        input: {
          ...(role !== member.role ? { role } : {}),
          ...(storageQuota !== member.storageQuota ? { storageQuota } : {}),
          ...(isActive !== member.isActive ? { isActive } : {}),
        },
      },
      {
        onSuccess: () => {
          showToast({
            title: `Updated "${member.name}"`,
            uniqueID: `admin-user-updated-${member.id}`,
          });
        },
        onError: (err) => {
          setRowError(err instanceof Error ? err.message : "Unable to update member.");
        },
      },
    );
  };

  const handleGenerateResetLink = () => {
    setRowError(null);
    createResetLink(member.id, {
      onSuccess: (result) => {
        setResetResult(result);
        void copyTextToClipboard(result.resetUrl).then((ok) => {
          setCopiedReset(ok);
          showToast({
            title: ok ? "Reset link created and copied" : "Reset link created",
            description: `Valid until ${formatSettingsDateTime(result.expiresAt)}.`,
            uniqueID: `admin-reset-link-${member.id}`,
          });
        });
      },
      onError: (err) => {
        setRowError(err instanceof Error ? err.message : "Unable to create reset link.");
      },
    });
  };

  const handleCopyReset = async () => {
    if (!resetResult) return;
    const ok = await copyTextToClipboard(resetResult.resetUrl);
    if (ok) {
      setCopiedReset(true);
      showToast({ title: "Reset link copied", uniqueID: `admin-reset-copy-${member.id}` });
    }
  };

  const quotaSummary =
    member.storageQuota < 0
      ? `${formatBytes(member.storageUsed)} · Unlimited`
      : `${formatBytes(member.storageUsed)} / ${formatBytes(member.storageQuota)}`;

  return (
    <VStack gap={0} width="100%">
      <SettingsRow
        title={member.name}
        titleAccessory={
          <>
            <Token
              label={member.role === "ADMIN" ? "Admin" : "Member"}
              size="sm"
              color={member.role === "ADMIN" ? "blue" : "default"}
            />
            {isSelf && <Token label="You" size="sm" />}
            {!member.isActive && <Token label="Suspended" size="sm" color="red" />}
          </>
        }
        description={`${member.email} · ${quotaSummary} · Joined ${formatSettingsDate(member.createdAt)}`}
        icon={UserIcon}
        control={
          <Button
            variant={isExpanded ? "primary" : "secondary"}
            size="sm"
            label={isExpanded ? "Close" : "Manage"}
            onClick={onToggleExpand}
          />
        }
      />

      {isExpanded && (
        <VStack data-vexel-settings-user-expand="" padding={4} gap={3} width="100%">
          {rowError && <Banner status="error" title={rowError} />}

          <HStack hAlign="between" vAlign="center" gap={3} wrap="wrap" width="100%">
            <VStack gap={0.5}>
              <Text type="label">Role</Text>
              <Text type="supporting" size="xsm">
                {isSelf
                  ? "You cannot demote your own administrator account."
                  : "Administrators can manage settings, members, and invites."}
              </Text>
            </VStack>
            <SegmentedControl
              label={`Role for ${member.name}`}
              size="sm"
              value={role}
              isDisabled={isUpdating || isSelf}
              onChange={(val) => setRole(val as UserRole)}
            >
              <SegmentedControlItem value="USER" label="Member" />
              <SegmentedControlItem value="ADMIN" label="Admin" />
            </SegmentedControl>
          </HStack>

          <HStack hAlign="between" vAlign="center" gap={3} wrap="wrap" width="100%">
            <VStack gap={0.5}>
              <Text type="label">Storage quota</Text>
              <Text type="supporting" size="xsm">
                Current usage: {formatBytes(member.storageUsed)}
              </Text>
            </VStack>
            <Selector
              label={`Storage quota for ${member.name}`}
              isLabelHidden
              size="sm"
              width={SETTINGS_CONTROL_WIDTH}
              value={String(storageQuota)}
              isDisabled={isUpdating}
              options={quotaOptions}
              onChange={(val) => {
                if (val !== null) setStorageQuota(Number(val));
              }}
            />
          </HStack>

          <Switch
            label="Account active"
            description={
              isSelf
                ? "You cannot suspend your own account."
                : "Suspending immediately signs out all active sessions for this member."
            }
            labelPosition="start"
            labelSpacing="spread"
            size="sm"
            width="100%"
            value={isActive}
            isDisabled={isUpdating || isSelf}
            onChange={setIsActive}
          />

          {resetResult && (
            <VStack gap={1.5} width="100%">
              <Text type="supporting" size="xsm" hasTabularNumbers>
                One-time password reset link (expires{" "}
                {formatSettingsDateTime(resetResult.expiresAt)}
                ):
              </Text>
              <HStack vAlign="center" gap={2} width="100%">
                <VStack data-vexel-settings-flex-input="" gap={0}>
                  <TextInput
                    label="Password reset link"
                    isLabelHidden
                    size="sm"
                    isReadOnly
                    value={resetResult.resetUrl}
                    width="100%"
                  />
                </VStack>
                <Button
                  variant="secondary"
                  size="sm"
                  label={copiedReset ? "Copied" : "Copy"}
                  icon={<Icon icon={copiedReset ? CheckCircleIcon : CopyIcon} size="sm" />}
                  onClick={() => void handleCopyReset()}
                />
              </HStack>
            </VStack>
          )}

          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
            <Button
              variant="secondary"
              size="sm"
              label="Create password reset link"
              icon={<Icon icon={KeyIcon} size="sm" />}
              isLoading={isGeneratingReset}
              isDisabled={isUpdating || isSelf}
              onClick={handleGenerateResetLink}
            />
            {isDirty && (
              <Button
                variant="primary"
                size="sm"
                label="Save member"
                isLoading={isUpdating}
                onClick={handleSave}
              />
            )}
          </HStack>

          <Divider variant="subtle" />

          <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
            <VStack gap={0.5}>
              <Text type="label">Danger zone</Text>
              <Text type="supporting" size="xsm" color="secondary">
                {isSelf
                  ? "To delete your own account, use the Danger zone in Login & security."
                  : "Permanently delete this member, all their files, and every shared link they created."}
              </Text>
            </VStack>
            {!isSelf && (
              <Button
                variant="destructive"
                size="sm"
                label="Delete account"
                icon={<Icon icon={TrashIcon} size="sm" />}
                isDisabled={isUpdating || isGeneratingReset || isDeletingAnyUser}
                onClick={() => onRequestDelete(member)}
              />
            )}
          </HStack>
        </VStack>
      )}
    </VStack>
  );
}

export function AdminUsersPanel({ currentUserId }: { readonly currentUserId: string }) {
  const showToast = useAppToast();
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [deletingMember, setDeletingMember] = useState<AdminUserDto | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { mutate: deleteAdminUser, isPending: isDeletingUser } = useDeleteAdminUser();

  const clearDeleteError = useCallback(() => {
    setDeleteError(null);
  }, []);

  const handleConfirmDeleteUser = (payload: { readonly confirmEmail: string }) => {
    if (!deletingMember) return;
    const target = deletingMember;
    setDeleteError(null);
    deleteAdminUser(
      { userId: target.id, input: { confirmEmail: payload.confirmEmail } },
      {
        onSuccess: () => {
          setDeletingMember(null);
          setExpandedUserId((prev) => (prev === target.id ? null : prev));
          showToast({
            title: `Deleted "${target.name}"`,
            description: "Account and all associated files have been permanently removed.",
            uniqueID: `admin-user-deleted-${target.id}`,
          });
        },
        onError: (err) => {
          setDeleteError(err instanceof Error ? err.message : "Unable to delete user account.");
        },
      },
    );
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const usersQuery = useAdminUsers(
    { ...(debouncedSearch ? { q: debouncedSearch } : {}), limit: 50 },
    true,
  );

  const users = usersQuery.data?.users ?? [];
  const total = usersQuery.data?.total ?? 0;

  return (
    <VStack gap={4} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <TextInput
          type="search"
          size="sm"
          label="Search members"
          isLabelHidden
          placeholder="Search by name or email…"
          startIcon={SearchIcon}
          hasClear
          value={searchInput}
          onChange={setSearchInput}
          width={260}
        />
        <Text type="supporting" size="xsm" hasTabularNumbers>
          {usersQuery.data
            ? total > usersQuery.data.users.length
              ? `Showing ${usersQuery.data.users.length} of ${total} members`
              : `${total} ${total === 1 ? "member" : "members"}`
            : "\u00A0"}
        </Text>
      </HStack>

      {usersQuery.isPending ? (
        <VStack gap={3} width="100%">
          <Skeleton width="100%" height={68} />
          <Skeleton width="100%" height={68} index={1} />
        </VStack>
      ) : usersQuery.error ? (
        <Banner
          status="error"
          title="Unable to load members"
          description={
            usersQuery.error instanceof Error ? usersQuery.error.message : "Please try again."
          }
          endContent={
            <Button
              variant="secondary"
              size="sm"
              label="Try again"
              onClick={() => void usersQuery.refetch()}
            />
          }
        />
      ) : users.length === 0 ? (
        <SettingsCard>
          <VStack padding={4}>
            <Text type="supporting">
              {debouncedSearch
                ? `No members matching "${debouncedSearch}".`
                : "No workspace members found."}
            </Text>
          </VStack>
        </SettingsCard>
      ) : (
        <SettingsCard title="Members">
          {users.map((member) => (
            <AdminUserRow
              key={member.id}
              member={member}
              isSelf={member.id === currentUserId}
              isExpanded={expandedUserId === member.id}
              isDeletingAnyUser={isDeletingUser}
              onToggleExpand={() =>
                setExpandedUserId((prev) => (prev === member.id ? null : member.id))
              }
              onRequestDelete={(target) => {
                setDeleteError(null);
                setDeletingMember(target);
              }}
            />
          ))}
        </SettingsCard>
      )}

      <DeleteAccountDialog
        isOpen={deletingMember !== null}
        mode="admin"
        targetName={deletingMember?.name ?? ""}
        targetEmail={deletingMember?.email ?? ""}
        isPending={isDeletingUser}
        errorMessage={deleteError}
        onClearError={clearDeleteError}
        onCancel={() => setDeletingMember(null)}
        onConfirm={handleConfirmDeleteUser}
      />
    </VStack>
  );
}

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Grid } from "@astryxdesign/core/Grid";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { formatBytes } from "@vexel/shared/core";
import { useMemo } from "react";
import {
  CloudIcon,
  FolderIcon,
  PeopleIcon,
  RetryIcon,
  StorageIcon,
  UserIcon,
} from "../../../lib/icons";
import { useAdminOverview, useAdminUsers } from "../../../lib/queries/admin.queries";
import { useSystemStorage } from "../../../lib/queries/system.queries";
import { SettingsCard, SettingsRow, SettingsStatCard } from "../SettingsPrimitives";
import { formatSettingsDate, formatSettingsDateTime } from "../settings-registry";
import { StorageActivityChart } from "./StorageActivityChart";

export interface AdminOverviewPanelProps {
  readonly onOpenWorkspaceSettings?: () => void;
}

export function AdminOverviewPanel({ onOpenWorkspaceSettings }: AdminOverviewPanelProps) {
  const overviewQuery = useAdminOverview(true);
  const storageQuery = useSystemStorage(true);
  const usersQuery = useAdminUsers({ limit: 50 }, true);

  const isRefreshing = overviewQuery.isFetching || storageQuery.isFetching || usersQuery.isFetching;

  const handleRefresh = () => {
    void Promise.all([overviewQuery.refetch(), storageQuery.refetch(), usersQuery.refetch()]);
  };

  const sortedUsersByUsage = useMemo(() => {
    const users = usersQuery.data?.users ?? [];
    return [...users].sort((a, b) => b.storageUsed - a.storageUsed);
  }, [usersQuery.data?.users]);

  const overview = overviewQuery.data;
  const disk = storageQuery.data?.disk ?? null;
  const lastUpdatedAt = overviewQuery.dataUpdatedAt || Date.now();

  if (overviewQuery.isPending) {
    return (
      <VStack gap={4} width="100%">
        <Grid columns={{ minWidth: 160, max: 2 }} gap={3} width="100%">
          <Skeleton width="100%" height={92} />
          <Skeleton width="100%" height={92} index={1} />
          <Skeleton width="100%" height={92} index={2} />
          <Skeleton width="100%" height={92} index={3} />
        </Grid>
        <Skeleton width="100%" height={140} index={4} />
      </VStack>
    );
  }

  if (overviewQuery.error || !overview) {
    return (
      <Banner
        status="error"
        title="Unable to load workspace metrics"
        description={
          overviewQuery.error instanceof Error
            ? overviewQuery.error.message
            : "Check your connection and try again."
        }
        endContent={
          <Button variant="secondary" size="sm" label="Try again" onClick={handleRefresh} />
        }
      />
    );
  }

  const dbLabel = overview.dbDriver === "postgres" ? "PostgreSQL" : "SQLite WAL";
  const storageLabel = overview.storageDriver === "s3" ? "S3 / R2 Object Storage" : "Local Disk";
  const totalStorageBaseline = Math.max(overview.totalStorageUsed, 1);
  const hasStorageCap = overview.storagePlanBytes > 0;
  const storageCapPercent = hasStorageCap
    ? Math.min(100, Math.round((overview.totalStorageUsed / overview.storagePlanBytes) * 100))
    : 0;
  const storageCapRemaining = hasStorageCap
    ? Math.max(0, overview.storagePlanBytes - overview.totalStorageUsed)
    : 0;

  return (
    <VStack gap={5} width="100%">
      <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
        <Text type="supporting" size="xsm" hasTabularNumbers>
          Snapshot updated {formatSettingsDateTime(lastUpdatedAt)}
        </Text>
        <Button
          variant="secondary"
          size="sm"
          label="Refresh"
          icon={<Icon icon={RetryIcon} size="sm" />}
          isLoading={isRefreshing}
          onClick={handleRefresh}
        />
      </HStack>

      <Grid columns={{ minWidth: 175, max: 2 }} gap={3} width="100%">
        <SettingsStatCard
          label="Workspace storage"
          value={formatBytes(overview.totalStorageUsed)}
          hint={
            hasStorageCap
              ? `${formatBytes(storageCapRemaining)} left of ${formatBytes(overview.storagePlanBytes)} ${overview.storageDriver === "s3" ? "plan" : "limit"}`
              : disk
                ? `${formatBytes(disk.availableBytes)} free on host volume`
                : `${storageLabel} backend`
          }
          icon={StorageIcon}
        />
        <SettingsStatCard
          label="Members"
          value={`${overview.activeUsers} / ${overview.totalUsers}`}
          hint={
            overview.totalUsers === overview.activeUsers
              ? "All accounts active"
              : `${overview.totalUsers - overview.activeUsers} suspended`
          }
          icon={PeopleIcon}
        />
        <SettingsStatCard
          label="Stored items"
          value={String(overview.totalFiles + overview.totalFolders)}
          hint={`${overview.totalFiles} files · ${overview.totalFolders} folders`}
          icon={FolderIcon}
        />
        <SettingsStatCard
          label="Runtime stack"
          value={dbLabel}
          hint={`${storageLabel} · ${overview.thumbnailQueueDepth} queued`}
          icon={CloudIcon}
        />
      </Grid>

      <StorageActivityChart activity={overview.activity} />

      {disk && (
        <SettingsCard
          title="Host volume capacity"
          action={
            !hasStorageCap && onOpenWorkspaceSettings ? (
              <Button
                variant="secondary"
                size="sm"
                label="Set limit"
                onClick={onOpenWorkspaceSettings}
              />
            ) : undefined
          }
        >
          <SettingsRow
            title="Local storage volume"
            description={`${formatBytes(disk.usedBytes)} used of ${formatBytes(disk.totalBytes)} · ${formatBytes(disk.availableBytes)} available`}
            icon={StorageIcon}
            control={
              <Text type="supporting" hasTabularNumbers>
                {Math.min(100, Math.round((disk.usedBytes / Math.max(disk.totalBytes, 1)) * 100))}%
              </Text>
            }
            detail={
              <ProgressBar
                label="Host volume capacity"
                isLabelHidden
                value={disk.usedBytes}
                max={Math.max(disk.totalBytes, 1)}
              />
            }
          />
        </SettingsCard>
      )}

      {(overview.storageDriver === "s3" || hasStorageCap) && (
        <SettingsCard
          title={overview.storageDriver === "s3" ? "Cloud storage plan" : "Workspace storage limit"}
          action={
            onOpenWorkspaceSettings ? (
              <Button
                variant="secondary"
                size="sm"
                label={
                  hasStorageCap
                    ? overview.storageDriver === "s3"
                      ? "Change plan"
                      : "Change limit"
                    : "Set plan"
                }
                onClick={onOpenWorkspaceSettings}
              />
            ) : undefined
          }
        >
          <SettingsRow
            title={
              overview.storageDriver === "s3"
                ? "S3 / R2 bucket capacity"
                : "Allocated server storage"
            }
            titleAccessory={
              <Token
                label={overview.storageDriver === "s3" ? "S3 / R2" : "Local cap"}
                size="sm"
                color="blue"
              />
            }
            description={
              hasStorageCap
                ? `${formatBytes(overview.totalStorageUsed)} used of ${formatBytes(overview.storagePlanBytes)} · ${formatBytes(storageCapRemaining)} remaining`
                : "No monthly storage plan configured yet. Set a plan capacity in Workspace settings to enable the sidebar usage meter."
            }
            icon={overview.storageDriver === "s3" ? CloudIcon : StorageIcon}
            control={
              <Text type="supporting" hasTabularNumbers>
                {hasStorageCap ? `${storageCapPercent}%` : "Not set"}
              </Text>
            }
            detail={
              hasStorageCap ? (
                <ProgressBar
                  label={
                    overview.storageDriver === "s3"
                      ? "Cloud storage plan usage"
                      : "Workspace storage limit usage"
                  }
                  isLabelHidden
                  value={Math.min(overview.totalStorageUsed, overview.storagePlanBytes)}
                  max={overview.storagePlanBytes}
                />
              ) : undefined
            }
          />
        </SettingsCard>
      )}

      <SettingsCard
        title="Storage usage by member"
        action={
          usersQuery.data && usersQuery.data.total > sortedUsersByUsage.length ? (
            <Text type="supporting" size="xsm" hasTabularNumbers>
              Showing {sortedUsersByUsage.length} of {usersQuery.data.total}
            </Text>
          ) : undefined
        }
      >
        {usersQuery.isPending ? (
          <VStack padding={4} gap={2} width="100%">
            <Skeleton width="100%" height={36} />
            <Skeleton width="100%" height={36} index={1} />
          </VStack>
        ) : usersQuery.error ? (
          <VStack padding={4} width="100%">
            <Banner
              status="error"
              title="Unable to load member storage breakdown"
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
          </VStack>
        ) : sortedUsersByUsage.length === 0 ? (
          <VStack padding={4}>
            <Text type="supporting">No user records found.</Text>
          </VStack>
        ) : (
          sortedUsersByUsage.map((member) => {
            const hasFiniteQuota = member.storageQuota > 0;
            const barMax = hasFiniteQuota ? member.storageQuota : totalStorageBaseline;
            const quotaLabel =
              member.storageQuota < 0
                ? `${formatBytes(member.storageUsed)} · Unlimited`
                : `${formatBytes(member.storageUsed)} / ${formatBytes(member.storageQuota)}`;

            return (
              <SettingsRow
                key={member.id}
                title={member.name}
                titleAccessory={
                  <>
                    <Token
                      label={member.role === "ADMIN" ? "Admin" : "Member"}
                      size="sm"
                      color={member.role === "ADMIN" ? "blue" : "default"}
                    />
                    {!member.isActive && <Token label="Suspended" size="sm" color="red" />}
                  </>
                }
                description={`${member.email} · Joined ${formatSettingsDate(member.createdAt)} · Updated ${formatSettingsDateTime(member.updatedAt)}`}
                icon={UserIcon}
                control={
                  <Text type="supporting" hasTabularNumbers>
                    {quotaLabel}
                  </Text>
                }
                detail={
                  <ProgressBar
                    label={`${member.name} storage usage`}
                    isLabelHidden
                    value={Math.min(member.storageUsed, barMax)}
                    max={Math.max(barMax, 1)}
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

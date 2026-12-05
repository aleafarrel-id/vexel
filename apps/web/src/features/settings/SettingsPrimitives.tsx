import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { Icon, type IconType } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Children, type ReactNode, isValidElement } from "react";

export const SETTINGS_CONTROL_WIDTH = 216;

/**
 * Muted Astryx settings group card with subtle dividers between rows,
 * following the official Astryx `settings-dialog` layout hierarchy.
 */
export function SettingsCard({
  title,
  action,
  children,
}: {
  readonly title?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const rows = Children.toArray(children).filter(Boolean);

  return (
    <VStack gap={1.5} width="100%">
      {(title != null || action != null) && (
        <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
          {title != null ? (
            <Text type="supporting" weight="semibold" color="secondary">
              {title}
            </Text>
          ) : (
            <VStack gap={0} />
          )}
          {action}
        </HStack>
      )}
      <Card padding={0} width="100%" variant="muted">
        <VStack as="ul" gap={0} width="100%">
          {rows.map((row, index) => {
            const rowKey =
              isValidElement(row) && row.key != null ? row.key : `settings-row-${index}`;
            return (
              <VStack key={rowKey} as="li" gap={0} width="100%">
                {index > 0 && <Divider variant="subtle" />}
                {row}
              </VStack>
            );
          })}
        </VStack>
      </Card>
    </VStack>
  );
}

/**
 * One aligned setting row: icon + title + supporting description on the left,
 * aligned control on the right (stacking cleanly via container query below 480px).
 */
export function SettingsRow({
  title,
  titleAccessory,
  description,
  icon,
  control,
  detail,
}: {
  readonly title: string;
  readonly titleAccessory?: ReactNode;
  readonly description?: ReactNode;
  readonly icon: IconType;
  readonly control?: ReactNode;
  readonly detail?: ReactNode;
}) {
  return (
    <VStack padding={4} gap={2} width="100%">
      <HStack data-vexel-settings-row-line="" width="100%">
        <HStack data-vexel-settings-row-text="" gap={2} align="start">
          <VStack paddingBlockStart={0.5}>
            <Icon icon={icon} size="sm" color="secondary" />
          </VStack>
          <VStack data-vexel-settings-row-copy="" gap={0.5} width="100%">
            {titleAccessory == null ? (
              <Text type="label">{title}</Text>
            ) : (
              <HStack gap={1.5} vAlign="center" wrap="wrap">
                <Text type="label">{title}</Text>
                {titleAccessory}
              </HStack>
            )}
            {description != null && (
              <Text type="supporting" color="secondary">
                {description}
              </Text>
            )}
          </VStack>
        </HStack>
        {control != null && (
          <VStack data-vexel-settings-row-control="" gap={0}>
            {control}
          </VStack>
        )}
      </HStack>
      {detail}
    </VStack>
  );
}

/**
 * Compact KPI stat card used in the Admin Overview dashboard.
 */
export function SettingsStatCard({
  label,
  value,
  hint,
  icon,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly icon: IconType;
}) {
  return (
    <Card variant="muted" padding={4} width="100%">
      <VStack gap={2} width="100%">
        <HStack hAlign="between" vAlign="center" gap={2} width="100%">
          <Text type="supporting" color="secondary">
            {label}
          </Text>
          <Icon icon={icon} size="sm" color="secondary" />
        </HStack>
        <Text type="large" weight="semibold" hasTabularNumbers>
          {value}
        </Text>
        {hint && (
          <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
            {hint}
          </Text>
        )}
      </VStack>
    </Card>
  );
}

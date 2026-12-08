import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import type { ReactNode } from "react";
import "../../styles/features/auth.css";
import { BrandLogo } from "../../components/BrandLogo";
import { useSystemStatus } from "../../lib/queries/system.queries";
import { useThemeStore } from "../../stores/theme.store";

interface AuthShellProps {
  readonly title: string;
  readonly subtitle: string;
  readonly maxWidth?: number;
  readonly cardPadding?: 5 | 6 | 8;
  readonly children: ReactNode;
}

/**
 * Shared atmospheric container for Setup, Sign In, Registration, and Password Reset.
 * Automatically honors the user's saved theme choice or defaults to the device's
 * system theme without rendering a separate theme switcher on auth screens.
 */
export function AuthShell({
  title,
  subtitle,
  maxWidth = 420,
  cardPadding = 8,
  children,
}: AuthShellProps) {
  const resolvedMode = useThemeStore((s) => s.resolvedMode);
  const { data: systemStatus } = useSystemStatus();
  const instanceName = systemStatus?.instanceName?.trim() || "Vexel";

  return (
    <VStack minHeight="100dvh" width="100%" data-vexel-auth-shell="">
      <img
        src={resolvedMode === "dark" ? "/auth-bg-dark.webp" : "/auth-bg-light.webp"}
        alt=""
        aria-hidden="true"
        loading="eager"
        decoding="async"
        fetchPriority="high"
        data-vexel-auth-backdrop=""
      />

      <VStack
        as="main"
        width="100%"
        minHeight="100dvh"
        vAlign="center"
        hAlign="center"
        padding={4}
        data-vexel-auth-stage=""
      >
        <VStack
          width="100%"
          maxWidth={maxWidth}
          gap={5}
          hAlign="center"
          data-vexel-auth-card-enter=""
        >
          <Card width="100%" padding={cardPadding} elevation="high">
            <VStack gap={6} width="100%" hAlign="stretch">
              <VStack gap={4} hAlign="center">
                <HStack gap={3} vAlign="center" hAlign="center">
                  <BrandLogo size={32} />
                  <Text type="large" weight="semibold">
                    {instanceName}
                  </Text>
                </HStack>

                <VStack gap={1.5} hAlign="center">
                  <Heading level={1}>{title}</Heading>
                  <Text type="body" color="secondary" size="sm" justify="center" textWrap="balance">
                    {subtitle}
                  </Text>
                </VStack>
              </VStack>

              {children}
            </VStack>
          </Card>

          <HStack hAlign="center" vAlign="center" gap={2} wrap="wrap">
            <Text type="supporting" color="secondary">
              {instanceName}
            </Text>
            <Text type="supporting" color="secondary">
              ·
            </Text>
            <Text type="supporting" color="secondary">
              Private cloud workspace
            </Text>
          </HStack>
        </VStack>
      </VStack>
    </VStack>
  );
}

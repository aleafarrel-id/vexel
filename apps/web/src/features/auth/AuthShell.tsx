import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import type { ReactNode } from "react";
import { ThemeSwitcher } from "../../components/ThemeSwitcher";
import { useSystemStatus } from "../../lib/queries/system.queries";
import { useThemeStore } from "../../stores/theme.store";

interface AuthShellProps {
  readonly title: string;
  readonly subtitle: string;
  readonly maxWidth?: number;
  readonly children: ReactNode;
}

/**
 * Shared atmospheric container for Setup, Sign In, Registration, and Password Reset.
 * Renders full-bleed Light/Dark architectural glass artwork behind a centered frosted
 * Astryx Card, with a floating View Transitions theme switcher in the top-right corner.
 */
export function AuthShell({ title, subtitle, maxWidth = 440, children }: AuthShellProps) {
  const resolvedMode = useThemeStore((s) => s.resolvedMode);
  const { data: systemStatus } = useSystemStatus();
  const instanceName = systemStatus?.instanceName?.trim() || "Vexel";

  return (
    <VStack minHeight="100dvh" width="100%" data-vexel-auth-shell="">
      <img
        src={resolvedMode === "dark" ? "/auth-bg-dark.jpg" : "/auth-bg-light.jpg"}
        alt=""
        aria-hidden="true"
        loading="eager"
        decoding="async"
        fetchPriority="high"
        data-vexel-auth-backdrop=""
      />

      <HStack vAlign="center" data-vexel-auth-topbar="">
        <Card padding={1} elevation="low">
          <ThemeSwitcher isCompact />
        </Card>
      </HStack>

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
          gap={4}
          hAlign="center"
          data-vexel-auth-card-enter=""
        >
          <Card width="100%" padding={6} elevation="high">
            <VStack gap={6} width="100%" hAlign="stretch">
              <VStack gap={3} hAlign="center">
                <img
                  src="/vexel-logo.svg"
                  alt=""
                  aria-hidden="true"
                  width={44}
                  height={44}
                  data-vexel-logo=""
                />
                <VStack gap={1} hAlign="center">
                  <Text type="label" color="accent">
                    {instanceName}
                  </Text>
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

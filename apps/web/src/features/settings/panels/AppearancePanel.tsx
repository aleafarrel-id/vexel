import { AspectRatio } from "@astryxdesign/core/AspectRatio";
import { Grid } from "@astryxdesign/core/Grid";
import { Icon, type IconType } from "@astryxdesign/core/Icon";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { SelectableCard } from "@astryxdesign/core/SelectableCard";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { useRef } from "react";
import { defaultThemeSlug, themes } from "../../../astryx-themes";
import { DesktopIcon, ListIcon, MoonIcon, PaletteIcon, SunIcon } from "../../../lib/icons";
import { type ThemePreference, useThemeStore } from "../../../stores/theme.store";
import { type DriveViewMode, useViewStore } from "../../../stores/view.store";
import { SettingsCard, SettingsRow } from "../SettingsPrimitives";

function ThemePreviewCanvas({ mode }: { readonly mode: "light" | "dark" }) {
  return (
    <Theme theme={themes[defaultThemeSlug]} mode={mode}>
      <VStack data-vexel-theme-swatch-muted="" padding={2} gap={1.5} height="100%">
        <VStack gap={1} hAlign="start">
          <VStack data-vexel-theme-swatch-bar="wide" />
          <VStack data-vexel-theme-swatch-bar="" />
        </VStack>
        <StackItem size="fill">
          <VStack
            data-vexel-theme-swatch-surface=""
            padding={2}
            gap={1}
            vAlign="center"
            height="100%"
          >
            <VStack data-vexel-theme-swatch-bar="" />
            <VStack data-vexel-theme-swatch-bar="" />
          </VStack>
        </StackItem>
      </VStack>
    </Theme>
  );
}

function ThemePreviewMock({ scheme }: { readonly scheme: ThemePreference }) {
  return (
    <AspectRatio ratio={3 / 2}>
      <VStack data-vexel-theme-swatch-clip="" aria-hidden="true" height="100%">
        {scheme === "system" ? (
          <HStack gap={0} height="100%">
            <StackItem size="fill">
              <ThemePreviewCanvas mode="light" />
            </StackItem>
            <StackItem size="fill">
              <ThemePreviewCanvas mode="dark" />
            </StackItem>
          </HStack>
        ) : (
          <ThemePreviewCanvas mode={scheme} />
        )}
      </VStack>
    </AspectRatio>
  );
}

const THEME_CHOICES: readonly {
  readonly value: ThemePreference;
  readonly label: string;
  readonly icon: IconType;
}[] = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: DesktopIcon },
];

export function AppearancePanel() {
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const viewMode = useViewStore((s) => s.viewMode);
  const setViewMode = useViewStore((s) => s.setViewMode);
  const pointerOriginRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

  const resolveCardOrigin = (value: ThemePreference) => {
    const el = document.querySelector(`[data-vexel-theme-choice="${value}"]`);
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return undefined;
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  };

  return (
    <VStack gap={5} width="100%">
      <SettingsCard title="Theme">
        <SettingsRow
          title="Color theme"
          description="Follow your operating system automatically, or lock Light or Dark mode."
          icon={PaletteIcon}
          detail={
            <Grid
              role="radiogroup"
              aria-label="Color theme"
              columns={{ minWidth: 132, max: 3 }}
              gap={3}
              width="100%"
            >
              {THEME_CHOICES.map((choice) => {
                const isSelected = preference === choice.value;
                return (
                  <VStack
                    key={choice.value}
                    data-vexel-theme-choice={choice.value}
                    width="100%"
                    onPointerDown={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      pointerOriginRef.current = {
                        x: rect.left + rect.width / 2,
                        y: rect.top + rect.height / 2,
                      };
                    }}
                  >
                    <SelectableCard
                      label={choice.label}
                      isSelected={isSelected}
                      padding={2}
                      onChange={(selected) => {
                        if (!selected) return;
                        const origin = pointerOriginRef.current ?? resolveCardOrigin(choice.value);
                        pointerOriginRef.current = null;
                        setPreference(choice.value, origin);
                      }}
                    >
                      <VStack gap={2} width="100%">
                        <ThemePreviewMock scheme={choice.value} />
                        <HStack vAlign="center" hAlign="center" gap={1.5}>
                          <Icon icon={choice.icon} size="xsm" color="secondary" />
                          <Text type="label" size="sm">
                            {choice.label}
                          </Text>
                        </HStack>
                      </VStack>
                    </SelectableCard>
                  </VStack>
                );
              })}
            </Grid>
          }
        />
      </SettingsCard>

      <SettingsCard title="Drive layout">
        <SettingsRow
          title="Default file view"
          description="Choose whether folders open in a detailed table list or visual tile grid."
          icon={ListIcon}
          control={
            <SegmentedControl
              label="Default file view"
              size="sm"
              value={viewMode}
              onChange={(val) => setViewMode(val as DriveViewMode)}
            >
              <SegmentedControlItem value="list" label="List" />
              <SegmentedControlItem value="tiles" label="Tiles" />
            </SegmentedControl>
          }
        />
      </SettingsCard>
    </VStack>
  );
}

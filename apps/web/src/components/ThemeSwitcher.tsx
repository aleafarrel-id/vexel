import { Icon } from "@astryxdesign/core/Icon";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack } from "@astryxdesign/core/Stack";
import { type PointerEvent, useRef } from "react";
import { DesktopIcon, MoonIcon, SunIcon } from "../lib/icons";
import { type ThemePreference, type TransitionOrigin, useThemeStore } from "../stores/theme.store";

interface ThemeSwitcherProps {
  readonly isCompact?: boolean;
}

export function ThemeSwitcher({ isCompact = false }: ThemeSwitcherProps) {
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const lastOriginRef = useRef<TransitionOrigin | undefined>(undefined);

  const handlePointerDown = (e: PointerEvent<HTMLElement>) => {
    lastOriginRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleChange = (value: string) => {
    if (value === "light" || value === "system" || value === "dark") {
      setPreference(value as ThemePreference, lastOriginRef.current);
    }
  };

  return (
    <HStack vAlign="center" onPointerDown={handlePointerDown}>
      <SegmentedControl
        size="sm"
        label="Appearance theme"
        value={preference}
        onChange={handleChange}
      >
        <SegmentedControlItem
          value="light"
          label="Light"
          isLabelHidden={isCompact}
          icon={<Icon icon={SunIcon} size="sm" />}
        />
        <SegmentedControlItem
          value="system"
          label="System"
          isLabelHidden={isCompact}
          icon={<Icon icon={DesktopIcon} size="sm" />}
        />
        <SegmentedControlItem
          value="dark"
          label="Dark"
          isLabelHidden={isCompact}
          icon={<Icon icon={MoonIcon} size="sm" />}
        />
      </SegmentedControl>
    </HStack>
  );
}

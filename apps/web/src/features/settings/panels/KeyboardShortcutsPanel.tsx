import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { DRIVE_SHORTCUT_GROUPS } from "../../drive/browser/use-drive-keyboard-shortcuts";
import { SettingsCard } from "../SettingsPrimitives";

function ShortcutKeyCombination({ keys }: { readonly keys: readonly string[] }) {
  return (
    <HStack vAlign="center" gap={1}>
      {keys.map((keyLabel, index) => (
        <HStack key={keyLabel} vAlign="center" gap={1}>
          {index > 0 && (
            <Text type="supporting" size="xsm" color="secondary">
              +
            </Text>
          )}
          <kbd data-vexel-kbd="">{keyLabel}</kbd>
        </HStack>
      ))}
    </HStack>
  );
}

/**
 * Read-only reference panel inside Settings -> Preferences -> Keyboard shortcuts
 * listing every built-in browser-safe Drive shortcut.
 */
export function KeyboardShortcutsPanel() {
  return (
    <VStack gap={5} width="100%">
      {DRIVE_SHORTCUT_GROUPS.map((group) => (
        <SettingsCard key={group.id} title={group.title}>
          {group.items.map((item) => (
            <HStack key={item.id} data-vexel-settings-row-line="" padding={4} width="100%">
              <VStack data-vexel-settings-row-text="" gap={0.5}>
                <Text type="label">{item.label}</Text>
                <Text type="supporting" color="secondary">
                  {item.description}
                </Text>
              </VStack>

              <HStack data-vexel-settings-row-control="" vAlign="center" gap={1.5} wrap="wrap">
                {item.keys.map((combo, comboIndex) => (
                  <HStack key={`${item.id}-${combo.join("+")}`} vAlign="center" gap={1.5}>
                    {comboIndex > 0 && (
                      <Text type="supporting" size="xsm" color="secondary">
                        or
                      </Text>
                    )}
                    <ShortcutKeyCombination keys={combo} />
                  </HStack>
                ))}
              </HStack>
            </HStack>
          ))}
        </SettingsCard>
      ))}
    </VStack>
  );
}

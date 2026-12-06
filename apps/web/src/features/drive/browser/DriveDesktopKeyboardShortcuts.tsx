import {
  type UseDriveKeyboardShortcutsParams,
  useDriveKeyboardShortcuts,
} from "./use-drive-keyboard-shortcuts";

/**
 * Lazy-mounted desktop keyboard shortcut bridge so touch/mobile viewports never
 * download or register global Drive keydown shortcut handlers.
 */
export function DriveDesktopKeyboardShortcuts(props: UseDriveKeyboardShortcutsParams) {
  useDriveKeyboardShortcuts(props);
  return null;
}

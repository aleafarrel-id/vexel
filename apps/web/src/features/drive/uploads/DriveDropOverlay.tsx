import { VStack } from "@astryxdesign/core/Stack";

export interface DriveDropOverlayProps {
  readonly isVisible: boolean;
}

/**
 * Marks the workspace content as a drop target while files or folders are dragged over it.
 */
export function DriveDropOverlay({ isVisible }: DriveDropOverlayProps) {
  if (!isVisible) return null;

  return <VStack data-vexel-drop-overlay="" aria-hidden="true" />;
}

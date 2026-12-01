import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { UploadIcon } from "../../lib/icons";

export interface DriveDropOverlayProps {
  readonly isVisible: boolean;
  readonly targetLabel: string;
}

/**
 * Full-canvas dropzone indicator shown while dragging files or folders from the OS.
 */
export function DriveDropOverlay({ isVisible, targetLabel }: DriveDropOverlayProps) {
  if (!isVisible) return null;

  return (
    <VStack data-vexel-drop-overlay="" hAlign="center" vAlign="center" aria-hidden="true">
      <Card variant="default" elevation="med" padding={6}>
        <VStack hAlign="center" gap={2}>
          <Icon icon={UploadIcon} size="lg" color="accent" />
          <Text type="label">Drop files or folders to upload</Text>
          <Text type="supporting">Items will be added to {targetLabel}</Text>
        </VStack>
      </Card>
    </VStack>
  );
}

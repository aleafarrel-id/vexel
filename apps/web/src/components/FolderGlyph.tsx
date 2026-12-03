import { Icon } from "@astryxdesign/core/Icon";
import { HStack } from "@astryxdesign/core/Stack";
import { FolderSolidIcon } from "../lib/icons";

export interface FolderGlyphProps {
  readonly size?: "xsm" | "sm" | "md" | "lg";
  readonly label?: string;
}

/**
 * Renders the golden-yellow folder icon consistently across both Light and Dark themes
 * (avoiding Astryx's dark-brown light-mode `--color-icon-yellow` badge contrast token).
 */
export function FolderGlyph({ size = "md", label }: FolderGlyphProps) {
  return (
    <HStack as="span" data-vexel-folder-icon="" vAlign="center" hAlign="center" gap={0}>
      <Icon icon={FolderSolidIcon} color="inherit" size={size} label={label} />
    </HStack>
  );
}

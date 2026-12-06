import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";

export interface MiddleTruncateParts {
  readonly head: string;
  readonly tail: string;
}

const MIN_SPLIT_LENGTH = 14;
const DEFAULT_TAIL_CHARS = 6;
const MIN_HEAD_CHARS = 3;

/**
 * Splits a file or folder name into a truncatable leading segment and a
 * fixed trailing segment (suffix + extension) so middle-ellipsis truncation
 * always preserves file extensions and distinguishing filename endings.
 */
export function splitMiddleName(name: string, isFolder = false): MiddleTruncateParts {
  if (name.length <= MIN_SPLIT_LENGTH) {
    return { head: name, tail: "" };
  }

  if (isFolder) {
    return {
      head: name.slice(0, -DEFAULT_TAIL_CHARS),
      tail: name.slice(-DEFAULT_TAIL_CHARS),
    };
  }

  const lastDot = name.lastIndexOf(".");
  if (lastDot > 0 && lastDot < name.length - 1) {
    const stem = name.slice(0, lastDot);
    const ext = name.slice(lastDot);
    if (stem.length <= MIN_HEAD_CHARS + 1) {
      return { head: stem, tail: ext };
    }
    const keepFromStem = Math.min(DEFAULT_TAIL_CHARS, stem.length - MIN_HEAD_CHARS);
    const splitAt = stem.length - keepFromStem;
    return {
      head: stem.slice(0, splitAt),
      tail: `${stem.slice(splitAt)}${ext}`,
    };
  }

  return {
    head: name.slice(0, -DEFAULT_TAIL_CHARS),
    tail: name.slice(-DEFAULT_TAIL_CHARS),
  };
}

export interface MiddleTruncateNameProps {
  readonly name: string;
  readonly isFolder?: boolean | undefined;
}

/**
 * Renders a file or folder name with middle-ellipsis truncation using two
 * Astryx Text spans: the leading span truncates with `...` while the trailing
 * span stays intact to keep extensions and suffixes visible.
 */
export function MiddleTruncateName({ name, isFolder = false }: MiddleTruncateNameProps) {
  const { head, tail } = splitMiddleName(name, isFolder);

  return (
    <HStack data-vexel-middle-name="" gap={0} vAlign="center" wrap="nowrap" width="100%">
      <Text data-vexel-middle-name-head="" type="label">
        {head}
      </Text>
      {tail && (
        <Text data-vexel-middle-name-tail="" type="label">
          {tail}
        </Text>
      )}
    </HStack>
  );
}

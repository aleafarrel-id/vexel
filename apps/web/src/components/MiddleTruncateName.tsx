import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";

export interface MiddleTruncateParts {
  readonly head: string;
  readonly tail: string;
}

const MIN_SPLIT_LENGTH = 14;
const DEFAULT_TAIL_CHARS = 6;
const MIN_HEAD_CHARS = 3;
const MAX_EXTENSION_CHARS = 20;

/**
 * Splits a file or folder name into a truncatable leading segment and a
 * fixed trailing segment (suffix + extension) so middle-ellipsis truncation
 * always preserves file extensions and distinguishing filename endings without
 * bisecting UTF-16 surrogate pairs or hard-clipping long dotted names.
 */
export function splitMiddleName(name: string, isFolder = false): MiddleTruncateParts {
  const chars = Array.from(name);
  if (chars.length <= MIN_SPLIT_LENGTH) {
    return { head: name, tail: "" };
  }

  if (isFolder) {
    return {
      head: chars.slice(0, -DEFAULT_TAIL_CHARS).join(""),
      tail: chars.slice(-DEFAULT_TAIL_CHARS).join(""),
    };
  }

  const lastDot = chars.lastIndexOf(".");
  if (lastDot > 0 && lastDot < chars.length - 1) {
    const extChars = chars.slice(lastDot);
    const ext = extChars.join("");
    if (extChars.length <= MAX_EXTENSION_CHARS && /^\.[A-Za-z0-9]+$/.test(ext)) {
      const stemChars = chars.slice(0, lastDot);
      if (stemChars.length <= MIN_HEAD_CHARS + 1) {
        return { head: stemChars.join(""), tail: ext };
      }
      const keepFromStem = Math.min(DEFAULT_TAIL_CHARS, stemChars.length - MIN_HEAD_CHARS);
      const splitAt = stemChars.length - keepFromStem;
      return {
        head: stemChars.slice(0, splitAt).join(""),
        tail: `${stemChars.slice(splitAt).join("")}${ext}`,
      };
    }
  }

  return {
    head: chars.slice(0, -DEFAULT_TAIL_CHARS).join(""),
    tail: chars.slice(-DEFAULT_TAIL_CHARS).join(""),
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
      {tail ? (
        <>
          <VisuallyHidden>{name}</VisuallyHidden>
          <Text data-vexel-middle-name-head="" type="label" aria-hidden="true">
            {head}
          </Text>
          <Text data-vexel-middle-name-tail="" type="label" aria-hidden="true">
            {tail}
          </Text>
        </>
      ) : (
        <Text data-vexel-middle-name-head="" type="label">
          {head}
        </Text>
      )}
    </HStack>
  );
}

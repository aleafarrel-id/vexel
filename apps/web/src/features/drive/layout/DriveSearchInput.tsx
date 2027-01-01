import { VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { SearchIcon } from "../../../lib/icons";

export interface DriveSearchInputHandle {
  readonly focus: () => void;
  readonly clear: () => void;
}

export interface DriveSearchInputProps {
  readonly width: number | "100%";
  readonly initialValue?: string | undefined;
  readonly dataAttrMobile?: boolean | undefined;
  readonly onDebouncedChange: (value: string) => void;
  readonly onEscape?: (() => void) | undefined;
}

/**
 * Self-contained debounced Drive search input.
 * Isolates per-keystroke state locally so typing never re-renders the Drive workspace shell.
 */
export const DriveSearchInput = forwardRef<DriveSearchInputHandle, DriveSearchInputProps>(
  function DriveSearchInput(
    { width, initialValue = "", dataAttrMobile, onDebouncedChange, onEscape },
    ref,
  ) {
    const [value, setValue] = useState(initialValue);
    const hostRef = useRef<HTMLDivElement | null>(null);
    const onDebouncedChangeRef = useRef(onDebouncedChange);
    onDebouncedChangeRef.current = onDebouncedChange;
    const lastEmittedRef = useRef(initialValue.trim());

    useEffect(() => {
      const trimmed = value.trim();
      if (trimmed === lastEmittedRef.current) return;
      const timer = window.setTimeout(() => {
        lastEmittedRef.current = trimmed;
        onDebouncedChangeRef.current(trimmed);
      }, 220);
      return () => window.clearTimeout(timer);
    }, [value]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          hostRef.current?.querySelector<HTMLInputElement>("input")?.focus();
        },
        clear: () => {
          lastEmittedRef.current = "";
          setValue("");
        },
      }),
      [],
    );

    return (
      <VStack
        ref={hostRef}
        data-vexel-mobile-search-input={dataAttrMobile ? "" : undefined}
        gap={0}
      >
        <TextInput
          type="search"
          size="md"
          label="Search files"
          isLabelHidden
          placeholder="Search files…"
          startIcon={SearchIcon}
          hasClear
          value={value}
          onChange={setValue}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              if (onEscape) {
                onEscape();
              } else {
                e.currentTarget.blur();
              }
            }
          }}
          width={width}
        />
      </VStack>
    );
  },
);

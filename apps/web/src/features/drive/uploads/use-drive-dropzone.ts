import { type DragEvent, useCallback, useRef, useState } from "react";
import { enqueueStructuredUpload, extractDroppedItems } from "./upload-engine";

function hasFilesPayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes("Files");
}

/**
 * Handles OS drag-and-drop over the Drive canvas with balanced dragenter/dragleave
 * depth tracking and recursive directory extraction.
 */
export function useDriveDropzone(params: {
  readonly isEnabled: boolean;
  readonly targetFolderId: string | null;
  readonly onError: (message: string) => void;
}) {
  const { isEnabled, targetFolderId, onError } = params;
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  const onDragEnter = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!isEnabled || !hasFilesPayload(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOver(true);
    },
    [isEnabled],
  );

  const onDragOver = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!isEnabled || !hasFilesPayload(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    [isEnabled],
  );

  const onDragLeave = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!isEnabled || !hasFilesPayload(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragOver(false);
      }
    },
    [isEnabled],
  );

  const onDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!isEnabled || !hasFilesPayload(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDragOver(false);

      void extractDroppedItems(event.dataTransfer)
        .then((items) => {
          if (items.length === 0) return;
          return enqueueStructuredUpload(items, targetFolderId);
        })
        .catch((err) => {
          onError(err instanceof Error ? err.message : "Unable to read dropped files.");
        });
    },
    [isEnabled, onError, targetFolderId],
  );

  return {
    isDragOver,
    dropzoneHandlers: {
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
    },
  };
}

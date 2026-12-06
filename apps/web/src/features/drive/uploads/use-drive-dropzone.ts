import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import { extractDroppedItems } from "./dropped-items";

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

  const resetDragOverlay = useCallback(() => {
    dragDepthRef.current = 0;
    setIsDragOver(false);
  }, []);

  // Ensure the drop outline never stays stuck if the route/tab disables uploads mid-drag.
  useEffect(() => {
    if (!isEnabled) {
      resetDragOverlay();
    }
  }, [isEnabled, resetDragOverlay]);

  // Recover cleanly if the OS drag is cancelled or dropped outside the browser window.
  useEffect(() => {
    if (!isDragOver) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        resetDragOverlay();
      }
    };
    window.addEventListener("dragend", resetDragOverlay);
    window.addEventListener("drop", resetDragOverlay);
    window.addEventListener("blur", resetDragOverlay);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("dragend", resetDragOverlay);
      window.removeEventListener("drop", resetDragOverlay);
      window.removeEventListener("blur", resetDragOverlay);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDragOver, resetDragOverlay]);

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
        .then(async (items) => {
          if (items.length === 0) return;
          const { enqueueStructuredUpload } = await import("./upload-engine");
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

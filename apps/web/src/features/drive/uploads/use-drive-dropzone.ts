import { type DragEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_DROPPED_DEPTH,
  MAX_DROPPED_EMPTY_FOLDERS,
  MAX_DROPPED_FILES,
  extractDroppedBatch,
} from "./dropped-items";

function hasFilesPayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes("Files");
}

/**
 * Handles OS drag-and-drop over Drive and Public Share EDITOR canvases with balanced
 * dragenter/dragleave depth tracking, recursive directory extraction, empty folder
 * creation, and OS metadata filtering.
 */
export function useDriveDropzone(params: {
  readonly isEnabled: boolean;
  readonly targetFolderId: string | null;
  readonly shareToken?: string | null | undefined;
  readonly onError: (message: string) => void;
  readonly onNotice?: ((title: string, description?: string) => void) | undefined;
}) {
  const { isEnabled, targetFolderId, shareToken = null, onError, onNotice } = params;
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

      void extractDroppedBatch(event.dataTransfer)
        .then(async (batch) => {
          if (batch.filesTruncated) {
            onNotice?.(
              "Upload limit reached",
              `Only the first ${MAX_DROPPED_FILES.toLocaleString()} files were queued.`,
            );
          } else if (batch.depthTruncated) {
            onNotice?.(
              "Folder nesting limit reached",
              `Folders nested deeper than ${MAX_DROPPED_DEPTH} levels were skipped.`,
            );
          } else if (batch.foldersTruncated) {
            onNotice?.(
              "Empty folder limit reached",
              `Only the first ${MAX_DROPPED_EMPTY_FOLDERS.toLocaleString()} empty folders were created.`,
            );
          }

          if (batch.files.length === 0 && batch.emptyFolders.length === 0) {
            if (batch.skippedJunkCount > 0) {
              onNotice?.(
                "No uploadable files found",
                "Only system metadata files were inside the dropped selection.",
              );
            }
            return;
          }

          const { enqueueStructuredUpload, createEmptyDroppedFolders } = await import(
            "./upload-engine"
          );

          if (batch.files.length > 0) {
            enqueueStructuredUpload(batch.files, targetFolderId, shareToken);
          }

          if (batch.emptyFolders.length > 0) {
            const folderResult = await createEmptyDroppedFolders(
              batch.emptyFolders,
              targetFolderId,
              shareToken,
            );
            if (folderResult.failedCount > 0) {
              onError(
                folderResult.failedCount === 1
                  ? "1 empty folder could not be created."
                  : `${folderResult.failedCount} empty folders could not be created.`,
              );
            } else if (batch.files.length === 0 && folderResult.createdCount > 0) {
              onNotice?.(
                folderResult.createdCount === 1
                  ? "Folder created"
                  : `${folderResult.createdCount} folders created`,
              );
            }
          }
        })
        .catch((err) => {
          onError(err instanceof Error ? err.message : "Unable to read dropped files.");
        });
    },
    [isEnabled, onError, onNotice, shareToken, targetFolderId],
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

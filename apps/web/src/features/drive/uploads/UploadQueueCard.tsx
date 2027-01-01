import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { formatBytes } from "@vexel/shared/core";
import { useEffect, useState } from "react";
import "../../../styles/features/upload-queue.css";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { isTransferBeforeUnloadSuppressed } from "../../../lib/history-navigation";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  DownloadIcon,
  ErrorCircleIcon,
  PauseIcon,
  PlayIcon,
  RetryIcon,
} from "../../../lib/icons";
import { useAppToast } from "../../../lib/toast";
import { type DownloadTask, useDownloadStore } from "../../../stores/download.store";
import { type UploadTask, useUploadStore } from "../../../stores/upload.store";
import { cancelDownloadTask, computeDownloadPercent } from "../downloads/download-engine";
import {
  abortActiveUploadsOnPageHide,
  cancelUploadTask,
  dismissFinishedUploadTasks,
  pauseUploadTask,
  resumeUploadTask,
  retryUploadTask,
} from "./upload-engine";

const INITIAL_VISIBLE_UPLOAD_ROWS = 50;

const UPLOAD_DISPLAY_PRIORITY: Record<UploadTask["status"], number> = {
  uploading: 0,
  paused: 1,
  error: 2,
  queued: 3,
  completed: 4,
};

/**
 * Orders upload rows so active, paused, failed, and queued tasks always remain
 * visible at the top of bounded queue slices instead of being pushed below completed items.
 */
export function prioritizeUploadTasksForDisplay(
  tasks: readonly UploadTask[],
): readonly UploadTask[] {
  if (tasks.length <= 1) return tasks;
  return [...tasks].sort(
    (a, b) => UPLOAD_DISPLAY_PRIORITY[a.status] - UPLOAD_DISPLAY_PRIORITY[b.status],
  );
}

function formatUploadStatus(task: UploadTask): string {
  switch (task.status) {
    case "queued":
      return `Waiting · ${formatBytes(task.totalBytes)}`;
    case "uploading": {
      const pct =
        task.totalBytes > 0
          ? Math.min(100, Math.round((task.loadedBytes / task.totalBytes) * 100))
          : 0;
      const speed = task.bytesPerSec > 0 ? ` · ${formatBytes(task.bytesPerSec)}/s` : "";
      return `${pct}%${speed}`;
    }
    case "paused": {
      const pct =
        task.totalBytes > 0
          ? Math.min(100, Math.round((task.loadedBytes / task.totalBytes) * 100))
          : 0;
      return `Paused · ${pct}%`;
    }
    case "completed":
      return `Uploaded · ${formatBytes(task.totalBytes)}`;
    case "error":
      return task.errorMessage || "Upload failed";
  }
}

function formatDownloadStatus(task: DownloadTask): string {
  switch (task.status) {
    case "preparing":
      return "Preparing archive…";
    case "downloading": {
      const pct = computeDownloadPercent(task.loadedBytes, task.estimatedBytes, task.status);
      const speed = task.bytesPerSec > 0 ? ` · ${formatBytes(task.bytesPerSec)}/s` : "";
      if (pct !== null && task.estimatedBytes > 0) {
        return `${pct}% · ${formatBytes(task.loadedBytes)} / ${formatBytes(task.estimatedBytes)}${speed}`;
      }
      if (task.loadedBytes > 0) {
        return `${formatBytes(task.loadedBytes)}${speed}`;
      }
      return "Downloading…";
    }
    case "completed":
      return `Downloaded · ${formatBytes(task.loadedBytes)}`;
    case "error":
      return task.errorMessage || "Download failed";
  }
}

function UploadTaskRow({ task }: { readonly task: UploadTask }) {
  const showToast = useAppToast();
  const isCompleted = task.status === "completed";
  const isError = task.status === "error";
  const isActive = task.status === "uploading" || task.status === "queued";
  const isPaused = task.status === "paused";
  const canCancel = isActive || isPaused;

  const handleCancelOrDismiss = () => {
    cancelUploadTask(task.id);
    if (canCancel) {
      showToast({
        title: "Upload cancelled",
        description: task.fileName,
        uniqueID: `upload-cancelled-${task.id}`,
      });
    }
  };

  return (
    <VStack data-vexel-upload-row="" gap={1.5} paddingInline={3} paddingBlock={2}>
      <HStack hAlign="between" vAlign="center" gap={2}>
        <HStack vAlign="center" gap={2} data-vexel-upload-meta="">
          {isCompleted ? (
            <Icon icon={CheckCircleIcon} color="success" size="sm" />
          ) : isError ? (
            <Icon icon={ErrorCircleIcon} color="error" size="sm" />
          ) : (
            <FileTypeIcon fileName={task.fileName} mimeType={task.file.type} size="sm" />
          )}
          <VStack gap={0} data-vexel-upload-text="">
            <Text type="label" maxLines={1}>
              {task.fileName}
            </Text>
            <Text
              type="supporting"
              data-vexel-upload-error={isError ? "" : undefined}
              hasTabularNumbers
              maxLines={1}
            >
              {formatUploadStatus(task)}
            </Text>
          </VStack>
        </HStack>

        <HStack vAlign="center" gap={0.5}>
          {isActive && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label={`Pause ${task.fileName}`}
              icon={<Icon icon={PauseIcon} size="sm" />}
              onClick={() => pauseUploadTask(task.id)}
            />
          )}
          {isPaused && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label={`Resume ${task.fileName}`}
              icon={<Icon icon={PlayIcon} size="sm" />}
              onClick={() => resumeUploadTask(task.id)}
            />
          )}
          {isError && task.retryable && task.totalBytes > 0 && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label={`Retry ${task.fileName}`}
              icon={<Icon icon={RetryIcon} size="sm" />}
              onClick={() => retryUploadTask(task.id)}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label={isCompleted ? `Dismiss ${task.fileName}` : `Cancel ${task.fileName}`}
            icon={<Icon icon={CloseIcon} size="sm" />}
            onClick={handleCancelOrDismiss}
          />
        </HStack>
      </HStack>

      {(isActive || isPaused) && (
        <VStack data-vexel-upload-progress={isActive ? "active" : "paused"} gap={0} width="100%">
          <ProgressBar
            label={`Upload progress for ${task.fileName}`}
            isLabelHidden
            value={task.loadedBytes}
            max={Math.max(task.totalBytes, 1)}
          />
        </VStack>
      )}
    </VStack>
  );
}

function DownloadTaskRow({ task }: { readonly task: DownloadTask }) {
  const showToast = useAppToast();
  const isCompleted = task.status === "completed";
  const isError = task.status === "error";
  const isActive = task.status === "preparing" || task.status === "downloading";
  const pct = computeDownloadPercent(task.loadedBytes, task.estimatedBytes, task.status);
  const isIndeterminate = isActive && pct === null;

  const handleCancelOrDismiss = () => {
    cancelDownloadTask(task.id);
    if (isActive) {
      showToast({
        title: "Download cancelled",
        description: task.fileName,
        uniqueID: `download-cancelled-${task.id}`,
      });
    }
  };

  return (
    <VStack data-vexel-upload-row="" gap={1.5} paddingInline={3} paddingBlock={2}>
      <HStack hAlign="between" vAlign="center" gap={2}>
        <HStack vAlign="center" gap={2} data-vexel-upload-meta="">
          {isCompleted ? (
            <Icon icon={CheckCircleIcon} color="success" size="sm" />
          ) : isError ? (
            <Icon icon={ErrorCircleIcon} color="error" size="sm" />
          ) : (
            <Icon icon={DownloadIcon} color="accent" size="sm" />
          )}
          <VStack gap={0} data-vexel-upload-text="">
            <Text type="label" maxLines={1}>
              {task.fileName}
            </Text>
            <Text
              type="supporting"
              data-vexel-upload-error={isError ? "" : undefined}
              hasTabularNumbers
              maxLines={1}
            >
              {formatDownloadStatus(task)}
            </Text>
          </VStack>
        </HStack>

        <HStack vAlign="center" gap={0.5}>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label={isCompleted || isError ? `Dismiss ${task.fileName}` : `Cancel ${task.fileName}`}
            icon={<Icon icon={CloseIcon} size="sm" />}
            onClick={handleCancelOrDismiss}
          />
        </HStack>
      </HStack>

      {isActive && (
        <VStack
          data-vexel-upload-progress={isIndeterminate ? "indeterminate" : "active"}
          gap={0}
          width="100%"
        >
          <ProgressBar
            label={`Download progress for ${task.fileName}`}
            isLabelHidden
            value={pct ?? 0}
            max={100}
          />
        </VStack>
      )}
    </VStack>
  );
}

/**
 * Floating bottom-right transfer progress card for both uploads and archive downloads.
 * Survives folder navigation and protects active transfers with a beforeunload prompt.
 */
export function UploadQueueCard() {
  const uploadTasks = useUploadStore((s) => s.tasks);
  const downloadTasks = useDownloadStore((s) => s.tasks);
  const isCollapsed = useUploadStore((s) => s.isCollapsed);
  const setCollapsed = useUploadStore((s) => s.setCollapsed);
  const dismissFinishedDownloads = useDownloadStore((s) => s.dismissFinished);
  const [visibleUploadLimit, setVisibleUploadLimit] = useState(INITIAL_VISIBLE_UPLOAD_ROWS);

  useEffect(() => {
    if (uploadTasks.length <= INITIAL_VISIBLE_UPLOAD_ROWS) {
      setVisibleUploadLimit(INITIAL_VISIBLE_UPLOAD_ROWS);
    }
  }, [uploadTasks.length]);

  const activeUploadCount = uploadTasks.filter(
    (task) => task.status === "uploading" || task.status === "queued",
  ).length;
  const activeDownloadCount = downloadTasks.filter(
    (task) => task.status === "preparing" || task.status === "downloading",
  ).length;
  const activeTotalCount = activeUploadCount + activeDownloadCount;

  const pausedCount = uploadTasks.filter((task) => task.status === "paused").length;
  const completedUploadCount = uploadTasks.filter((task) => task.status === "completed").length;
  const completedDownloadCount = downloadTasks.filter((task) => task.status === "completed").length;
  const errorUploadCount = uploadTasks.filter((task) => task.status === "error").length;
  const errorDownloadCount = downloadTasks.filter((task) => task.status === "error").length;

  useEffect(() => {
    if (activeTotalCount === 0 && pausedCount === 0) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (isTransferBeforeUnloadSuppressed()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [activeTotalCount, pausedCount]);

  const hasLiveServerUpload = uploadTasks.some(
    (task) => Boolean(task.uploadId) && task.status !== "completed",
  );

  // Abort unfinished server upload sessions (including S3 multipart uploads) on actual tab close.
  // Skip when `event.persisted` is true (bfcache navigation) so returning to the tab doesn't kill live uploads.
  useEffect(() => {
    if (!hasLiveServerUpload && activeUploadCount + pausedCount === 0) return;
    const handlePageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      abortActiveUploadsOnPageHide();
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, [activeUploadCount, hasLiveServerUpload, pausedCount]);

  const hasTasks = uploadTasks.length > 0 || downloadTasks.length > 0;

  // Publish live transfer tray height to CSS so mobile FAB lifts cleanly above it without overlap.
  useEffect(() => {
    const root = document.documentElement;
    if (!hasTasks) {
      root.style.removeProperty("--vexel-upload-tray-height");
      return;
    }
    const trayEl = document.querySelector<HTMLElement>("[data-vexel-upload-tray]");
    if (!trayEl) return;

    let lastHeight = -1;
    const syncHeight = () => {
      const nextHeight = Math.ceil(trayEl.getBoundingClientRect().height);
      if (nextHeight !== lastHeight) {
        lastHeight = nextHeight;
        root.style.setProperty("--vexel-upload-tray-height", `${nextHeight}px`);
      }
    };

    syncHeight();
    if (typeof ResizeObserver === "undefined") {
      return () => {
        root.style.removeProperty("--vexel-upload-tray-height");
      };
    }

    const observer = new ResizeObserver(syncHeight);
    observer.observe(trayEl);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--vexel-upload-tray-height");
    };
  }, [hasTasks]);

  if (!hasTasks) return null;

  let headerTitle: string;
  if (activeUploadCount > 0 && activeDownloadCount > 0) {
    headerTitle = `${activeTotalCount} transfers in progress…`;
  } else if (activeDownloadCount > 0) {
    headerTitle =
      activeDownloadCount === 1
        ? "Downloading 1 archive…"
        : `Downloading ${activeDownloadCount} archives…`;
  } else if (activeUploadCount > 0) {
    headerTitle =
      activeUploadCount === 1 ? "Uploading 1 item…" : `Uploading ${activeUploadCount} items…`;
  } else if (pausedCount > 0) {
    headerTitle = pausedCount === 1 ? "1 upload paused" : `${pausedCount} uploads paused`;
  } else if (
    errorUploadCount + errorDownloadCount > 0 &&
    completedUploadCount + completedDownloadCount === 0
  ) {
    const totalErrors = errorUploadCount + errorDownloadCount;
    if (errorDownloadCount > 0 && errorUploadCount === 0) {
      headerTitle = totalErrors === 1 ? "1 download failed" : `${totalErrors} downloads failed`;
    } else if (errorUploadCount > 0 && errorDownloadCount === 0) {
      headerTitle = totalErrors === 1 ? "1 upload failed" : `${totalErrors} uploads failed`;
    } else {
      headerTitle = `${totalErrors} transfers failed`;
    }
  } else if (completedDownloadCount > 0 && completedUploadCount === 0) {
    headerTitle =
      completedDownloadCount === 1
        ? "1 download complete"
        : `${completedDownloadCount} downloads complete`;
  } else if (completedUploadCount > 0 && completedDownloadCount === 0) {
    headerTitle =
      completedUploadCount === 1 ? "1 upload complete" : `${completedUploadCount} uploads complete`;
  } else {
    const totalDone = completedUploadCount + completedDownloadCount;
    headerTitle = `${totalDone} transfers complete`;
  }

  const canDismissAll = activeTotalCount === 0 && pausedCount === 0;
  const handleDismissAll = () => {
    dismissFinishedUploadTasks();
    dismissFinishedDownloads();
  };

  const prioritizedUploadTasks = prioritizeUploadTasksForDisplay(uploadTasks);
  const visibleUploadTasks = prioritizedUploadTasks.slice(0, visibleUploadLimit);
  const remainingUploadCount = Math.max(
    0,
    prioritizedUploadTasks.length - visibleUploadTasks.length,
  );

  return (
    <Card
      aria-label="File transfers"
      data-vexel-upload-tray=""
      variant="default"
      elevation="med"
      padding={0}
      aria-live="polite"
    >
      <HStack
        data-vexel-upload-header=""
        hAlign="between"
        vAlign="center"
        paddingInline={3}
        paddingBlock={2}
        gap={2}
      >
        <Text type="label" hasTabularNumbers>
          {headerTitle}
        </Text>
        <HStack vAlign="center" gap={0.5}>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label={isCollapsed ? "Expand transfers" : "Collapse transfers"}
            aria-expanded={!isCollapsed}
            icon={<Icon icon={isCollapsed ? ChevronUpIcon : ChevronDownIcon} size="sm" />}
            onClick={() => setCollapsed(!isCollapsed)}
          />
          {canDismissAll && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label="Dismiss transfers"
              icon={<Icon icon={CloseIcon} size="sm" />}
              onClick={handleDismissAll}
            />
          )}
        </HStack>
      </HStack>

      {!isCollapsed && (
        <VStack data-vexel-upload-list="" gap={0} isScrollable>
          {downloadTasks.map((task) => (
            <DownloadTaskRow key={task.id} task={task} />
          ))}
          {visibleUploadTasks.map((task) => (
            <UploadTaskRow key={task.id} task={task} />
          ))}
          {remainingUploadCount > 0 && (
            <VStack data-vexel-upload-row="" paddingInline={3} paddingBlock={2} hAlign="center">
              <Button
                variant="ghost"
                size="sm"
                label={`Show ${Math.min(remainingUploadCount, INITIAL_VISIBLE_UPLOAD_ROWS)} more (${remainingUploadCount} hidden)`}
                onClick={() => setVisibleUploadLimit((prev) => prev + INITIAL_VISIBLE_UPLOAD_ROWS)}
              />
            </VStack>
          )}
        </VStack>
      )}
    </Card>
  );
}

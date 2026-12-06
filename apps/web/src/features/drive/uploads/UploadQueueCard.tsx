import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { formatBytes } from "@vexel/shared/core";
import { useEffect } from "react";
import "../../../styles/features/upload-queue.css";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  ErrorCircleIcon,
  PauseIcon,
  PlayIcon,
  RetryIcon,
} from "../../../lib/icons";
import { type UploadTask, useUploadStore } from "../../../stores/upload.store";
import {
  cancelUploadTask,
  pauseUploadTask,
  resumeUploadTask,
  retryUploadTask,
} from "./upload-engine";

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

function UploadTaskRow({ task }: { readonly task: UploadTask }) {
  const isCompleted = task.status === "completed";
  const isError = task.status === "error";
  const isActive = task.status === "uploading" || task.status === "queued";
  const isPaused = task.status === "paused";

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
          {isError && task.totalBytes > 0 && (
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
            onClick={() => cancelUploadTask(task.id)}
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

/**
 * Floating bottom-right upload progress card surviving route transitions.
 * Protects active transfers with a browser beforeunload prompt.
 */
export function UploadQueueCard() {
  const tasks = useUploadStore((s) => s.tasks);
  const isCollapsed = useUploadStore((s) => s.isCollapsed);
  const setCollapsed = useUploadStore((s) => s.setCollapsed);
  const dismissFinished = useUploadStore((s) => s.dismissFinished);

  const activeCount = tasks.filter(
    (task) => task.status === "uploading" || task.status === "queued",
  ).length;
  const pausedCount = tasks.filter((task) => task.status === "paused").length;
  const completedCount = tasks.filter((task) => task.status === "completed").length;
  const errorCount = tasks.filter((task) => task.status === "error").length;

  useEffect(() => {
    if (activeCount === 0) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [activeCount]);

  if (tasks.length === 0) return null;

  const headerTitle =
    activeCount > 0
      ? activeCount === 1
        ? "Uploading 1 item…"
        : `Uploading ${activeCount} items…`
      : pausedCount > 0
        ? pausedCount === 1
          ? "1 upload paused"
          : `${pausedCount} uploads paused`
        : errorCount > 0 && completedCount === 0
          ? errorCount === 1
            ? "1 upload failed"
            : `${errorCount} uploads failed`
          : completedCount === 1
            ? "1 upload complete"
            : `${completedCount} uploads complete`;

  const canDismissAll = activeCount === 0 && pausedCount === 0;

  return (
    <Card
      data-vexel-upload-tray=""
      variant="default"
      elevation="med"
      padding={0}
      width={360}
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
            label={isCollapsed ? "Expand uploads" : "Collapse uploads"}
            icon={<Icon icon={isCollapsed ? ChevronUpIcon : ChevronDownIcon} size="sm" />}
            onClick={() => setCollapsed(!isCollapsed)}
          />
          {canDismissAll && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label="Dismiss uploads"
              icon={<Icon icon={CloseIcon} size="sm" />}
              onClick={dismissFinished}
            />
          )}
        </HStack>
      </HStack>

      {!isCollapsed && (
        <VStack data-vexel-upload-list="" gap={0} isScrollable>
          {tasks.map((task) => (
            <UploadTaskRow key={task.id} task={task} />
          ))}
        </VStack>
      )}
    </Card>
  );
}

import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";

export interface PreviewLoadingBarProps {
  readonly label?: string | undefined;
  /** Optional 0–100 percentage; omit for an indeterminate shimmer bar. */
  readonly percent?: number | null | undefined;
  /** Render as a hairline top progress bar over the preview body, or a centered cardless bar. */
  readonly placement?: "top" | "center" | undefined;
}

/**
 * Calm, shimmer-animated loading bar replacing spinners across all file previewers.
 */
export function PreviewLoadingBar({
  label = "Loading preview…",
  percent = null,
  placement = "center",
}: PreviewLoadingBarProps) {
  const hasDeterminate = typeof percent === "number" && Number.isFinite(percent) && percent > 0;
  const value = hasDeterminate ? Math.min(100, Math.round(percent)) : 0;

  if (placement === "top") {
    return (
      <VStack
        data-vexel-preview-loading-top=""
        data-vexel-upload-progress="active"
        gap={0}
        width="100%"
      >
        <ProgressBar label={label} isLabelHidden value={value} max={100} />
      </VStack>
    );
  }

  return (
    <VStack
      data-vexel-preview-loading-center=""
      hAlign="center"
      vAlign="center"
      height="100%"
      width="100%"
      padding={6}
      gap={3}
    >
      <VStack data-vexel-upload-progress="active" gap={2} width={280}>
        <ProgressBar label={label} isLabelHidden value={value} max={100} />
        <Text type="supporting" justify="center" display="block" hasTabularNumbers>
          {hasDeterminate ? `${label} (${value}%)` : label}
        </Text>
      </VStack>
    </VStack>
  );
}

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Center } from "@astryxdesign/core/Center";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { ApiClientError } from "../../../lib/api-client";
import { DownloadIcon, ErrorCircleIcon, LockIcon, RetryIcon } from "../../../lib/icons";

export interface ArchiveErrorInfo {
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly canRetry: boolean;
}

export function describeArchiveError(err: unknown): ArchiveErrorInfo {
  if (err instanceof ApiClientError) {
    if (err.code === "ARCHIVE_ENCRYPTED_HEADER") {
      return {
        code: err.code,
        title: "This archive is password-protected",
        description: "Download the archive to open it on your device with the password.",
        canRetry: false,
      };
    }
    if (err.code === "ARCHIVE_TOO_LARGE" || err.status === 413) {
      return {
        code: err.code,
        title: "Archive is too large to preview",
        description: "Download the full archive to browse its contents on your device.",
        canRetry: false,
      };
    }
    if (err.code === "ARCHIVE_FORMAT_DISABLED" || err.status === 501) {
      return {
        code: err.code,
        title: "Preview isn't enabled for this format",
        description: "You can still download the archive to open it on your device.",
        canRetry: false,
      };
    }
    if (err.code === "ARCHIVE_BUSY" || err.status === 503) {
      return {
        code: err.code,
        title: "Server is busy right now",
        description: "Too many archives are being opened at once. Please try again in a moment.",
        canRetry: true,
      };
    }
    if (err.code === "INVALID_ARCHIVE" || err.status === 422) {
      return {
        code: err.code,
        title: "Unable to read this archive",
        description: "The file appears damaged or uses an unsupported archive format.",
        canRetry: false,
      };
    }
  }

  return {
    code: "ARCHIVE_ERROR",
    title: "Couldn't open archive preview",
    description:
      err instanceof Error && err.message
        ? err.message
        : "Something went wrong while reading the archive.",
    canRetry: true,
  };
}

interface ArchivePreviewErrorCardProps {
  readonly errorInfo: ArchiveErrorInfo | null;
  readonly allowDownload: boolean;
  readonly downloadUrl: string;
  readonly onRetry: () => void;
}

export function ArchivePreviewErrorCard({
  errorInfo,
  allowDownload,
  downloadUrl,
  onRetry,
}: ArchivePreviewErrorCardProps) {
  return (
    <Center axis="both" height="100%" width="100%" padding={6}>
      <Card data-vexel-preview-card="" variant="default" padding={6} width={420}>
        <VStack hAlign="center" gap={4} width="100%">
          <Icon
            icon={errorInfo?.code === "ARCHIVE_ENCRYPTED_HEADER" ? LockIcon : ErrorCircleIcon}
            size="lg"
            color="secondary"
          />
          <VStack hAlign="center" gap={1} width="100%">
            <Text type="label" display="block" justify="center">
              {errorInfo?.title ?? "Couldn't open archive preview"}
            </Text>
            <Text type="supporting" display="block" justify="center">
              {errorInfo?.description ?? "Download the archive to view its files."}
            </Text>
          </VStack>
          <HStack gap={2} wrap="wrap" hAlign="center">
            {errorInfo?.canRetry && (
              <Button
                variant="secondary"
                label="Try again"
                icon={<Icon icon={RetryIcon} size="sm" />}
                onClick={onRetry}
              />
            )}
            {allowDownload && (
              <Button
                variant="primary"
                label="Download archive"
                icon={<Icon icon={DownloadIcon} size="sm" />}
                href={downloadUrl}
              />
            )}
          </HStack>
        </VStack>
      </Card>
    </Center>
  );
}

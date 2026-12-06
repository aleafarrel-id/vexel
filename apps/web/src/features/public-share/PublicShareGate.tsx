import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { SharePublicInfoDto } from "@vexel/shared/core";
import { useState } from "react";
import { EmptyIllustration } from "../../components/EmptyIllustration";
import { FileTypeIcon } from "../../components/FileTypeIcon";
import { FolderGlyph } from "../../components/FolderGlyph";
import { ErrorCircleIcon, LockIcon } from "../../lib/icons";
import { useUnlockPublicShare } from "../../lib/queries/public-share.queries";
import { AuthShell } from "../auth/AuthShell";
import { classifyPublicShareError } from "./public-share-helpers";

export function PublicShareErrorView({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const presentation = classifyPublicShareError(error);

  return (
    <AuthShell title={presentation.shellTitle} subtitle={presentation.shellSubtitle}>
      <EmptyState
        isCompact
        headingLevel={2}
        title={presentation.emptyTitle}
        description={presentation.emptyDescription}
        icon={
          presentation.kind === "not-found" ? (
            <EmptyIllustration src="/not-found-empty-state.svg" size={140} />
          ) : (
            <Icon icon={ErrorCircleIcon} size="lg" color="error" />
          )
        }
        actions={
          presentation.canRetry ? (
            <Button variant="primary" label="Try again" onClick={onRetry} />
          ) : (
            <Button href="/" variant="secondary" label="Go to Vexel" />
          )
        }
      />
    </AuthShell>
  );
}

export function PublicSharePasswordGate({
  token,
  info,
}: {
  readonly token: string;
  readonly info: SharePublicInfoDto;
}) {
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: unlockShare, isPending } = useUnlockPublicShare(token);

  const handleSubmit = () => {
    const trimmed = password.trim();
    if (!trimmed) {
      setErrorMessage("Enter the password to continue.");
      return;
    }
    setErrorMessage(null);
    unlockShare(trimmed, {
      onError: (err) => {
        setErrorMessage(err instanceof Error ? err.message : "Incorrect password.");
      },
    });
  };

  return (
    <AuthShell
      title="Password required"
      subtitle="Enter the password provided by the owner to open this shared link."
    >
      <VStack gap={4} width="100%">
        <HStack vAlign="center" gap={2}>
          {info.type === "FOLDER" ? (
            <FolderGlyph size="lg" />
          ) : (
            <FileTypeIcon fileName={info.name} mimeType={null} size="sm" />
          )}
          <VStack data-vexel-truncate-wrap="" gap={0} width="100%">
            <Text type="label" maxLines={1}>
              {info.name}
            </Text>
            <Text type="supporting" size="xsm">
              {info.type === "FOLDER" ? "Shared folder" : "Shared file"}
            </Text>
          </VStack>
        </HStack>

        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <VStack gap={4} width="100%">
            <TextInput
              type="password"
              label="Password"
              placeholder="Enter password"
              autoComplete="current-password"
              startIcon={LockIcon}
              value={password}
              status={errorMessage ? { type: "error", message: errorMessage } : undefined}
              onChange={(val) => {
                setPassword(val);
                if (errorMessage) setErrorMessage(null);
              }}
              hasAutoFocus
              isDisabled={isPending}
              width="100%"
            />

            <Button
              type="submit"
              variant="primary"
              label="Continue"
              isLoading={isPending}
              width="100%"
            />
          </VStack>
        </form>
      </VStack>
    </AuthShell>
  );
}

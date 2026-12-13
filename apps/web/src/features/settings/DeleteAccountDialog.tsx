import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useId, useState } from "react";
import { LockIcon, MailIcon, TrashIcon, UserRemoveIcon } from "../../lib/icons";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../lib/use-dialog-auto-focus";

export interface DeleteAccountDialogProps {
  readonly isOpen: boolean;
  readonly mode: "self" | "admin";
  readonly targetName: string;
  readonly targetEmail: string;
  readonly isPending: boolean;
  readonly errorMessage: string | null;
  readonly onClearError: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: (payload: {
    readonly confirmEmail: string;
    readonly currentPassword?: string | undefined;
  }) => void;
}

/**
 * High-friction Danger Zone confirmation dialog for permanent account deletion.
 * Requires typing the exact account email (and current password for self-deletion)
 * before enabling the destructive submit button.
 */
export function DeleteAccountDialog({
  isOpen,
  mode,
  targetName,
  targetEmail,
  isPending,
  errorMessage,
  onClearError,
  onCancel,
  onConfirm,
}: DeleteAccountDialogProps) {
  const [confirmEmail, setConfirmEmail] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const emailInputRef = useDialogAutoFocus(isOpen);
  const [latchedTarget, setLatchedTarget] = useState({ name: targetName, email: targetEmail });

  useEffect(() => {
    if (isOpen) {
      setConfirmEmail("");
      setCurrentPassword("");
      setLatchedTarget({ name: targetName, email: targetEmail });
      onClearError();
    }
  }, [isOpen, onClearError, targetEmail, targetName]);

  const displayName = isOpen ? targetName : latchedTarget.name;
  const displayEmail = isOpen ? targetEmail : latchedTarget.email;

  const normalizedTarget = displayEmail.trim().toLowerCase();
  const isEmailMatched = confirmEmail.trim().toLowerCase() === normalizedTarget;
  const canSubmit =
    isEmailMatched && (mode === "admin" || currentPassword.length > 0) && !isPending;

  const isPasswordError =
    Boolean(errorMessage) && mode === "self" && /password/i.test(errorMessage ?? "");
  const isEmailError =
    Boolean(errorMessage) && !isPasswordError && /email/i.test(errorMessage ?? "");
  const formErrorMessage = errorMessage && !isPasswordError && !isEmailError ? errorMessage : null;

  const handleSubmit = () => {
    if (!canSubmit) return;
    onConfirm({
      confirmEmail: confirmEmail.trim().toLowerCase(),
      ...(mode === "self" ? { currentPassword } : {}),
    });
  };

  const titleId = useId();

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isPending) onCancel();
      }}
      purpose="required"
      width={480}
      padding={5}
      aria-labelledby={titleId}
    >
      <VStack gap={4} width="100%">
        <HStack vAlign="center" gap={3} width="100%">
          <Icon icon={UserRemoveIcon} size="lg" color="error" />
          <VStack gap={0.5} width="100%">
            <Heading id={titleId} level={2}>
              {mode === "self" ? "Delete your account?" : `Delete ${displayName}?`}
            </Heading>
            <Text type="supporting" size="xsm" color="secondary">
              This action is permanent and cannot be undone.
            </Text>
          </VStack>
        </HStack>

        <Banner
          status="error"
          title={
            mode === "self"
              ? "All of your data will be permanently erased"
              : `All data owned by ${displayEmail} will be permanently erased`
          }
          description="Every uploaded file, folder, shared link, active upload, and signed-in session for this account will be deleted immediately."
        />

        <VStack gap={3} width="100%">
          <VStack gap={1} width="100%">
            <Text type="supporting" size="sm" color="secondary">
              Type{" "}
              <Text as="span" type="label" color="primary">
                {displayEmail}
              </Text>{" "}
              to confirm:
            </Text>
            <TextInput
              ref={emailInputRef}
              hasAutoFocus
              type="email"
              size="md"
              label="Confirm email address"
              isLabelHidden
              placeholder={displayEmail}
              startIcon={MailIcon}
              value={confirmEmail}
              isDisabled={isPending}
              status={
                isEmailError && errorMessage ? { type: "error", message: errorMessage } : undefined
              }
              onChange={(val) => {
                setConfirmEmail(val);
                if (errorMessage) onClearError();
              }}
              onEnter={mode === "admin" ? handleSubmit : undefined}
              width="100%"
            />
          </VStack>

          {mode === "self" && (
            <VStack gap={1} width="100%">
              <Text type="supporting" size="sm" color="secondary">
                Enter your current password to verify your identity:
              </Text>
              <TextInput
                type="password"
                size="md"
                label="Current password"
                isLabelHidden
                placeholder="Enter current password"
                startIcon={LockIcon}
                value={currentPassword}
                isDisabled={isPending}
                status={
                  isPasswordError && errorMessage
                    ? { type: "error", message: errorMessage }
                    : undefined
                }
                onChange={(val) => {
                  setCurrentPassword(val);
                  if (errorMessage) onClearError();
                }}
                onEnter={handleSubmit}
                width="100%"
              />
            </VStack>
          )}
        </VStack>

        {formErrorMessage && <Banner status="error" title={formErrorMessage} />}

        <Divider variant="subtle" />

        <HStack
          hAlign="end"
          vAlign="center"
          gap={2}
          width="100%"
          wrap="wrap"
          onKeyDown={handleDialogActionsKeyDown}
        >
          <Button variant="secondary" label="Cancel" isDisabled={isPending} onClick={onCancel} />
          <Button
            variant="destructive"
            label={mode === "self" ? "Delete my account" : "Delete account"}
            icon={<Icon icon={TrashIcon} size="sm" />}
            isLoading={isPending}
            isDisabled={!canSubmit}
            onClick={handleSubmit}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}

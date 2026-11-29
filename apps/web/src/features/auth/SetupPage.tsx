import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { FormLayout } from "@astryxdesign/core/FormLayout";
import { Icon } from "@astryxdesign/core/Icon";
import { VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { useNavigate } from "@tanstack/react-router";
import { SetupRequestSchema } from "@vexel/shared";
import { type FormEvent, useState } from "react";
import { CheckCircleIcon, KeyIcon, MailIcon, UserIcon } from "../../lib/icons";
import { useSetup } from "../../lib/queries/auth.queries";
import { AuthShell } from "./AuthShell";

interface SetupFieldErrors {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export function SetupPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<SetupFieldErrors>({});

  const navigate = useNavigate();
  const showToast = useToast();
  const { mutate: setup, isPending, isSuccess, error, reset: resetMutation } = useSetup();

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const parsed = SetupRequestSchema.safeParse({ name, email, password });
    const nextErrors: SetupFieldErrors = {};

    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      nextErrors.name = flat.name?.[0];
      nextErrors.email = flat.email?.[0];
      nextErrors.password = flat.password?.[0];
    }

    if (confirmPassword !== password) {
      nextErrors.confirmPassword = "Passwords do not match.";
    }

    if (!parsed.success || nextErrors.confirmPassword !== undefined) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setup(parsed.data, {
      onSuccess: () => {
        showToast({ body: "Workspace created. Welcome to Vexel.", uniqueID: "auth-setup-ok" });
        void navigate({ to: "/drive", replace: true });
      },
    });
  };

  return (
    <AuthShell
      title="Set up your workspace"
      subtitle="Create the primary administrator account for this workspace."
      maxWidth={460}
    >
      {isSuccess ? (
        <EmptyState
          isCompact
          headingLevel={2}
          title="Workspace ready"
          description="Opening your cloud drive…"
          icon={<Icon icon={CheckCircleIcon} size="lg" color="accent" />}
        />
      ) : (
        <VStack gap={5} width="100%">
          {error ? (
            <Banner status="error" title="Setup could not complete" description={error.message} />
          ) : (
            <Banner
              status="info"
              title="One-time setup"
              description="Your first account automatically becomes the workspace administrator."
            />
          )}

          <form noValidate onSubmit={handleSubmit}>
            <FormLayout>
              <TextInput
                label="Full name"
                type="text"
                autoComplete="name"
                enterKeyHint="next"
                startIcon={UserIcon}
                placeholder="Alex Morgan"
                value={name}
                onChange={(value) => {
                  setName(value);
                  if (fieldErrors.name) {
                    setFieldErrors((prev) => ({ ...prev, name: undefined }));
                  }
                  if (error) resetMutation();
                }}
                size="lg"
                isRequired
                hasAutoFocus
                status={fieldErrors.name ? { type: "error", message: fieldErrors.name } : undefined}
              />

              <TextInput
                label="Email address"
                type="email"
                inputMode="email"
                autoComplete="email"
                hasSpellCheck={false}
                autoCapitalize="none"
                enterKeyHint="next"
                startIcon={MailIcon}
                placeholder="admin@example.com"
                value={email}
                onChange={(value) => {
                  setEmail(value);
                  if (fieldErrors.email) {
                    setFieldErrors((prev) => ({ ...prev, email: undefined }));
                  }
                  if (error) resetMutation();
                }}
                size="lg"
                isRequired
                status={
                  fieldErrors.email ? { type: "error", message: fieldErrors.email } : undefined
                }
              />

              <TextInput
                label="Password"
                type="password"
                autoComplete="new-password"
                enterKeyHint="next"
                startIcon={KeyIcon}
                placeholder="Create a strong password"
                description="Must be at least 8 characters."
                value={password}
                onChange={(value) => {
                  setPassword(value);
                  if (fieldErrors.password) {
                    setFieldErrors((prev) => ({ ...prev, password: undefined }));
                  }
                  if (error) resetMutation();
                }}
                size="lg"
                isRequired
                status={
                  fieldErrors.password
                    ? { type: "error", message: fieldErrors.password }
                    : undefined
                }
              />

              <TextInput
                label="Confirm password"
                type="password"
                autoComplete="new-password"
                enterKeyHint="done"
                startIcon={CheckCircleIcon}
                placeholder="Re-enter your password"
                value={confirmPassword}
                onChange={(value) => {
                  setConfirmPassword(value);
                  if (fieldErrors.confirmPassword) {
                    setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                  }
                }}
                size="lg"
                isRequired
                status={
                  fieldErrors.confirmPassword
                    ? { type: "error", message: fieldErrors.confirmPassword }
                    : undefined
                }
              />

              <Button
                type="submit"
                variant="primary"
                size="lg"
                width="100%"
                label="Create workspace"
                isLoading={isPending}
              />
            </FormLayout>
          </form>
        </VStack>
      )}
    </AuthShell>
  );
}

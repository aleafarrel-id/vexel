import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { FormLayout } from "@astryxdesign/core/FormLayout";
import { Icon } from "@astryxdesign/core/Icon";
import { Link } from "@astryxdesign/core/Link";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useNavigate } from "@tanstack/react-router";
import { LoginRequestSchema } from "@vexel/shared";
import { type FormEvent, useState } from "react";
import { CheckCircleIcon, LockIcon, MailIcon } from "../../lib/icons";
import { useLogin } from "../../lib/queries/auth.queries";
import { useSystemStatus } from "../../lib/queries/system.queries";
import { useAppToast } from "../../lib/toast";
import { useRetryCountdown } from "../../lib/use-retry-countdown";
import { AuthShell } from "./AuthShell";

interface LoginFieldErrors {
  email?: string;
  password?: string;
}

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [dismissedServerError, setDismissedServerError] = useState(false);

  const navigate = useNavigate();
  const showToast = useAppToast();
  const { data: systemStatus } = useSystemStatus();
  const { mutate: login, isPending, isSuccess, error, reset: resetMutation } = useLogin();

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDismissedServerError(false);

    const parsed = LoginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      setFieldErrors({
        email: flat.email?.[0],
        password: flat.password?.[0],
      });
      return;
    }

    setFieldErrors({});
    login(parsed.data, {
      onSuccess: () => {
        showToast({
          title: "Welcome back",
          description: "Signed in to your workspace.",
          uniqueID: "auth-login-ok",
        });
        void navigate({ to: "/drive", replace: true });
      },
    });
  };

  const registrationMode = systemStatus?.registrationMode ?? "CLOSED";
  const cooldown = useRetryCountdown(error);
  const serverError = !dismissedServerError
    ? error
      ? cooldown.formatBannerMessage(error.message)
      : undefined
    : undefined;

  return (
    <AuthShell title="Welcome back" subtitle="Sign in to access your files and shared folders.">
      {isSuccess ? (
        <EmptyState
          isCompact
          headingLevel={2}
          title="You're signed in"
          description="Opening your workspace…"
          icon={<Icon icon={CheckCircleIcon} size="lg" color="accent" />}
        />
      ) : (
        <VStack gap={5} width="100%">
          {serverError ? (
            <Banner
              status="error"
              title="Could not sign in"
              description={serverError}
              isDismissable
              dismissLabel="Dismiss message"
              onDismiss={() => setDismissedServerError(true)}
            />
          ) : null}

          <form noValidate onSubmit={handleSubmit}>
            <FormLayout>
              <TextInput
                label="Email address"
                type="email"
                inputMode="email"
                autoComplete="email"
                hasSpellCheck={false}
                autoCapitalize="none"
                enterKeyHint="next"
                startIcon={MailIcon}
                placeholder="you@example.com"
                value={email}
                onChange={(value) => {
                  setEmail(value);
                  if (fieldErrors.email) {
                    setFieldErrors((prev) => ({ ...prev, email: undefined }));
                  }
                  if (error) resetMutation();
                }}
                size="lg"
                hasAutoFocus
                status={
                  fieldErrors.email ? { type: "error", message: fieldErrors.email } : undefined
                }
              />

              <VStack gap={2} width="100%">
                <TextInput
                  label="Password"
                  type="password"
                  autoComplete="current-password"
                  enterKeyHint="go"
                  startIcon={LockIcon}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(value) => {
                    setPassword(value);
                    if (fieldErrors.password) {
                      setFieldErrors((prev) => ({ ...prev, password: undefined }));
                    }
                    if (error) resetMutation();
                  }}
                  size="lg"
                  status={
                    fieldErrors.password
                      ? { type: "error", message: fieldErrors.password }
                      : undefined
                  }
                />
                <HStack hAlign="end">
                  <Link href="/reset-password" type="supporting" size="sm" color="secondary">
                    Forgot password?
                  </Link>
                </HStack>
              </VStack>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                width="100%"
                label={
                  cooldown.isCoolingDown ? `Try again in ${cooldown.formattedRemaining}` : "Sign in"
                }
                isLoading={isPending}
                isDisabled={cooldown.isCoolingDown}
              />
            </FormLayout>
          </form>

          <Divider />

          {registrationMode === "CLOSED" ? (
            <Text type="supporting" color="secondary" justify="center">
              Accounts on this server are managed by your administrator.
            </Text>
          ) : (
            <HStack hAlign="center" vAlign="center" gap={1.5} wrap="wrap">
              <Text type="supporting" color="secondary">
                {registrationMode === "INVITE_ONLY"
                  ? "Have an invitation code?"
                  : "Don't have an account?"}
              </Text>
              <Link href="/register" type="supporting">
                Create account
              </Link>
            </HStack>
          )}
        </VStack>
      )}
    </AuthShell>
  );
}

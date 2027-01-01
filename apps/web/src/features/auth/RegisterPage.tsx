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
import { useNavigate, useSearch } from "@tanstack/react-router";
import { RegisterRequestSchema } from "@vexel/shared";
import { type FormEvent, useEffect, useState } from "react";
import {
  CheckCircleIcon,
  KeyIcon,
  LockIcon,
  MailIcon,
  ShieldIcon,
  UserIcon,
} from "../../lib/icons";
import { useRegister } from "../../lib/queries/auth.queries";
import { useSystemStatus } from "../../lib/queries/system.queries";
import { useAppToast } from "../../lib/toast";
import { useRetryCountdown } from "../../lib/use-retry-countdown";
import { AuthShell } from "./AuthShell";

interface RegisterFieldErrors {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
  inviteToken?: string;
}

export function RegisterPage() {
  const search = useSearch({ strict: false }) as Record<string, string | undefined>;
  const inviteParam = search.invite ?? "";

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [inviteToken, setInviteToken] = useState(inviteParam);
  const [hadUrlInvite, setHadUrlInvite] = useState(() => inviteParam.length > 0);
  const [fieldErrors, setFieldErrors] = useState<RegisterFieldErrors>({});

  const navigate = useNavigate();

  useEffect(() => {
    if (inviteParam) {
      setInviteToken(inviteParam);
      setHadUrlInvite(true);
      // Strip one-time invite token from browser address bar & history while preserving TanStack state
      if (typeof window !== "undefined" && window.location.search.includes("invite=")) {
        void navigate({ to: "/register", search: {}, replace: true });
      }
    }
  }, [inviteParam, navigate]);

  const showToast = useAppToast();
  const { data: systemStatus } = useSystemStatus();
  const { mutate: register, isPending, isSuccess, error, reset: resetMutation } = useRegister();
  const cooldown = useRetryCountdown(error);

  const registrationMode = systemStatus?.registrationMode ?? "OPEN";
  const isInviteRequired = registrationMode === "INVITE_ONLY";
  const showInviteField = isInviteRequired || hadUrlInvite;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const trimmedInvite = inviteToken.trim();
    const parsed = RegisterRequestSchema.safeParse({
      name,
      email,
      password,
      ...(trimmedInvite.length > 0 ? { inviteToken: trimmedInvite } : {}),
    });

    const nextErrors: RegisterFieldErrors = {};
    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      nextErrors.name = flat.name?.[0];
      nextErrors.email = flat.email?.[0];
      nextErrors.password = flat.password?.[0];
      nextErrors.inviteToken = flat.inviteToken?.[0];
    }

    if (isInviteRequired && trimmedInvite.length === 0) {
      nextErrors.inviteToken = "An invitation code is required to register.";
    }

    if (confirmPassword !== password) {
      nextErrors.confirmPassword = "Passwords do not match.";
    }

    if (
      !parsed.success ||
      nextErrors.confirmPassword !== undefined ||
      nextErrors.inviteToken !== undefined
    ) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    register(parsed.data, {
      onSuccess: () => {
        showToast({
          title: "Account created",
          description: "Welcome to Vexel.",
          uniqueID: "auth-register-ok",
        });
        void navigate({ to: "/drive", replace: true });
      },
    });
  };

  if (registrationMode === "CLOSED") {
    return (
      <AuthShell
        title="Registration is closed"
        subtitle="Account creation requires an invitation from an administrator."
      >
        <VStack gap={4} width="100%">
          <EmptyState
            isCompact
            headingLevel={2}
            title="Self-registration is turned off"
            description="Contact your workspace administrator to request access."
            icon={<Icon icon={ShieldIcon} size="lg" color="secondary" />}
            actions={<Button href="/login" variant="primary" label="Back to sign in" />}
          />
        </VStack>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Create an account"
      subtitle="Set up your personal space to store and share files."
      cardPadding={6}
    >
      {isSuccess ? (
        <EmptyState
          isCompact
          headingLevel={2}
          title="Account created"
          description="Opening your workspace…"
          icon={<Icon icon={CheckCircleIcon} size="lg" color="accent" />}
        />
      ) : (
        <VStack gap={5} width="100%">
          {error ? (
            <Banner
              status="error"
              title="Could not create account"
              description={cooldown.formatBannerMessage(error.message)}
            />
          ) : null}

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
                hasAutoFocus={!isInviteRequired || inviteParam.length > 0}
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
                startIcon={LockIcon}
                placeholder="Create a password"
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
                enterKeyHint={showInviteField ? "next" : "done"}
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

              {showInviteField ? (
                <TextInput
                  label="Invitation code"
                  type="text"
                  hasSpellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  enterKeyHint="done"
                  startIcon={KeyIcon}
                  placeholder="Paste your invitation code"
                  value={inviteToken}
                  onChange={(value) => {
                    setInviteToken(value);
                    if (fieldErrors.inviteToken) {
                      setFieldErrors((prev) => ({ ...prev, inviteToken: undefined }));
                    }
                    if (error) resetMutation();
                  }}
                  size="lg"
                  isRequired={isInviteRequired}
                  status={
                    fieldErrors.inviteToken
                      ? { type: "error", message: fieldErrors.inviteToken }
                      : undefined
                  }
                />
              ) : null}

              <Button
                type="submit"
                variant="primary"
                size="lg"
                width="100%"
                label={
                  cooldown.isCoolingDown
                    ? `Try again in ${cooldown.formattedRemaining}`
                    : "Create account"
                }
                isLoading={isPending}
                isDisabled={cooldown.isCoolingDown}
              />
            </FormLayout>
          </form>

          <Divider />

          <HStack hAlign="center" vAlign="center" gap={1.5} wrap="wrap">
            <Text type="supporting" color="secondary">
              Already have an account?
            </Text>
            <Link href="/login" type="supporting">
              Sign in
            </Link>
          </HStack>
        </VStack>
      )}
    </AuthShell>
  );
}

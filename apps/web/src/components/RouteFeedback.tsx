import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { AuthShell } from "../features/auth/AuthShell";
import { ApiClientError } from "../lib/api-client";
import { ErrorCircleIcon } from "../lib/icons";
import { EmptyIllustration } from "./EmptyIllustration";

export function RoutePendingFallback() {
  return (
    <Center axis="both" minHeight="100dvh" width="100%">
      <img
        src="/vexel-logo.svg"
        alt=""
        role="img"
        aria-label="Loading Vexel workspace"
        width={64}
        height={64}
        data-vexel-logo-pulse=""
      />
    </Center>
  );
}

export function RouteNotFoundPage() {
  return (
    <AuthShell title="Page not found" subtitle="The page you requested does not exist or moved.">
      <EmptyState
        isCompact
        headingLevel={2}
        title="Nothing at this address"
        description="Return to the main workspace to continue."
        icon={<EmptyIllustration src="/not-found-empty-state.svg" size={140} />}
        actions={<Button href="/" variant="primary" label="Go to workspace" />}
      />
    </AuthShell>
  );
}

function isConnectionError(error: unknown): boolean {
  if (error instanceof ApiClientError) return true;
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
    return true;
  }
  return false;
}

export function RouteErrorFallback({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const isNetworkOrApi = isConnectionError(error);

  const shellTitle = isNetworkOrApi ? "Connection issue" : "Something went wrong";
  const shellSubtitle = isNetworkOrApi
    ? "We could not reach the workspace server right now."
    : "An unexpected display error interrupted this page.";

  const description =
    error instanceof ApiClientError && error.message.trim().length > 0
      ? error.message
      : isNetworkOrApi
        ? "The workspace server did not respond. Check your connection and try again."
        : "Reload the page to restore your workspace cleanly.";

  return (
    <AuthShell title={shellTitle} subtitle={shellSubtitle}>
      <EmptyState
        isCompact
        headingLevel={2}
        title={isNetworkOrApi ? "Unable to load" : "Unable to display page"}
        description={description}
        icon={<Icon icon={ErrorCircleIcon} size="lg" color="error" />}
        actions={
          isNetworkOrApi ? (
            <Button
              variant="primary"
              label="Try again"
              onClick={() => {
                reset();
                void router.invalidate();
              }}
            />
          ) : (
            <Button
              variant="primary"
              label="Reload page"
              onClick={() => {
                window.location.reload();
              }}
            />
          )
        }
      />
    </AuthShell>
  );
}

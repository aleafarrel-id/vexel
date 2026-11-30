import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { useRouter } from "@tanstack/react-router";
import { AuthShell } from "../features/auth/AuthShell";
import { ShieldIcon } from "../lib/icons";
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

export function RouteErrorFallback({ error }: { readonly error: unknown }) {
  const router = useRouter();
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "The workspace server did not respond. Check your connection and try again.";

  return (
    <AuthShell title="Connection issue" subtitle="We could not load this page right now.">
      <EmptyState
        isCompact
        headingLevel={2}
        title="Unable to load"
        description={message}
        icon={<Icon icon={ShieldIcon} size="lg" color="error" />}
        actions={
          <Button
            variant="primary"
            label="Try again"
            onClick={() => {
              void router.invalidate();
            }}
          />
        }
      />
    </AuthShell>
  );
}

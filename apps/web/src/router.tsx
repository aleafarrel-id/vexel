import {
  type ErrorComponentProps,
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import { UUID_V7_REGEX } from "@vexel/shared/core";
import { Suspense, lazy } from "react";
import { RoutePendingFallback } from "./components/RoutePendingFallback";
import { loadDriveDndRuntimeIfDesktop } from "./features/drive/browser/drive-dnd-loader";
import { loadDriveSidebarIfDesktop } from "./features/drive/layout/drive-sidebar-loader";
import { meQueryOptions } from "./lib/queries/auth.queries";
import { infiniteNodesListOptions } from "./lib/queries/nodes.queries";
import { systemStatusOptions, systemStorageOptions } from "./lib/queries/system.queries";
import { queryClient } from "./lib/query-client";
import { useViewStore } from "./stores/view.store";

const LazyRouteNotFoundPage = lazy(() =>
  import("./components/RouteFeedback").then((mod) => ({ default: mod.RouteNotFoundPage })),
);
const LazyRouteErrorFallback = lazy(() =>
  import("./components/RouteFeedback").then((mod) => ({ default: mod.RouteErrorFallback })),
);

function RouteNotFoundBoundary() {
  return (
    <Suspense fallback={<RoutePendingFallback />}>
      <LazyRouteNotFoundPage />
    </Suspense>
  );
}

function RouteErrorBoundary(props: ErrorComponentProps) {
  return (
    <Suspense fallback={<RoutePendingFallback />}>
      <LazyRouteErrorFallback {...props} />
    </Suspense>
  );
}

const rootRoute = createRootRoute({
  component: Outlet,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: async () => {
    const [status, user] = await Promise.all([
      queryClient.ensureQueryData(systemStatusOptions),
      queryClient.ensureQueryData(meQueryOptions).catch(() => null),
    ]);
    if (status.needsSetup) {
      throw redirect({ to: "/setup", replace: true });
    }
    if (user) {
      throw redirect({ to: "/drive", replace: true });
    }
    throw redirect({ to: "/login", replace: true });
  },
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(systemStatusOptions);
    if (!status.needsSetup) {
      const user = await queryClient.ensureQueryData(meQueryOptions).catch(() => null);
      throw redirect({ to: user ? "/drive" : "/login", replace: true });
    }
  },
  component: lazyRouteComponent(() => import("./features/auth/SetupPage"), "SetupPage"),
});

async function redirectIfSetupNeededOrSignedIn() {
  const [status, user] = await Promise.all([
    queryClient.ensureQueryData(systemStatusOptions),
    queryClient.ensureQueryData(meQueryOptions).catch(() => null),
  ]);
  if (status.needsSetup) {
    throw redirect({ to: "/setup", replace: true });
  }
  if (user) {
    throw redirect({ to: "/drive", replace: true });
  }
}

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  beforeLoad: redirectIfSetupNeededOrSignedIn,
  component: lazyRouteComponent(() => import("./features/auth/LoginPage"), "LoginPage"),
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/register",
  validateSearch: (search: Record<string, unknown>): { invite?: string } => ({
    invite:
      typeof search.invite === "string" && search.invite.length > 0 ? search.invite : undefined,
  }),
  beforeLoad: redirectIfSetupNeededOrSignedIn,
  component: lazyRouteComponent(() => import("./features/auth/RegisterPage"), "RegisterPage"),
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  validateSearch: (search: Record<string, unknown>): { token?: string } => ({
    token: typeof search.token === "string" && search.token.length > 0 ? search.token : undefined,
  }),
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(systemStatusOptions);
    if (status.needsSetup) {
      throw redirect({ to: "/setup", replace: true });
    }
  },
  component: lazyRouteComponent(
    () => import("./features/auth/ResetPasswordPage"),
    "ResetPasswordPage",
  ),
});

const DRIVE_TABS = new Set(["my-files", "starred", "shared", "trash"] as const);
export type DriveTabParam = "my-files" | "starred" | "shared" | "trash";

export interface DriveRouteSearch {
  readonly tab?: DriveTabParam | undefined;
  readonly folder?: string | undefined;
  readonly preview?: string | undefined;
}

const driveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/drive",
  validateSearch: (search: Record<string, unknown>): DriveRouteSearch => {
    const rawTab = typeof search.tab === "string" ? search.tab : undefined;
    const tab =
      rawTab && DRIVE_TABS.has(rawTab as DriveTabParam) ? (rawTab as DriveTabParam) : undefined;
    const rawFolder = typeof search.folder === "string" ? search.folder : undefined;
    const folder =
      rawFolder && UUID_V7_REGEX.test(rawFolder) && (!tab || tab === "my-files")
        ? rawFolder
        : undefined;
    const rawPreview = typeof search.preview === "string" ? search.preview : undefined;
    const preview = rawPreview && UUID_V7_REGEX.test(rawPreview) ? rawPreview : undefined;
    return {
      ...(tab && tab !== "my-files" ? { tab } : {}),
      ...(folder ? { folder } : {}),
      ...(preview ? { preview } : {}),
    };
  },
  beforeLoad: async () => {
    const [status, user] = await Promise.all([
      queryClient.ensureQueryData(systemStatusOptions),
      queryClient.ensureQueryData(meQueryOptions).catch(() => null),
    ]);
    if (status.needsSetup) {
      throw redirect({ to: "/setup", replace: true });
    }
    if (!user) {
      throw redirect({ to: "/login", replace: true });
    }
    return { user };
  },
  loaderDeps: ({ search }) => ({
    tab: search.tab ?? "my-files",
    folder: search.folder,
  }),
  loader: ({ context, deps }) => {
    // Prefetch workspace data in parallel with DriveWorkspaceShell chunk loading to eliminate waterfalls.
    if (deps.tab !== "shared") {
      const { sortBy, sortDir } = useViewStore.getState();
      void queryClient.prefetchInfiniteQuery(
        infiniteNodesListOptions({
          parentId: deps.tab === "my-files" ? deps.folder : undefined,
          sortBy,
          sortDir,
          starred: deps.tab === "starred" ? true : undefined,
          trashed: deps.tab === "trash" ? true : undefined,
        }),
      );
    }
    if (context.user.storageQuota < 0) {
      void queryClient.prefetchQuery(systemStorageOptions);
    }
  },
  component: lazyRouteComponent(async () => {
    const [mod] = await Promise.all([
      import("./features/drive/DriveWorkspaceShell"),
      loadDriveSidebarIfDesktop(),
      loadDriveDndRuntimeIfDesktop(),
    ]);
    return mod;
  }, "DriveWorkspaceShell"),
});

export interface PublicShareRouteSearch {
  readonly folder?: string | undefined;
  readonly preview?: string | undefined;
}

const publicShareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/$token",
  validateSearch: (search: Record<string, unknown>): PublicShareRouteSearch => {
    const rawFolder = typeof search.folder === "string" ? search.folder : undefined;
    const folder = rawFolder && UUID_V7_REGEX.test(rawFolder) ? rawFolder : undefined;
    const rawPreview = typeof search.preview === "string" ? search.preview : undefined;
    const preview = rawPreview && UUID_V7_REGEX.test(rawPreview) ? rawPreview : undefined;
    return {
      ...(folder ? { folder } : {}),
      ...(preview ? { preview } : {}),
    };
  },
  component: lazyRouteComponent(
    () => import("./features/public-share/PublicSharePage"),
    "PublicSharePage",
  ),
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  setupRoute,
  loginRoute,
  registerRoute,
  resetPasswordRoute,
  driveRoute,
  publicShareRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: RoutePendingFallback,
  defaultNotFoundComponent: RouteNotFoundBoundary,
  defaultErrorComponent: RouteErrorBoundary,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface HistoryState {
    readonly vexelPreviewPushed?: boolean | undefined;
    readonly vexelTabOrigin?: "my-files-root" | "my-files-folder" | undefined;
    readonly vexelExitSentinel?: boolean | undefined;
    readonly vexelExitArmed?: boolean | undefined;
  }
}

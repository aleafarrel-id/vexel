import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import {
  RouteErrorFallback,
  RouteNotFoundPage,
  RoutePendingFallback,
} from "./components/RouteFeedback";
import { meQueryOptions } from "./lib/queries/auth.queries";
import { systemStatusOptions } from "./lib/queries/system.queries";
import { queryClient } from "./lib/query-client";

const rootRoute = createRootRoute({
  component: Outlet,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(systemStatusOptions);
    if (status.needsSetup) {
      throw redirect({ to: "/setup", replace: true });
    }

    const user = await queryClient.ensureQueryData(meQueryOptions).catch(() => null);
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
  const status = await queryClient.ensureQueryData(systemStatusOptions);
  if (status.needsSetup) {
    throw redirect({ to: "/setup", replace: true });
  }
  const user = await queryClient.ensureQueryData(meQueryOptions).catch(() => null);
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

const driveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/drive",
  beforeLoad: async () => {
    const status = await queryClient.ensureQueryData(systemStatusOptions);
    if (status.needsSetup) {
      throw redirect({ to: "/setup", replace: true });
    }
    const user = await queryClient.ensureQueryData(meQueryOptions).catch(() => null);
    if (!user) {
      throw redirect({ to: "/login", replace: true });
    }
  },
  component: lazyRouteComponent(
    () => import("./features/drive/DriveWorkspaceShell"),
    "DriveWorkspaceShell",
  ),
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  setupRoute,
  loginRoute,
  registerRoute,
  resetPasswordRoute,
  driveRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: RoutePendingFallback,
  defaultNotFoundComponent: RouteNotFoundPage,
  defaultErrorComponent: RouteErrorFallback,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

import { type HistoryState, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DriveDestinationId } from "../features/drive/layout/drive-destinations";

export type DriveTabOrigin = "my-files-root" | "my-files-folder";

export type DriveTabNavigationPlan =
  | { readonly kind: "noop" }
  | { readonly kind: "pop" }
  | {
      readonly kind: "push";
      readonly search: { readonly tab?: Exclude<DriveDestinationId, "my-files"> };
      readonly state?: { readonly vexelTabOrigin?: DriveTabOrigin | undefined } | undefined;
    }
  | {
      readonly kind: "replace";
      readonly search: { readonly tab?: Exclude<DriveDestinationId, "my-files"> };
      readonly state?: { readonly vexelTabOrigin?: DriveTabOrigin | undefined } | undefined;
    };

/**
 * Returns true only when the active `?preview=` entry was pushed in-app AND
 * TanStack Router has a prior in-app entry to pop back to. Cold-loaded deep links
 * (`?preview=...` from external referrers or fresh tabs) return false so closing
 * falls back to `replace: true` without ejecting the user from Vexel.
 */
export function canPopPreviewEntry(
  state: Pick<HistoryState, "vexelPreviewPushed"> | null | undefined,
  canGoBack: boolean,
): boolean {
  return Boolean(state?.vexelPreviewPushed && canGoBack);
}

/**
 * Implements Home-Rooted Single-Top Secondary Tabs (matching Google Drive / Material 3):
 * - `my-files` is Home.
 * - `my-files` -> secondary tab (`starred` / `shared` / `trash`): PUSH with `vexelTabOrigin`
 *   so hardware Back always returns to `My Files` (or the folder the user left).
 * - secondary -> another secondary tab: REPLACE in place (preserving `vexelTabOrigin`)
 *   so tapping across tabs never builds "tab tennis" Back history.
 * - secondary -> `my-files`: POP when originating from `my-files-root` (so Back at Home
 *   never bounces back into `Starred`), otherwise REPLACE cleanly to `/drive`.
 */
export function resolveDriveTabNavigation(params: {
  readonly currentTab: DriveDestinationId;
  readonly nextTab: DriveDestinationId;
  readonly currentFolderId: string | null;
  readonly isSearchActive: boolean;
  readonly tabOrigin: DriveTabOrigin | undefined;
  readonly canGoBack: boolean;
}): DriveTabNavigationPlan {
  const { currentTab, nextTab, currentFolderId, isSearchActive, tabOrigin, canGoBack } = params;

  if (nextTab === currentTab) {
    // Tapping "My Files" while nested in a subfolder returns to My Files root.
    // Local search state is cleared in place without pushing a duplicate `/drive` entry.
    if (nextTab === "my-files" && currentFolderId !== null) {
      return { kind: "push", search: {} };
    }
    return { kind: "noop" };
  }

  if (nextTab === "my-files") {
    if (tabOrigin === "my-files-root" && canGoBack) {
      return { kind: "pop" };
    }
    return { kind: "replace", search: {} };
  }

  if (currentTab === "my-files") {
    const origin: DriveTabOrigin = currentFolderId ? "my-files-folder" : "my-files-root";
    return {
      kind: "push",
      search: { tab: nextTab },
      state: { vexelTabOrigin: origin },
    };
  }

  // Secondary -> Secondary: replace in place and preserve origin so 1x Back still reaches Home.
  return {
    kind: "replace",
    search: { tab: nextTab },
    state: tabOrigin ? { vexelTabOrigin: tabOrigin } : undefined,
  };
}

let beforeUnloadSuppressedUntilMs = 0;

/**
 * Temporarily suppresses `UploadQueueCard`'s native `beforeunload` prompt after the user
 * explicitly confirms "Leave anyway" inside Vexel's own exit confirmation dialog.
 */
export function suppressTransferBeforeUnload(durationMs = 3_000): void {
  beforeUnloadSuppressedUntilMs = Date.now() + Math.max(500, durationMs);
}

export function isTransferBeforeUnloadSuppressed(now = Date.now()): boolean {
  return now < beforeUnloadSuppressedUntilMs;
}

/**
 * Returns true only when `window.history.back()` at index 0 can actually leave Vexel
 * to a prior page (false in fresh tabs, `target="_blank"` launches, and standalone PWAs).
 */
export function canNavigateBackOutOfApp(historyLength: number, isStandalonePwa: boolean): boolean {
  return historyLength > 1 && !isStandalonePwa;
}

/**
 * Determines whether a history state transition should open the custom in-app
 * "Leave Vexel?" exit confirmation dialog (only when popping back from an armed
 * root entry onto the sentinel entry while still at My Files root).
 */
export function shouldPromptExitOnBack(params: {
  readonly enabled: boolean;
  readonly isAtRoot: boolean;
  readonly wasArmed: boolean;
  readonly isArming: boolean;
  readonly isSentinelState: boolean;
  readonly isBypassed: boolean;
}): boolean {
  return (
    params.enabled &&
    params.isAtRoot &&
    params.wasArmed &&
    !params.isArming &&
    params.isSentinelState &&
    !params.isBypassed
  );
}

/**
 * Arms a single TanStack-Router-native history sentinel at `My Files` root on mobile/touch
 * devices so pressing device Back when about to leave Vexel opens a custom in-app
 * confirmation dialog instead of exiting immediately.
 */
export function useMobileExitGuard(params: {
  readonly enabled: boolean;
  readonly isAtRoot: boolean;
  readonly onToastPressBackAgain?: (() => void) | undefined;
  readonly onBeforeConfirmedLeave?: (() => void) | undefined;
}) {
  const { enabled, isAtRoot, onToastPressBackAgain, onBeforeConfirmedLeave } = params;
  const router = useRouter();
  const navigate = useNavigate();
  const { resolvedState, isPending } = useRouterState({
    select: (s) => ({
      resolvedState: s.resolvedLocation?.state ?? s.location.state,
      isPending: s.status !== "idle",
    }),
  });

  const [isExitConfirmOpen, setIsExitConfirmOpen] = useState(false);
  const wasArmedRef = useRef(false);
  const isArmingRef = useRef(false);
  const isPromptingRef = useRef(false);
  const isBypassedRef = useRef(false);
  const isAtRootRef = useRef(isAtRoot);
  isAtRootRef.current = isAtRoot;
  const onToastRef = useRef(onToastPressBackAgain);
  onToastRef.current = onToastPressBackAgain;
  const onBeforeLeaveRef = useRef(onBeforeConfirmedLeave);
  onBeforeLeaveRef.current = onBeforeConfirmedLeave;

  // Snapshot before arming pushes any sentinel entry: distinguishes real prior-page history
  // from fresh tabs / CasaOS new-tab launches / standalone PWAs where `history.back()` is a no-op.
  const canExitViaHistoryRef = useRef<boolean | null>(null);
  if (canExitViaHistoryRef.current === null && typeof window !== "undefined") {
    const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches ?? false;
    canExitViaHistoryRef.current = canNavigateBackOutOfApp(window.history.length, isStandalone);
  }

  const isSentinel = Boolean(resolvedState?.vexelExitSentinel);
  const isArmed = Boolean(resolvedState?.vexelExitArmed);

  const isStillAtCleanDriveRoot = useCallback(() => {
    if (!isAtRootRef.current) return false;
    const loc = router.state.location;
    return loc.pathname === "/drive" && (!loc.searchStr || loc.searchStr === "?");
  }, [router]);

  const armGuard = useCallback(() => {
    if (
      !enabled ||
      !isAtRootRef.current ||
      isArmingRef.current ||
      isBypassedRef.current ||
      router.state.status !== "idle" ||
      router.history.canGoBack() ||
      !isStillAtCleanDriveRoot()
    ) {
      return;
    }
    isArmingRef.current = true;
    const alreadySentinel = Boolean(router.state.location.state?.vexelExitSentinel);
    const ensureSentinel = alreadySentinel
      ? Promise.resolve()
      : navigate({
          to: "/drive",
          search: {},
          state: { vexelExitSentinel: true },
          replace: true,
          resetScroll: false,
        });

    void ensureSentinel
      .then(() => {
        router.history.flush();
        if (!isStillAtCleanDriveRoot() || isBypassedRef.current) return;
        return navigate({
          to: "/drive",
          search: {},
          state: { vexelExitArmed: true },
          resetScroll: false,
        });
      })
      .then(() => {
        if (isStillAtCleanDriveRoot() && !isBypassedRef.current) {
          wasArmedRef.current = true;
        }
      })
      .catch(() => undefined)
      .finally(() => {
        isArmingRef.current = false;
      });
  }, [enabled, isStillAtCleanDriveRoot, navigate, router]);

  // Reset bypass flag when returning via browser Forward (BFCache `pageshow`).
  useEffect(() => {
    if (!enabled) return;
    const onPageShow = () => {
      isBypassedRef.current = false;
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [enabled]);

  // Track armed state and detect Back onto the sentinel entry (only when router is idle).
  useEffect(() => {
    if (!enabled) {
      isPromptingRef.current = false;
      setIsExitConfirmOpen(false);
      wasArmedRef.current = false;
      return;
    }

    if (isPending) {
      return;
    }

    if (isArmed) {
      wasArmedRef.current = true;
      isPromptingRef.current = false;
      isBypassedRef.current = false;
      setIsExitConfirmOpen(false);
      return;
    }

    if (
      shouldPromptExitOnBack({
        enabled,
        isAtRoot,
        wasArmed: wasArmedRef.current,
        isArming: isArmingRef.current,
        isSentinelState: isSentinel,
        isBypassed: isBypassedRef.current,
      })
    ) {
      wasArmedRef.current = false;
      isPromptingRef.current = true;
      if (canExitViaHistoryRef.current) {
        setIsExitConfirmOpen(true);
        return;
      }
      // Fresh tab / standalone PWA: show calm non-modal toast and leave browser at index 0
      // so a second native Back exits the tab/PWA cleanly instead of a dead "Leave" button.
      onToastRef.current?.();
      const rearmTimer = window.setTimeout(() => {
        isPromptingRef.current = false;
        if (isStillAtCleanDriveRoot() && !isBypassedRef.current && !wasArmedRef.current) {
          armGuard();
        }
      }, 2_500);
      return () => {
        window.clearTimeout(rearmTimer);
      };
    }

    // Clear stale armed flag when settling off root so later state changes cannot retroactively prompt.
    if (!isAtRoot) {
      wasArmedRef.current = false;
      isPromptingRef.current = false;
      setIsExitConfirmOpen(false);
    }
  }, [armGuard, enabled, isArmed, isAtRoot, isPending, isSentinel, isStillAtCleanDriveRoot]);

  // Arm the guard ONLY at genuine entry root (`!canGoBack()`) so returning to My Files via
  // breadcrumb or tab never stacks a duplicate `[sentinel, armed]` pair over in-app history.
  useEffect(() => {
    if (
      !enabled ||
      !isAtRoot ||
      isPending ||
      isArmed ||
      isExitConfirmOpen ||
      isPromptingRef.current ||
      wasArmedRef.current ||
      isBypassedRef.current ||
      router.history.canGoBack()
    ) {
      return;
    }
    const userActivation = (
      navigator as Navigator & { readonly userActivation?: { readonly hasBeenActive?: boolean } }
    ).userActivation;
    if (userActivation?.hasBeenActive) {
      armGuard();
      return;
    }
    let timer: number | null = null;
    const onFirstInteraction = () => {
      timer = window.setTimeout(() => {
        timer = null;
        armGuard();
      }, 0);
    };
    window.addEventListener("click", onFirstInteraction, {
      capture: true,
      once: true,
      passive: true,
    });
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("click", onFirstInteraction, { capture: true });
    };
  }, [armGuard, enabled, isArmed, isAtRoot, isExitConfirmOpen, isPending, router]);

  const handleStayInApp = useCallback(() => {
    isPromptingRef.current = false;
    setIsExitConfirmOpen(false);
    if (!enabled || !isAtRootRef.current || isArmingRef.current) return;
    if (router.state.location.state?.vexelExitSentinel) {
      // Step forward back onto the existing `[1: vexelExitArmed]` entry to preserve Forward history.
      router.history.flush();
      router.history.forward();
      return;
    }
    armGuard();
  }, [armGuard, enabled, router]);

  const handleConfirmLeave = useCallback(() => {
    isPromptingRef.current = false;
    isBypassedRef.current = true;
    wasArmedRef.current = false;
    setIsExitConfirmOpen(false);
    suppressTransferBeforeUnload();
    onBeforeLeaveRef.current?.();
    router.history.flush();
    window.history.back();
  }, [router]);

  const bypassExitGuard = useCallback(() => {
    isPromptingRef.current = false;
    isBypassedRef.current = true;
    wasArmedRef.current = false;
    setIsExitConfirmOpen(false);
  }, []);

  return {
    isExitConfirmOpen,
    handleStayInApp,
    handleConfirmLeave,
    bypassExitGuard,
  };
}

/**
 * Safely pops the current TanStack Router history entry at most once per entry key,
 * flushing any queued microtask history actions before invoking `router.history.back()`.
 * Prevents rapid double-taps on Close/Back buttons from double-popping parent folders.
 */
export function useSafeHistoryBack() {
  const router = useRouter();
  const location = useRouterState({ select: (s) => s.location });
  const closingEntryKeyRef = useRef<string | null>(null);

  const currentEntryKey =
    (location.state as { __TSR_key?: string; key?: string } | undefined)?.__TSR_key ??
    (location.state as { key?: string } | undefined)?.key ??
    location.href;

  useEffect(() => {
    if (closingEntryKeyRef.current && closingEntryKeyRef.current !== currentEntryKey) {
      closingEntryKeyRef.current = null;
    }
  }, [currentEntryKey]);

  const popCurrentEntry = useCallback((): boolean => {
    if (closingEntryKeyRef.current === currentEntryKey) {
      return false;
    }
    closingEntryKeyRef.current = currentEntryKey;
    router.history.flush();
    router.history.back();
    return true;
  }, [currentEntryKey, router]);

  return {
    locationState: location.state,
    canGoBack: router.history.canGoBack(),
    popCurrentEntry,
  };
}

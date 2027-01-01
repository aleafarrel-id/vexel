import { Icon } from "@astryxdesign/core/Icon";
import { Spinner } from "@astryxdesign/core/Spinner";
import { VStack } from "@astryxdesign/core/Stack";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { RotateRightIcon } from "../lib/icons";

export const PTR_TRIGGER_PX = 64;
export const PTR_MAX_PULL_PX = 104;
export const PTR_REFRESHING_HOLD_PX = 18;
const PTR_HIDDEN_Y_PX = -56;
const PTR_DEADZONE_PX = 8;
const PTR_MIN_REFRESH_MS = 400;

export type PullToRefreshPhase = "idle" | "pulling" | "ready" | "refreshing";

/**
 * Computes damped rubber-band pull distance (in CSS pixels) from raw downward touch delta.
 * Monotonically increasing and asymptotically bounded by `PTR_MAX_PULL_PX`.
 */
export function computePullDistance(rawDeltaY: number): number {
  if (!Number.isFinite(rawDeltaY) || rawDeltaY <= 0) return 0;
  return PTR_MAX_PULL_PX * (1 - Math.exp(-rawDeltaY / 150));
}

/**
 * Maps damped pull distance and refreshing state to the user-facing indicator phase.
 */
export function resolvePullPhase(pulledPx: number, isRefreshing: boolean): PullToRefreshPhase {
  if (isRefreshing) return "refreshing";
  if (pulledPx >= PTR_TRIGGER_PX) return "ready";
  if (pulledPx > 0) return "pulling";
  return "idle";
}

export interface PullToRefreshSurfaceProps {
  readonly isEnabled: boolean;
  readonly isRefreshing?: boolean | undefined;
  readonly onRefresh: () => Promise<unknown>;
  readonly children: ReactNode;
}

/**
 * Flutter `RefreshIndicator`-style mobile pull-to-refresh wrapper for Drive & Public Share views.
 * - Zero overhead on desktop (`isEnabled === false` attaches no touch listeners).
 * - Drops a circular floating indicator over the top of the list (the list itself stays stationary).
 * - Shows a rotating refresh icon while pulling and a clean Astryx `<Spinner>` (no text) while refreshing.
 */
export function PullToRefreshSurface({
  isEnabled,
  isRefreshing = false,
  onRefresh,
  children,
}: PullToRefreshSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const circleRef = useRef<HTMLDivElement | null>(null);
  const iconRef = useRef<HTMLDivElement | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const isRefreshingRef = useRef(isRefreshing);
  isRefreshingRef.current = isRefreshing;

  const [phase, setPhase] = useState<PullToRefreshPhase>("idle");
  const phaseRef = useRef<PullToRefreshPhase>("idle");

  useEffect(() => {
    if (!isEnabled) {
      phaseRef.current = "idle";
      setPhase("idle");
      return;
    }

    const hostEl = hostRef.current;
    if (!hostEl) return;

    let active = false;
    let pulling = false;
    let startX = 0;
    let startY = 0;
    let pulledPx = 0;
    let activeScrollEl: HTMLElement | null = null;
    let settling = false;
    let disposed = false;
    let resetTimer: number | null = null;

    const updatePhase = (next: PullToRefreshPhase) => {
      if (phaseRef.current !== next) {
        phaseRef.current = next;
        setPhase(next);
      }
    };

    const setCircleTransform = (
      yPx: number,
      scale: number,
      opacity: number,
      visible: boolean,
      animate: boolean,
    ) => {
      const circle = circleRef.current;
      if (!circle) return;
      circle.style.transition = animate
        ? "transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease-out"
        : "";
      circle.style.transform = `translate3d(-50%, ${yPx.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
      circle.style.opacity = opacity.toFixed(3);
      circle.style.visibility = visible ? "visible" : "hidden";
    };

    const applyPullVisuals = (offsetPx: number, animate: boolean) => {
      if (offsetPx <= 2) {
        setCircleTransform(PTR_HIDDEN_Y_PX, 0.75, 0, false, animate);
        return;
      }
      const progress = Math.min(1, offsetPx / PTR_TRIGGER_PX);
      const yPx = PTR_HIDDEN_Y_PX + offsetPx * 0.96;
      const scale = 0.78 + progress * 0.22;
      const opacity = Math.min(1, progress * 1.25);
      setCircleTransform(yPx, scale, opacity, true, animate);
      if (iconRef.current) {
        iconRef.current.style.transform = `rotate(${Math.round(progress * 270)}deg)`;
      }
    };

    const findScrollElement = (): HTMLElement =>
      hostEl.querySelector<HTMLElement>(
        "[data-vexel-table-scroll], [data-vexel-drive-tiles-scroll]",
      ) ?? hostEl;

    const handleTouchStart = (event: TouchEvent) => {
      if (
        settling ||
        isRefreshingRef.current ||
        event.touches.length !== 1 ||
        document.querySelector("dialog[open]")
      ) {
        active = false;
        if (pulling) {
          pulling = false;
          pulledPx = 0;
          applyPullVisuals(0, true);
          updatePhase("idle");
        }
        return;
      }
      const scrollEl = findScrollElement();
      if (scrollEl.scrollTop > 1) {
        active = false;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      active = true;
      pulling = false;
      pulledPx = 0;
      startX = touch.clientX;
      startY = touch.clientY;
      activeScrollEl = scrollEl;
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!active || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;

      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!pulling) {
        if (Math.abs(dx) < PTR_DEADZONE_PX && Math.abs(dy) < PTR_DEADZONE_PX) {
          return;
        }
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) || (activeScrollEl?.scrollTop ?? 0) > 1) {
          active = false;
          return;
        }
        pulling = true;
      }

      if (dy <= 0) {
        pulledPx = 0;
        applyPullVisuals(0, false);
        updatePhase("idle");
        return;
      }

      if (event.cancelable) {
        event.preventDefault();
      }
      pulledPx = computePullDistance(dy - PTR_DEADZONE_PX);
      applyPullVisuals(pulledPx, false);
      updatePhase(resolvePullPhase(pulledPx, false));
    };

    const finishGesture = () => {
      if (!active) return;
      active = false;
      if (!pulling) return;
      pulling = false;

      if (pulledPx >= PTR_TRIGGER_PX) {
        settling = true;
        updatePhase("refreshing");
        setCircleTransform(PTR_REFRESHING_HOLD_PX, 1, 1, true, true);
        const startedAt = Date.now();
        void Promise.resolve(onRefreshRef.current())
          .catch(() => undefined)
          .finally(() => {
            if (disposed) return;
            const elapsed = Date.now() - startedAt;
            const waitMs = Math.max(0, PTR_MIN_REFRESH_MS - elapsed);
            resetTimer = window.setTimeout(() => {
              resetTimer = null;
              if (disposed) return;
              // Flutter RefreshIndicator exit: shrink and fade out cleanly in place
              setCircleTransform(PTR_REFRESHING_HOLD_PX, 0.4, 0, true, true);
              resetTimer = window.setTimeout(() => {
                resetTimer = null;
                if (disposed) return;
                setCircleTransform(PTR_HIDDEN_Y_PX, 0.75, 0, false, false);
                updatePhase("idle");
                settling = false;
              }, 180);
            }, waitMs);
          });
      } else {
        pulledPx = 0;
        applyPullVisuals(0, true);
        updatePhase("idle");
      }
    };

    hostEl.addEventListener("touchstart", handleTouchStart, { passive: true });
    hostEl.addEventListener("touchmove", handleTouchMove, { passive: false });
    hostEl.addEventListener("touchend", finishGesture, { passive: true });
    hostEl.addEventListener("touchcancel", finishGesture, { passive: true });

    return () => {
      disposed = true;
      if (resetTimer !== null) {
        window.clearTimeout(resetTimer);
      }
      hostEl.removeEventListener("touchstart", handleTouchStart);
      hostEl.removeEventListener("touchmove", handleTouchMove);
      hostEl.removeEventListener("touchend", finishGesture);
      hostEl.removeEventListener("touchcancel", finishGesture);
    };
  }, [isEnabled]);

  if (!isEnabled) {
    return (
      <VStack data-vexel-drive-viewport="" gap={0} width="100%">
        {children}
      </VStack>
    );
  }

  return (
    <VStack ref={hostRef} data-vexel-drive-viewport="" data-vexel-ptr-host="" gap={0} width="100%">
      <VStack
        ref={circleRef}
        data-vexel-ptr-circle=""
        data-phase={phase}
        vAlign="center"
        hAlign="center"
        gap={0}
        aria-live="polite"
        aria-hidden={phase === "idle" || undefined}
      >
        {phase === "refreshing" ? (
          <Spinner size="md" aria-label="Refreshing" />
        ) : (
          <VStack ref={iconRef} data-vexel-ptr-icon="" gap={0} vAlign="center" hAlign="center">
            <Icon
              icon={RotateRightIcon}
              size="md"
              color={phase === "ready" ? "accent" : "secondary"}
            />
          </VStack>
        )}
      </VStack>
      {children}
    </VStack>
  );
}

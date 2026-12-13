import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type ToastContentRenderProps, useToast } from "@astryxdesign/core/Toast";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { CheckCircleIcon, CloseIcon, ErrorCircleIcon } from "../lib/icons";

export interface AppToastOptions {
  readonly title: string;
  readonly description?: string;
  readonly type?: "info" | "error";
  readonly uniqueID?: string;
  readonly isAutoHide?: boolean;
  readonly autoHideDuration?: number;
}

const DISMISS_DISTANCE_PX = 72;
const FLICK_VELOCITY_PX_MS = 0.45;

function SlidingToastContent({
  title,
  description,
  type,
  toast,
}: {
  readonly title: string;
  readonly description?: string;
  readonly type: "info" | "error";
  readonly toast: ToastContentRenderProps;
}) {
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startTime: number;
    currentDx: number;
    dragging: boolean;
  } | null>(null);

  const resetTransform = () => {
    const host = containerRef.current?.closest(".astryx-toast") as HTMLElement | null;
    if (!host) return;
    host.style.removeProperty("--_vexel-toast-drag-x");
    host.style.removeProperty("--_vexel-toast-drag-opacity");
    host.removeAttribute("data-dragging");
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, [role='button']")) return;

    const host = containerRef.current?.closest(".astryx-toast") as HTMLElement | null;
    if (!host) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startTime: e.timeStamp,
      currentDx: 0,
      dragging: false,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;

    const dx = e.clientX - state.startX;
    if (!state.dragging && Math.abs(dx) < 6) return;

    state.dragging = true;
    state.currentDx = dx;

    const host = containerRef.current?.closest(".astryx-toast") as HTMLElement | null;
    if (!host) return;

    host.setAttribute("data-dragging", "true");
    host.style.setProperty("--_vexel-toast-drag-x", `${dx}px`);
    const opacity = Math.max(0.25, 1 - Math.abs(dx) / 180);
    host.style.setProperty("--_vexel-toast-drag-opacity", String(opacity));
  };

  const finishDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    dragStateRef.current = null;

    if (!state.dragging) return;
    const dt = Math.max(e.timeStamp - state.startTime, 1);
    const velocity = Math.abs(state.currentDx) / dt;
    const shouldDismiss =
      Math.abs(state.currentDx) >= DISMISS_DISTANCE_PX || velocity >= FLICK_VELOCITY_PX_MS;

    if (shouldDismiss) {
      const host = containerRef.current?.closest(".astryx-toast") as HTMLElement | null;
      if (host) {
        const directionSign = state.currentDx >= 0 ? 1 : -1;
        host.removeAttribute("data-dragging");
        host.setAttribute("data-vexel-dismissing", "true");
        host.style.setProperty("--_vexel-toast-drag-x", `${directionSign * 360}px`);
        host.style.setProperty("--_vexel-toast-drag-opacity", "0");
      }
      toast.dismiss();
      return;
    }

    resetTransform();
  };

  const handleDismissClick = () => {
    const host = containerRef.current?.closest(".astryx-toast") as HTMLElement | null;
    if (host) {
      host.setAttribute("data-vexel-dismissing", "true");
      host.style.setProperty(
        "--_vexel-toast-drag-x",
        isPhoneViewport ? "0px" : "calc(100% + var(--spacing-6))",
      );
      host.style.setProperty("--_vexel-toast-drag-opacity", "0");
    }
    toast.dismiss();
  };

  useEffect(() => {
    const inner = containerRef.current;
    const row = inner?.closest("[data-toast-id]") as HTMLElement | null;
    const host = inner?.closest(".astryx-toast") as HTMLElement | null;
    if (!row || !host) return;

    const handleRowTransitionEnd = (event: TransitionEvent) => {
      if (event.target === row && event.propertyName === "grid-template-rows") {
        row.setAttribute("data-vexel-settled", "true");
      }
    };

    const handleHostTransitionStart = (event: TransitionEvent) => {
      if (
        event.target === host &&
        event.propertyName === "opacity" &&
        row.getAttribute("data-vexel-settled") === "true" &&
        !host.hasAttribute("data-dragging") &&
        !host.hasAttribute("data-vexel-dismissing")
      ) {
        host.setAttribute("data-vexel-dismissing", "true");
        host.style.setProperty(
          "--_vexel-toast-drag-x",
          isPhoneViewport ? "0px" : "calc(100% + var(--spacing-6))",
        );
        host.style.setProperty("--_vexel-toast-drag-opacity", "0");
      }
    };

    row.addEventListener("transitionend", handleRowTransitionEnd);
    host.addEventListener("transitionstart", handleHostTransitionStart);
    return () => {
      row.removeEventListener("transitionend", handleRowTransitionEnd);
      host.removeEventListener("transitionstart", handleHostTransitionStart);
    };
  }, [isPhoneViewport]);

  return (
    <HStack
      ref={containerRef}
      vAlign="center"
      hAlign="between"
      gap={isPhoneViewport ? 2 : 3}
      width="100%"
      data-vexel-toast-inner=""
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
    >
      <HStack data-vexel-toast-body="" vAlign="center" gap={isPhoneViewport ? 2 : 3}>
        <VStack data-vexel-toast-icon="" gap={0} vAlign="center" hAlign="center">
          <Icon
            icon={type === "error" ? ErrorCircleIcon : CheckCircleIcon}
            size={isPhoneViewport ? "sm" : "md"}
            color={type === "error" ? "error" : "accent"}
          />
        </VStack>
        <VStack data-vexel-toast-text="" gap={0.5}>
          <Text
            type="label"
            color="primary"
            weight="semibold"
            size={isPhoneViewport ? "sm" : undefined}
            maxLines={isPhoneViewport ? (type === "error" ? 2 : 1) : undefined}
          >
            {title}
          </Text>
          {description && (!isPhoneViewport || type === "error") ? (
            <Text
              type="supporting"
              color="secondary"
              size={isPhoneViewport ? "xsm" : "sm"}
              maxLines={isPhoneViewport ? 2 : undefined}
            >
              {description}
            </Text>
          ) : null}
        </VStack>
      </HStack>

      {!isPhoneViewport && (
        <VStack data-vexel-toast-close="" gap={0}>
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label="Dismiss notification"
            icon={<Icon icon={CloseIcon} size="sm" color="secondary" />}
            onClick={handleDismissClick}
          />
        </VStack>
      )}
    </HStack>
  );
}

/**
 * App-wide notification hook rendering frosted vexel-blue toasts with smooth slide-in motion
 * and pointer/touch slide-to-dismiss support.
 */
export function useAppToast() {
  const showAstryxToast = useToast();

  return useCallback(
    (options: AppToastOptions): void => {
      const toastType = options.type ?? "info";
      const renderBody = (toast: ToastContentRenderProps): ReactNode => (
        <SlidingToastContent
          title={options.title}
          description={options.description}
          type={toastType}
          toast={toast}
        />
      );

      const isPhone =
        typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;
      const defaultDuration = isPhone ? 2200 : 2800;

      showAstryxToast({
        body: options.description ? `${options.title}: ${options.description}` : options.title,
        type: toastType,
        uniqueID: options.uniqueID,
        isAutoHide: options.isAutoHide ?? toastType !== "error",
        autoHideDuration: options.autoHideDuration ?? defaultDuration,
        renderContent: renderBody,
      });
    },
    [showAstryxToast],
  );
}

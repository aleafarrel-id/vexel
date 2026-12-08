import { useEffect, useState } from "react";
import { ApiClientError } from "./api-client";

/**
 * Formats a remaining wait time in seconds as a compact, readable countdown
 * (`4m 58s` for minutes+seconds, `42s` under one minute).
 */
export function formatCountdownDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  if (clamped < 60) {
    return `${clamped}s`;
  }
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export interface RetryCountdownState {
  readonly isRateLimited: boolean;
  readonly isCoolingDown: boolean;
  readonly remainingSec: number;
  readonly formattedRemaining: string;
  readonly formatBannerMessage: (fallbackMessage: string) => string;
}

/**
 * Tracks a live per-second countdown whenever an API mutation fails with `429 RATE_LIMITED`
 * so users see the exact remaining cooldown and cannot accidentally hammer the endpoint.
 */
export function useRetryCountdown(error: unknown): RetryCountdownState {
  const isRateLimited = error instanceof ApiClientError && error.status === 429;
  const initialRetryAfterSec =
    isRateLimited && typeof error.retryAfterSec === "number" && error.retryAfterSec > 0
      ? Math.ceil(error.retryAfterSec)
      : 0;

  const [deadlineMs, setDeadlineMs] = useState<number | null>(() =>
    initialRetryAfterSec > 0 ? Date.now() + initialRetryAfterSec * 1000 : null,
  );
  const [remainingSec, setRemainingSec] = useState<number>(initialRetryAfterSec);

  useEffect(() => {
    const retrySec =
      error instanceof ApiClientError &&
      error.status === 429 &&
      typeof error.retryAfterSec === "number" &&
      error.retryAfterSec > 0
        ? Math.ceil(error.retryAfterSec)
        : 0;
    if (retrySec <= 0) {
      setDeadlineMs(null);
      setRemainingSec(0);
      return;
    }
    const targetMs = Date.now() + retrySec * 1000;
    setDeadlineMs(targetMs);
    setRemainingSec(retrySec);
  }, [error]);

  useEffect(() => {
    if (deadlineMs === null) return;
    const syncRemaining = () => {
      const next = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setRemainingSec(next);
      if (next <= 0) {
        setDeadlineMs(null);
      }
    };
    const timer = window.setInterval(syncRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [deadlineMs]);

  const isCoolingDown = isRateLimited && remainingSec > 0;
  const formattedRemaining = formatCountdownDuration(remainingSec);

  return {
    isRateLimited,
    isCoolingDown,
    remainingSec,
    formattedRemaining,
    formatBannerMessage: (fallbackMessage: string) => {
      if (!isRateLimited) return fallbackMessage;
      if (remainingSec > 0) {
        return `Too many attempts. Please wait ${formattedRemaining} before trying again.`;
      }
      if (initialRetryAfterSec > 0) {
        return "Wait time finished. You can try again now.";
      }
      return fallbackMessage;
    },
  };
}

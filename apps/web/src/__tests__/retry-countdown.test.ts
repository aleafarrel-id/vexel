import { describe, expect, it } from "bun:test";
import { ApiClientError, parseApiError } from "../lib/api-client";
import { formatCountdownDuration } from "../lib/use-retry-countdown";

describe("rate-limit countdown helpers", () => {
  it("formats seconds and minutes cleanly", () => {
    expect(formatCountdownDuration(0)).toBe("0s");
    expect(formatCountdownDuration(42)).toBe("42s");
    expect(formatCountdownDuration(60)).toBe("1m");
    expect(formatCountdownDuration(298)).toBe("4m 58s");
    expect(formatCountdownDuration(900)).toBe("15m");
  });

  it("extracts retryAfterSec from JSON details or Retry-After header", async () => {
    const fromDetails = await parseApiError(
      {
        status: 429,
        json: async () => ({
          error: {
            code: "RATE_LIMITED",
            message: "Too many requests.",
            details: { retryAfterSec: 285 },
          },
        }),
      },
      "Fallback",
    );
    expect(fromDetails).toBeInstanceOf(ApiClientError);
    expect(fromDetails.status).toBe(429);
    expect(fromDetails.retryAfterSec).toBe(285);

    const fromHeader = await parseApiError(
      {
        status: 429,
        headers: new Headers({ "Retry-After": "120" }),
        json: async () => {
          throw new Error("invalid json");
        },
      },
      "Fallback",
    );
    expect(fromHeader.retryAfterSec).toBe(120);
    expect(fromHeader.message).toContain("about 2 minutes");
  });
});

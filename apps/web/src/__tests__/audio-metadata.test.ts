import { describe, expect, it } from "bun:test";
import { formatAudioTime } from "../features/preview/media/audio-metadata";

describe("formatAudioTime", () => {
  it("formats short, multi-minute, and multi-hour durations cleanly", () => {
    expect(formatAudioTime(0)).toBe("0:00");
    expect(formatAudioTime(7)).toBe("0:07");
    expect(formatAudioTime(65.9)).toBe("1:05");
    expect(formatAudioTime(263)).toBe("4:23");
    expect(formatAudioTime(3661)).toBe("1:01:01");
  });

  it("handles NaN and negative values gracefully", () => {
    expect(formatAudioTime(-5)).toBe("0:00");
    expect(formatAudioTime(Number.NaN)).toBe("0:00");
    expect(formatAudioTime(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});

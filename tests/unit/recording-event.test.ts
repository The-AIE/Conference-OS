/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { format } from "date-fns";
import { describe, expect, it } from "vitest";
import {
  formatCardDateRange,
  recordingYoutubeId,
  youtubeThumbnailUrl,
  youtubeWatchUrl,
} from "@/lib/recording-event";

const withVideo = (youtubeVideoId: string | null) => [{ virtualSession: { youtubeVideoId } }];

describe("recordingYoutubeId", () => {
  it("recognises a completed single-session event with a YouTube id", () => {
    expect(
      recordingYoutubeId({ status: "COMPLETED", sessionCount: 1, sessions: withVideo("1hEOLLkGb2Y") }),
    ).toBe("1hEOLLkGb2Y");
  });

  it.each([
    ["an upcoming event", { status: "PUBLISHED", sessionCount: 1, sessions: withVideo("1hEOLLkGb2Y") }],
    ["a multi-session conference", { status: "COMPLETED", sessionCount: 40, sessions: withVideo("1hEOLLkGb2Y") }],
    ["a session without a video id", { status: "COMPLETED", sessionCount: 1, sessions: withVideo(null) }],
    ["a malformed id", { status: "COMPLETED", sessionCount: 1, sessions: withVideo("abc\"><script") }],
    ["no recorded session", { status: "COMPLETED", sessionCount: 1, sessions: [] }],
  ])("ignores %s", (_label, input) => {
    expect(recordingYoutubeId(input)).toBeNull();
  });
});

describe("YouTube URLs", () => {
  it("builds the watch and hqdefault thumbnail URLs", () => {
    expect(youtubeWatchUrl("1hEOLLkGb2Y")).toBe("https://www.youtube.com/watch?v=1hEOLLkGb2Y");
    expect(youtubeThumbnailUrl("1hEOLLkGb2Y")).toBe("https://i.ytimg.com/vi/1hEOLLkGb2Y/hqdefault.jpg");
  });
});

describe("formatCardDateRange", () => {
  it("collapses a single-day event and keeps a real range", () => {
    const a = new Date("2026-09-15T16:00:00Z");
    expect(formatCardDateRange(a, new Date("2026-09-15T17:14:00Z"), format)).toBe("Sep 15, 2026");
    expect(formatCardDateRange(a, new Date("2026-09-16T17:14:00Z"), format)).toBe(
      "Sep 15, 2026 – Sep 16, 2026",
    );
  });
});

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
  eventFindFirst: vi.fn(),
  sponsorFindMany: vi.fn(),
  sessionFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findMany: mocks.eventFindMany,
      findFirst: mocks.eventFindFirst,
    },
    sponsor: { findMany: mocks.sponsorFindMany },
    session: { findMany: mocks.sessionFindMany },
  },
}));

import { loadHomepageData } from "@/lib/homepage-data";

const emptyHomepageData = {
  events: [],
  nextEvent: null,
  latestEventWithSessions: null,
  sponsors: [],
  speakerCompanyRows: [],
  speakerSessions: [],
};

describe("loadHomepageData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindMany.mockResolvedValue([]);
    mocks.eventFindFirst.mockResolvedValue(null);
    mocks.sponsorFindMany.mockResolvedValue([]);
    mocks.sessionFindMany.mockResolvedValue([]);
  });

  it("preserves database-backed homepage data when queries succeed", async () => {
    const nextEvent = { id: "event-2027", name: "All Things AI 2027" };
    const events = [nextEvent];
    const latestEventWithSessions = { id: "event-2026" };
    const sponsors = [{ companyName: "Acme", logoUrl: null }];
    const speakerCompanyRows = [{ speakerCompany: "Acme" }];
    const speakerSessions = [
      {
        speakerName: "Ada Lovelace",
        speakerTitle: "Engineer",
        speakerCompany: "Acme",
        speakerPhoto: null,
        sessionType: "KEYNOTE",
      },
    ];

    mocks.eventFindMany.mockResolvedValue(events);
    mocks.eventFindFirst
      .mockResolvedValueOnce(nextEvent)
      .mockResolvedValueOnce(latestEventWithSessions);
    mocks.sponsorFindMany.mockResolvedValue(sponsors);
    mocks.sessionFindMany
      .mockResolvedValueOnce(speakerCompanyRows)
      .mockResolvedValueOnce(speakerSessions);

    await expect(loadHomepageData()).resolves.toEqual({
      events,
      nextEvent,
      latestEventWithSessions,
      sponsors,
      speakerCompanyRows,
      speakerSessions,
    });
  });

  it("renders the static fallback when a primary query cannot reach the database", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.eventFindMany.mockRejectedValue({ code: "P1001" });

    await expect(loadHomepageData()).resolves.toEqual(emptyHomepageData);
    expect(errorSpy).toHaveBeenCalledWith(
      "[homepage] Database query failed (P1001); rendering static fallback."
    );

    errorSpy.mockRestore();
  });

  it("does not expose schedule counts or speakers for a draft schedule", async () => {
    const draftEvent = {
      id: "event-draft",
      name: "Draft Event",
      scheduleStatus: "DRAFT",
      _count: { registrations: 10, sessions: 8, tracks: 2 },
    };
    mocks.eventFindMany.mockResolvedValue([draftEvent]);
    mocks.eventFindFirst.mockResolvedValueOnce(draftEvent).mockResolvedValueOnce(null);
    mocks.sessionFindMany.mockResolvedValueOnce([]);

    const result = await loadHomepageData();

    expect(result.events[0]._count.sessions).toBe(0);
    expect(result.speakerSessions).toEqual([]);
    expect(mocks.sessionFindMany).toHaveBeenCalledTimes(1);
  });

  it("renders the static fallback when the upcoming-speaker query fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.eventFindFirst
      .mockResolvedValueOnce({ id: "event-2027" })
      .mockResolvedValueOnce(null);
    mocks.sessionFindMany
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("temporary outage"));

    await expect(loadHomepageData()).resolves.toEqual(emptyHomepageData);
    expect(errorSpy).toHaveBeenCalledWith(
      "[homepage] Database query failed (unknown); rendering static fallback."
    );

    errorSpy.mockRestore();
  });
});

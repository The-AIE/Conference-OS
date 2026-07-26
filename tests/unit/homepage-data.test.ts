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
  organizationFindFirst: vi.fn(),
  postFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findMany: mocks.eventFindMany,
      findFirst: mocks.eventFindFirst,
    },
    sponsor: { findMany: mocks.sponsorFindMany },
    session: { findMany: mocks.sessionFindMany },
    // Organization and Post ship in a migration that may not be applied yet.
    // They are queried outside the shared batch precisely so a missing table
    // cannot blank the rest of the page — see loadHomepageData.
    organization: { findFirst: mocks.organizationFindFirst },
    post: { findMany: mocks.postFindMany },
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
  organization: null,
  pastEvents: [],
  pastSpeakerSessions: [],
  posts: [],
};

describe("loadHomepageData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindMany.mockResolvedValue([]);
    mocks.eventFindFirst.mockResolvedValue(null);
    mocks.sponsorFindMany.mockResolvedValue([]);
    mocks.sessionFindMany.mockResolvedValue([]);
    mocks.organizationFindFirst.mockResolvedValue(null);
    mocks.postFindMany.mockResolvedValue([]);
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
    // session.findMany is called three times now, and this mock is positional,
    // so the order matters:
    //   1. speaker-company roll-up (in the main batch)
    //   2. past speakers (the query that replaced the hardcoded roster)
    //   3. speakers for the upcoming event
    const pastSpeakerRows = [
      {
        speakerName: "Grace Hopper",
        speakerTitle: "Rear Admiral",
        speakerCompany: "Acme",
        speakerPhoto: "https://example.com/gh.jpg",
      },
    ];
    mocks.sessionFindMany
      .mockResolvedValueOnce(speakerCompanyRows)
      .mockResolvedValueOnce(pastSpeakerRows)
      .mockResolvedValueOnce(speakerSessions);

    // pastEvents shares the eventFindMany mock, so it resolves to the same
    // fixture; pastSpeakerSessions shares sessionFindMany and lands after the
    // two mockResolvedValueOnce values are consumed, hence the default [].
    await expect(loadHomepageData()).resolves.toEqual({
      events,
      nextEvent,
      latestEventWithSessions,
      sponsors,
      speakerCompanyRows,
      speakerSessions,
      organization: null,
      pastEvents: events,
      pastSpeakerSessions: pastSpeakerRows,
      posts: [],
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
    // Two calls now: the speaker-company roll-up, plus the past-speakers query
    // that replaced the hardcoded roster. The draft schedule still contributes
    // nothing, which is what this test actually guards.
    expect(mocks.sessionFindMany).toHaveBeenCalledTimes(2);
  });

  it("renders the static fallback when the upcoming-speaker query fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.eventFindFirst
      .mockResolvedValueOnce({ id: "event-2027" })
      .mockResolvedValueOnce(null);
    // Reject on the THIRD call — the upcoming-speaker query this test names.
    // Calls 1 and 2 are the speaker-company roll-up and the past-speakers
    // query; the latter now has its own .catch, so failing it would be
    // absorbed rather than falling back, and this test would silently stop
    // testing what it claims to.
    mocks.sessionFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("temporary outage"));

    await expect(loadHomepageData()).resolves.toEqual(emptyHomepageData);
    expect(errorSpy).toHaveBeenCalledWith(
      "[homepage] Database query failed (unknown); rendering static fallback."
    );

    errorSpy.mockRestore();
  });
});

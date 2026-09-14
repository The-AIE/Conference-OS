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
  upcomingPage: { items: [], nextCursor: null, truncated: false },
  nextEvent: null,
  latestEventWithSessions: null,
  sponsors: [],
  sponsorsTruncated: false,
  speakerCompanyRows: [],
  organization: null,
  pastEvents: [],
  pastEventsPage: { items: [], nextCursor: null, truncated: false },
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
    const sponsors = [{ id: "sp-1", companyName: "Acme", logoUrl: '/acme.png', latestEventDate: null }];
    const speakerCompanyRows = [{ speakerCompany: "Acme" }];

    mocks.eventFindMany.mockResolvedValue(events);
    mocks.eventFindFirst
      .mockResolvedValueOnce(nextEvent)
      .mockResolvedValueOnce(latestEventWithSessions);
    mocks.sponsorFindMany.mockResolvedValue(sponsors.map((sponsor) => ({ ...sponsor, events: [] })));
    // session.findMany is called twice:
    //   1. speaker-company roll-up (in the main batch)
    //   2. past speakers (the query that replaced the hardcoded roster)
    // The upcoming-event speaker query was a dead read (#1698) and is gone.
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
      .mockResolvedValueOnce(pastSpeakerRows);

    await expect(loadHomepageData()).resolves.toEqual({
      events,
      upcomingPage: { items: events, nextCursor: null, truncated: false },
      nextEvent,
      latestEventWithSessions,
      sponsors,
      sponsorsTruncated: false,
      speakerCompanyRows,
      organization: null,
      pastEvents: events,
      pastEventsPage: { items: events, nextCursor: null, truncated: false },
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

  it("does not expose schedule counts for a draft schedule", async () => {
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
    expect(result).not.toHaveProperty("speakerSessions");
    // Speaker-company roll-up plus the past-speakers preview. The removed
    // upcoming-speaker query no longer contributes a third call.
    expect(mocks.sessionFindMany).toHaveBeenCalledTimes(2);
  });

  it("does not fetch upcoming-event speakers (dead read removed, #1698)", async () => {
    mocks.eventFindFirst
      .mockResolvedValueOnce({ id: "event-2027", scheduleStatus: "PUBLISHED" })
      .mockResolvedValueOnce(null);

    const result = await loadHomepageData();

    expect(result).not.toHaveProperty("speakerSessions");
    expect(mocks.sessionFindMany).toHaveBeenCalledTimes(2);
  });

  it("forwards organization featuredSpeakerNames into the past-speakers preview", async () => {
    mocks.organizationFindFirst.mockResolvedValue({
      featuredSpeakerNames: ["Zed Curated"],
    });
    mocks.sessionFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "zed-curated",
          speakerName: "Zed Curated",
          speakerTitle: "Keynote",
          speakerCompany: "Zeta",
          speakerPhoto: "https://example.com/zed.jpg",
          event: { slug: "past-event" },
        },
      ])
      .mockResolvedValueOnce([]);

    await loadHomepageData();

    const pastSpeakerCalls = mocks.sessionFindMany.mock.calls.slice(1);
    expect(pastSpeakerCalls[0]?.[0]).toEqual(
      expect.objectContaining({
        where: expect.objectContaining({
          speakerName: { in: ["Zed Curated"] },
        }),
      })
    );
  });
});

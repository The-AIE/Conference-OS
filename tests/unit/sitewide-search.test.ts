/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  bestFieldRank,
  isEventScoped,
  isPublicEventStatus,
  isPublicPage,
  isPublicSession,
  MATCH_RANK,
  MIN_SEARCH_QUERY_LENGTH,
  normalizeSearchQuery,
  rankAndLimit,
  rankMatch,
  searchOrganizerContent,
  searchPublicContent,
  type OrganizerSearchDb,
  type PublicSearchDb,
} from "../../src/lib/search";

// ─── (c) Ranking / limit helper ─────────────────────────────

describe("search ranking helpers", () => {
  it("normalizes query whitespace and case", () => {
    expect(normalizeSearchQuery("  AI  Agents  ")).toBe("ai agents");
    expect(normalizeSearchQuery(null)).toBe("");
    expect(normalizeSearchQuery(undefined)).toBe("");
  });

  it("ranks exact before startsWith before contains", () => {
    expect(rankMatch("Keynote", "keynote")).toBe(MATCH_RANK.exact);
    expect(rankMatch("Keynote Address", "key")).toBe(MATCH_RANK.startsWith);
    expect(rankMatch("Opening Keynote", "keynote")).toBe(MATCH_RANK.contains);
    expect(rankMatch("Workshop", "keynote")).toBeNull();
  });

  it("picks the best rank across fields", () => {
    expect(
      bestFieldRank(["Opening Keynote", "Ada Lovelace"], "keynote")
    ).toBe(MATCH_RANK.contains);
    expect(
      bestFieldRank(["Opening Keynote", "Keynote"], "keynote")
    ).toBe(MATCH_RANK.exact);
    expect(bestFieldRank([null, ""], "x")).toBeNull();
  });

  it("rankAndLimit sorts by rank then label and respects limit", () => {
    const items = [
      { rank: 2, label: "Zebra" },
      { rank: 0, label: "Beta" },
      { rank: 0, label: "Alpha" },
      { rank: 1, label: "Middle" },
    ];
    const limited = rankAndLimit(items, 3);
    expect(limited.map((i) => i.label)).toEqual(["Alpha", "Beta", "Middle"]);
    expect(rankAndLimit(items, 0)).toEqual([]);
    expect(rankAndLimit([], 10)).toEqual([]);
  });
});

// ─── Scope predicates ───────────────────────────────────────

describe("public/organizer scope predicates", () => {
  it("treats only PUBLISHED and COMPLETED events as public", () => {
    expect(isPublicEventStatus("PUBLISHED")).toBe(true);
    expect(isPublicEventStatus("COMPLETED")).toBe(true);
    expect(isPublicEventStatus("DRAFT")).toBe(false);
    expect(isPublicEventStatus("COMING_SOON")).toBe(false);
    expect(isPublicEventStatus("CANCELLED")).toBe(false);
  });

  it("excludes unpublished sessions and draft schedules", () => {
    expect(
      isPublicSession({
        isPublished: true,
        eventStatus: "PUBLISHED",
        scheduleStatus: null,
      })
    ).toBe(true);
    expect(
      isPublicSession({
        isPublished: false,
        eventStatus: "PUBLISHED",
        scheduleStatus: "PUBLISHED",
      })
    ).toBe(false);
    expect(
      isPublicSession({
        isPublished: true,
        eventStatus: "DRAFT",
        scheduleStatus: "PUBLISHED",
      })
    ).toBe(false);
    expect(
      isPublicSession({
        isPublished: true,
        eventStatus: "PUBLISHED",
        scheduleStatus: "DRAFT",
      })
    ).toBe(false);
  });

  it("excludes unpublished pages on private events", () => {
    expect(
      isPublicPage({ isPublished: true, eventStatus: "PUBLISHED" })
    ).toBe(true);
    expect(
      isPublicPage({ isPublished: false, eventStatus: "PUBLISHED" })
    ).toBe(false);
    expect(
      isPublicPage({ isPublished: true, eventStatus: "DRAFT" })
    ).toBe(false);
  });

  it("isEventScoped rejects cross-event rows", () => {
    expect(isEventScoped("evt_a", "evt_a")).toBe(true);
    expect(isEventScoped("evt_b", "evt_a")).toBe(false);
    expect(isEventScoped(null, "evt_a")).toBe(false);
    expect(isEventScoped("evt_a", "")).toBe(false);
  });
});

// ─── (a) Public search excludes draft/private ───────────────

function emptyPublicDb(
  overrides: Partial<PublicSearchDb> = {}
): PublicSearchDb {
  const empty = async () => [];
  return {
    event: { findMany: empty },
    session: { findMany: empty },
    track: { findMany: empty },
    eventSponsor: { findMany: empty },
    faqItem: { findMany: empty },
    eventPolicy: { findMany: empty },
    ...overrides,
  };
}

describe("searchPublicContent", () => {
  it("returns empty for short queries", async () => {
    const db = emptyPublicDb();
    const res = await searchPublicContent(db, "a");
    expect(res.total).toBe(0);
    expect(res.query.length).toBeLessThan(MIN_SEARCH_QUERY_LENGTH);
  });

  it("includes only published public matches and excludes draft/private", async () => {
    const db = emptyPublicDb({
      event: {
        findMany: vi.fn(async () => [
          {
            id: "e-pub",
            name: "Public AI Summit",
            slug: "public-ai",
            description: "A published conference",
            status: "PUBLISHED",
          },
          // Defense-in-depth: even if the DB filter slipped, drop drafts.
          {
            id: "e-draft",
            name: "Draft AI Summit",
            slug: "draft-ai",
            description: "Secret draft",
            status: "DRAFT",
          },
        ]),
      },
      session: {
        findMany: vi.fn(async () => [
          {
            id: "s-pub",
            title: "Public Keynote",
            slug: null,
            description: "Visible talk",
            speakerName: "Ada Lovelace",
            speakerTitle: "Mathematician",
            speakerCompany: "Analytical Engines",
            isPublished: true,
            event: {
              id: "e-pub",
              name: "Public AI Summit",
              slug: "public-ai",
              status: "PUBLISHED",
              scheduleStatus: "PUBLISHED",
            },
            speakers: [],
          },
          {
            id: "s-draft",
            title: "Secret Draft Session",
            slug: null,
            description: "Should not appear",
            speakerName: "Hidden Speaker",
            speakerTitle: null,
            speakerCompany: null,
            isPublished: false,
            event: {
              id: "e-pub",
              name: "Public AI Summit",
              slug: "public-ai",
              status: "PUBLISHED",
              scheduleStatus: "PUBLISHED",
            },
            speakers: [],
          },
          {
            id: "s-private-event",
            title: "Session on draft event",
            slug: null,
            description: null,
            speakerName: null,
            speakerTitle: null,
            speakerCompany: null,
            isPublished: true,
            event: {
              id: "e-draft",
              name: "Draft AI Summit",
              slug: "draft-ai",
              status: "DRAFT",
              scheduleStatus: "PUBLISHED",
            },
            speakers: [],
          },
        ]),
      },
      faqItem: {
        findMany: vi.fn(async () => [
          {
            id: "faq-pub",
            question: "Where is parking?",
            answer: "Level 2",
            isPublished: true,
            event: {
              id: "e-pub",
              name: "Public AI Summit",
              slug: "public-ai",
              status: "PUBLISHED",
            },
          },
          {
            id: "faq-draft",
            question: "Internal parking notes",
            answer: "Staff only",
            isPublished: false,
            event: {
              id: "e-pub",
              name: "Public AI Summit",
              slug: "public-ai",
              status: "PUBLISHED",
            },
          },
        ]),
      },
    });

    const res = await searchPublicContent(db, "ai");

    const eventIds = res.groups
      .find((g) => g.type === "event")
      ?.items.map((i) => i.id);
    expect(eventIds).toEqual(["e-pub"]);
    expect(eventIds).not.toContain("e-draft");

    const sessionIds = res.groups
      .find((g) => g.type === "session")
      ?.items.map((i) => i.id);
    // "ai" matches via event name context may not match session title "Public Keynote"
    // Query "parking" for FAQ; re-run with keynote for sessions.
    void sessionIds;

    const keynote = await searchPublicContent(db, "keynote");
    const keySessionIds =
      keynote.groups.find((g) => g.type === "session")?.items.map((i) => i.id) ??
      [];
    expect(keySessionIds).toContain("s-pub");
    expect(keySessionIds).not.toContain("s-draft");
    expect(keySessionIds).not.toContain("s-private-event");

    const parking = await searchPublicContent(db, "parking");
    const pageIds =
      parking.groups.find((g) => g.type === "page")?.items.map((i) => i.id) ??
      [];
    expect(pageIds).toContain("faq-faq-pub");
    expect(pageIds.some((id) => id.includes("faq-draft"))).toBe(false);
  });

  it("ranks exact event name matches ahead of contains", async () => {
    const db = emptyPublicDb({
      event: {
        findMany: vi.fn(async () => [
          {
            id: "e1",
            name: "All Things AI Conference 2027",
            slug: "ata-2027",
            description: null,
            status: "PUBLISHED",
          },
          {
            id: "e2",
            name: "AI",
            slug: "ai",
            description: null,
            status: "PUBLISHED",
          },
        ]),
      },
    });

    const res = await searchPublicContent(db, "ai");
    const events = res.groups.find((g) => g.type === "event")?.items ?? [];
    expect(events[0]?.id).toBe("e2");
    expect(events[0]?.rank).toBe(MATCH_RANK.exact);
  });
});

// ─── (b) Organizer search event-scoped + excludes cross-event ─

function emptyOrganizerDb(
  overrides: Partial<OrganizerSearchDb> = {}
): OrganizerSearchDb {
  const empty = async () => [];
  return {
    session: { findMany: empty },
    registration: { findMany: empty },
    eventSponsor: { findMany: empty },
    cfpSubmission: { findMany: empty },
    expenseItem: { findMany: empty },
    vendor: { findMany: empty },
    ...overrides,
  };
}

describe("searchOrganizerContent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns empty without eventId or short query", async () => {
    const db = emptyOrganizerDb();
    expect(
      (await searchOrganizerContent(db, "ada", "", "slug")).total
    ).toBe(0);
    expect(
      (await searchOrganizerContent(db, "a", "evt_1", "slug")).total
    ).toBe(0);
  });

  it("includes only the active event and drops cross-event rows", async () => {
    const db = emptyOrganizerDb({
      registration: {
        findMany: vi.fn(async () => [
          {
            id: "reg-a",
            eventId: "evt_a",
            firstName: "Ada",
            lastName: "Lovelace",
            email: "ada@example.com",
            organization: "Analytical Engines",
          },
          // Cross-event leakage attempt — must be filtered out.
          {
            id: "reg-b",
            eventId: "evt_b",
            firstName: "Ada",
            lastName: "Other",
            email: "ada.other@example.com",
            organization: null,
          },
        ]),
      },
      session: {
        findMany: vi.fn(async () => [
          {
            id: "sess-a",
            eventId: "evt_a",
            title: "Ada Talk",
            description: null,
            speakerName: "Ada Lovelace",
            isPublished: false,
          },
          {
            id: "sess-b",
            eventId: "evt_b",
            title: "Ada Leak",
            description: null,
            speakerName: "Ada",
            isPublished: true,
          },
        ]),
      },
      cfpSubmission: {
        findMany: vi.fn(async () => [
          {
            id: "cfp-a",
            eventId: "evt_a",
            firstName: "Ada",
            lastName: "Lovelace",
            email: "ada@example.com",
            talkTitle: "On Computing",
            talkAbstract: "Notes",
            status: "SUBMITTED",
          },
          {
            id: "cfp-b",
            eventId: "evt_b",
            firstName: "Ada",
            lastName: "Cross",
            email: "cross@example.com",
            talkTitle: "Leaked CFP",
            talkAbstract: "nope",
            status: "SUBMITTED",
          },
        ]),
      },
    });

    const res = await searchOrganizerContent(
      db,
      "ada",
      "evt_a",
      "event-a"
    );

    const allIds = res.groups.flatMap((g) => g.items.map((i) => i.id));
    expect(allIds).toContain("reg-a");
    expect(allIds).toContain("sess-a");
    expect(allIds).toContain("cfp-a");
    expect(allIds).not.toContain("reg-b");
    expect(allIds).not.toContain("sess-b");
    expect(allIds).not.toContain("cfp-b");

    // Organizer can see drafts.
    const sessions = res.groups.find((g) => g.type === "session")?.items ?? [];
    expect(sessions.some((s) => s.subtitle?.includes("Draft"))).toBe(true);
  });

  it("scopes expense rows via category.eventId", async () => {
    const db = emptyOrganizerDb({
      expenseItem: {
        findMany: vi.fn(async () => [
          {
            id: "exp-a",
            description: "Venue deposit",
            vendor: "Hall Co",
            notes: null,
            category: { eventId: "evt_a", name: "Venue" },
          },
          {
            id: "exp-b",
            description: "Venue deposit other",
            vendor: "Hall Co",
            notes: null,
            category: { eventId: "evt_b", name: "Venue" },
          },
        ]),
      },
    });

    const res = await searchOrganizerContent(
      db,
      "venue",
      "evt_a",
      "event-a"
    );
    const ids =
      res.groups.find((g) => g.type === "expense")?.items.map((i) => i.id) ??
      [];
    expect(ids).toEqual(["exp-a"]);
  });
});

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ eventFindFirst: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: { event: { findFirst: mocks.eventFindFirst } },
}));

import type { HomeRenderContext } from "@/components/homepage-renderers";
import {
  loadNextUpData,
  nextUpTimingLabel,
  parseNextUpConfig,
  renderNextUp,
} from "@/components/homepage/next-up";
import { RENDERABLE_SECTION_TYPES } from "@/lib/homepage-compose";
import { parseHomepageSectionConfig } from "@/lib/homepage-config-schema";
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
} from "@/lib/homepage-section-data";
import { isHomepageSectionType } from "@/lib/homepage-section-types";

const NOW = new Date("2026-11-10T19:00:00.000Z");

const LUNCH = {
  slug: "keystone-kickoff",
  name: "Keystone AI Kickoff Lunch & Learn",
  eventType: "MEETUP",
  startDate: "2026-11-18T17:00:00.000Z",
  endDate: "2026-11-18T19:00:00.000Z",
  timezone: "America/New_York",
  bannerUrl: "https://cdn.example.test/keystone.jpg",
  venue: { name: "CCAP HQ", city: "Harrisburg", state: "PA" },
};

const FLAGSHIP = {
  eventType: "CONFERENCE",
  name: "Example Conf 2027",
  description: null,
  startDate: new Date("2027-04-18T13:00:00.000Z"),
  endDate: new Date("2027-04-20T21:00:00.000Z"),
  timezone: "America/New_York",
  slug: "example-conf-2027",
  scheduleStatus: null,
  status: "PUBLISHED",
  venue: { name: "Convention Center", city: "Example City", state: "NC" },
};

function ctx(overrides: Partial<HomeRenderContext> = {}): HomeRenderContext {
  return {
    featured: FLAGSHIP,
    onFeaturedEventPage: false,
    plannedSectionTypes: new Set(["HOME_HERO", "NEXT_UP"]),
    sectionData: { nextUpEvent: LUNCH },
    ...overrides,
  } as unknown as HomeRenderContext;
}

function html(
  context: HomeRenderContext,
  config: Record<string, unknown> = {},
  now: Date = NOW,
): string {
  return renderToStaticMarkup(
    createElement(Fragment, null, renderNextUp(context, config, now)),
  );
}

describe("NEXT_UP registration", () => {
  it("is a known, renderable, config-editable section type with a loader", () => {
    expect(isHomepageSectionType("NEXT_UP")).toBe(true);
    expect(RENDERABLE_SECTION_TYPES).toContain("NEXT_UP");
    expect(SECTION_DATA_LOADERS.NEXT_UP).toBe(loadNextUpData);
    expect(parseHomepageSectionConfig("NEXT_UP", {})).toEqual({
      eyebrow: "Next up",
      flagship: "show",
      countdown: "show",
    });
  });
});

describe("parseNextUpConfig", () => {
  it("defaults on empty and malformed input instead of hiding the section", () => {
    const defaults = { eyebrow: "Next up", flagship: "show", countdown: "show" };
    expect(parseNextUpConfig({})).toEqual(defaults);
    expect(parseNextUpConfig(null)).toEqual(defaults);
    expect(parseNextUpConfig("nope")).toEqual(defaults);
    expect(
      parseNextUpConfig({ eyebrow: 7, flagship: true, countdown: "off" }),
    ).toEqual(defaults);
  });

  it("accepts a trimmed eyebrow and the exact hide switches", () => {
    expect(
      parseNextUpConfig({
        eyebrow: "  Coming soon  ",
        flagship: "hide",
        countdown: "hide",
      }),
    ).toEqual({ eyebrow: "Coming soon", flagship: "hide", countdown: "hide" });
  });

  it("rejects an over-long eyebrow", () => {
    expect(parseNextUpConfig({ eyebrow: "x".repeat(81) }).eyebrow).toBe(
      "Next up",
    );
  });
});

describe("nextUpTimingLabel", () => {
  const start = new Date(LUNCH.startDate);
  const end = new Date(LUNCH.endDate);

  it("counts calendar days in the event's time zone", () => {
    expect(nextUpTimingLabel(start, end, NOW, "America/New_York")).toBe(
      "In 8 days",
    );
    // 11pm Eastern the night before is 04:00Z on the event's UTC date.
    expect(
      nextUpTimingLabel(
        start,
        end,
        new Date("2026-11-18T04:00:00.000Z"),
        "America/New_York",
      ),
    ).toBe("Tomorrow");
    expect(
      nextUpTimingLabel(
        start,
        end,
        new Date("2026-11-18T13:00:00.000Z"),
        "America/New_York",
      ),
    ).toBe("Today");
  });

  it("says happening now during the event and nothing after it", () => {
    expect(
      nextUpTimingLabel(start, end, new Date("2026-11-18T18:00:00.000Z")),
    ).toBe("Happening now");
    expect(
      nextUpTimingLabel(start, end, new Date("2026-11-18T19:00:01.000Z")),
    ).toBeNull();
  });

  it("falls back to UTC for an unknown zone and rejects bad dates", () => {
    expect(nextUpTimingLabel(start, end, NOW, "Not/AZone")).toBe("In 8 days");
    expect(nextUpTimingLabel(new Date("nope"), end, NOW)).toBeNull();
  });
});

describe("renderNextUp", () => {
  it("spotlights the nearest event with its countdown, place and register link", () => {
    const out = html(ctx());
    expect(out).toContain('id="next-up"');
    expect(out).toContain("Keystone AI Kickoff Lunch &amp; Learn");
    expect(out).toContain("Next up · In 8 days");
    expect(out).toContain("CCAP HQ, Harrisburg, PA");
    expect(out).toContain('href="/events/keystone-kickoff"');
    expect(out).toContain('src="https://cdn.example.test/keystone.jpg"');
  });

  it("points an allowlisted data-URI banner at the cacheable image route", () => {
    const dataUri = "data:image/png;base64,aGVsbG8=";
    const out = html(
      ctx({
        sectionData: { nextUpEvent: { ...LUNCH, bannerUrl: dataUri } },
      }),
    );
    expect(out).toContain('src="/api/events/keystone-kickoff/banner"');
    expect(out).not.toContain("data:image/");
    const remote = html(ctx());
    expect(remote).toContain('src="https://cdn.example.test/keystone.jpg"');
    expect(remote).not.toContain("/api/events/");
  });

  it("puts the featured event beside it when the two differ", () => {
    const out = html(ctx());
    expect(out).toContain('data-testid="next-up-flagship"');
    expect(out).toContain('href="/events/example-conf-2027"');
    expect(out).toContain("Example Conf 2027");
  });

  it("drops the companion card and the countdown when config hides them", () => {
    const out = html(ctx(), { flagship: "hide", countdown: "hide" });
    expect(out).not.toContain("next-up-flagship");
    expect(out).not.toContain("In 8 days");
    expect(out).toContain("Keystone AI Kickoff Lunch &amp; Learn");
  });

  it("omits a featured event that has already ended or is a draft", () => {
    const ended = {
      ...FLAGSHIP,
      startDate: new Date("2026-03-23T13:00:00.000Z"),
      endDate: new Date("2026-03-24T21:00:00.000Z"),
    };
    expect(html(ctx({ featured: ended }))).not.toContain("next-up-flagship");
    expect(
      html(ctx({ featured: { ...FLAGSHIP, status: "DRAFT" } })),
    ).not.toContain("next-up-flagship");
  });

  it("renders nothing when the HERO section already leads with the same event", () => {
    const sameEvent = { ...FLAGSHIP, slug: LUNCH.slug };
    expect(
      html(
        ctx({
          featured: sameEvent,
          plannedSectionTypes: new Set(["HERO", "NEXT_UP"]),
        }),
      ),
    ).toBe("");
    // Without a hero section there is no duplicate, so it still renders alone.
    const alone = html(
      ctx({ featured: sameEvent, plannedSectionTypes: new Set(["NEXT_UP"]) }),
    );
    expect(alone).toContain('id="next-up"');
    expect(alone).not.toContain("next-up-flagship");
  });

  it("steps aside once the near-term event has passed and only the featured event is left", () => {
    // After the lunch ends the loader returns the flagship, which HOME_HERO
    // already shows in its next-event strip.
    const flagshipPacket = {
      ...LUNCH,
      slug: FLAGSHIP.slug,
      name: FLAGSHIP.name,
      startDate: FLAGSHIP.startDate.toISOString(),
      endDate: FLAGSHIP.endDate.toISOString(),
    };
    const afterLunch = new Date("2026-11-19T12:00:00.000Z");
    expect(
      html(ctx({ sectionData: { nextUpEvent: flagshipPacket } }), {}, afterLunch),
    ).toBe("");
    // A different upcoming event brings it back.
    const workshop = {
      ...LUNCH,
      slug: "december-workshop",
      name: "December Workshop",
      startDate: "2026-12-09T15:00:00.000Z",
      endDate: "2026-12-09T20:00:00.000Z",
    };
    expect(
      html(ctx({ sectionData: { nextUpEvent: workshop } }), {}, afterLunch),
    ).toContain("December Workshop");
  });

  it("renders nothing with no event, an unusable packet, an ended event, or on the featured event page", () => {
    expect(html(ctx({ sectionData: {} }))).toBe("");
    expect(
      html(ctx({ sectionData: { nextUpEvent: { ...LUNCH, slug: "" } } })),
    ).toBe("");
    expect(
      html(
        ctx({ sectionData: { nextUpEvent: { ...LUNCH, startDate: "nope" } } }),
      ),
    ).toBe("");
    expect(html(ctx(), {}, new Date("2026-11-19T00:00:00.000Z"))).toBe("");
    expect(html(ctx({ onFeaturedEventPage: true }))).toBe("");
  });

  it("falls back to a text banner and Online when the event has no image or venue", () => {
    const out = html(
      ctx({
        sectionData: { nextUpEvent: { ...LUNCH, bannerUrl: null, venue: null } },
      }),
    );
    expect(out).not.toContain("<img");
    expect(out).toContain("Online");
  });
});

describe("loadNextUpData", () => {
  beforeEach(() => {
    mocks.eventFindFirst.mockReset();
  });

  it("asks for the soonest published, public, not-yet-ended event", async () => {
    mocks.eventFindFirst.mockResolvedValue(null);
    await loadNextUpData({ orgId: null, featuredEventId: null });
    const query = mocks.eventFindFirst.mock.calls[0][0];
    expect(query.where.status).toBe("PUBLISHED");
    expect(query.where.endDate.gte).toBeInstanceOf(Date);
    expect(query.where.AND).toEqual(publicEventListingWhere().AND);
    expect(query.orderBy).toEqual([{ startDate: "asc" }, { id: "asc" }]);
  });

  it("returns an empty packet when nothing is upcoming", async () => {
    mocks.eventFindFirst.mockResolvedValue(null);
    await expect(
      loadNextUpData({ orgId: null, featuredEventId: null }),
    ).resolves.toEqual({});
  });

  it("projects the row to a plain JSON packet the aggregate loader accepts", async () => {
    mocks.eventFindFirst.mockResolvedValue({
      ...LUNCH,
      startDate: new Date(LUNCH.startDate),
      endDate: new Date(LUNCH.endDate),
    });
    const data = await loadHomepageSectionData(
      [{ type: "NEXT_UP", config: {} }],
      { orgId: "org", featuredEventId: null },
    );
    expect(data.nextUpEvent).toEqual(LUNCH);
  });

  it("degrades to no section when the query fails", async () => {
    mocks.eventFindFirst.mockRejectedValue(new Error("db down"));
    const data = await loadHomepageSectionData(
      [{ type: "NEXT_UP", config: {} }],
      { orgId: "org", featuredEventId: null },
    );
    expect(data.nextUpEvent).toBeUndefined();
  });
});

describe("nextUpDateRange", () => {
  it("reads the calendar day in the event's time zone, not the server's", async () => {
    const { nextUpDateRange } = await import("@/components/homepage/next-up-config");
    // 03:00 UTC on Mar 27 is still Mar 26 in New York.
    const start = new Date("2026-03-27T03:00:00Z");
    const end = new Date("2026-03-27T22:00:00Z");
    expect(nextUpDateRange(start, end, "America/New_York")).toBe("Mar 26, 2026 – Mar 27, 2026");
    expect(nextUpDateRange(start, end, "UTC")).toBe("Mar 27, 2026");
  });

  it("falls back to UTC for a missing or unknown zone", async () => {
    const { nextUpDateRange } = await import("@/components/homepage/next-up-config");
    const day = new Date("2026-03-27T03:00:00Z");
    expect(nextUpDateRange(day, day, null)).toBe("Mar 27, 2026");
    expect(nextUpDateRange(day, day, "Not/AZone")).toBe("Mar 27, 2026");
  });
});

describe("homeHeroShowsFeaturedEvent", () => {
  it("counts only a renderable hero that keeps its next-event strip", async () => {
    const { homeHeroShowsFeaturedEvent } = await import("@/components/homepage/home-hero-config");
    expect(homeHeroShowsFeaturedEvent({ headline: "Example Conf" })).toBe(true);
    expect(homeHeroShowsFeaturedEvent({ headline: "Example Conf", showNextEvent: false })).toBe(false);
    expect(homeHeroShowsFeaturedEvent({ showNextEvent: true })).toBe(false);
  });
});

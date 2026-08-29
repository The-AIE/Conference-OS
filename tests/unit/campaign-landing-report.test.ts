/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attributeRegistrationsToCampaignPages } from "@/lib/marketing-attribution-report";

describe("campaign landing page rollup (#979)", () => {
  it("attributes split registrations to the matching campaign page", () => {
    const pages = [
      {
        id: "page-ops",
        slug: "ops",
        title: "Operator track",
        utmCampaignDefault: "ops-track",
      },
      {
        id: "page-exec",
        slug: "exec",
        title: "Exec brief",
        utmCampaignDefault: "exec-brief",
      },
    ];
    const registrations = [
      {
        id: "r1",
        firstTouchUtmCampaign: "ops-track",
        lastTouchUtmCampaign: "ops-track",
        firstTouchClickIds: { gclid: "g-1" },
        lastTouchClickIds: { gclid: "g-1" },
        attributionVisitorId: "v-ops",
      },
      {
        id: "r2",
        firstTouchUtmCampaign: "ops-track",
        lastTouchUtmCampaign: "ops-track",
        firstTouchClickIds: null,
        lastTouchClickIds: null,
        attributionVisitorId: "v-ops-2",
      },
      {
        id: "r3",
        firstTouchUtmCampaign: "exec-brief",
        lastTouchUtmCampaign: "exec-brief",
        firstTouchClickIds: { fbclid: "f-1" },
        lastTouchClickIds: { fbclid: "f-1" },
        attributionVisitorId: "v-exec",
      },
    ];
    const views = [
      {
        visitorId: "v-ops",
        path: "/events/all-things-ai/c/ops",
        gclid: "g-1",
      },
      {
        visitorId: "v-ops-2",
        path: "/events/all-things-ai/c/ops",
        utmCampaign: "ops-track",
      },
      {
        visitorId: "v-exec",
        path: "/events/all-things-ai/c/exec",
        fbclid: "f-1",
      },
    ];

    const rows = attributeRegistrationsToCampaignPages(
      pages,
      registrations,
      views,
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(rows).toEqual([
      {
        pageId: "page-ops",
        slug: "ops",
        title: "Operator track",
        utmCampaignDefault: "ops-track",
        registrations: 2,
        clickIdRegistrations: 1,
      },
      {
        pageId: "page-exec",
        slug: "exec",
        title: "Exec brief",
        utmCampaignDefault: "exec-brief",
        registrations: 1,
        clickIdRegistrations: 1,
      },
    ]);
  });

  const pages = [
    {
      id: "page-ops",
      slug: "ops",
      title: "Operator track",
      utmCampaignDefault: "ops-track",
    },
    {
      id: "page-exec",
      slug: "exec",
      title: "Exec brief",
      utmCampaignDefault: "exec-brief",
    },
  ];

  it("does not combine a click ID on one PageView with a path match on another", () => {
    const rows = attributeRegistrationsToCampaignPages(
      pages,
      [
        {
          id: "r-cross",
          createdAt: new Date("2026-08-10T12:00:00.000Z"),
          firstTouchUtmCampaign: null,
          lastTouchUtmCampaign: null,
          firstTouchClickIds: null,
          lastTouchClickIds: null,
          attributionVisitorId: "v-cross",
        },
      ],
      [
        {
          visitorId: "v-cross",
          path: "/events/all-things-ai/register",
          createdAt: new Date("2026-08-09T12:00:00.000Z"),
          gclid: "g-from-event-a",
        },
        {
          visitorId: "v-cross",
          path: "/events/all-things-ai/c/exec",
          createdAt: new Date("2026-08-09T13:00:00.000Z"),
        },
      ],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(rows.map((row) => row.registrations)).toEqual([0, 0]);
    expect(rows.map((row) => row.clickIdRegistrations)).toEqual([0, 0]);
  });

  it("does not attribute a registration to a PageView that happened after it", () => {
    const rows = attributeRegistrationsToCampaignPages(
      pages,
      [
        {
          id: "r-early",
          createdAt: new Date("2026-08-10T12:00:00.000Z"),
          firstTouchUtmCampaign: null,
          lastTouchUtmCampaign: null,
          firstTouchClickIds: null,
          lastTouchClickIds: null,
          attributionVisitorId: "v-late-view",
        },
      ],
      [
        {
          visitorId: "v-late-view",
          path: "/events/all-things-ai/c/ops",
          createdAt: new Date("2026-08-11T12:00:00.000Z"),
          gclid: "g-after-registration",
        },
      ],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(rows.find((row) => row.slug === "ops")).toMatchObject({
      registrations: 0,
      clickIdRegistrations: 0,
    });
  });

  it("gives last-touch credit to exactly one campaign page after a multi-page visit", () => {
    const rows = attributeRegistrationsToCampaignPages(
      pages,
      [
        {
          id: "r-multi",
          createdAt: new Date("2026-08-10T18:00:00.000Z"),
          firstTouchUtmCampaign: "ops-track",
          lastTouchUtmCampaign: "exec-brief",
          firstTouchClickIds: { gclid: "g-ops" },
          lastTouchClickIds: { gclid: "g-exec" },
          attributionVisitorId: "v-multi",
        },
      ],
      [
        {
          visitorId: "v-multi",
          path: "/events/all-things-ai/c/ops",
          createdAt: new Date("2026-08-10T10:00:00.000Z"),
          gclid: "g-ops",
        },
        {
          visitorId: "v-multi",
          path: "/events/all-things-ai/c/exec",
          createdAt: new Date("2026-08-10T14:00:00.000Z"),
          gclid: "g-exec",
        },
      ],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(rows).toEqual([
      {
        pageId: "page-ops",
        slug: "ops",
        title: "Operator track",
        utmCampaignDefault: "ops-track",
        registrations: 0,
        clickIdRegistrations: 0,
      },
      {
        pageId: "page-exec",
        slug: "exec",
        title: "Exec brief",
        utmCampaignDefault: "exec-brief",
        registrations: 1,
        clickIdRegistrations: 1,
      },
    ]);
  });

  it("counts a shared utmCampaignDefault registration toward exactly one page", () => {
    const sharedPages = [
      {
        id: "page-ops",
        slug: "ops",
        title: "Operator track",
        utmCampaignDefault: "spring-sale",
      },
      {
        id: "page-exec",
        slug: "exec",
        title: "Exec brief",
        utmCampaignDefault: "spring-sale",
      },
    ];
    const rows = attributeRegistrationsToCampaignPages(
      sharedPages,
      [
        {
          id: "r-shared",
          createdAt: new Date("2026-08-10T12:00:00.000Z"),
          firstTouchUtmCampaign: "spring-sale",
          lastTouchUtmCampaign: "spring-sale",
          firstTouchClickIds: { gclid: "g-shared" },
          lastTouchClickIds: { gclid: "g-shared" },
          attributionVisitorId: "v-shared",
        },
      ],
      [
        {
          visitorId: "v-shared",
          path: "/events/all-things-ai/c/ops",
          createdAt: new Date("2026-08-10T10:00:00.000Z"),
          gclid: "g-shared",
          utmCampaign: "spring-sale",
        },
      ],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(
      rows.reduce((sum, row) => sum + row.registrations, 0),
    ).toBe(1);
    expect(rows.find((row) => row.slug === "ops")).toMatchObject({
      registrations: 1,
      clickIdRegistrations: 1,
    });
    expect(rows.find((row) => row.slug === "exec")).toMatchObject({
      registrations: 0,
      clickIdRegistrations: 0,
    });
  });

  it("does not attribute a registration with a matching UTM and no qualifying PageView", () => {
    const sharedPages = [
      {
        id: "page-ops",
        slug: "ops",
        title: "Operator track",
        utmCampaignDefault: "spring-sale",
      },
      {
        id: "page-exec",
        slug: "exec",
        title: "Exec brief",
        utmCampaignDefault: "spring-sale",
      },
    ];
    const rows = attributeRegistrationsToCampaignPages(
      sharedPages,
      [
        {
          id: "r-shared-utm",
          firstTouchUtmCampaign: "spring-sale",
          lastTouchUtmCampaign: "spring-sale",
          firstTouchClickIds: null,
          lastTouchClickIds: null,
          attributionVisitorId: "v-utm-only",
        },
      ],
      [],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(
      rows.reduce((sum, row) => sum + row.registrations, 0),
    ).toBe(0);
    expect(rows.map((row) => row.registrations)).toEqual([0, 0]);
    expect(rows.map((row) => row.clickIdRegistrations)).toEqual([0, 0]);
  });

  it("does not retroactively attribute a historical registration to a later campaign page", () => {
    const rows = attributeRegistrationsToCampaignPages(
      [
        {
          id: "page-late",
          slug: "late-launch",
          title: "Late launch",
          utmCampaignDefault: "ops-track",
        },
      ],
      [
        {
          id: "r-historical",
          createdAt: new Date("2026-08-01T12:00:00.000Z"),
          firstTouchUtmCampaign: "ops-track",
          lastTouchUtmCampaign: "ops-track",
          firstTouchClickIds: null,
          lastTouchClickIds: null,
          attributionVisitorId: "v-historical",
        },
      ],
      [],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(rows[0]).toMatchObject({
      slug: "late-launch",
      registrations: 0,
      clickIdRegistrations: 0,
    });
  });

  it("picks a deterministic winner when two qualifying PageViews share a timestamp", () => {
    const sameInstant = new Date("2026-08-10T12:00:00.000Z");
    const registration = {
      id: "r-tie",
      createdAt: new Date("2026-08-10T18:00:00.000Z"),
      firstTouchUtmCampaign: null,
      lastTouchUtmCampaign: null,
      firstTouchClickIds: null,
      lastTouchClickIds: null,
      attributionVisitorId: "v-tie",
    };
    const viewExec = {
      id: "view-exec",
      visitorId: "v-tie",
      path: "/events/all-things-ai/c/exec",
      createdAt: sameInstant,
      gclid: "g-exec",
    };
    const viewOps = {
      id: "view-ops",
      visitorId: "v-tie",
      path: "/events/all-things-ai/c/ops",
      createdAt: sameInstant,
      gclid: "g-ops",
    };

    const run = (views: typeof viewExec[]) =>
      attributeRegistrationsToCampaignPages(pages, [registration], views, {
        lastTouch: true,
        eventSlug: "all-things-ai",
      });

    const forward = run([viewExec, viewOps]);
    const reverse = run([viewOps, viewExec]);

    expect(forward).toEqual(reverse);
    expect(forward).toEqual(run([viewExec, viewOps]));
    // last-touch + equal createdAt → larger PageView id wins (view-ops > view-exec).
    expect(forward.find((row) => row.slug === "ops")).toMatchObject({
      registrations: 1,
      clickIdRegistrations: 1,
    });
    expect(forward.find((row) => row.slug === "exec")).toMatchObject({
      registrations: 0,
      clickIdRegistrations: 0,
    });
  });

  it("does not count another event's registration on a campaign page with no qualifying view", () => {
    const rows = attributeRegistrationsToCampaignPages(
      [pages[0]],
      [
        {
          id: "r-event-b",
          createdAt: new Date("2026-08-10T12:00:00.000Z"),
          firstTouchUtmCampaign: null,
          lastTouchUtmCampaign: null,
          firstTouchClickIds: { gclid: "g-from-event-a" },
          lastTouchClickIds: { gclid: "g-from-event-a" },
          attributionVisitorId: "v-event-b",
        },
      ],
      [],
      { lastTouch: true, eventSlug: "all-things-ai" },
    );

    expect(rows[0]).toMatchObject({
      slug: "ops",
      registrations: 0,
      clickIdRegistrations: 0,
    });
  });

  it("attributes only via PageViews ordered by createdAt then id — no UTM fallback", () => {
    const source = readFileSync(
      join(process.cwd(), "src/lib/marketing-attribution-report.ts"),
      "utf8",
    );
    const pageViewQuery = source.slice(
      source.indexOf("client.pageView.findMany"),
    );
    expect(pageViewQuery).toContain(
      'orderBy: [{ createdAt: "asc" }, { id: "asc" }]',
    );
    expect(pageViewQuery).toContain("id: true");
    expect(source).not.toContain("touchCampaign");
    expect(source).not.toContain("utmMatches");
    expect(source).not.toContain("hasClickIdPayload");
  });
});

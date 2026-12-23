/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, Fragment } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  createSetsidPostgresRunner,
  describeWithPostgres,
} from "../helpers/postgres-harness";
import { resolveHomepageCampaignState } from "@/lib/homepage-campaign-server";
import { buildHomeRenderContext } from "@/lib/homepage-render-context";
import { loadHomepageSectionData } from "@/lib/homepage-section-data";
import { renderHomepage } from "@/lib/homepage-compose";
import {
  RENDERERS,
  type HomeRenderContext,
} from "@/components/homepage-renderers";

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return state.client;
  },
}));
const sql: string[] = [];
const calls: Array<{ model: string; operation: string; args: unknown }> = [];
const order = [
  "HERO",
  "SPONSOR_MARQUEE",
  "SIZZLE_REEL",
  "TRACKS",
  "PROGRAM_DAYS",
  "SPEAKERS",
  "TESTIMONIALS",
  "EVENTS_DIRECTORY",
  "NEWS",
  "NEWSLETTER",
  "CONTACT",
  "SITE_DIRECTORY",
];
const date = new Date("2028-06-01T12:00:00Z");

function markup(
  ctx: HomeRenderContext,
  plan: Parameters<typeof renderHomepage>[0],
) {
  return renderToStaticMarkup(
    createElement(Fragment, null, renderHomepage(plan, RENDERERS, ctx)),
  );
}

async function fullMarkup(
  ctx: HomeRenderContext,
  plan: Parameters<typeof renderHomepage>[0],
) {
  const stream = await renderToReadableStream(
    createElement(Fragment, null, renderHomepage(plan, RENDERERS, ctx)),
  );
  await stream.allReady;
  return new Response(stream).text();
}

function resetQueries() {
  sql.length = 0;
  calls.length = 0;
}

function boundedQueries(
  trackLimit: number,
  dayLimit: number,
  testimonialLimit: number,
) {
  expect(calls.filter((c) => c.model === "Track")).toEqual([
    {
      model: "Track",
      operation: "findMany",
      args: expect.objectContaining({
        take: trackLimit,
        where: expect.objectContaining({
          listed: true,
          event: expect.any(Object),
        }),
      }),
    },
  ]);
  const days = calls.filter(
    (c) =>
      c.model === "Event" &&
      "select" in (c.args as object) &&
      "eventDays" in (c.args as { select: object }).select,
  );
  expect(days).toEqual([
    {
      model: "Event",
      operation: "findUnique",
      args: expect.objectContaining({
        where: expect.objectContaining({ AND: expect.any(Array) }),
        select: expect.objectContaining({
          eventDays: expect.objectContaining({ take: dayLimit }),
        }),
      }),
    },
  ]);
  expect(calls.filter((c) => c.model === "EventTestimonial")).toEqual([
    {
      model: "EventTestimonial",
      operation: "findMany",
      args: expect.objectContaining({
        take: testimonialLimit,
        where: expect.objectContaining({
          status: "APPROVED",
          isHighlighted: true,
          consentedAt: { not: null },
          event: expect.any(Object),
        }),
      }),
    },
  ]);
  for (const table of ["Track", "EventDay", "EventTestimonial"]) {
    const reads = sql.filter((query) =>
      query.startsWith(`SELECT "public"."${table}".`),
    );
    expect(reads, table).toHaveLength(1);
    expect(reads[0], table).toMatch(/LIMIT/);
  }
}

describeWithPostgres(
  "marketing-first homepage defaults (#726)",
  (getDb) => {
    beforeEach(async () => {
      const db = getDb().client;
      await db.organization.deleteMany();
      await db.event.deleteMany();
      state.client = db.$extends({
        query: {
          $allModels: {
            async $allOperations({ model, operation, args, query }) {
              calls.push({ model, operation, args });
              return query(args);
            },
          },
        },
      });
      resetQueries();
    });

    async function fixture(size = 20) {
      const db = getDb().client;
      const event = await db.event.create({
        data: {
          name: "Public gathering",
          slug: "public-gathering",
          status: "PUBLISHED",
          visibility: "PUBLIC",
          startDate: date,
          endDate: date,
          timezone: "UTC",
        },
      });
      const org = await db.organization.create({
        data: { name: "Gathering", featuredEventId: event.id },
      });
      await db.track.createMany({
        data: Array.from({ length: size }, (_, i) => ({
          eventId: event.id,
          name: `Public track ${i}`,
          orderIndex: i,
          listed: true,
        })),
      });
      await db.track.create({
        data: {
          eventId: event.id,
          name: "Hidden track",
          listed: false,
          orderIndex: -1,
        },
      });
      await db.eventDay.createMany({
        data: Array.from({ length: size }, (_, i) => ({
          eventId: event.id,
          key: `day-${i}`,
          title: `Public day ${i}`,
          date,
          orderIndex: i,
        })),
      });
      await db.eventTestimonial.createMany({
        data: Array.from({ length: size }, (_, i) => ({
          eventId: event.id,
          authorName: `Public author ${i}`,
          quote: `Public quote ${i}`,
          orderIndex: i,
          status: "APPROVED",
          isHighlighted: true,
          consentedAt: date,
        })),
      });
      resetQueries();
      return { db, event, org };
    }

    it("uses marketing order and bounded public previews through the real default composition", async () => {
      await fixture();
      const campaign = await resolveHomepageCampaignState();
      expect(campaign.adopted).toBe(false);
      expect(campaign.plan.map((s) => s.type)).toEqual(order);
      expect(campaign.plan.find((s) => s.type === "TRACKS")?.config).toEqual({
        eyebrow: "Tracks",
        title: "Find your track",
        intro: null,
        outroEyebrow: null,
        outroTitle: null,
        outroBody: null,
      });
      expect(
        campaign.plan.find((s) => s.type === "PROGRAM_DAYS")?.config,
      ).toEqual({
        eyebrow: "Program",
        title: "Program at a glance",
      });
      const ctx = await buildHomeRenderContext(campaign);
      expect(ctx.sectionData.tracks).toHaveLength(12);
      expect(ctx.sectionData.programDays?.rows).toHaveLength(12);
      expect(ctx.sectionData.testimonials).toHaveLength(6);
      boundedQueries(12, 12, 6);
      const html = markup(
        ctx,
        campaign.plan.filter((s) =>
          ["TRACKS", "PROGRAM_DAYS", "TESTIMONIALS"].includes(s.type),
        ),
      );
      expect(html).toContain(">Tracks</p>");
      expect(html).toContain(">Find your track</h2>");
      expect(html).toContain(">Program</p>");
      expect(html).toContain(">Program at a glance</h2>");
      expect(html).not.toContain("Ten tracks");
      expect(html).not.toContain("Raleigh");
      expect(html).not.toContain("Tuesday 20 April");
      expect(html).toContain("Public track 0");
      expect(html).toContain("Public day 0");
      expect(html).toContain("Public quote 0");
      expect(html).not.toContain("Public track 12");
      expect(html).not.toContain("Public day 12");
      expect(html).not.toContain("Public quote 6");
      expect(html).not.toContain("Hidden track");
      expect(html.indexOf("Public track 0")).toBeLessThan(
        html.indexOf("Public day 0"),
      );
      expect(html.indexOf("Public day 0")).toBeLessThan(
        html.indexOf("Public quote 0"),
      );
      // Counts cover campaign resolution, shared homepage reads, footer links, and section loaders.
      expect(calls).toHaveLength(17);
      expect(sql).toHaveLength(29);
      const full = await fullMarkup(ctx, campaign.plan);
      expect(full).toContain("Find your track");
      expect(full.indexOf("Public quote 0")).toBeLessThan(
        full.indexOf('id="events"'),
      );
      // Include the directory's existing event and meetup reads during async rendering.
      expect(calls).toHaveLength(19);
      expect(sql).toHaveLength(34);
      boundedQueries(12, 12, 6);
    });

    it("keeps adopted order, hidden and omitted semantics, and configured copy authoritative", async () => {
      const { db, org } = await fixture();
      await db.homepageSection.createMany({
        data: [
          {
            organizationId: org.id,
            key: "quotes",
            type: "TESTIMONIALS",
            orderIndex: 0,
            isVisible: true,
          },
          {
            organizationId: org.id,
            key: "days",
            type: "PROGRAM_DAYS",
            orderIndex: 1,
            isVisible: true,
            config: { title: "Saved program title" },
          },
          {
            organizationId: org.id,
            key: "tracks",
            type: "TRACKS",
            orderIndex: 2,
            isVisible: true,
            config: { title: "Saved tracks title", trackList: "hide" },
          },
          {
            organizationId: org.id,
            key: "hero",
            type: "HERO",
            orderIndex: 3,
            isVisible: false,
          },
        ],
      });
      resetQueries();
      const campaign = await resolveHomepageCampaignState();
      expect(campaign.adopted).toBe(true);
      expect(campaign.plan.map((s) => s.key)).toEqual([
        "quotes",
        "days",
        "tracks",
      ]);
      const ctx = await buildHomeRenderContext(campaign);
      expect(ctx.sectionData.tracks).toHaveLength(20);
      expect(ctx.sectionData.programDays?.rows).toHaveLength(20);
      expect(ctx.sectionData.testimonials).toHaveLength(20);
      boundedQueries(100, 100, 100);
      const html = markup(ctx, campaign.plan);
      expect(html).toContain("Saved program title");
      expect(html).toContain("Saved tracks title");
      expect(html).not.toContain("Public track");
      expect(html.indexOf("Public quote 19")).toBeLessThan(
        html.indexOf("Saved program title"),
      );
      expect(html.indexOf("Saved program title")).toBeLessThan(
        html.indexOf("Saved tracks title"),
      );
      await db.homepageSection.updateMany({ data: { isVisible: false } });
      const hidden = await resolveHomepageCampaignState();
      expect(hidden.plan).toEqual([]);
      resetQueries();
      expect(
        await loadHomepageSectionData(hidden.plan, {
          orgId: org.id,
          featuredEventId: null,
        }),
      ).toEqual({});
      expect(calls).toEqual([]);
    });

    it("bounds adopted overflow in SQL and invokes repeated configured types only once", async () => {
      const { db, org } = await fixture(120);
      await db.homepageSection.createMany({
        data: [
          {
            organizationId: org.id,
            key: "tracks-a",
            type: "TRACKS",
            orderIndex: 0,
            isVisible: true,
          },
          {
            organizationId: org.id,
            key: "tracks-b",
            type: "TRACKS",
            orderIndex: 1,
            isVisible: true,
          },
          {
            organizationId: org.id,
            key: "days",
            type: "PROGRAM_DAYS",
            orderIndex: 2,
            isVisible: true,
          },
          {
            organizationId: org.id,
            key: "quotes",
            type: "TESTIMONIALS",
            orderIndex: 3,
            isVisible: true,
          },
        ],
      });
      resetQueries();
      const campaign = await resolveHomepageCampaignState();
      const ctx = await buildHomeRenderContext(campaign);
      expect(campaign.plan.map((s) => s.key)).toEqual([
        "tracks-a",
        "tracks-b",
        "days",
        "quotes",
      ]);
      expect(ctx.sectionData.tracks).toHaveLength(100);
      expect(ctx.sectionData.programDays?.rows).toHaveLength(100);
      expect(ctx.sectionData.testimonials).toHaveLength(100);
      boundedQueries(100, 100, 100);
      const html = markup(ctx, campaign.plan);
      expect(html).not.toContain("Public quote 100");
      expect(html).not.toContain("Public track 100");
      expect(html).not.toContain("Public day 100");
    });

    it("keeps an empty public featured event silent and retains legacy public visibility", async () => {
      const { db, event } = await fixture();
      await db.event.update({
        where: { id: event.id },
        data: { visibility: null, scheduleStatus: "DRAFT" },
      });
      const campaign = await resolveHomepageCampaignState();
      const populated = await buildHomeRenderContext(campaign);
      // Marketing tracks/days are public event information, independent of session schedule publication.
      expect(populated.sectionData.tracks).toHaveLength(12);
      expect(populated.sectionData.programDays?.rows).toHaveLength(12);
      await db.track.deleteMany();
      await db.eventDay.deleteMany();
      await db.eventTestimonial.deleteMany();
      resetQueries();
      const ctx = await buildHomeRenderContext(campaign);
      boundedQueries(12, 12, 6);
      for (const type of ["TRACKS", "PROGRAM_DAYS", "TESTIMONIALS"]) {
        expect(
          markup(
            ctx,
            campaign.plan.filter((s) => s.type === type),
          ),
        ).toBe("");
      }
    });

    it("renders no new section, heading, placeholder or link on a fresh no-data install", async () => {
      const campaign = await resolveHomepageCampaignState();
      expect(campaign.plan.map((s) => s.type)).toEqual(order);
      const ctx = await buildHomeRenderContext(campaign);
      for (const type of ["TRACKS", "PROGRAM_DAYS", "TESTIMONIALS"]) {
        expect(
          markup(
            ctx,
            campaign.plan.filter((s) => s.type === type),
          ),
        ).toBe("");
      }
      expect(
        calls.filter((c) => ["Track", "EventTestimonial"].includes(c.model)),
      ).toEqual([]);
      expect(calls).toHaveLength(12);
      expect(sql).toHaveLength(21);
      const full = await fullMarkup(ctx, campaign.plan);
      expect(full).not.toContain("Find your track");
      expect(full).not.toContain("Program at a glance");
      expect(full).not.toContain('aria-label="Testimonials"');
      expect(calls).toHaveLength(14);
      expect(sql).toHaveLength(26);
    });

    it.each(["PRIVATE", "DRAFT", "CANCELLED"] as const)(
      "excludes %s events at the database boundary for default and adopted plans",
      async (gate) => {
        const { db, event, org } = await fixture();
        const campaign = await resolveHomepageCampaignState();
        await db.event.update({
          where: { id: event.id },
          data: gate === "PRIVATE" ? { visibility: gate } : { status: gate },
        });
        for (const plan of [
          campaign.plan,
          campaign.plan.map((s) => ({ ...s, isDefault: false })),
        ]) {
          const sectionData = await loadHomepageSectionData(plan, {
            orgId: org.id,
            featuredEventId: event.id,
          });
          for (const type of ["TRACKS", "PROGRAM_DAYS", "TESTIMONIALS"]) {
            expect(
              markup(
                { sectionData } as HomeRenderContext,
                plan.filter((s) => s.type === type),
              ),
            ).toBe("");
          }
        }
      },
    );

    it("filters moderation, highlighting and consent before applying the testimonial preview budget", async () => {
      const { db, event, org } = await fixture();
      await db.eventTestimonial.createMany({
        data: [
          {
            status: "PENDING" as const,
            isHighlighted: true,
            consentedAt: date,
          },
          {
            status: "REJECTED" as const,
            isHighlighted: true,
            consentedAt: date,
          },
          {
            status: "APPROVED" as const,
            isHighlighted: false,
            consentedAt: date,
          },
          {
            status: "APPROVED" as const,
            isHighlighted: true,
            consentedAt: null,
          },
        ].map((gate, i) => ({
          ...gate,
          eventId: event.id,
          authorName: "Ineligible author",
          quote: `Ineligible quote ${i}`,
          orderIndex: -10 + i,
        })),
      });
      const campaign = await resolveHomepageCampaignState();
      for (const [plan, limit] of [
        [campaign.plan, 6],
        [campaign.plan.map((s) => ({ ...s, isDefault: false })), 100],
      ] as const) {
        resetQueries();
        const sectionData = await loadHomepageSectionData(plan, {
          orgId: org.id,
          featuredEventId: event.id,
        });
        expect(sectionData.testimonials).toHaveLength(Math.min(limit, 20));
        const html = markup(
          { sectionData } as HomeRenderContext,
          plan.filter((s) => s.type === "TESTIMONIALS"),
        );
        expect(html).not.toContain("Ineligible");
        expect(html.match(/<blockquote/g)).toHaveLength(Math.min(limit, 20));
        boundedQueries(limit === 6 ? 12 : 100, limit === 6 ? 12 : 100, limit);
      }
    });
  },
  {
    runChild: createSetsidPostgresRunner(),
    createClient: (databaseUrl) => {
      const client = new PrismaClient({
        adapter: new PrismaPg({ connectionString: databaseUrl }),
        log: [{ emit: "event", level: "query" }],
      });
      client.$on("query", (event) => {
        sql.push(event.query);
      });
      return client;
    },
  },
);

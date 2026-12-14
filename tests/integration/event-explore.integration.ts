/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mkdir, writeFile } from "node:fs/promises";
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { ExploreSection } from "@/app/(public)/events/[eventSlug]/components/landing-sections/explore";
import { renderToString, renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  createSetsidPostgresRunner,
  describeWithPostgres,
} from "../helpers/postgres-harness";
import { createRequire } from "node:module";
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options?: { url?: string }) => { window: Window };
};
import { EVENT_PAGE_SECTION_KEYS } from "@/lib/event-page-config";
import {
  updateEventPageConfig,
  reorderEventPageSections,
  setEventPageSectionVisibility,
} from "@/app/(admin)/organizer/events/[slug]/settings/actions/event-page";
import { loadEventExplore } from "@/lib/event-explore";
import EventPage from "@/app/(public)/events/[eventSlug]/page";

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return state.client;
  },
}));
vi.mock("@/lib/event-permission", async (original) => ({
  ...(await original<object>()),
  requireEventPermission: vi.fn(),
}));
vi.mock("next/cache", async (original) => ({
  ...(await original<object>()),
  revalidatePath: vi.fn(),
}));
const date = new Date("2099-06-01T12:00:00Z");
const sql: string[] = [];
const calls: Array<{
  model: string;
  operation: string;
  args: unknown;
  rows: number;
}> = [];
async function render() {
  return renderToStaticMarkup(
    await EventPage({
      params: Promise.resolve({ eventSlug: "explore-gathering" }),
      searchParams: Promise.resolve({}),
    }),
  );
}

describeWithPostgres(
  "event Explore production composition (#726)",
  (getDb) => {
    beforeEach(async () => {
      const db = getDb().client;
      await db.organization.deleteMany();
      await db.event.deleteMany();
      await db.venue.deleteMany();
      state.client = db.$extends({
        query: {
          $allModels: {
            async $allOperations({ model, operation, args, query }) {
              const result = await query(args);
              calls.push({
                model,
                operation,
                args,
                rows: Array.isArray(result)
                  ? result.length
                  : Number(Boolean(result)),
              });
              return result;
            },
          },
        },
      });
      calls.length = 0;
      sql.length = 0;
    });
    async function fixture() {
      const db = getDb().client;
      const event = await db.event.create({
        data: {
          slug: "explore-gathering",
          name: "Explore gathering",
          status: "PUBLISHED",
          visibility: "PUBLIC",
          scheduleStatus: "PUBLISHED",
          eventType: "CONFERENCE",
          startDate: date,
          endDate: new Date("2099-06-02T12:00:00Z"),
          timezone: "UTC",
          agentEnabled: false,
          venue: {
            create: {
              name: "Gathering Hall",
              address: "1 Example Way",
              city: "Example City",
              state: "EX",
              zip: "00000",
              country: "US",
            },
          },
        },
      });
      await db.session.create({
        data: {
          eventId: event.id,
          title: "Public session",
          startTime: date,
          endTime: new Date("2099-06-01T13:00:00Z"),
          isPublished: true,
          speakerName: "Example Speaker",
          speakerTitle: "Owned title",
          speakerCompany: "Owned company",
        },
      });
      await db.faqItem.create({
        data: {
          eventId: event.id,
          question: "Where do I arrive?",
          answer: "At the hall.",
          isPublished: true,
        },
      });
      calls.length = 0;
      sql.length = 0;
      return { db, event };
    }
    function tour(html: string) {
      return new JSDOM(html).window.document.querySelector(
        'section[aria-labelledby="explore-heading"]',
      );
    }
    async function ticket(eventId: string, quantity = 10, price = 0) {
      const db = getDb().client;
      await db.event.update({
        where: { id: eventId },
        data: { ticketSaleOpen: true },
      });
      return db.ticketType.create({
        data: { eventId, name: "Admission", quantity, price },
      });
    }
    it.each([0, 1, 2])(
      "omits the entire tour below threshold (%i destinations)",
      async (count) => {
        const { db, event } = await fixture();
        await db.session.deleteMany();
        if (count < 2) await db.faqItem.deleteMany();
        if (count < 1)
          await db.event.update({
            where: { id: event.id },
            data: { venueId: null },
          });
        const html = await render();
        expect(tour(html)).toBeNull();
        expect(html).not.toContain("Explore the event");
        expect(
          await loadEventExplore({
            event: await db.event.findUniqueOrThrow({ where: { id: event.id }, include: { venue: true } }),
            ticketCta: { kind: "hidden" },
            showTickets: false,
          }),
        ).toEqual([]);
      },
    );
    it("keeps saved order, hidden Explore and omitted Explore authoritative over defaults and legacy JSON", async () => {
      const { db, event } = await fixture();
      await db.eventPageConfig.create({
        data: {
          eventId: event.id,
          sections: [{ key: "explore", visible: true }],
        },
      });
      await db.eventPageSection.createMany({
        data: [
          { eventId: event.id, sectionKey: "hero", position: 1 },
          { eventId: event.id, sectionKey: "explore", position: 0 },
        ],
      });
      const html = await render();
      const exploreIndex = html.indexOf('id="explore-heading"');
      const heroIndex = html.indexOf('id="event-hero-heading"');
      expect(exploreIndex).toBeGreaterThanOrEqual(0);
      expect(heroIndex).toBeGreaterThanOrEqual(0);
      expect(exploreIndex).toBeLessThan(heroIndex);
      await db.eventPageSection.updateMany({
        where: { sectionKey: "explore" },
        data: { isVisible: false },
      });
      expect(tour(await render())).toBeNull();
      await db.eventPageSection.deleteMany({
        where: { sectionKey: "explore" },
      });
      expect(tour(await render())).toBeNull();
      await db.eventPageSection.deleteMany();
      expect(tour(await render())).not.toBeNull();
      await db.eventPageConfig.update({
        where: { eventId: event.id },
        data: { sections: [{ key: "hero", visible: true }] },
      });
      expect(tour(await render())).toBeNull();
    });
    it.each(["PRIVATE"] as const)(
      "does not discover %s events",
      async (visibility) => {
        const { db, event } = await fixture();
        await db.event.update({
          where: { id: event.id },
          data: { visibility },
        });
        expect(tour(await render())).toBeNull();
      },
    );
    it.each(["DRAFT", "CANCELLED"] as const)(
      "does not discover %s events",
      async (status) => {
        const { db, event } = await fixture();
        await db.event.update({ where: { id: event.id }, data: { status } });
        expect(tour(await render())).toBeNull();
      },
    );
    it("excludes unpublished, wrong-event, empty and out-of-window sources", async () => {
      const { db, event } = await fixture();
      await db.session.updateMany({ data: { isPublished: false } });
      await db.faqItem.updateMany({ data: { isPublished: false } });
      const other = await db.event.create({
        data: {
          slug: "other",
          name: "Other",
          status: "PUBLISHED",
          startDate: date,
          endDate: date,
        },
      });
      await db.session.create({
        data: {
          eventId: other.id,
          title: "Other session",
          speakerName: "Other speaker",
          startTime: date,
          endTime: date,
          isPublished: true,
        },
      });
      expect(tour(await render())).toBeNull();
      await db.session.updateMany({
        where: { eventId: event.id },
        data: { isPublished: true, title: " ", speakerName: " " },
      });
      await db.faqItem.updateMany({
        data: { isPublished: true, question: " ", answer: " " },
      });
      expect(tour(await render())).toBeNull();
      await db.session.updateMany({
        where: { eventId: event.id },
        data: {
          title: "Outside window",
          speakerName: "Outside speaker",
          startTime: new Date("2090-01-01"),
          endTime: new Date("2090-01-02"),
        },
      });
      expect(tour(await render())).toBeNull();
      await db.event.update({
        where: { id: event.id },
        data: { scheduleStatus: "DRAFT" },
      });
      expect(tour(await render())).toBeNull();
    });
    it.each([0, 5000])(
      "uses exact neutral external-ticket copy despite leftover native price %i",
      async (price) => {
        const { db, event } = await fixture();
        await ticket(event.id, 1, price);
        await db.event.update({
          where: { id: event.id },
          data: { externalTicketUrl: "https://tickets.example.org/options", totalCapacity: 1 },
        });
        const html = await render();
        const card = tour(html)!
          .querySelector('a[href="https://tickets.example.org/options"]')!
          .closest("li")!;
        expect(card.textContent).toBe("View ticket optionsRegistration open. View ticket options.");
        const band = new JSDOM(html).window.document.querySelector(
          'section[aria-labelledby="tickets-heading"]',
        )!;
        expect(band.textContent).toContain("Secure your seat — registration is open now.");
        expect(html).not.toContain('href="/events/explore-gathering/register"');
        expect(html).not.toMatch(
          /Only 1 spot|Free registration|Paid registration/,
        );
      },
    );
    it("ignores stale native capacity and saved register overrides for external-ticket events", async () => {
      const { db, event } = await fixture();
      await ticket(event.id, 0, 5000);
      await db.event.update({
        where: { id: event.id },
        data: { externalTicketUrl: "https://tickets.example.org/options", totalCapacity: 1 },
      });
      await db.eventPageConfig.create({
        data: { eventId: event.id, heroCtaLabel: "Free admission", heroCtaHref: "/events/explore-gathering/register" },
      });
      let html = await render();
      expect(html).not.toContain('href="/events/explore-gathering/register"');
      expect(
        new JSDOM(html).window.document.querySelector(
          'section[aria-labelledby="tickets-heading"]',
        )!.textContent,
      ).not.toContain("Free admission");
      await db.event.update({
        where: { id: event.id },
        data: { ticketSaleOpen: false },
      });
      html = await render();
      expect(html).not.toMatch(
        /Only 1 spot|Sold out|Registration open\. View ticket options\./,
      );
    });
    it.each(["sold-out", "capacity"])(
      "never restores native registration when %s even with saved fallback",
      async (mode) => {
        const { db, event } = await fixture();
        const tier = await ticket(event.id, mode === "sold-out" ? 1 : 10);
        if (mode === "capacity") {
          await db.event.update({
            where: { id: event.id },
            data: { totalCapacity: 1 },
          });
        }
        await db.registration.create({
          data: {
            eventId: event.id,
            ticketTypeId: tier.id,
            firstName: "Test",
            lastName: "Guest",
            email: "guest@example.invalid",
            status: "CONFIRMED",
          },
        });
        await db.eventPageConfig.create({
          data: { eventId: event.id, heroCtaLabel: "Saved registration", heroCtaHref: "/events/explore-gathering/register" },
        });
        expect(await render()).not.toContain(
          'href="/events/explore-gathering/register"',
        );
        const org = await db.organization.create({
          data: { name: "Test organization", featuredEventId: event.id },
        });
        await db.homepageSection.create({
          data: {
            organizationId: org.id,
            key: "hero",
            type: "HERO",
            orderIndex: 0,
          },
        });
        expect(await render()).not.toContain(
          'href="/events/explore-gathering/register"',
        );
        expect(tour(await render())).toBeNull();
      },
    );
    it("never restores a legacy native ticket alias when adopted homepage sales are paused", async () => {
      const { db, event } = await fixture();
      await db.eventPageConfig.create({
        data: { eventId: event.id, heroCtaLabel: "Saved registration", heroCtaHref: "/events/explore-gathering/tickets" },
      });
      const org = await db.organization.create({
        data: { name: "Test organization", featuredEventId: event.id },
      });
      await db.homepageSection.create({
        data: {
          organizationId: org.id,
          key: "hero",
          type: "HERO",
          orderIndex: 0,
        },
      });

      const html = await render();
      expect(html).not.toContain('href="/events/explore-gathering/tickets"');
      expect(html).not.toContain('href="/events/explore-gathering/register"');
      for (const href of ["/events/explore-gathering//register", "/events/explore-gathering/tickets/"]) {
        await db.eventPageConfig.update({ where: { eventId: event.id }, data: { heroCtaHref: href } });
        expect(await render()).not.toContain(`href="${href}"`);
      }
    });
    it.each([
      "javascript:alert(1)",
      "//evil.example/path",
      "/\\evil.example/path",
      "https://localhost/path",
      "http://localhost/path",
    ])("rejects unsafe saved fallback %s", async (href) => {
      const { db, event } = await fixture();
      await ticket(event.id);
      await db.eventPageConfig.create({
        data: { eventId: event.id, heroCtaLabel: "Saved unsafe action", heroCtaHref: href },
      });
      let doc = new JSDOM(await render()).window.document;
      expect(
        [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      ).not.toContain(href);
      const org = await db.organization.create({
        data: { name: "Test organization", featuredEventId: event.id },
      });
      await db.homepageSection.create({
        data: {
          organizationId: org.id,
          key: "hero",
          type: "HERO",
          orderIndex: 0,
        },
      });
      await db.event.update({
        where: { id: event.id },
        data: { ticketSaleOpen: false },
      });
      doc = new JSDOM(await render()).window.document;
      expect(
        [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      ).not.toContain(href);
    });
    it("supports explicitly adding, reordering and hiding Explore through the production editor writer", async () => {
      const { db, event } = await fixture();
      await db.eventPageSection.create({
        data: { eventId: event.id, sectionKey: "hero", position: 0 },
      });
      expect(tour(await render())).toBeNull();
      const added = await setEventPageSectionVisibility(
        event.id,
        "explore",
        true,
        null,
      );
      const reordered = await reorderEventPageSections(
        event.id,
        [
          "explore",
          ...EVENT_PAGE_SECTION_KEYS.filter((key) => key !== "explore"),
        ],
        added.configUpdatedAt,
      );
      const html = await render();
      const exploreIndex = html.indexOf('id="explore-heading"');
      const heroIndex = html.indexOf('id="event-hero-heading"');
      expect(exploreIndex).toBeGreaterThanOrEqual(0);
      expect(heroIndex).toBeGreaterThanOrEqual(0);
      expect(exploreIndex).toBeLessThan(heroIndex);
      await setEventPageSectionVisibility(
        event.id,
        "explore",
        false,
        reordered.configUpdatedAt,
      );
      expect(tour(await render())).toBeNull();
      expect(
        await db.eventPageSection.findUnique({
          where: {
            eventId_sectionKey: { eventId: event.id, sectionKey: "explore" },
          },
        }),
      ).toMatchObject({ isVisible: false, position: 0 });
    });
    it('mutation: a missing Explore heading fails the order presence guard', () => {
      const html = '<h1 id="event-hero-heading">Example event</h1>';
      const exploreIndex = html.indexOf('id="explore-heading"');
      const heroIndex = html.indexOf('id="event-hero-heading"');
      expect(() => {
        expect(exploreIndex).toBeGreaterThanOrEqual(0);
        expect(heroIndex).toBeGreaterThanOrEqual(0);
        expect(exploreIndex).toBeLessThan(heroIndex);
      }).toThrow();
    });
    it("pins all six destinations, complete product copy, and SQL/returned-row budgets", async () => {
      const { db, event } = await fixture();
      await ticket(event.id);
      const tier = await db.sponsorTier.create({
        data: {
          eventId: event.id,
          name: "Supporter",
          price: 0,
          benefits: {},
          logoSize: "small",
        },
      });
      const sponsor = await db.sponsor.create({
        data: { companyName: "Public supporter", contactName: "Test contact", contactEmail: "contact@example.invalid" },
      });
      await db.eventSponsor.create({
        data: {
          eventId: event.id,
          sponsorId: sponsor.id,
          tierId: tier.id,
          paid: true,
        },
      });
      await db.session.createMany({
        data: Array.from({ length: 40 }, (_, i) => ({
          eventId: event.id,
          title: `Talk ${i}`,
          speakerName: `Speaker ${i}`,
          startTime: date,
          endTime: date,
          isPublished: true,
        })),
      });
      await db.faqItem.createMany({
        data: Array.from({ length: 40 }, (_, i) => ({
          eventId: event.id,
          question: `Question ${i}`,
          answer: "Published answer",
          isPublished: true,
        })),
      });
      const current = await db.event.findUniqueOrThrow({ where: { id: event.id }, include: { venue: true } });
      calls.length = 0;
      sql.length = 0;
      const cards = await loadEventExplore({
        event: current,
        ticketCta: {
          kind: "native",
          href: "/events/explore-gathering/register",
          external: false,
        },
        showTickets: true,
      });
      expect(cards).toEqual([
        {
          key: "schedule",
          title: "Explore the schedule",
          body: "Browse the published event program.",
          href: "/events/explore-gathering/schedule",
        },
        {
          key: "speakers",
          title: "Meet the speakers",
          body: "Discover the people presenting at this event.",
          href: "/events/explore-gathering/speakers",
        },
        {
          key: "sponsors",
          title: "Meet the sponsors",
          body: "Discover the organizations supporting this event.",
          href: "/events/explore-gathering/sponsors",
        },
        {
          key: "venue",
          title: "Plan your visit",
          body: "Find venue details and travel information.",
          href: "/events/explore-gathering/venue",
        },
        {
          key: "faq",
          title: "Read the event FAQ",
          body: "Find answers to common event questions.",
          href: "/events/explore-gathering/faq",
        },
        {
          key: "tickets",
          title: "View ticket options",
          body: "Browse available tickets and register for this event.",
          href: "/events/explore-gathering/register",
        },
      ]);
      expect(calls).toHaveLength(3);
      expect(calls.every((call) => call.rows <= 1)).toBe(true);
      expect(calls.some((call) => call.model === "Event")).toBe(false);
      for (const model of ["FaqItem", "EventSponsor"]) expect(calls.find((call) => call.model === model)!.args).toMatchObject({ where: { eventId: event.id }, take: 1 });
      expect(
        calls
          .filter((call) => call.model === "Session")
          .map((call) => call.args),
      ).toEqual([
        expect.objectContaining({
          take: 1,
          where: expect.objectContaining({
            eventId: event.id,
            isPublished: true,
          }),
        }),
      ]);
      const rosterSQL = sql.filter((query) => query.includes('DISTINCT ON (person_key)'));
      expect(rosterSQL).toHaveLength(1);
      expect(rosterSQL[0]).toMatch(/LIMIT \$\d+/);
      expect(rosterSQL[0]).toContain('s."eventId" =');
      expect(rosterSQL[0]).toContain('s."isPublished" = true');
      expect(rosterSQL[0]).toContain('LEFT JOIN "SessionSpeaker"');
      expect(sql.length).toBeLessThanOrEqual(8);
      for (const table of [
        "Session",
        "FaqItem",
        "EventSponsor",
      ]) {
        const reads = sql.filter((query) =>
          query.startsWith(`SELECT "public"."${table}".`),
        );
        expect(reads.length, table).toBeGreaterThan(0);
        expect(
          reads.every((query) => query.includes("LIMIT")),
          table,
        ).toBe(true);
      }
      const loaderSQL = sql.length;
      const loaderOperations = calls.length;
      calls.length = 0;
      sql.length = 0;
      const publicHtml = await render();
      await mkdir(".audit", { recursive: true });
      await writeFile(".audit/explore-page.html", publicHtml);
      const section = tour(publicHtml)!;
      expect(section.querySelector("h2")!.textContent).toBe("Explore the event");
      expect([...section.querySelectorAll("li")].map((item) => item.textContent)).toEqual(cards.map((card) => card.title + card.body));
      expect(calls.length).toBeLessThanOrEqual(30);
      expect(sql.length).toBeLessThanOrEqual(45);
      await writeFile(".audit/explore-query-evidence.json", JSON.stringify({
        loaderOperations, loaderSQL, fullPageOperations: calls.length, fullPageSQL: sql.length,
      }, null, 2));
      await db.eventSponsor.updateMany({
        data: { paid: false, pipelineStage: "PROSPECT" },
      });
      expect(tour(await render())!.textContent).not.toContain(
        "Meet the sponsors",
      );
    });
    it("does not read or override owned speaker snapshots with profiles or CFP data", async () => {
      const { db, event } = await fixture();
      const session = await db.session.findFirstOrThrow();
      await db.cfpSubmission.create({
        data: {
          eventId: event.id,
          sessionId: session.id,
          firstName: "Example",
          lastName: "Speaker",
          email: "speaker@example.invalid",
          bio: "Private bio",
          talkTitle: "Talk",
          talkAbstract: "Abstract",
          talkFormat: "SESSION",
          talkLevel: "BEGINNER",
          jobTitle: "CFP fallback title",
          organization: "CFP fallback company",
        },
      });
      const html = await render();
      expect(html).toContain("Owned title");
      expect(html).toContain("Owned company");
      expect(tour(html)!.textContent).not.toMatch(
        /Owned title|CFP fallback|Private bio/,
      );
      expect(
        calls.some((call) =>
          ["CfpSubmission", "UserProfile"].includes(call.model),
        ),
      ).toBe(false);
    });
    it.each(["closed", "past", "completed"])(
      "hides registration for %s events",
      async (state) => {
        const { db, event } = await fixture();
        await ticket(event.id);
        await db.event.update({
          where: { id: event.id },
          data:
            state === "closed"
              ? { ticketSaleOpen: false }
              : state === "past"
                ? { endDate: new Date("2000-01-01") }
                : { status: "COMPLETED" },
        });
        expect(await render()).not.toContain(
          'href="/events/explore-gathering/register"',
        );
      },
    );
    it("hydrates the PostgreSQL-backed tour without mismatches and preserves unique link names", async () => {
      const { event } = await fixture();
      const cards = await loadEventExplore({
        event: await getDb().client.event.findUniqueOrThrow({ where: { id: event.id }, include: { venue: true } }),
        ticketCta: { kind: "hidden" },
        showTickets: false,
      });
      const element = createElement(ExploreSection, { cards });
      const html = renderToString(element);
      const dom = new JSDOM('<div id="root">' + html + "</div>", {
        url: "https://site.example/events/explore-gathering",
      });
      const saved = new Map(
        [
          "window",
          "document",
          "navigator",
          "self",
          "IS_REACT_ACT_ENVIRONMENT",
        ].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
      );
      Object.defineProperties(globalThis, {
        self: { configurable: true, value: dom.window },
        window: { configurable: true, value: dom.window },
        document: { configurable: true, value: dom.window.document },
        navigator: { configurable: true, value: dom.window.navigator },
        IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
      });
      const errors: unknown[] = [];
      const consoleError = vi.spyOn(console, "error");
      const container = dom.window.document.getElementById("root")!;
      let root: ReturnType<typeof hydrateRoot> | undefined;
      try {
        await act(async () => {
          root = hydrateRoot(container, element, {
            onRecoverableError: (error) => errors.push(error),
          });
        });
        expect(errors).toEqual([]);
        expect(consoleError).not.toHaveBeenCalled();
        expect(container.innerHTML).toBe(html);
        const links = [...container.querySelectorAll("a")];
        expect(new Set(links.map((link) => link.textContent)).size).toBe(cards.length);
        expect(links.map((link) => link.getAttribute("href"))).toEqual(cards.map((card) => card.href));
        expect(
          links.every((link) =>
            link.className.includes("focus-visible:outline"),
          ),
        ).toBe(true);
        expect(
          renderToStaticMarkup(
            createElement(ExploreSection, { cards: cards.slice(0, 2) }),
          ),
        ).toBe("");
      } finally {
        if (root) await act(async () => root!.unmount());
        consoleError.mockRestore();
        dom.window.close();
        for (const [key, descriptor] of saved) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
      }
    });
    it("uses occupying inventory rather than cancelled registrations for native capacity", async () => {
      const { db, event } = await fixture();
      const tier = await ticket(event.id);
      await db.event.update({
        where: { id: event.id },
        data: { totalCapacity: 1 },
      });
      await db.registration.create({
        data: {
          eventId: event.id,
          ticketTypeId: tier.id,
          firstName: "Test",
          lastName: "Guest",
          email: "guest@example.invalid",
          status: "CANCELLED",
        },
      });
      expect(await render()).toContain('href="/events/explore-gathering/register"');
    });
    it("keeps validated pre-sale waitlist fallbacks and normalizes public HTTPS destinations", async () => {
      const { db, event } = await fixture();
      await ticket(event.id, 0);
      const org = await db.organization.create({
        data: { name: "Test organization", featuredEventId: event.id },
      });
      await db.homepageSection.create({
        data: {
          organizationId: org.id,
          key: "hero",
          type: "HERO",
          orderIndex: 0,
        },
      });
      await db.eventPageConfig.create({
        data: { eventId: event.id, heroCtaLabel: "Join waitlist", heroCtaHref: "/waitlist" },
      });
      expect(await render()).toContain('href="/waitlist"');
      await db.eventPageConfig.update({
        where: { eventId: event.id },
        data: { heroCtaHref: "https://WAITLIST.example.org" },
      });
      expect(await render()).toContain('href="https://waitlist.example.org/"');
      expect(tour(await render())).toBeNull();
    });
    it("recognizes owned speaker rows without loading a roster or presenting borrowed identity", async () => {
      const { db } = await fixture();
      const session = await db.session.findFirstOrThrow();
      await db.session.update({
        where: { id: session.id },
        data: { speakerName: null },
      });
      await db.sessionSpeaker.createMany({
        data: Array.from({ length: 40 }, (_, i) => ({
          sessionId: session.id,
          name: `Row speaker ${i}`,
          title: "Owned row title",
          company: "Owned row company",
        })),
      });
      expect(tour(await render())!.textContent).toContain("Meet the speakers");
      expect(
        calls
          .filter((call) => call.model === "SessionSpeaker")
          .every((call) => call.rows <= 1),
      ).toBe(true);
      await db.session.update({
        where: { id: session.id },
        data: { isPublished: false },
      });
      expect(tour(await render())).toBeNull();
    });
    it.each([
      ["PUBLIC", "PUBLISHED", true],
      ["PRIVATE", "PUBLISHED", false], ["PUBLIC", "DRAFT", false],
    ] as const)("binds Explore to the current %s/%s page", async (visibility, status, visible) => {
      const { db, event } = await fixture();
      const current = await db.event.update({ where: { id: event.id }, data: { visibility, status }, include: { venue: true } });
      const cards = await loadEventExplore({ event: current, ticketCta: { kind: "hidden" }, showTickets: false });
      expect(cards.length > 0).toBe(visible);
      expect(Boolean(tour(await render()))).toBe(visible);
    });
    it("supports persisted public content and excludes private content from bounded Explore", async () => {
      const { db, event } = await fixture();
      const current = await db.event.findUniqueOrThrow({ where: { id: event.id }, include: { venue: true } });
      expect(current.visibility).toBe("PUBLIC");
      expect(await loadEventExplore({ event: current, ticketCta: { kind: "hidden" }, showTickets: false })).toHaveLength(4);
      const privateEvent = await db.event.update({ where: { id: event.id }, data: { visibility: "PRIVATE" }, include: { venue: true } });
      expect(await loadEventExplore({ event: privateEvent, ticketCta: { kind: "hidden" }, showTickets: false })).toEqual([]);
    });
    it("preserves a legacy HTTP CTA through public reads and an unrelated organizer save", async () => {
      const { db, event } = await fixture();
      await ticket(event.id);
      const config = await db.eventPageConfig.create({ data: { eventId: event.id, heroCtaHref: "http://partner.example/signup", heroCtaLabel: "Join us" } });
      expect(await render()).toContain('href="http://partner.example/signup"');
      await updateEventPageConfig(event.id, { ...config, sections: [], heroHeadline: "Updated headline", expectedUpdatedAt: config.updatedAt.toISOString() });
      expect((await db.eventPageConfig.findUniqueOrThrow({ where: { eventId: event.id } })).heroCtaHref).toBe("http://partner.example/signup");
      expect(await render()).toContain('href="http://partner.example/signup"');
    });
    it("does not query registration occupancy or ticket inventory for a recording-only page", async () => {
      const { db, event } = await fixture();
      await db.event.update({ where: { id: event.id }, data: { status: "COMPLETED", totalCapacity: 1 } });
      const session = await db.session.findFirstOrThrow({ where: { eventId: event.id } });
      await db.virtualSession.create({ data: { sessionId: session.id, provider: "YOUTUBE_LIVE", youtubeVideoId: "dQw4w9WgXcQ" } });
      calls.length = 0;
      const html = await render();
      expect(html).toContain("dQw4w9WgXcQ");
      expect(calls.filter((call) => call.model === "Registration")).toEqual([]);
      expect(tour(html)).toBeNull();
    });
    it("renders a fresh empty install safely", async () => {
      const db = getDb().client;
      expect(
        await loadEventExplore({
          event: { id: "absent", slug: "absent", status: "DRAFT", visibility: "PRIVATE", eventType: "CONFERENCE", scheduleStatus: "DRAFT", startDate: date, endDate: date, venue: null },
          ticketCta: { kind: "hidden" },
          showTickets: false,
        }),
      ).toEqual([]);
      await db.event.create({
        data: {
          slug: "explore-gathering",
          name: "Fresh",
          startDate: date,
          endDate: date,
          status: "PUBLISHED",
          agentEnabled: false,
        },
      });
      expect(tour(await render())).toBeNull();
    });
    it("renders a content-backed tour through the real default public page", async () => {
      const { db } = await fixture();
      await db.session.updateMany({ data: { speakerName: null } });
      const html = await render();
      expect(html).toContain('id="explore-heading"');
      expect(html).toContain("Explore the event");
      expect(html).toContain('href="/events/explore-gathering/faq"');
      expect(tour(html)!.querySelectorAll("a")).toHaveLength(3);
    });
  },
  {
    runChild: createSetsidPostgresRunner(),
    createClient: (databaseUrl) => {
      const client = new PrismaClient({
        adapter: new PrismaPg({ connectionString: databaseUrl }),
        log: [{ emit: "event", level: "query" }],
      });
      client.$on("query", (event) => sql.push(event.query));
      return client;
    },
  },
);

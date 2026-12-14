/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ event: vi.fn(), sessions: vi.fn(), speakers: vi.fn(), faq: vi.fn(), sponsors: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: mocks.speakers, event: { findUnique: mocks.event }, session: { findMany: mocks.sessions }, sessionSpeaker: { findMany: mocks.speakers }, faqItem: { findMany: mocks.faq }, eventSponsor: { findMany: mocks.sponsors } } }));
vi.mock("@/lib/public-event-nav", async (original) => {
  const actual = await original<typeof import("@/lib/public-event-nav")>();
  return { ...actual, publicEventNav: (slug: string) => actual.publicEventNav(slug).map((entry) => ({ ...entry, label: "Renamed", ...(actual.isNavGroup(entry) ? { children: entry.children.map((child) => ({ ...child, label: "Renamed" })) } : {}) })) };
});
// Deliberately change the authority to catch a hardcoded three in any consumer.
vi.mock("@/lib/event-page-config", async (original) => ({ ...await original<object>(), MIN_EXPLORE_CARDS: 4 }));
import { loadEventExplore } from "@/lib/event-explore";
import { ExploreSection } from "@/app/(public)/events/[eventSlug]/components/landing-sections/explore";
const event = { id: "current", slug: "current", status: "PUBLISHED", visibility: "PUBLIC", eventType: "CONFERENCE", scheduleStatus: "PUBLISHED" as const, startDate: new Date("2099-06-01"), endDate: new Date("2099-06-02"), venue: { name: "Hall", address: "1 Main" } };
const input = { event, ticketCta: { kind: "hidden" } as const, showTickets: false };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.event.mockResolvedValue({ ...event, sponsors: [], faqItems: [{ question: "Q", answer: "A" }] });
  mocks.sessions.mockResolvedValue([{ title: "Talk", speakerName: "Speaker" }]);
  mocks.speakers.mockResolvedValue([{ name: "Speaker", photo: null, title: null, company: null, profile: null }]);
  mocks.faq.mockResolvedValue([{ question: "Q", answer: "A" }]);
  mocks.sponsors.mockResolvedValue([]);
});
it.each(["PUBLIC", "UNLISTED"])("loads directly reachable %s content with renamed navigation labels", async (visibility) => {
  const cards = await loadEventExplore({ ...input, event: { ...event, visibility } });
  expect(cards.map((card) => card.href)).toEqual(["/events/current/schedule", "/events/current/speakers", "/events/current/venue", "/events/current/faq"]);
  expect(mocks.event).not.toHaveBeenCalled();
});
it.each([{ status: "DRAFT" }, { visibility: "PRIVATE" }, { status: "CANCELLED" }])("does not read content for inaccessible events: %j", async (override) => {
  expect(await loadEventExplore({ ...input, event: { ...event, ...override } })).toEqual([]);
  expect(mocks.sessions).not.toHaveBeenCalled();
  expect(mocks.faq).not.toHaveBeenCalled();
});
it("starts independent bounded content reads before waiting for any result or tickets", async () => {
  let release!: (rows: []) => void;
  const pending = new Promise<[]>((resolve) => { release = resolve; });
  for (const mock of [mocks.sessions, mocks.speakers, mocks.faq, mocks.sponsors]) mock.mockReturnValue(pending);
  const loaded = loadEventExplore({ ...input, showTickets: pending.then(() => false) });
  try {
    expect(mocks.event).not.toHaveBeenCalled();
    expect(mocks.sessions).toHaveBeenCalledTimes(1);
    for (const mock of [mocks.speakers, mocks.faq, mocks.sponsors]) expect(mock).toHaveBeenCalledTimes(1);
    for (const mock of [mocks.sessions, mocks.faq, mocks.sponsors]) for (const [args] of mock.mock.calls) expect(args).toMatchObject({ where: { eventId: event.id }, take: 1 });
    expect(mocks.speakers.mock.calls[0][0].values.slice(-2)).toEqual([event.id, 8]);
    expect(mocks.speakers.mock.calls[0][0].text).toContain('s."eventId" =');
    expect(mocks.speakers.mock.calls[0][0].text).toMatch(/LIMIT \$\d+/);
  } finally { release([]); await loaded; }
});
it.each([["CONFERENCE", true], ["DINNER", false]])("honors the %s sponsor capability", async (eventType, visible) => {
  mocks.sponsors.mockResolvedValue([{ sponsor: { companyName: "Supporter" } }]);
  mocks.event.mockResolvedValue({ ...event, sponsors: [{ sponsor: { companyName: "Supporter" } }], faqItems: [{ question: "Q", answer: "A" }] });
  const cards = await loadEventExplore({ ...input, event: { ...event, eventType } });
  expect(cards.some((card) => card.key === "sponsors")).toBe(visible);
});
it.each([["native", "Browse available tickets and register for this event."], ["external", "Registration open. View ticket options."]] as const)("uses independent %s ticket copy", async (kind, body) => {
  const cards = await loadEventExplore({ ...input, ticketCta: kind === "native" ? { kind, href: "/events/current/register", external: false } : { kind, href: "https://tickets.example.org/options", external: true }, showTickets: true });
  expect(cards.find((card) => card.key === "tickets")?.body).toBe(body);
});
it("propagates a mutated minimum through the loader and component", async () => {
  const cards = await loadEventExplore(input);
  expect(cards).toHaveLength(4);
  expect(renderToStaticMarkup(createElement(ExploreSection, { cards }))).toContain("Explore the event");
  expect(renderToStaticMarkup(createElement(ExploreSection, { cards: cards.slice(0, 3) }))).toBe("");
  mocks.faq.mockResolvedValue([]);
  mocks.event.mockResolvedValue({ ...event, sponsors: [], faqItems: [] });
  expect(await loadEventExplore(input)).toEqual([]);
});

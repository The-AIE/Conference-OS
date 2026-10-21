/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findMany: mocks.eventFindMany },
  },
}));

import sitemap from "@/app/sitemap";

describe("sitemap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_URL;
  });

  it("includes published event routes when the database is available", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://conference-os-vercel.vercel.app";
    const updatedAt = new Date("2026-07-18T12:00:00.000Z");
    mocks.eventFindMany.mockResolvedValue([
      {
        slug: "all-things-ai-2027",
        updatedAt,
        cfpOpen: true,
        scholarshipOpen: false,
        ticketSaleOpen: true,
        status: "PUBLISHED",
        scheduleStatus: null,
        justificationConfig: { enabled: true },
        _count: { faqItems: 0 },
      },
    ]);

    const routes = await sitemap();

    // Past events (COMPLETED) are public archives and must stay listed.
    expect(mocks.eventFindMany.mock.calls[0][0].where.status).toEqual({
      in: ["PUBLISHED", "COMPLETED"],
    });

    // `/events` is deliberately absent (#657): it 308s to `/` now, and a
    // sitemap must not send crawlers to a URL that immediately redirects.
    expect(routes.map((route) => route.url)).toEqual([
      "https://conference-os-vercel.vercel.app",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/schedule",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/speakers",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/tracks",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/venue",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/sponsors",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/sponsors/prospectus",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/partners",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/get-involved",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/speak",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/volunteers",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/offsite",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/policies",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/convince-your-boss",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/save-the-date",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/register",
      "https://conference-os-vercel.vercel.app/events/all-things-ai-2027/cfp",
    ]);
    expect(routes.every((r) => !r.url.includes("conference-os.com"))).toBe(
      true
    );
  });

  it("includes /faq only when the event has at least one published FaqItem", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://conference-os-vercel.vercel.app";
    const updatedAt = new Date("2026-07-18T12:00:00.000Z");
    mocks.eventFindMany.mockResolvedValue([
      {
        slug: "with-faq",
        updatedAt,
        cfpOpen: false,
        scholarshipOpen: false,
        ticketSaleOpen: false,
        customDomain: null,
        _count: { faqItems: 3 },
      },
      {
        slug: "without-faq",
        updatedAt,
        cfpOpen: false,
        scholarshipOpen: false,
        ticketSaleOpen: false,
        customDomain: null,
        _count: { faqItems: 0 },
      },
    ]);

    const routes = await sitemap();
    const urls = routes.map((route) => route.url);

    expect(urls).toContain(
      "https://conference-os-vercel.vercel.app/events/with-faq/faq"
    );
    expect(urls).not.toContain(
      "https://conference-os-vercel.vercel.app/events/without-faq/faq"
    );
  });

  it("keeps static routes when the event query cannot reach the database", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://conference-os-vercel.vercel.app";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.eventFindMany.mockRejectedValue({ code: "P1001" });

    const routes = await sitemap();

    // Root only — `/events` left the sitemap when it became a 308 (#657).
    expect(routes.map((route) => route.url)).toEqual([
      "https://conference-os-vercel.vercel.app",
    ]);
    expect(errorSpy).toHaveBeenCalledWith(
      "[sitemap] Database query failed; returning static routes only."
    );

    errorSpy.mockRestore();
  });

  it("lists only the conditional pages that actually render (no 404 entries)", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://conference-os-vercel.vercel.app";
    const base = {
      updatedAt: new Date("2026-07-18T12:00:00.000Z"),
      cfpOpen: false,
      scholarshipOpen: false,
      ticketSaleOpen: false,
      _count: { faqItems: 0 },
    };
    mocks.eventFindMany.mockResolvedValue([
      {
        ...base,
        slug: "past",
        status: "COMPLETED",
        scheduleStatus: "PUBLISHED",
        justificationConfig: null,
      },
      {
        ...base,
        slug: "past-draft-schedule",
        status: "COMPLETED",
        scheduleStatus: "DRAFT",
        justificationConfig: { enabled: false },
      },
    ]);

    const urls = (await sitemap()).map((r) => r.url);
    const o = "https://conference-os-vercel.vercel.app/events";

    // COMPLETED + published schedule: recap yes; save-the-date 404s; no boss page.
    expect(urls).toContain(`${o}/past/recap`);
    expect(urls).not.toContain(`${o}/past/save-the-date`);
    expect(urls).not.toContain(`${o}/past/convince-your-boss`);
    // COMPLETED but schedule still a draft: recap 404s.
    expect(urls).not.toContain(`${o}/past-draft-schedule/recap`);
    expect(urls).not.toContain(`${o}/past-draft-schedule/convince-your-boss`);
  });
});

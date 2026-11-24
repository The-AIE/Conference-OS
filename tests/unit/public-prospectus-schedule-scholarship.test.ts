/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { EventStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const db = vi.hoisted(() => ({ findUnique: vi.fn() }));
const booths = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/db", () => ({ prisma: { event: db } }));
vi.mock("@/lib/services/sponsorship-read", () => ({
  boothAvailability: booths,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: React.ReactNode;
  }) => React.createElement("a", { href, ...props }, children),
}));

import ProspectusPage from "@/app/(public)/events/[eventSlug]/sponsors/prospectus/page";
import { GET } from "@/app/(public)/events/[eventSlug]/sponsors/prospectus/pdf/route";
import { ScheduleComingSoon } from "@/components/schedule-coming-soon";
import ScholarshipPage from "@/app/(public)/events/[eventSlug]/scholarships/page";

const SLUG = "example-conf";

describe("public sponsorship prospectus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    booths.mockResolvedValue({});
  });

  it("renders the database prospectus for every slug, including a download", async () => {
    db.findUnique.mockResolvedValue({
      id: "evt_example",
      name: "Example Conf",
      supportEmail: null,
      showProspectusAvailability: false,
      sponsorTiers: [],
      sponsorAddOns: [],
    });

    const html = renderToStaticMarkup(
      await ProspectusPage({
        params: Promise.resolve({ eventSlug: SLUG }),
      }),
    );

    expect(html).toContain("Sponsorship Prospectus");
    expect(html).toContain("Example Conf");
    expect(html).toContain("The prospectus for this event is coming soon.");
    expect(html).toContain(`/events/${SLUG}/sponsors/prospectus/pdf`);
    expect(html).toContain("people at the event");
    expect(db.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: SLUG },
        include: expect.any(Object),
      }),
    );
  });

  it("returns 404 HTML when the PDF event does not exist", async () => {
    db.findUnique.mockResolvedValue(null);
    const response = await GET(
      new Request(`https://example.test/events/${SLUG}/sponsors/prospectus/pdf`),
      { params: Promise.resolve({ eventSlug: SLUG }) },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Content-Disposition")).toBeNull();
    const body = await response.text();
    expect(body).toContain("Event not found");
    expect(body).not.toContain("%PDF-");
    expect(db.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: SLUG } }),
    );
  });

  it("returns a PDF when the event exists", async () => {
    db.findUnique.mockResolvedValue({
      name: "Example Conf",
      supportEmail: "hello@example.com",
      themePrimaryColor: null,
      showProspectusAvailability: false,
      sponsorTiers: [],
      sponsorAddOns: [],
    });
    const response = await GET(
      new Request(`https://example.test/events/${SLUG}/sponsors/prospectus/pdf`),
      { params: Promise.resolve({ eventSlug: SLUG }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect((await response.text()).startsWith("%PDF-")).toBe(true);
  });
});

describe("schedule and scholarship pages", () => {
  it("serves the withheld-terms event a 200 page without database terms and retires its PDF", async () => {
    db.findUnique.mockResolvedValue({ id: "evt_withheld", name: "Withheld" });
    db.findUnique.mockResolvedValueOnce({ id: "evt_withheld" });
    const html = renderToStaticMarkup(
      await ProspectusPage({
        params: Promise.resolve({ eventSlug: "all-things-ai-2027" }),
      }),
    );
    expect(html).toContain("Our team shares package details directly");
    expect(html).not.toMatch(/\$\d/);
    expect(db.findUnique).toHaveBeenCalledTimes(1);
    expect(db.findUnique).toHaveBeenCalledWith({
      where: { slug: "all-things-ai-2027" },
      select: { id: true },
    });

    // A deleted or nonexistent event is a 404, not a 200.
    db.findUnique.mockResolvedValueOnce(null);
    await expect(
      ProspectusPage({
        params: Promise.resolve({ eventSlug: "all-things-ai-2027" }),
      }),
    ).rejects.toThrow("NOT_FOUND");
    const callsBeforePdf = db.findUnique.mock.calls.length;
    const response = await GET(
      new Request("https://example.test/events/all-things-ai-2027/sponsors/prospectus/pdf"),
      { params: Promise.resolve({ eventSlug: "all-things-ai-2027" }) },
    );
    expect(response.status).toBe(410);
    expect(db.findUnique).toHaveBeenCalledTimes(callsBeforePdf);
  });

  it("offers the announcements link only for COMING_SOON and PUBLISHED", () => {
    type ComingSoonStatus = Parameters<typeof ScheduleComingSoon>[0]["status"];
    type AssertEqual<A, B> =
      (<T>() => T extends A ? 1 : 2) extends
      (<T>() => T extends B ? 1 : 2) ? true : false;
    // Optional `status?` widens this to include undefined and fails tsc.
    const statusIsRequired: AssertEqual<ComingSoonStatus, EventStatus | null> = true;
    expect(statusIsRequired).toBe(true);

    const render = (status: ComingSoonStatus) =>
      renderToStaticMarkup(
        React.createElement(ScheduleComingSoon, {
          eventName: "Example Conf",
          eventSlug: "example-conf",
          status,
        }),
      );
    for (const status of ["COMING_SOON", "PUBLISHED"] as const) {
      const html = render(status);
      expect(html).toContain('href="/events/example-conf/save-the-date"');
      expect(html).toContain(">Get program announcements<");
      expect(html).not.toContain("#program");
    }
    for (const status of ["DRAFT", "CANCELLED", "COMPLETED"] as const) {
      expect(render(status)).not.toContain("/save-the-date");
    }
    expect(render(null)).not.toContain("/save-the-date");
  });

  it("uses the same scholarship copy for every event and announces when closed", async () => {
    db.findUnique.mockImplementation(
      async ({ where }: { where: { slug: string } }) => ({
        id: "evt",
        name: where.slug === "example-conf" ? "Example Conf" : "Other Conf",
        scholarshipOpen: false,
      }),
    );

    for (const eventSlug of ["example-conf", "other-conf"]) {
      const html = renderToStaticMarkup(
        await ScholarshipPage({
          params: Promise.resolve({ eventSlug }),
        }),
      );
      expect(html).toContain("Scholarships");
      expect(html).toContain("Access to all sessions and workshops");
      expect(html).toContain("Scholarship applications are currently closed");
      expect(html).not.toContain("/save-the-date");
      expect(html).not.toContain("guaranteed");
    }

    const atai = renderToStaticMarkup(
      await ScholarshipPage({
        params: Promise.resolve({ eventSlug: "all-things-ai-2027" }),
      }),
    );
    expect(atai).toContain("training workshop access depends on the scholarship awarded");
  });
});

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import programExample from "../../config/examples/scholarship-programs.example.json";
import type { EventStatus } from "@prisma/client";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const publishedDirs: string[] = [];

/** Mark one slug's commercial prospectus published (`pdf: "database"`). */
function publishDatabaseProspectus(eventSlug: string): void {
  const dir = mkdtempSync(join(tmpdir(), "prospectus-published-"));
  publishedDirs.push(dir);
  cpSync(join(process.cwd(), "config/examples/content-pack"), dir, { recursive: true });
  const source = join(dir, "content/prospectus/northwind-summit.json");
  const doc = JSON.parse(readFileSync(source, "utf8")) as {
    eventSlug: string;
    pdf: string;
    withheldPdf?: unknown;
  };
  doc.eventSlug = eventSlug;
  doc.pdf = "database";
  delete doc.withheldPdf;
  const rel = `content/prospectus/${eventSlug}.json`;
  writeFileSync(join(dir, rel), JSON.stringify(doc));
  rmSync(source);
  const manifestPath = join(dir, "pack.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    prospectus: Record<string, string>;
  };
  manifest.prospectus = { [eventSlug]: rel };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  process.env.CONTENT_PACK_DIR = dir;
}

describe("public sponsorship prospectus", () => {
  let previousPackDir: string | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    booths.mockResolvedValue({});
    previousPackDir = process.env.CONTENT_PACK_DIR;
    delete process.env.CONTENT_PACK_DIR;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    if (previousPackDir === undefined) delete process.env.CONTENT_PACK_DIR;
    else process.env.CONTENT_PACK_DIR = previousPackDir;
    for (const dir of publishedDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("renders the database prospectus for every slug, including a download", async () => {
    publishDatabaseProspectus(SLUG);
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
        include: expect.objectContaining({
          sponsorTiers: expect.objectContaining({
            include: expect.objectContaining({
              _count: {
                select: {
                  eventSponsors: {
                    where: { sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } } },
                  },
                },
              },
            }),
          }),
        }),
      }),
    );
  });

  it("omits the fictional Orbital Summit email and mailto CTA without trusted demo provenance", async () => {
    const slug = 'orbital-summit-2026';
    publishDatabaseProspectus(slug);
    const contact = readFileSync('scripts/seed-orbital-summit-2026.ts', 'utf8').match(/supportEmail: "([^"]+)"/)?.[1];
    expect(contact).toBe('sponsors@orbital-summit.example.invalid');
    db.findUnique.mockResolvedValue({ id: 'fixture-event', name: 'Orbital Summit', supportEmail: contact, showProspectusAvailability: false, sponsorTiers: [], sponsorAddOns: [] });
    const html = renderToStaticMarkup(await ProspectusPage({ params: Promise.resolve({ eventSlug: slug }) }));
    expect(html).not.toContain(contact);
    expect(html).not.toContain('mailto:');
    const response = await GET(new Request(`https://example.test/events/${slug}/sponsors/prospectus/pdf`), { params: Promise.resolve({ eventSlug: slug }) });
    const pdf = await response.text();
    expect(response.status).toBe(200);
    expect(pdf).not.toContain(contact);
    expect(pdf).not.toContain('Talk to us CTA');
    expect(pdf).toContain('Contact details are not published for this event.');
  });

  it("renders the retained demo contact in the prospectus page and PDF", async () => {
    for (const slug of ['ai-space-jam', 'orbital-summit-2026']) {
      publishDatabaseProspectus(slug);
      for (const suffix of ['demo', 'example.invalid']) {
        const supportEmail = `sponsors@${slug}.${suffix}`;
        db.findUnique.mockResolvedValue({ id: "demo", name: "Demo", slug, supportEmail, demoMode: true,
          seedBatch: `seed-${slug}:20261202T000000Z:abcdef01`,
          showProspectusAvailability: false, sponsorTiers: [], sponsorAddOns: [] });
        const html = renderToStaticMarkup(await ProspectusPage({ params: Promise.resolve({ eventSlug: slug }) }));
        expect(html).toContain(`mailto:${supportEmail}`);
        const response = await GET(new Request(`https://example.test/events/${slug}/sponsors/prospectus/pdf`),
          { params: Promise.resolve({ eventSlug: slug }) });
        expect(await response.text()).toContain(supportEmail);
      }
    }
  });

  it("returns 404 HTML when the PDF event does not exist", async () => {
    publishDatabaseProspectus(SLUG);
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
    publishDatabaseProspectus(SLUG);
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
    expect(db.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          sponsorTiers: expect.objectContaining({
            include: expect.objectContaining({
              _count: {
                select: {
                  eventSponsors: {
                    where: { sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } } },
                  },
                },
              },
            }),
          }),
        }),
      }),
    );
  });
});

describe("schedule and scholarship pages", () => {
  let previousPackDir: string | undefined;
  beforeEach(() => {
    previousPackDir = process.env.CONTENT_PACK_DIR;
    delete process.env.CONTENT_PACK_DIR;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    if (previousPackDir === undefined) delete process.env.CONTENT_PACK_DIR;
    else process.env.CONTENT_PACK_DIR = previousPackDir;
  });

  // Title is the static name the test-integrity sensor compares to main.
  it("serves the withheld-terms event a 200 page without database terms and retires its PDF", async () => {
    const slug = "example-conf";
    const commercial = {
      id: "evt_withheld",
      name: "Example Conf",
      supportEmail: "sponsors@example.com",
      showProspectusAvailability: true,
      sponsorTiers: [
        {
          id: "tier_harbor",
          kind: "LEVEL",
          name: "Harbor Gold",
          price: 2_500_000,
          description: "Named keynote",
          displayOrder: 0,
          maxSponsors: 2,
          benefitItems: [
            { id: "b1", name: "Logo on stage", quantity: null, description: "Main stage" },
          ],
          _count: { eventSponsors: 0 },
        },
      ],
      sponsorAddOns: [
        {
          id: "addon_lobby",
          name: "Lobby Wrap",
          price: 750_000,
          description: "Entrance wall",
          inventory: 1,
          displayOrder: 0,
          _count: { purchases: 0 },
        },
      ],
    };
    const refuseCommercial = (html: string) => {
      expect(html).toContain("Our team shares package details directly");
      expect(html).toContain("Sponsorship opportunities");
      expect(html).not.toContain("Harbor Gold");
      expect(html).not.toContain("Lobby Wrap");
      expect(html).not.toContain("Logo on stage");
      expect(html).not.toContain("$25,000");
      expect(html).not.toContain("$7,500");
      expect(html).not.toContain("Only 2 left");
      expect(html).not.toContain(`/events/${slug}/sponsors/prospectus/pdf`);
      expect(html).not.toMatch(/\$\d/);
    };
    const refusePdf = async (eventSlug: string) => {
      const callsBeforePdf = db.findUnique.mock.calls.length;
      const response = await GET(
        new Request(`https://example.test/events/${eventSlug}/sponsors/prospectus/pdf`),
        { params: Promise.resolve({ eventSlug }) },
      );
      expect(response.status).toBe(410);
      expect(response.headers.get("Content-Type")).toContain("text/html");
      expect(response.headers.get("Content-Disposition")).toBeNull();
      const body = await response.text();
      expect(body).toContain("Our team shares package details directly");
      expect(body).not.toContain("%PDF-");
      expect(body).not.toContain("Harbor Gold");
      expect(body).not.toContain("Lobby Wrap");
      expect(db.findUnique).toHaveBeenCalledTimes(callsBeforePdf);
    };

    vi.clearAllMocks();
    booths.mockResolvedValue({ "10x10": { available: 3, total: 8 } });
    db.findUnique.mockResolvedValue(commercial);
    const html = renderToStaticMarkup(
      await ProspectusPage({ params: Promise.resolve({ eventSlug: slug }) }),
    );
    refuseCommercial(html);
    expect(html).not.toContain("10x10");
    expect(db.findUnique).toHaveBeenCalledTimes(1);
    expect(db.findUnique).toHaveBeenCalledWith({
      where: { slug },
      select: { id: true },
    });

    db.findUnique.mockResolvedValueOnce(null);
    await expect(
      ProspectusPage({ params: Promise.resolve({ eventSlug: slug }) }),
    ).rejects.toThrow("NOT_FOUND");

    await refusePdf(slug);

    // A configured pack that does not publish this event stays withheld.
    process.env.CONTENT_PACK_DIR = "config/examples/content-pack";
    vi.clearAllMocks();
    booths.mockResolvedValue({ "10x10": { available: 3, total: 8 } });
    db.findUnique.mockResolvedValue(commercial);
    const unpublished = renderToStaticMarkup(
      await ProspectusPage({ params: Promise.resolve({ eventSlug: slug }) }),
    );
    refuseCommercial(unpublished);
    await refusePdf(slug);

    // A pack document with pdf "withheld" publishes editorial copy only.
    db.findUnique.mockResolvedValue(commercial);
    const editorial = renderToStaticMarkup(
      await ProspectusPage({
        params: Promise.resolve({ eventSlug: "northwind-summit" }),
      }),
    );
    expect(editorial).toContain("Northwind Summit sponsorships");
    expect(editorial).not.toContain("Harbor Gold");
    expect(editorial).not.toContain("$25,000");
    expect(editorial).not.toContain("Lobby Wrap");
    expect(editorial).not.toContain("10x10");
    const editorialPdf = await GET(
      new Request("https://example.test/events/northwind-summit/sponsors/prospectus/pdf"),
      { params: Promise.resolve({ eventSlug: "northwind-summit" }) },
    );
    expect(editorialPdf.status).toBe(410);
    expect(editorialPdf.headers.get("Content-Type")).not.toContain("application/pdf");
    expect(await editorialPdf.text()).not.toContain("%PDF-");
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

    vi.stubEnv("SCHOLARSHIP_PROGRAMS_JSON", JSON.stringify(programExample));
    const configured = renderToStaticMarkup(
      await ScholarshipPage({
        params: Promise.resolve({ eventSlug: "example-conf-2027" }),
      }),
    );
    expect(configured).toContain("training workshop access depends on the scholarship awarded");
  });
});

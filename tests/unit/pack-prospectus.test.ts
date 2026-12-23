/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const db = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { event: db } }));
vi.mock("@/lib/services/sponsorship-read", () => ({
  boothAvailability: vi.fn(async () => ({})),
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
import { PackProspectus } from "@/components/pack-prospectus";
import { ContentPackError, type ProspectusDocument } from "@/lib/content-pack";
import { loadContentPack } from "@/lib/content-pack-load";

const EXAMPLE = join(process.cwd(), "config/examples/content-pack");
const RESIDUE = /allthingsai|all things ai|all-things-ai|\batai\b|\batai_\b/i;
const SOURCE = [
  "src/app/(public)/events/[eventSlug]/sponsors/prospectus/page.tsx",
  "src/app/(public)/events/[eventSlug]/sponsors/prospectus/pdf/route.ts",
  "src/lib/content-pack.ts",
  "src/lib/content-pack-load.ts",
  "src/components/pack-prospectus.tsx",
];

function env(values: Record<string, string>): NodeJS.ProcessEnv {
  return values as NodeJS.ProcessEnv;
}

function document(): ProspectusDocument {
  const pack = loadContentPack({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) });
  const doc = pack.prospectuses["northwind-summit"];
  if (!doc) throw new Error("fixture prospectus missing");
  return doc;
}

describe("pack prospectus component", () => {
  it("renders the fixture document, including a second title that is not hardcoded", () => {
    const first = document();
    const html = renderToStaticMarkup(
      React.createElement(PackProspectus, { prospectus: first, eventSlug: first.eventSlug }),
    );
    expect(html).toContain("Northwind Summit sponsorships");
    expect(html).toContain("Lead the floor.");
    expect(html).toContain("6 passes");
    expect(html).toContain('data-section-kind="packages"');
    expect(html).toContain('src="/content-pack/mark.svg"');
    expect(html).not.toContain("Download PDF");
    expect(html).not.toMatch(RESIDUE);

    const second: ProspectusDocument = JSON.parse(JSON.stringify(first)) as ProspectusDocument;
    second.title = "Harbor Expo";
    const packages = second.sections.find((section) => section.kind === "packages");
    if (!packages || packages.kind !== "packages") throw new Error("packages section missing");
    packages.packages[0].name = "Pier";
    packages.packages[0].passes = 1;
    const again = renderToStaticMarkup(
      React.createElement(PackProspectus, { prospectus: second, eventSlug: "harbor-expo" }),
    );
    expect(again).toContain("Harbor Expo");
    expect(again).toContain("Pier");
    expect(again).toContain("1 passes");
    expect(again).not.toContain("Northwind Summit sponsorships");
    expect(again).toContain('href="/events/harbor-expo/sponsors"');
  });
});

describe("pack prospectus page and pdf", () => {
  const previous = process.env.CONTENT_PACK_DIR;
  const cleanups: string[] = [];

  afterEach(() => {
    if (previous === undefined) delete process.env.CONTENT_PACK_DIR;
    else process.env.CONTENT_PACK_DIR = previous;
    for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it("renders the fixture pack and only checks that the event exists", async () => {
    process.env.CONTENT_PACK_DIR = EXAMPLE;
    db.findUnique.mockResolvedValue({ id: "evt_northwind" });
    const html = renderToStaticMarkup(
      await ProspectusPage({ params: Promise.resolve({ eventSlug: "northwind-summit" }) }),
    );
    expect(html).toContain("Northwind Summit sponsorships");
    expect(html).toContain("Lead the floor.");
    expect(html).toContain("6 passes");
    expect(html).not.toContain("The prospectus for this event is coming soon.");
    expect(db.findUnique).toHaveBeenCalledTimes(1);
    expect(db.findUnique).toHaveBeenCalledWith({
      where: { slug: "northwind-summit" },
      select: { id: true },
    });
  });

  it("withholds database commercial terms for a slug the pack does not publish", async () => {
    process.env.CONTENT_PACK_DIR = EXAMPLE;
    db.findUnique.mockResolvedValue({
      id: "evt_example",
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
          benefitItems: [],
          _count: { eventSponsors: 0 },
        },
      ],
      sponsorAddOns: [],
    });
    const html = renderToStaticMarkup(
      await ProspectusPage({ params: Promise.resolve({ eventSlug: "example-conf" }) }),
    );
    expect(html).toContain("Our team shares package details directly");
    expect(html).not.toContain("Harbor Gold");
    expect(html).not.toContain("$25,000");
    expect(html).not.toContain("/events/example-conf/sponsors/prospectus/pdf");
    expect(db.findUnique).toHaveBeenCalledWith({
      where: { slug: "example-conf" },
      select: { id: true },
    });
    const response = await GET(
      new Request("https://example.test/events/example-conf/sponsors/prospectus/pdf"),
      { params: Promise.resolve({ eventSlug: "example-conf" }) },
    );
    expect(response.status).toBe(410);
    expect(response.headers.get("Content-Type")).not.toContain("application/pdf");
    expect(await response.text()).not.toContain("%PDF-");
  });

  it("returns not found when the pack has a prospectus and the event does not exist", async () => {
    process.env.CONTENT_PACK_DIR = EXAMPLE;
    db.findUnique.mockResolvedValue(null);
    await expect(
      ProspectusPage({ params: Promise.resolve({ eventSlug: "northwind-summit" }) }),
    ).rejects.toThrow("NOT_FOUND");
    expect(db.findUnique).toHaveBeenCalledWith({
      where: { slug: "northwind-summit" },
      select: { id: true },
    });
  });

  it("fails the page before the database query when the pack is malformed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "content-pack-page-"));
    cleanups.push(dir);
    writeFileSync(join(dir, "pack.json"), "{");
    process.env.CONTENT_PACK_DIR = dir;
    await expect(
      ProspectusPage({ params: Promise.resolve({ eventSlug: "northwind-summit" }) }),
    ).rejects.toBeInstanceOf(ContentPackError);
    expect(db.findUnique).not.toHaveBeenCalled();
  });

  it("returns escaped 410 HTML for a withheld PDF and does not query the database", async () => {
    process.env.CONTENT_PACK_DIR = EXAMPLE;
    const response = await GET(
      new Request("https://example.test/events/northwind-summit/sponsors/prospectus/pdf"),
      { params: Promise.resolve({ eventSlug: "northwind-summit" }) },
    );
    expect(response.status).toBe(410);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    const body = await response.text();
    expect(body).toContain("Northwind &amp; &quot;Summit&quot;");
    expect(body).not.toContain('Northwind & "Summit"');
    expect(db.findUnique).not.toHaveBeenCalled();
  });

  it("links the database PDF when the pack says pdf is database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "content-pack-pdf-"));
    cleanups.push(dir);
    cpSync(EXAMPLE, dir, { recursive: true });
    const file = join(dir, "content/prospectus/northwind-summit.json");
    const doc = JSON.parse(readFileSync(file, "utf8")) as { pdf: string; withheldPdf?: unknown };
    doc.pdf = "database";
    delete doc.withheldPdf;
    writeFileSync(file, JSON.stringify(doc));
    process.env.CONTENT_PACK_DIR = dir;
    db.findUnique.mockResolvedValue({
      id: "evt_northwind",
      name: "Northwind Summit",
      supportEmail: "sponsors@example.com",
      themePrimaryColor: null,
      showProspectusAvailability: false,
      sponsorTiers: [
        {
          id: "tier_harbor",
          kind: "LEVEL",
          name: "Harbor Gold",
          price: 2_500_000,
          description: "Named keynote",
          displayOrder: 0,
          maxSponsors: null,
          benefitItems: [],
          _count: { eventSponsors: 0 },
        },
      ],
      sponsorAddOns: [],
    });
    const html = renderToStaticMarkup(
      await ProspectusPage({ params: Promise.resolve({ eventSlug: "northwind-summit" }) }),
    );
    expect(html).toContain("Harbor Gold");
    expect(html).toContain("$25,000");
    expect(html).toContain("Download PDF");
    expect(html).toContain("/events/northwind-summit/sponsors/prospectus/pdf");
    expect(html).not.toContain("Lead the floor.");
    const response = await GET(
      new Request("https://example.test/events/northwind-summit/sponsors/prospectus/pdf"),
      { params: Promise.resolve({ eventSlug: "northwind-summit" }) },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect((await response.text()).startsWith("%PDF-")).toBe(true);
  });
});

describe("prospectus source has no install name", () => {
  it("keeps the product prospectus files free of a retired install name", () => {
    for (const file of SOURCE) {
      expect(readFileSync(join(process.cwd(), file), "utf8"), file).not.toMatch(RESIDUE);
    }
  });
});

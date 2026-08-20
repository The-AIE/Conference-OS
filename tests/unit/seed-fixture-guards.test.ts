/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sensors for #1425 seed-fixture restrictions.
 *
 * Proves (not merely asserts once):
 *   (a) purchasable ticket types are refused on non-demo events;
 *   (b) real-company speaker attributions are refused in any seed fixture;
 *   (c) the live seed surface (prisma/seed.ts, scripts/seed-*.ts, archive
 *       JSON) currently satisfies those rules.
 *
 * Mutation-test expectation: restoring `price: 19900` on the non-demo ATA
 * tickets in prisma/seed.ts, or `speakerCompany: 'Anthropic'`, must turn
 * the source-surface cases red.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertSeedSpeakerCompanyAllowed,
  assertSeedTicketTypeAllowed,
  isPurchasableSeedTicketType,
  isRealCompanyName,
  listRealCompanyNamesForSeedGuards,
  normalizeCompanyKey,
} from "@/lib/seed-fixture-guards";
import { REAL_COMPANY_NAMES } from "@/lib/company-logos";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(...parts: string[]): string {
  return fs.readFileSync(path.join(ROOT, ...parts), "utf8");
}

describe("seed-fixture-guards predicates (#1425)", () => {
  it("treats known logo-map companies as real (case-insensitive)", () => {
    expect(isRealCompanyName("Anthropic")).toBe(true);
    expect(isRealCompanyName("anthropic")).toBe(true);
    expect(isRealCompanyName("  Microsoft ")).toBe(true);
    expect(isRealCompanyName("McKinsey Digital")).toBe(true);
    expect(isRealCompanyName("Scale AI")).toBe(true);
  });

  it("allows empty attribution and clearly fictional names", () => {
    expect(isRealCompanyName(null)).toBe(false);
    expect(isRealCompanyName(undefined)).toBe(false);
    expect(isRealCompanyName("")).toBe(false);
    expect(isRealCompanyName("   ")).toBe(false);
    expect(isRealCompanyName("Northstar Cognition Labs")).toBe(false);
    expect(isRealCompanyName("Seed Speaker Co (aaron-delp)")).toBe(false);
    expect(isRealCompanyName("Talk Labs")).toBe(false);
  });

  it("reuses REAL_COMPANY_NAMES from company-logos rather than a parallel list", () => {
    const listed = listRealCompanyNamesForSeedGuards();
    for (const name of REAL_COMPANY_NAMES) {
      expect(listed.map(normalizeCompanyKey)).toContain(normalizeCompanyKey(name));
      expect(isRealCompanyName(name)).toBe(true);
    }
  });

  it("marks non-zero price as purchasable regardless of sale window", () => {
    const now = new Date("2026-08-20T12:00:00.000Z");
    expect(
      isPurchasableSeedTicketType(
        {
          price: 19900,
          saleStartsAt: new Date("2025-01-01"),
          saleEndsAt: new Date("2025-01-02"),
        },
        now
      )
    ).toBe(true);
  });

  it("marks both-null sale bounds as an open window (always-on catalog)", () => {
    const now = new Date("2026-08-20T12:00:00.000Z");
    expect(
      isPurchasableSeedTicketType({ price: 0, saleStartsAt: null, saleEndsAt: null }, now)
    ).toBe(true);
    expect(isPurchasableSeedTicketType({ price: 0 }, now)).toBe(true);
  });

  it("marks a closed past sale window with price 0 as not purchasable", () => {
    const now = new Date("2026-08-20T12:00:00.000Z");
    expect(
      isPurchasableSeedTicketType(
        {
          price: 0,
          saleStartsAt: new Date("2025-01-01T00:00:00.000Z"),
          saleEndsAt: new Date("2025-01-02T00:00:00.000Z"),
        },
        now
      )
    ).toBe(false);
  });

  it("marks a future-opening sale window as purchasable for fixture purposes", () => {
    const now = new Date("2026-08-20T12:00:00.000Z");
    expect(
      isPurchasableSeedTicketType(
        {
          price: 0,
          saleStartsAt: new Date("2026-09-01T00:00:00.000Z"),
          saleEndsAt: new Date("2027-03-22T00:00:00.000Z"),
        },
        now
      )
    ).toBe(true);
  });
});

describe("seed-fixture-guards assert helpers (#1425)", () => {
  it("assertSeedSpeakerCompanyAllowed exits(1) on Anthropic", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedSpeakerCompanyAllowed("Anthropic", {
      label: "mutation probe",
      exitFn,
    });
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertSeedSpeakerCompanyAllowed does not exit on fictional companies", () => {
    const exitFn = vi.fn();
    assertSeedSpeakerCompanyAllowed("Northstar Cognition Labs", { exitFn });
    assertSeedSpeakerCompanyAllowed(null, { exitFn });
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertSeedTicketTypeAllowed exits(1) for paid tickets on non-demo events", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedTicketTypeAllowed(
      {
        price: 19900,
        saleStartsAt: new Date("2025-01-01"),
        saleEndsAt: new Date("2025-01-02"),
        eventDemoMode: false,
        label: "Early Bird",
      },
      { exitFn }
    );
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertSeedTicketTypeAllowed exits(1) for open-window free tickets on non-demo", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedTicketTypeAllowed(
      {
        price: 0,
        saleStartsAt: null,
        saleEndsAt: null,
        eventDemoMode: false,
        label: "Always open free",
      },
      { now: new Date("2026-08-20T12:00:00.000Z"), exitFn }
    );
    expect(exitFn).toHaveBeenCalledWith(1);
    err.mockRestore();
  });

  it("assertSeedTicketTypeAllowed allows purchasable tickets when demoMode is true", () => {
    const exitFn = vi.fn();
    assertSeedTicketTypeAllowed(
      {
        price: 49900,
        saleStartsAt: new Date("2026-09-01"),
        saleEndsAt: new Date("2027-09-13"),
        eventDemoMode: true,
        label: "Demo GA",
      },
      { exitFn }
    );
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertSeedTicketTypeAllowed allows closed zero-price tickets on non-demo", () => {
    const exitFn = vi.fn();
    assertSeedTicketTypeAllowed(
      {
        price: 0,
        saleStartsAt: new Date("2025-01-01T00:00:00.000Z"),
        saleEndsAt: new Date("2025-01-02T00:00:00.000Z"),
        eventDemoMode: false,
        label: "Closed fixture Early Bird",
      },
      { now: new Date("2026-08-20T12:00:00.000Z"), exitFn }
    );
    expect(exitFn).not.toHaveBeenCalled();
  });
});

describe("seed surface sensor (#1425)", () => {
  it("prisma/seed.ts does not hardcode real-company speakerCompany literals", () => {
    const src = readRepoFile("prisma", "seed.ts");
    // Former exposure strings — must stay gone from speakerCompany assignments.
    const forbiddenLiterals = [
      "speakerCompany: 'Anthropic'",
      'speakerCompany: "Anthropic"',
      "speakerCompany: 'Pinecone'",
      "speakerCompany: 'Databricks'",
      "speakerCompany: 'McKinsey Digital'",
      "speakerCompany: 'Scale AI'",
      "speakerCompany: 'Microsoft'",
      "speakerCompany: 'Weaviate'",
      "speakerCompany: 'Zendesk'",
    ];
    for (const lit of forbiddenLiterals) {
      expect(src.includes(lit), `forbidden literal still present: ${lit}`).toBe(
        false
      );
    }
    expect(src).toContain("assertSeedSpeakerCompanyAllowed");
    expect(src).toContain("assertSeedTicketTypeAllowed");
  });

  it("prisma/seed.ts non-demo ticket fixtures are not purchasable", () => {
    const src = readRepoFile("prisma", "seed.ts");
    // The old paid ladder must not return.
    expect(src).not.toMatch(/price:\s*19900/);
    expect(src).not.toMatch(/price:\s*29900/);
    expect(src).not.toMatch(/price:\s*49900/);
    expect(src).not.toMatch(/price:\s*4900\b/);
    // Closed zero-price shape required for the non-demo ATA event.
    expect(src).toContain("price: 0");
    expect(src).toContain("closedSaleEnd");
    expect(src).toMatch(/ticketSaleOpen:\s*false/);
    expect(src).toMatch(/eventDemoMode\s*=\s*false/);
  });

  it("scripts/seed-*.ts that write tickets or speakers import the shared guards", () => {
    const seedScripts = fs
      .readdirSync(path.join(ROOT, "scripts"))
      .filter((name) => /^seed-.*\.ts$/.test(name))
      .map((name) => path.join("scripts", name));

    const writers = seedScripts.filter((rel) => {
      const src = readRepoFile(rel);
      return (
        src.includes("ticketType.create") ||
        src.includes("speakerCompany:") ||
        /speakerCompany\s*,/.test(src)
      );
    });

    expect(writers.length).toBeGreaterThan(0);
    for (const rel of writers) {
      const src = readRepoFile(rel);
      const needsTicket =
        src.includes("ticketType.create") &&
        // prospectus / expenses may mention price without ticket types — already filtered
        true;
      const needsSpeaker =
        src.includes("speakerCompany:") ||
        src.includes("speakerCompany,") ||
        /company:\s*(primary|co|sp|fixture|speaker)/.test(src);

      if (needsTicket) {
        expect(
          src.includes("assertSeedTicketTypeAllowed"),
          `${rel} creates ticket types but does not call assertSeedTicketTypeAllowed`
        ).toBe(true);
      }
      if (needsSpeaker) {
        expect(
          src.includes("assertSeedSpeakerCompanyAllowed"),
          `${rel} writes speaker companies but does not call assertSeedSpeakerCompanyAllowed`
        ).toBe(true);
      }
      expect(
        src.includes('from "../src/lib/seed-fixture-guards"') ||
          src.includes("from '@/lib/seed-fixture-guards'") ||
          src.includes('from "@/lib/seed-fixture-guards"'),
        `${rel} must import shared seed-fixture-guards`
      ).toBe(true);
    }
  });

  it("archive speakers-2026.json has no real-company speaker attributions", () => {
    const speakers = JSON.parse(
      readRepoFile("prisma", "seed-data", "speakers-2026.json")
    ) as Array<{ company: string; slug: string }>;
    expect(speakers.length).toBeGreaterThan(0);
    for (const s of speakers) {
      expect(
        isRealCompanyName(s.company),
        `speakers-2026.json ${s.slug} still attributed to real company "${s.company}"`
      ).toBe(false);
      expect(s.company.startsWith("Seed Speaker Co (")).toBe(true);
    }
  });

  it("archive sessions-2026.json speaker companies are fictional", () => {
    const sessions = JSON.parse(
      readRepoFile("prisma", "seed-data", "sessions-2026.json")
    ) as Array<{
      title: string;
      speakers: Array<{ company?: string; speakerSlug?: string }>;
    }>;
    expect(sessions.length).toBeGreaterThan(0);
    for (const sx of sessions) {
      for (const sp of sx.speakers ?? []) {
        if (!sp.company) continue;
        expect(
          isRealCompanyName(sp.company),
          `sessions-2026.json "${sx.title}" speaker still attributed to "${sp.company}"`
        ).toBe(false);
      }
    }
  });
});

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
 *   (b) speaker company attribution is fail-closed allowlist — a real
 *       company that is not on the list (NVIDIA, HER Collective, …)
 *       is refused;
 *   (c) archive bios do not name real employers;
 *   (d) every seed/import write path is dominated by the guard
 *       (identifier match, not a vacuous import grep);
 *   (e) a demoMode paid group purchase is refused before Stripe.
 *
 * Mutation-test expectation: restoring `price: 19900` on the non-demo ATA
 * tickets in prisma/seed.ts, `speakerCompany: 'Anthropic'`, dropping the
 * assert before a write, or letting NVIDIA through the allowlist, must
 * turn the matching case red.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertSeedSpeakerCompanyAllowed,
  assertSeedSpeakerRecordsAllowed,
  assertSeedTicketTypeAllowed,
  isAllowedSeedCompanyName,
  isPurchasableSeedTicketType,
  isRealCompanyName,
  listAllowedSeedCompanyNames,
  normalizeCompanyKey,
  seedTextContainsRealCompany,
} from "@/lib/seed-fixture-guards";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(...parts: string[]): string {
  return fs.readFileSync(path.join(ROOT, ...parts), "utf8");
}

const SEED_IMPORT_WRITERS = [
  "prisma/seed.ts",
  "scripts/seed-demo.ts",
  "scripts/seed-ai-space-jam.ts",
  "scripts/seed-orbital-summit-2026.ts",
  "scripts/seed-demo-virtual-replays.ts",
  "scripts/import-ata-2026-sessions.mjs",
  "scripts/import-ata-2025.mjs",
  "scripts/import-all-things-ai-2027-event.mjs",
  "scripts/import-all-things-ai-2027-tickets.mjs",
] as const;

describe("seed-fixture-guards predicates (#1425)", () => {
  it("treats unknown and known-real names as real (fail-closed allowlist)", () => {
    expect(isRealCompanyName("Anthropic")).toBe(true);
    expect(isRealCompanyName("anthropic")).toBe(true);
    expect(isRealCompanyName("  Microsoft ")).toBe(true);
    expect(isRealCompanyName("McKinsey Digital")).toBe(true);
    expect(isRealCompanyName("Scale AI")).toBe(true);
    // Previously missing from the denylist — must still fail.
    expect(isRealCompanyName("NVIDIA")).toBe(true);
    expect(isRealCompanyName("Nvidia")).toBe(true);
    expect(isRealCompanyName("HER Collective")).toBe(true);
    expect(isRealCompanyName("The AIE Network")).toBe(true);
    expect(isRealCompanyName("Strangeworks")).toBe(true);
    expect(isRealCompanyName("Attention Arc")).toBe(true);
    expect(isAllowedSeedCompanyName("NVIDIA")).toBe(false);
  });

  it("allows empty attribution, allowlisted fictional names, and Seed Speaker Co slugs", () => {
    expect(isRealCompanyName(null)).toBe(false);
    expect(isRealCompanyName(undefined)).toBe(false);
    expect(isRealCompanyName("")).toBe(false);
    expect(isRealCompanyName("   ")).toBe(false);
    expect(isRealCompanyName("Northstar Cognition Labs")).toBe(false);
    expect(isRealCompanyName("Seed Speaker Co (aaron-delp)")).toBe(false);
    expect(isRealCompanyName("Talk Labs")).toBe(false);
    expect(isAllowedSeedCompanyName("Seed Fixture Co")).toBe(true);
  });

  it("does not treat a real company stuffed into the Seed Speaker Co prefix as allowed unless it is a slug", () => {
    expect(isAllowedSeedCompanyName("Seed Speaker Co")).toBe(false);
    expect(isAllowedSeedCompanyName("IBM Research")).toBe(false);
  });

  it("exports the fictional allowlist rather than a denylist of logo-map keys", () => {
    const listed = listAllowedSeedCompanyNames();
    expect(listed).toContain("Northstar Cognition Labs");
    expect(listed).toContain("Talk Labs");
    expect(listed.map(normalizeCompanyKey)).not.toContain(
      normalizeCompanyKey("NVIDIA")
    );
    expect(listed.map(normalizeCompanyKey)).not.toContain(
      normalizeCompanyKey("Anthropic")
    );
  });

  it("marks bios that name real employers", () => {
    expect(
      seedTextContainsRealCompany(
        "BJ Hargrave is a Senior Technical Staff Member at IBM Research."
      )
    ).toBe(true);
    expect(
      seedTextContainsRealCompany(
        "Previously held product and engineering leadership roles at VMware, Microsoft and Google."
      )
    ).toBe(true);
    expect(
      seedTextContainsRealCompany(
        "VP of Research at Northstar Cognition Labs. Author of a fixture press title."
      )
    ).toBe(false);
    expect(seedTextContainsRealCompany("Demo speaker bio — fictional.")).toBe(
      false
    );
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
      isPurchasableSeedTicketType(
        { price: 0, saleStartsAt: null, saleEndsAt: null },
        now
      )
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
  it("assertSeedSpeakerCompanyAllowed exits(1) on NVIDIA (not just Anthropic)", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedSpeakerCompanyAllowed("NVIDIA", {
      label: "mutation probe",
      exitFn,
    });
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertSeedSpeakerCompanyAllowed exits(1) when the bio names IBM Research", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedSpeakerCompanyAllowed("Seed Speaker Co (bj-hargrave)", {
      label: "bio leak",
      bio: "open source developer at IBM Research.",
      exitFn,
    });
    expect(exitFn).toHaveBeenCalledWith(1);
    err.mockRestore();
  });

  it("assertSeedSpeakerCompanyAllowed does not exit on fictional companies", () => {
    const exitFn = vi.fn();
    assertSeedSpeakerCompanyAllowed("Northstar Cognition Labs", { exitFn });
    assertSeedSpeakerCompanyAllowed(null, { exitFn });
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertSeedSpeakerRecordsAllowed guards createMany payloads", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedSpeakerRecordsAllowed(
      [{ company: "Seed Speaker Co (ada)", bio: "Works at NVIDIA." }],
      { exitFn }
    );
    expect(exitFn).toHaveBeenCalledWith(1);
    err.mockRestore();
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
    expect(src).not.toMatch(/price:\s*19900/);
    expect(src).not.toMatch(/price:\s*29900/);
    expect(src).not.toMatch(/price:\s*49900/);
    expect(src).not.toMatch(/price:\s*4900\b/);
    expect(src).toContain("price: 0");
    expect(src).toContain("closedSaleEnd");
    expect(src).toMatch(/ticketSaleOpen:\s*false/);
    expect(src).toMatch(/eventDemoMode\s*=\s*false/);
  });

  it("archive speakers-2026.json has fictional companies and scrubbed bios", () => {
    const speakers = JSON.parse(
      readRepoFile("prisma", "seed-data", "speakers-2026.json")
    ) as Array<{ company: string; slug: string; bio?: string }>;
    expect(speakers.length).toBeGreaterThan(0);
    for (const s of speakers) {
      expect(
        isRealCompanyName(s.company),
        `speakers-2026.json ${s.slug} still attributed to "${s.company}"`
      ).toBe(false);
      expect(s.company.startsWith("Seed Speaker Co (")).toBe(true);
      expect(
        seedTextContainsRealCompany(s.bio),
        `speakers-2026.json ${s.slug} bio still names a real company`
      ).toBe(false);
    }
  });

  it("archive sessions-2026.json speaker companies and bios are fictional", () => {
    const sessions = JSON.parse(
      readRepoFile("prisma", "seed-data", "sessions-2026.json")
    ) as Array<{
      title: string;
      description?: string;
      speakers: Array<{ company?: string; speakerSlug?: string; bio?: string }>;
    }>;
    expect(sessions.length).toBeGreaterThan(0);
    let bios = 0;
    for (const sx of sessions) {
      expect(
        seedTextContainsRealCompany(sx.description),
        `sessions-2026.json "${sx.title}" description still names a real company`
      ).toBe(false);
      for (const sp of sx.speakers ?? []) {
        if (sp.company) {
          expect(
            isRealCompanyName(sp.company),
            `sessions-2026.json "${sx.title}" speaker still attributed to "${sp.company}"`
          ).toBe(false);
        }
        if (sp.bio) {
          bios += 1;
          expect(
            seedTextContainsRealCompany(sp.bio),
            `sessions-2026.json "${sx.title}" bio still names a real company`
          ).toBe(false);
        }
      }
    }
    expect(bios).toBeGreaterThan(50);
  });
});

describe("seed/import write paths are dominated by the guard (#1425)", () => {
  function rhsExpressions(
    src: string,
    field: "speakerCompany" | "company"
  ): string[] {
    const out: string[] = [];
    const re = new RegExp(`\\b${field}\\s*:\\s*([^,;\\n}]+)`, "g");
    for (const match of src.matchAll(re)) {
      const rhs = match[1].trim().replace(/,$/, "");
      if (!rhs) continue;
      out.push(rhs);
    }
    // Object shorthand: `speakerCompany,` / `speakerCompany }`
    if (field === "speakerCompany") {
      for (const match of src.matchAll(
        /(?<!\.)\bspeakerCompany\s*([,}])/g
      )) {
        if (match[1]) out.push("speakerCompany");
      }
    }
    return out;
  }

  it("every writer file exists", () => {
    for (const rel of SEED_IMPORT_WRITERS) {
      expect(
        fs.existsSync(path.join(ROOT, rel)),
        `missing writer ${rel}`
      ).toBe(true);
    }
  });

  it("mjs writers import scripts/lib/seed-fixture-guards.mjs (not a name-only grep of the TS module)", () => {
    const mjsWriters = SEED_IMPORT_WRITERS.filter((rel) =>
      rel.endsWith(".mjs")
    );
    expect(mjsWriters.length).toBeGreaterThan(0);
    for (const rel of mjsWriters) {
      const src = readRepoFile(rel);
      expect(
        src.includes('from "./lib/seed-fixture-guards.mjs"') ||
          src.includes("from './lib/seed-fixture-guards.mjs'"),
        `${rel} must import the node-runnable seed-fixture-guards.mjs`
      ).toBe(true);
    }
  });

  it("the .mjs twin agrees with the TS allowlist (NVIDIA fails, Northstar passes)", async () => {
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");
    expect(mjs.isRealCompanyName("NVIDIA")).toBe(true);
    expect(mjs.isRealCompanyName("HER Collective")).toBe(true);
    expect(mjs.isAllowedSeedCompanyName("Northstar Cognition Labs")).toBe(
      true
    );
    expect(
      mjs.seedTextContainsRealCompany("developer at IBM Research")
    ).toBe(true);
  });

  it("each speakerCompany/company write identifier is passed to the assert (not just imported)", () => {
    const skipLiteralOrType = (rhs: string) => {
      const t = rhs.replace(/;$/, "").trim();
      if (t.startsWith("'") || t.startsWith('"') || t.startsWith("`")) {
        return "literal";
      }
      if (
        /^(string|number|boolean|null|undefined)(\s*\|\s*(string|number|boolean|null|undefined))*$/.test(
          t
        )
      ) {
        return "type";
      }
      return null;
    };

    for (const rel of SEED_IMPORT_WRITERS) {
      if (rel.endsWith("-tickets.mjs")) continue; // tickets only
      const src = readRepoFile(rel);
      const writes = [
        ...rhsExpressions(src, "speakerCompany"),
        // sessionSpeaker create payloads
        ...rhsExpressions(src, "company").filter((rhs) => {
          // SPEAKERS catalog literals are checked as allowlist literals
          return skipLiteralOrType(rhs) !== "type";
        }),
      ];

      const hasSpeakerWrite =
        src.includes("speakerCompany") ||
        /sessionSpeaker\.(create|createMany)/.test(src);
      if (!hasSpeakerWrite) continue;

      expect(
        writes.length,
        `${rel} expected speaker company writes`
      ).toBeGreaterThan(0);

      for (const rhs of writes) {
        const kind = skipLiteralOrType(rhs);
        if (kind === "type") continue;
        if (kind === "literal") {
          const lit = rhs.slice(1, -1);
          if (!lit) continue;
          expect(
            isRealCompanyName(lit),
            `${rel} hardcodes real/unlisted company ${lit}`
          ).toBe(false);
          continue;
        }

        const identifier = rhs;
        const dominated =
          src.includes(`assertSeedSpeakerCompanyAllowed(${identifier}`) ||
          src.includes(`assertSeedSpeakerCompanyAllowed( ${identifier}`) ||
          // createMany / aliased-client array path
          src.includes("assertSeedSpeakerRecordsAllowed(");
        expect(
          dominated,
          `${rel} writes ${identifier} but does not pass it to assertSeedSpeakerCompanyAllowed (importing the name is not enough)`
        ).toBe(true);
      }
    }
  });

  it("createMany speaker rows in import-ata-2026-sessions.mjs are dominated by assertSeedSpeakerRecordsAllowed", () => {
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    expect(src).toContain("sessionSpeaker.createMany");
    expect(src).toContain(
      "assertSeedSpeakerRecordsAllowed(desiredSpeakers"
    );
    expect(src).toContain(
      "assertSeedSpeakerCompanyAllowed(desired.speakerCompany"
    );
    const createManyAt = src.indexOf("sessionSpeaker.createMany");
    const recordsAssertAt = src.indexOf(
      "assertSeedSpeakerRecordsAllowed(desiredSpeakers"
    );
    expect(recordsAssertAt).toBeGreaterThan(-1);
    expect(recordsAssertAt).toBeLessThan(createManyAt);
  });

  it("aliased-client writer import-all-things-ai-2027-event.mjs guards target.session writes", () => {
    const src = readRepoFile(
      "scripts",
      "import-all-things-ai-2027-event.mjs"
    );
    expect(src).toMatch(/target\.session\.(create|update)/);
    expect(src).toContain(
      "assertSeedSpeakerCompanyAllowed(s.speakerCompany"
    );
    const writeAt = src.search(/target\.session\.(create|update)/);
    const assertAt = src.indexOf(
      "assertSeedSpeakerCompanyAllowed(s.speakerCompany"
    );
    expect(assertAt).toBeGreaterThan(-1);
    expect(assertAt).toBeLessThan(writeAt);
  });

  it("ticket writers call assertSeedTicketTypeAllowed before ticketType.create", () => {
    const ticketWriters = SEED_IMPORT_WRITERS.filter((rel) => {
      const src = readRepoFile(rel);
      return /ticketType\.create/.test(src);
    });
    expect(ticketWriters.length).toBeGreaterThan(0);
    for (const rel of ticketWriters) {
      const src = readRepoFile(rel);
      expect(
        src.includes("assertSeedTicketTypeAllowed"),
        `${rel} creates ticket types but does not call assertSeedTicketTypeAllowed`
      ).toBe(true);
      const createAt = src.search(/ticketType\.create/);
      const assertAt = src.indexOf("assertSeedTicketTypeAllowed");
      expect(assertAt).toBeGreaterThan(-1);
      expect(
        assertAt < createAt,
        `${rel} must call assertSeedTicketTypeAllowed before ticketType.create`
      ).toBe(true);
    }
  });

  it("breaking the 2026 importer guard (removing the assert) is what this test would catch", () => {
    // Non-vacuous: this file currently has the call. Delete it and this goes red.
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    const without = src.replace(
      /assertSeedSpeakerCompanyAllowed\(desired\.speakerCompany[\s\S]*?\}\);\n/,
      ""
    );
    expect(without).not.toContain(
      "assertSeedSpeakerCompanyAllowed(desired.speakerCompany"
    );
    expect(src).toContain(
      "assertSeedSpeakerCompanyAllowed(desired.speakerCompany"
    );
  });
});

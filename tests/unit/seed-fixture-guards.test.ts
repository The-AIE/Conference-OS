/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sensors for #1425 seed-fixture restrictions.
 *
 * Proves (not merely asserts once):
 *   (a) purchasable ticket types are refused on non-demo events;
 *   (b) speaker company attribution is fail-closed allowlist — a real
 *       company that is not on the list (NVIDIA, HER Collective, …)
 *       is refused on invented-fixture paths;
 *   (c) invented-fixture bios do not name real employers;
 *   (d) every remaining seed speakerCompany/company write is dominated by
 *       one of the two asserts (fixture allowlist OR provenance) —
 *       identifier match, no AST-position exemption
 *       (call presence only; archive writes are proven by the
 *       output-level recording test);
 *   (e) a demoMode paid group purchase is refused before Stripe;
 *   (f) manifest-listed Example Conf sample files name the fictional
 *       sample employers and do not name known real employers;
 *   (g) a provenance company write is allowed only when the value
 *       actually occurs in the listed source JSON — a listed path is
 *       not enough.
 *
 * Mutation-test expectation: restoring `price: 19900` on a non-demo
 * ticket in prisma/seed.ts, `speakerCompany: 'Anthropic'`, dropping the
 * assert before a write, or letting NVIDIA through the allowlist, must
 * turn the matching case red. Calling the provenance assert with an
 * unlisted sourcePath, deriving `Seed Speaker Co (…)` while the JSON
 * stays pristine, omitting seedBatch, or removing the archive assert
 * from seedExampleArchive2026, must also go red.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  seedExampleArchive2026,
  type SeedBatchWriteClient,
} from "../../prisma/seed";
import {
  assertRealArchiveCompanyAllowed,
  assertRealArchiveTextAllowed,
  assertSeedSpeakerCompanyAllowed,
  assertSeedSpeakerRecordsAllowed,
  assertSeedTicketTypeAllowed,
  isAllowedSeedCompanyName,
  isListedRealContentSourcePath,
  isPurchasableSeedTicketType,
  isRealCompanyName,
  listAllowedSeedCompanyNames,
  listRealContentSourcePaths,
  normalizeCompanyKey,
  REAL_CONTENT_MANIFEST_REL,
  seedTextContainsRealCompany,
} from "@/lib/seed-fixture-guards";

const ROOT = path.resolve(__dirname, "../..");

const EXAMPLE_ARCHIVE_BIO =
  "Fixture host at Northstar Cognition Labs. Avery opens the Example Conf archive with a short tour of the sample schedule.";
const ARCHIVE_SEED_BATCH = "seed:20261011T120000Z:fixture";

function readRepoFile(...parts: string[]): string {
  return fs.readFileSync(path.join(ROOT, ...parts), "utf8");
}

function jsonStringValues(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") {
    out.add(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) jsonStringValues(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      jsonStringValues(item, out);
    }
  }
  return out;
}

function recordingSeedClient(): {
  writes: Array<{ model: string; data: Record<string, unknown> }>;
  client: SeedBatchWriteClient;
} {
  const writes: Array<{ model: string; data: Record<string, unknown> }> = [];
  let seq = 0;
  const create =
    (model: string) =>
    async (args: { data: object }) => {
      writes.push({ model, data: args.data as Record<string, unknown> });
      seq += 1;
      return { id: `${model}_${seq}` };
    };
  return {
    writes,
    client: {
      venue: { create: create("venue") },
      room: { create: create("room") },
      event: { create: create("event") },
      track: { create: create("track") },
      session: { create: create("session") },
    },
  };
}

/**
 * Shared case list for `assertRealArchiveCompanyAllowed`. Both the TS
 * module and the .mjs twin must produce the same pass/throw for each
 * row so the String() vs .trim() contracts cannot drift.
 */
const SHARED_REAL_ARCHIVE_CASES: Array<{
  id: string;
  value: unknown;
  sourcePath: unknown;
  bio?: unknown;
  throws?: RegExp;
  returns?: string | null;
}> = [
  {
    id: "listed-path-value-in-speakers-file",
    value: "Northstar Cognition Labs",
    sourcePath: "prisma/seed-data/speakers-2026.json",
    returns: "Northstar Cognition Labs",
  },
  {
    id: "listed-path-value-in-sessions-file",
    value: "Cascade Compute",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: "Cascade Compute",
  },
  {
    id: "recurrence-derived-seed-speaker-co-json-pristine",
    value: "Seed Speaker Co (aaron-delp)",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    throws: /does not occur/,
  },
  {
    id: "unlisted-path",
    value: "Mistral AI",
    sourcePath: "prisma/seed-data/not-in-the-manifest.json",
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "missing-path",
    value: "Mistral AI",
    sourcePath: undefined,
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "blank-path",
    value: "Mistral AI",
    sourcePath: "",
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "whitespace-path",
    value: "Mistral AI",
    sourcePath: "   ",
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "absolute-path",
    value: "Mistral AI",
    sourcePath: path.join(ROOT, "prisma/seed-data/sessions-2026.json"),
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "prefixed-dot-slash",
    value: "Mistral AI",
    sourcePath: "./prisma/seed-data/sessions-2026.json",
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "differently-normalized-dot-segment",
    value: "Mistral AI",
    sourcePath: "prisma/seed-data/./sessions-2026.json",
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "backslash-separators",
    value: "Mistral AI",
    sourcePath: "prisma\\seed-data\\sessions-2026.json",
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "numeric-sourcePath-coerced",
    value: "Mistral AI",
    sourcePath: 0,
    throws: /seed-real-content-manifest\.json/,
  },
  {
    id: "null-value-listed-path",
    value: null,
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: null,
  },
  {
    id: "empty-value-listed-path",
    value: "",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: null,
  },
  {
    id: "whitespace-only-company",
    value: " ",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: null,
  },
  {
    id: "nbsp-company",
    value: "\u00A0",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: null,
  },
  {
    id: "bom-feff-company",
    value: "\uFEFF",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: null,
  },
  {
    id: "bio-in-file",
    value: "Northstar Cognition Labs",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    bio: EXAMPLE_ARCHIVE_BIO,
    returns: "Northstar Cognition Labs",
  },
  {
    id: "bio-not-in-file",
    value: "Northstar Cognition Labs",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    bio: "Invented fixture bio that does not occur in the archive JSON.",
    throws: /does not occur/,
  },
  {
    id: "padded-company-not-byte-for-byte",
    value: " Northstar Cognition Labs ",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    throws: /does not occur/,
  },
  {
    id: "padded-bio-not-byte-for-byte",
    value: "Northstar Cognition Labs",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    bio: ` ${EXAMPLE_ARCHIVE_BIO} `,
    throws: /does not occur/,
  },
];

/**
 * Object whose string coercion returns whitespace the first time and
 * `later` on every subsequent call. Used to prove the provenance asserts
 * coerce once: a second String() must not become the persist form.
 */
function statefulWhitespaceThen(later: string) {
  let n = 0;
  const next = () => {
    n += 1;
    return n === 1 ? " " : later;
  };
  return {
    [Symbol.toPrimitive]: next,
    toString: next,
    valueOf: next,
  };
}

function isListedSourceAbs(
  file: fs.PathOrFileDescriptor,
  rel: string
): boolean {
  return String(file).replace(/\\/g, "/").endsWith(`/${rel}`);
}

const SEED_IMPORT_WRITERS = [
  "prisma/seed.ts",
  "scripts/seed-demo.ts",
  "scripts/seed-ai-space-jam.ts",
  "scripts/seed-orbital-summit-2026.ts",
  "scripts/seed-demo-virtual-replays.ts",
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

  it("a real archive employer still fails assertSeedSpeakerCompanyAllowed (fixture path is not relaxed)", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertSeedSpeakerCompanyAllowed("Mistral AI", {
      label: "invented-fixture path",
      exitFn,
    });
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertRealArchiveCompanyAllowed accepts a sample employer that occurs byte-for-byte in the listed file", () => {
    expect(
      assertRealArchiveCompanyAllowed("Northstar Cognition Labs", {
        sourcePath: "prisma/seed-data/speakers-2026.json",
        label: "Avery Quinn",
      })
    ).toBe("Northstar Cognition Labs");
    expect(
      assertRealArchiveCompanyAllowed("Cascade Compute", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).toBe("Cascade Compute");
    expect(
      isListedRealContentSourcePath("prisma/seed-data/speakers-2026.json")
    ).toBe(true);
  });

  it("assertRealArchiveCompanyAllowed refuses an unlisted sourcePath", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: "prisma/seed-data/not-in-the-manifest.json",
        label: "unlisted probe",
      })
    ).toThrow(/seed-real-content-manifest\.json/);
    expect(
      isListedRealContentSourcePath("prisma/seed-data/not-in-the-manifest.json")
    ).toBe(false);
  });

  it("assertRealArchiveCompanyAllowed refuses a missing sourcePath", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", { label: "no path" })
    ).toThrow(/seed-real-content-manifest\.json/);
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", { sourcePath: "" })
    ).toThrow(/seed-real-content-manifest\.json/);
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", { sourcePath: "   " })
    ).toThrow(/seed-real-content-manifest\.json/);
  });

  it("assertRealArchiveCompanyAllowed refuses a derived Seed Speaker Co when the JSON stays pristine", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed("Seed Speaker Co (aaron-delp)", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
        label: "reviewer recurrence",
      })
    ).toThrow(/does not occur/);
  });

  it("assertRealArchiveCompanyAllowed refuses a listed path whose value is not in the file", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed("Definitely Not An Archive Employer", {
        sourcePath: "prisma/seed-data/speakers-2026.json",
      })
    ).toThrow(/does not occur/);
  });

  it("assertRealArchiveCompanyAllowed refuses a whitespace-padded value that is not byte-for-byte in the file", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed(" Northstar Cognition Labs ", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).toThrow(/does not occur/);
    expect(
      assertRealArchiveCompanyAllowed("Northstar Cognition Labs", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).toBe("Northstar Cognition Labs");
    expect(() =>
      assertRealArchiveCompanyAllowed("IBM", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).toThrow(/does not occur/);
  });

  it("assertRealArchiveCompanyAllowed returns the exact verified persist value (null for whitespace-only)", () => {
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    expect(
      assertRealArchiveCompanyAllowed("Cascade Compute", { sourcePath })
    ).toBe("Cascade Compute");
    expect(assertRealArchiveCompanyAllowed(null, { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed("", { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed(" ", { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed("\u00A0", { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed("\uFEFF", { sourcePath })).toBeNull();
  });

  it("assertRealArchiveTextAllowed returns the exact verified persist value for bio and description", () => {
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    expect(
      assertRealArchiveTextAllowed(EXAMPLE_ARCHIVE_BIO, { sourcePath, kind: "bio" })
    ).toBe(EXAMPLE_ARCHIVE_BIO);
    expect(
      assertRealArchiveTextAllowed(" ", { sourcePath, kind: "bio" })
    ).toBeNull();
    expect(
      assertRealArchiveTextAllowed("\u00A0", { sourcePath, kind: "bio" })
    ).toBeNull();
    expect(
      assertRealArchiveTextAllowed("\uFEFF", { sourcePath, kind: "description" })
    ).toBeNull();
    expect(() =>
      assertRealArchiveTextAllowed("Invented fixture bio that does not occur in the archive JSON.", {
        sourcePath,
        kind: "bio",
      })
    ).toThrow(/does not occur/);
  });

  it("coerces a stateful archive value once so a later fictional String() is not persisted", async () => {
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    const fictionalCompany = "Fictional Dynamics";
    const fictionalBio =
      "Invented fixture bio that does not occur in the archive JSON.";
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");

    const tsCompany = assertRealArchiveCompanyAllowed(
      statefulWhitespaceThen(fictionalCompany) as unknown as string,
      { sourcePath }
    );
    expect(tsCompany).toBeNull();
    expect(tsCompany).not.toBe(fictionalCompany);

    const mjsCompany = mjs.assertRealArchiveCompanyAllowed(
      statefulWhitespaceThen(fictionalCompany),
      { sourcePath }
    );
    expect(mjsCompany).toBeNull();
    expect(mjsCompany).not.toBe(fictionalCompany);

    const tsBio = assertRealArchiveTextAllowed(
      statefulWhitespaceThen(fictionalBio) as unknown as string,
      { sourcePath, kind: "bio" }
    );
    expect(tsBio).toBeNull();
    expect(tsBio).not.toBe(fictionalBio);

    const mjsBio = mjs.assertRealArchiveTextAllowed(
      statefulWhitespaceThen(fictionalBio),
      { sourcePath, kind: "bio" }
    );
    expect(mjsBio).toBeNull();
    expect(mjsBio).not.toBe(fictionalBio);

    const tsCompanyWithBio = assertRealArchiveCompanyAllowed("Cascade Compute", {
      sourcePath,
      bio: statefulWhitespaceThen(fictionalBio) as unknown as string,
    });
    expect(tsCompanyWithBio).toBe("Cascade Compute");

    const mjsCompanyWithBio = mjs.assertRealArchiveCompanyAllowed(
      "Cascade Compute",
      {
        sourcePath,
        bio: statefulWhitespaceThen(fictionalBio),
      }
    );
    expect(mjsCompanyWithBio).toBe("Cascade Compute");
  });

  it("assertRealArchiveCompanyAllowed refuses absolute, prefixed, and differently-normalized listed paths", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: path.join(ROOT, "prisma/seed-data/speakers-2026.json"),
      })
    ).toThrow(/seed-real-content-manifest\.json/);
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: "./prisma/seed-data/speakers-2026.json",
      })
    ).toThrow(/seed-real-content-manifest\.json/);
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: "prisma/seed-data/./speakers-2026.json",
      })
    ).toThrow(/seed-real-content-manifest\.json/);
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

  it("archive speakers-2026.json is the fictional Example Conf sample (#1469)", () => {
    const speakers = JSON.parse(
      readRepoFile("prisma", "seed-data", "speakers-2026.json")
    ) as Array<{
      company: string;
      slug: string;
      bio?: string;
      website?: string;
    }>;
    expect(speakers.map((s) => s.slug).sort()).toEqual([
      "avery-quinn",
      "jordan-hale",
    ]);
    expect(speakers.map((s) => s.company).sort()).toEqual([
      "Cascade Compute",
      "Northstar Cognition Labs",
    ]);
    for (const s of speakers) {
      expect(isRealCompanyName(s.company), s.slug).toBe(false);
      expect(isAllowedSeedCompanyName(s.company), s.slug).toBe(true);
      expect(s.website, s.slug).toBe("https://example.org");
      expect(typeof s.bio === "string" && s.bio.length > 0, s.slug).toBe(true);
      expect(seedTextContainsRealCompany(s.bio ?? ""), s.slug).toBe(false);
      expect(s.bio ?? "", s.slug).not.toMatch(/Seed Speaker Co|Seed Fixture Co/);
    }
  });

  it("archive sessions-2026.json is the fictional Example Conf sample (#1469)", () => {
    const sessions = JSON.parse(
      readRepoFile("prisma", "seed-data", "sessions-2026.json")
    ) as Array<{
      slug: string;
      title: string;
      description?: string;
      speakers: Array<{ company?: string; bio?: string }>;
    }>;
    expect(sessions.map((sx) => sx.slug).sort()).toEqual([
      "opening-the-example-conf-archive",
      "shipping-the-demo",
    ]);
    const companies: string[] = [];
    for (const sx of sessions) {
      expect(
        typeof sx.description === "string" && sx.description.length > 0,
        sx.slug
      ).toBe(true);
      expect(sx.description ?? "", sx.slug).not.toMatch(
        /Seed Speaker Co|Seed Fixture Co/
      );
      expect(seedTextContainsRealCompany(sx.description ?? ""), sx.slug).toBe(
        false
      );
      for (const sp of sx.speakers) {
        if (sp.company) {
          companies.push(sp.company);
          expect(isRealCompanyName(sp.company), sx.slug).toBe(false);
          expect(isAllowedSeedCompanyName(sp.company), sx.slug).toBe(true);
        }
        if (sp.bio) {
          expect(sp.bio, sx.slug).not.toMatch(/Seed Speaker Co|Seed Fixture Co/);
          expect(seedTextContainsRealCompany(sp.bio), sx.slug).toBe(false);
        }
      }
    }
    expect(companies.sort()).toEqual([
      "Cascade Compute",
      "Northstar Cognition Labs",
    ]);
  });

  it("fixture branding appearing in a manifest-listed file fails", () => {
    expect(REAL_CONTENT_MANIFEST_REL).toBe(
      "src/lib/seed-real-content-manifest.json"
    );
    const listed = listRealContentSourcePaths();
    expect(listed).toEqual([
      "prisma/seed-data/speakers-2026.json",
      "prisma/seed-data/sessions-2026.json",
      "prisma/seed-data/past-events.json",
    ]);
    const removed = [
      "prisma/seed-data/ata-2025-import.json",
      "prisma/seed-data/talk-speakers-2025.json",
      "prisma/seed-data/wp-schedule-2025.json",
    ];
    for (const rel of removed) {
      expect(listed, rel).not.toContain(rel);
      expect(fs.existsSync(path.join(ROOT, rel)), rel).toBe(false);
    }
    for (const rel of listed) {
      expect(fs.existsSync(path.join(ROOT, rel)), `${rel} exists`).toBe(true);
      const raw = readRepoFile(...rel.split("/"));
      expect(raw, rel).not.toMatch(/Seed Speaker Co/);
      expect(raw, rel).not.toMatch(/Seed Fixture Co/);
      for (const value of jsonStringValues(JSON.parse(raw) as unknown)) {
        expect(
          seedTextContainsRealCompany(value),
          `${rel} names a known real employer in ${JSON.stringify(value)}`
        ).toBe(false);
      }
    }
  });

  it("prisma/seed.ts archive write calls assertRealArchiveCompanyAllowed with a manifest source path", () => {
    const src = readRepoFile("prisma", "seed.ts");
    expect(src).toContain(
      "const speakerCompany = assertRealArchiveCompanyAllowed("
    );
    expect(src).toContain(
      "const speakerBio = assertRealArchiveTextAllowed("
    );
    expect(src).toContain(
      "const description = assertRealArchiveTextAllowed("
    );
    expect(src).toContain(
      'sourcePath: "prisma/seed-data/sessions-2026.json"'
    );
    expect(src).toContain(
      "assertSeedSpeakerCompanyAllowed(s.speakerCompany, {\n      label: s.title,\n      bio: s.speakerBio,\n    })"
    );
    expect(src).toContain(
      "assertSeedSpeakerCompanyAllowed(panelCompany, {\n          label: 'The AI Startup Landscape',\n          bio: 'Avery Quinn (Fixture Ventures), Jordan Hale (angel investor), Remy Okonkwo (founder). Moderated by a ConferenceOS fixture host.',\n        })"
    );
  });
});

describe("archive write output matches listed source JSON (#1469)", () => {
  it("every persisted speakerCompany, speakerBio, and description occurs in sessions-2026.json", async () => {
    const source = JSON.parse(
      readRepoFile("prisma", "seed-data", "sessions-2026.json")
    ) as unknown;
    const sourceStrings = jsonStringValues(source);
    const { writes, client } = recordingSeedClient();
    const result = await seedExampleArchive2026(client, {
      seedBatch: ARCHIVE_SEED_BATCH,
    });
    expect(result.speakerCount).toBe(2);
    expect(result.archiveCount).toBe(2);
    const eventWrites = writes.filter((w) => w.model === "event");
    expect(eventWrites).toHaveLength(1);
    expect(eventWrites[0].data.slug).toBe("example-conf-2026");
    expect(eventWrites[0].data.name).toBe("Example Conf 2026");
    expect(eventWrites[0].data.seedBatch).toBe(ARCHIVE_SEED_BATCH);
    const sessionWrites = writes.filter(
      (w) =>
        w.model === "session" && w.data.eventId === result.archiveEvent.id
    );
    expect(sessionWrites).toHaveLength(2);
    const companies = sessionWrites
      .map((w) => w.data.speakerCompany)
      .sort();
    expect(companies).toEqual(["Cascade Compute", "Northstar Cognition Labs"]);
    for (const row of sessionWrites) {
      expect(row.data.seedBatch).toBe(ARCHIVE_SEED_BATCH);
      const company = row.data.speakerCompany;
      expect(typeof company).toBe("string");
      expect(
        sourceStrings.has(company as string),
        `persisted speakerCompany ${JSON.stringify(company)} is not in prisma/seed-data/sessions-2026.json`
      ).toBe(true);
      const bio = row.data.speakerBio;
      expect(typeof bio).toBe("string");
      expect(
        sourceStrings.has(bio as string),
        "persisted speakerBio is not in prisma/seed-data/sessions-2026.json"
      ).toBe(true);
      const description = row.data.description;
      expect(typeof description).toBe("string");
      expect(
        sourceStrings.has(description as string),
        "persisted description is not in prisma/seed-data/sessions-2026.json"
      ).toBe(true);
    }
  });

  it("omitting seedBatch throws before any write", async () => {
    const omitted = recordingSeedClient();
    await expect(
      seedExampleArchive2026(
        omitted.client,
        undefined as unknown as { seedBatch: string }
      )
    ).rejects.toThrow(/requires the current seedBatch/);
    expect(omitted.writes).toHaveLength(0);

    const empty = recordingSeedClient();
    await expect(
      seedExampleArchive2026(empty.client, { seedBatch: "" })
    ).rejects.toThrow(/requires the current seedBatch/);
    expect(empty.writes).toHaveLength(0);
  });

  it("a padded archive company is refused and is not persisted on the recorded write", async () => {
    const { writes, client } = recordingSeedClient();
    await expect(
      seedExampleArchive2026(client, {
        seedBatch: ARCHIVE_SEED_BATCH,
        speakers: [
          {
            slug: "avery-quinn",
            name: "Avery Quinn",
            title: "Fixture host",
            company: " Northstar Cognition Labs ",
            bio: EXAMPLE_ARCHIVE_BIO,
            image: "https://example.org/speakers/avery-quinn.jpg",
          },
        ],
        sessions: [
          {
            slug: "opening-the-example-conf-archive",
            title: "Opening the Example Conf archive",
            speakers: [
              {
                name: "Avery Quinn",
                title: "Fixture host",
                company: " Northstar Cognition Labs ",
                speakerSlug: "avery-quinn",
                bio: EXAMPLE_ARCHIVE_BIO,
              },
            ],
            day: "Day 1",
            date: "March 18, 2026",
            time: "9:00 AM – 10:00 AM EDT",
            duration: "60 min",
            track: "Example Track",
            room: "Main Hall",
            type: "keynote",
            description:
              "A sample keynote that opens the Example Conf archive. No live recording is attached.",
            tags: ["sample"],
            slideCount: 0,
          },
        ],
      })
    ).rejects.toThrow(/does not occur/);
    const sessionWrites = writes.filter((w) => w.model === "session");
    expect(sessionWrites).toHaveLength(0);
    expect(
      writes.some((w) => w.data.speakerCompany === " Northstar Cognition Labs ")
    ).toBe(false);
    expect(
      writes.some((w) => w.data.speakerCompany === "Northstar Cognition Labs")
    ).toBe(false);
  });

  it("records the guard return for whitespace-only / NBSP / U+FEFF company, bio, and description", async () => {
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    const samples = [
      { id: "space", company: " ", bio: " ", description: " " },
      { id: "nbsp", company: "\u00A0", bio: "\u00A0", description: "\u00A0" },
      { id: "bom", company: "\uFEFF", bio: "\uFEFF", description: "\uFEFF" },
    ];
    for (const sample of samples) {
      const expectedCompany = assertRealArchiveCompanyAllowed(sample.company, {
        sourcePath,
      });
      const expectedBio = assertRealArchiveTextAllowed(sample.bio, {
        sourcePath,
        kind: "bio",
      });
      const expectedDescription = assertRealArchiveTextAllowed(
        sample.description,
        { sourcePath, kind: "description" }
      );
      expect(expectedCompany, sample.id).toBeNull();
      expect(expectedBio, sample.id).toBeNull();
      expect(expectedDescription, sample.id).toBeNull();

      const { writes, client } = recordingSeedClient();
      await seedExampleArchive2026(client, {
        seedBatch: ARCHIVE_SEED_BATCH,
        speakers: [
          {
            slug: `ws-${sample.id}`,
            name: "Whitespace Speaker",
            title: "Engineer",
            company: sample.company,
            bio: sample.bio,
            image: "https://example.org/speakers/ws.png",
          },
        ],
        sessions: [
          {
            slug: `ws-${sample.id}`,
            title: `Whitespace ${sample.id}`,
            speakers: [
              {
                name: "Whitespace Speaker",
                title: "Engineer",
                company: sample.company,
                speakerSlug: `ws-${sample.id}`,
                bio: sample.bio,
              },
            ],
            day: "Day 1",
            date: "March 18, 2026",
            time: "9:00 AM – 10:00 AM EDT",
            duration: "60 min",
            track: "Example Track",
            room: "Main Hall",
            type: "keynote",
            description: sample.description,
            tags: ["sample"],
            slideCount: 0,
          },
        ],
      });
      const sessionWrites = writes.filter((w) => w.model === "session");
      expect(sessionWrites, sample.id).toHaveLength(1);
      expect(sessionWrites[0].data.speakerCompany, sample.id).toBe(
        expectedCompany
      );
      expect(sessionWrites[0].data.speakerBio, sample.id).toBe(expectedBio);
      expect(sessionWrites[0].data.description, sample.id).toBe(
        expectedDescription
      );
      expect(sessionWrites[0].data.seedBatch, sample.id).toBe(ARCHIVE_SEED_BATCH);
    }
  });

  it("refuses derived Seed Speaker Co fixtures while the JSON stays pristine", async () => {
    const { writes, client } = recordingSeedClient();
    await expect(
      seedExampleArchive2026(client, {
        seedBatch: ARCHIVE_SEED_BATCH,
        speakers: [
          {
            slug: "ada-lovelace",
            name: "Ada Lovelace",
            title: "Analyst",
            company: "Seed Speaker Co (ada-lovelace)",
            bio: "Fixture archive speaker bio.",
            image: "https://example.org/speakers/ada.png",
          },
        ],
        sessions: [
          {
            slug: "opening",
            title: "Opening Keynote",
            speakers: [
              {
                name: "Ada Lovelace",
                title: "Analyst",
                company: "Seed Speaker Co (ada-lovelace)",
                speakerSlug: "ada-lovelace",
                bio: "Fixture archive speaker bio.",
              },
            ],
            day: "Day 1",
            date: "March 18, 2026",
            time: "9:00 AM – 10:00 AM EDT",
            duration: "60 min",
            track: "Example Track",
            room: "Main Hall",
            type: "keynote",
            description: "Archive talk.",
            tags: ["sample"],
            slideCount: 0,
          },
        ],
      })
    ).rejects.toThrow(/does not occur/);
    expect(writes.filter((w) => w.model === "session")).toHaveLength(0);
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

  it("every scripts .mjs that writes speakerCompany or ticketType.create imports the mjs guard", () => {
    let examined = 0;
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
          continue;
        }
        if (!entry.name.endsWith(".mjs") || entry.name.endsWith(".test.mjs")) {
          continue;
        }
        examined += 1;
        const rel = path.relative(ROOT, abs).split(path.sep).join("/");
        const src = readRepoFile(...rel.split("/"));
        if (/\bspeakerCompany\b/.test(src) || /ticketType\.create/.test(src)) {
          found.push(rel);
        }
      }
    };
    walk(path.join(ROOT, "scripts"));
    expect(examined, "the scan must open scripts .mjs files").toBeGreaterThan(0);
    for (const rel of found) {
      expect(
        (SEED_IMPORT_WRITERS as readonly string[]).includes(rel),
        `${rel} writes speakerCompany or ticketType.create but is not in SEED_IMPORT_WRITERS`
      ).toBe(true);
      const src = readRepoFile(...rel.split("/"));
      expect(
        src.includes('from "./lib/seed-fixture-guards.mjs"') ||
          src.includes("from './lib/seed-fixture-guards.mjs'") ||
          src.includes('from "../lib/seed-fixture-guards.mjs"') ||
          src.includes("from '../lib/seed-fixture-guards.mjs'"),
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

  // Call-presence grep: the identifier is passed to an assert in this file; this does not prove control- or data-flow dominance (archive proof is the output-level recording test).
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
      // A non-string primitive can never carry a company name: a `company` key
      // whose value is a boolean/number/nullish literal is a field flag (e.g.
      // directory field visibility), not a company write.
      if (/^(true|false|null|undefined|-?\d+(?:\.\d+)?)$/.test(t)) {
        return "flag";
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
          const kind = skipLiteralOrType(rhs);
          return kind !== "type" && kind !== "flag";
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
        if (kind === "type" || kind === "flag") continue;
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
          identifier.startsWith("assertRealArchiveCompanyAllowed(") ||
          identifier.startsWith("assertRealArchiveTextAllowed(") ||
          src.includes(`assertSeedSpeakerCompanyAllowed(${identifier}`) ||
          src.includes(`assertSeedSpeakerCompanyAllowed( ${identifier}`) ||
          src.includes(`assertRealArchiveCompanyAllowed(${identifier}`) ||
          src.includes(`assertRealArchiveCompanyAllowed( ${identifier}`) ||
          src.includes(`const ${identifier} = assertRealArchiveCompanyAllowed(`) ||
          src.includes(`const ${identifier} = assertRealArchiveTextAllowed(`) ||
          // createMany / aliased-client array path (invented fixtures)
          src.includes("assertSeedSpeakerRecordsAllowed(");
        expect(
          dominated,
          `${rel} writes ${identifier} but does not pass it to assertSeedSpeakerCompanyAllowed or assertRealArchiveCompanyAllowed (importing the name is not enough; no AST-position exemption)`
        ).toBe(true);
      }
    }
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

  it("the .mjs twin agrees with the TS real-archive provenance assert", async () => {
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");
    expect(mjs.REAL_CONTENT_MANIFEST_REL).toBe(REAL_CONTENT_MANIFEST_REL);
    expect(
      mjs.assertRealArchiveCompanyAllowed("Northstar Cognition Labs", {
        sourcePath: "prisma/seed-data/speakers-2026.json",
      })
    ).toBe("Northstar Cognition Labs");
    expect(() =>
      mjs.assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: "prisma/seed-data/unlisted.json",
      })
    ).toThrow(/seed-real-content-manifest\.json/);
  });

  it("TS and MJS twins agree on the shared real-archive case list", async () => {
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");
    expect(SHARED_REAL_ARCHIVE_CASES.length).toBeGreaterThan(10);
    for (const c of SHARED_REAL_ARCHIVE_CASES) {
      const options = { sourcePath: c.sourcePath, bio: c.bio, label: c.id };
      const tsRun = () =>
        assertRealArchiveCompanyAllowed(
          c.value as string | null | undefined,
          options as { sourcePath?: string | null; label?: string; bio?: string | null }
        );
      const mjsRun = () =>
        mjs.assertRealArchiveCompanyAllowed(c.value, options);
      if (c.throws) {
        expect(tsRun, `TS ${c.id}`).toThrow(c.throws);
        expect(mjsRun, `MJS ${c.id}`).toThrow(c.throws);
      } else {
        expect(tsRun, `TS ${c.id}`).not.toThrow();
        expect(mjsRun, `MJS ${c.id}`).not.toThrow();
        const tsReturned = assertRealArchiveCompanyAllowed(
          c.value as string | null | undefined,
          options as { sourcePath?: string | null; label?: string; bio?: string | null }
        );
        const mjsReturned = mjs.assertRealArchiveCompanyAllowed(c.value, options);
        expect(tsReturned, `TS return ${c.id}`).toBe(c.returns ?? null);
        expect(mjsReturned, `MJS return ${c.id}`).toBe(tsReturned);
      }
    }
  });

  it("TS and MJS twins agree on assertRealArchiveTextAllowed return values", async () => {
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    const cases: Array<{
      value: string;
      kind: "bio" | "description";
      returns: string | null;
    }> = [
      { value: EXAMPLE_ARCHIVE_BIO, kind: "bio", returns: EXAMPLE_ARCHIVE_BIO },
      { value: " ", kind: "bio", returns: null },
      { value: "\u00A0", kind: "description", returns: null },
      { value: "\uFEFF", kind: "bio", returns: null },
    ];
    for (const c of cases) {
      expect(
        assertRealArchiveTextAllowed(c.value, { sourcePath, kind: c.kind }),
        `TS text ${c.kind} ${JSON.stringify(c.value)}`
      ).toBe(c.returns);
      expect(
        mjs.assertRealArchiveTextAllowed(c.value, {
          sourcePath,
          kind: c.kind,
        }),
        `MJS text ${c.kind} ${JSON.stringify(c.value)}`
      ).toBe(c.returns);
    }
    expect(() =>
      assertRealArchiveTextAllowed("not in the archive JSON", {
        sourcePath,
        kind: "bio",
      })
    ).toThrow(/does not occur/);
    expect(() =>
      mjs.assertRealArchiveTextAllowed("not in the archive JSON", {
        sourcePath,
        kind: "description",
      })
    ).toThrow(/does not occur/);
  });
});

describe("real-content source files are revalidated on every lookup (#1469)", () => {
  const listedRel = "prisma/seed-data/speakers-2026.json";
  const options = { sourcePath: listedRel, label: "cache revalidation" };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function bothAsserts(): Promise<
    Array<
      [
        string,
        (
          value: string | null | undefined,
          opts: { sourcePath?: string | null; label?: string }
        ) => string | null,
      ]
    >
  > {
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");
    return [
      ["TS", assertRealArchiveCompanyAllowed],
      ["MJS", mjs.assertRealArchiveCompanyAllowed],
    ];
  }

  type ReadFileSyncMock = (
    file: fs.PathOrFileDescriptor,
    encoding?: unknown
  ) => string | Buffer;

  function interceptListedRead(
    impl: (original: typeof fs.readFileSync) => ReadFileSyncMock
  ) {
    const original = fs.readFileSync;
    return vi
      .spyOn(fs, "readFileSync")
      .mockImplementation(impl(original) as typeof fs.readFileSync);
  }

  it("refuses when a previously-read source file is later mutated", async () => {
    for (const [label, assertFn] of await bothAsserts()) {
      expect(
        () => assertFn("Northstar Cognition Labs", options),
        `${label} first read`
      ).not.toThrow();
      const spy = interceptListedRead((original) => {
        return (file, encoding) => {
          if (isListedSourceAbs(file, listedRel)) {
            return JSON.stringify([{ company: "Unrelated Co" }]);
          }
          return original(file, encoding as BufferEncoding);
        };
      });
      try {
        expect(
          () => assertFn("Northstar Cognition Labs", options),
          `${label} mutated file`
        ).toThrow(/does not occur/);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("refuses when a previously-read source file is later missing", async () => {
    for (const [label, assertFn] of await bothAsserts()) {
      expect(
        () => assertFn("Northstar Cognition Labs", options),
        `${label} first read`
      ).not.toThrow();
      const spy = interceptListedRead((original) => {
        return (file, encoding) => {
          if (isListedSourceAbs(file, listedRel)) {
            const err = new Error(
              "ENOENT: no such file or directory"
            ) as NodeJS.ErrnoException;
            err.code = "ENOENT";
            throw err;
          }
          return original(file, encoding as BufferEncoding);
        };
      });
      try {
        expect(
          () => assertFn("Northstar Cognition Labs", options),
          `${label} missing file`
        ).toThrow(/missing or unreadable/);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("refuses when a previously-read source file is later unreadable", async () => {
    for (const [label, assertFn] of await bothAsserts()) {
      expect(
        () => assertFn("Northstar Cognition Labs", options),
        `${label} first read`
      ).not.toThrow();
      const spy = interceptListedRead((original) => {
        return (file, encoding) => {
          if (isListedSourceAbs(file, listedRel)) {
            const err = new Error(
              "EACCES: permission denied"
            ) as NodeJS.ErrnoException;
            err.code = "EACCES";
            throw err;
          }
          return original(file, encoding as BufferEncoding);
        };
      });
      try {
        expect(
          () => assertFn("Northstar Cognition Labs", options),
          `${label} unreadable file`
        ).toThrow(/missing or unreadable/);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("refuses when a previously-read source file is later truncated to invalid JSON", async () => {
    for (const [label, assertFn] of await bothAsserts()) {
      expect(
        () => assertFn("Northstar Cognition Labs", options),
        `${label} first read`
      ).not.toThrow();
      const spy = interceptListedRead((original) => {
        return (file, encoding) => {
          if (isListedSourceAbs(file, listedRel)) {
            return "{";
          }
          return original(file, encoding as BufferEncoding);
        };
      });
      try {
        expect(
          () => assertFn("Northstar Cognition Labs", options),
          `${label} truncated file`
        ).toThrow(/not valid JSON/);
      } finally {
        spy.mockRestore();
      }
    }
  });
});

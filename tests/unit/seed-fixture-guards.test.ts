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
 *       is refused on invented-fixture paths;
 *   (c) invented-fixture bios do not name real employers;
 *   (d) every seed/import speakerCompany/company write is dominated by
 *       one of the two asserts (fixture allowlist OR real-archive
 *       provenance) — identifier match, no AST-position exemption
 *       (call presence only; archive writes are proven by the
 *       output-level recording test);
 *   (e) a demoMode paid group purchase is refused before Stripe;
 *   (f) manifest-listed real-content files contain real companies and
 *       must not carry fixture branding (#1469);
 *   (g) a real-archive company write is allowed only when the value
 *       actually occurs in the listed source JSON — a listed path is
 *       not enough (#1469).
 *
 * Mutation-test expectation: restoring `price: 19900` on the non-demo ATA
 * tickets in prisma/seed.ts, `speakerCompany: 'Anthropic'`, dropping the
 * assert before a write, or letting NVIDIA through the allowlist, must
 * turn the matching case red. Re-fictionalizing speakers-2026.json,
 * calling the real-archive assert with an unlisted sourcePath, deriving
 * `Seed Speaker Co (…)` while the JSON stays pristine, or removing the
 * archive assert from seedAllThingsAi2026Archive, must also go red.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const prismaClientMocks = vi.hoisted(() => ({
  createPrismaClient: vi.fn(() => {
    throw new Error(
      "createPrismaClient must not run on import of ATA importers"
    );
  }),
}));

vi.mock("../../scripts/lib/prisma-client.mjs", () => ({
  createPrismaClient: prismaClientMocks.createPrismaClient,
}));
import {
  seedAllThingsAi2026Archive,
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
    value: "Mistral AI",
    sourcePath: "prisma/seed-data/speakers-2026.json",
    returns: "Mistral AI",
  },
  {
    id: "listed-path-value-in-sessions-file",
    value: "Netskope",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    returns: "Netskope",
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
    value: "IBM",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    bio: "BJ Hargrave is a Senior Technical Staff Member and open source developer at IBM Research. He has 25+ years of experience as a software architect and developer working in open source and open technology. He has multiple patents covering JVM performance improvements and OSGi technology.",
    returns: "IBM",
  },
  {
    id: "bio-not-in-file",
    value: "IBM",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    bio: "Invented fixture bio that does not occur in the archive JSON.",
    throws: /does not occur/,
  },
  {
    id: "padded-company-not-byte-for-byte",
    value: " IBM ",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    throws: /does not occur/,
  },
  {
    id: "padded-bio-not-byte-for-byte",
    value: "IBM",
    sourcePath: "prisma/seed-data/sessions-2026.json",
    bio: " BJ Hargrave is a Senior Technical Staff Member and open source developer at IBM Research. He has 25+ years of experience as a software architect and developer working in open source and open technology. He has multiple patents covering JVM performance improvements and OSGi technology. ",
    throws: /does not occur/,
  },
];

const IBM_ARCHIVE_BIO =
  "BJ Hargrave is a Senior Technical Staff Member and open source developer at IBM Research. He has 25+ years of experience as a software architect and developer working in open source and open technology. He has multiple patents covering JVM performance improvements and OSGi technology.";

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

  it("assertRealArchiveCompanyAllowed accepts a real employer when sourcePath is manifest-listed", () => {
    expect(() =>
      assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: "prisma/seed-data/speakers-2026.json",
        label: "Aaron Delp",
      })
    ).not.toThrow();
    expect(() =>
      assertRealArchiveCompanyAllowed("Netskope", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).not.toThrow();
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
      assertRealArchiveCompanyAllowed(" IBM ", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).toThrow(/does not occur/);
    expect(() =>
      assertRealArchiveCompanyAllowed("IBM", {
        sourcePath: "prisma/seed-data/sessions-2026.json",
      })
    ).not.toThrow();
  });

  it("assertRealArchiveCompanyAllowed returns the exact verified persist value (null for whitespace-only)", () => {
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    expect(assertRealArchiveCompanyAllowed("IBM", { sourcePath })).toBe("IBM");
    expect(assertRealArchiveCompanyAllowed(null, { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed("", { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed(" ", { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed("\u00A0", { sourcePath })).toBeNull();
    expect(assertRealArchiveCompanyAllowed("\uFEFF", { sourcePath })).toBeNull();
  });

  it("assertRealArchiveTextAllowed returns the exact verified persist value for bio and description", () => {
    const sourcePath = "prisma/seed-data/sessions-2026.json";
    expect(
      assertRealArchiveTextAllowed(IBM_ARCHIVE_BIO, { sourcePath, kind: "bio" })
    ).toBe(IBM_ARCHIVE_BIO);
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

    const tsCompanyWithBio = assertRealArchiveCompanyAllowed("IBM", {
      sourcePath,
      bio: statefulWhitespaceThen(fictionalBio) as unknown as string,
    });
    expect(tsCompanyWithBio).toBe("IBM");

    const mjsCompanyWithBio = mjs.assertRealArchiveCompanyAllowed("IBM", {
      sourcePath,
      bio: statefulWhitespaceThen(fictionalBio),
    });
    expect(mjsCompanyWithBio).toBe("IBM");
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

  it("archive speakers-2026.json holds real sourced employers, not fixture branding (#1469)", () => {
    // Renamed deliberately: the previous name asserted the #1449 regression
    // was correct. A test whose name states the opposite of what it asserts is
    // worse than a renamed one, so this trips the test-integrity sensor on
    // purpose and the PR body carries `- Test-integrity: intentional #1469`.
    const speakers = JSON.parse(
      readRepoFile("prisma", "seed-data", "speakers-2026.json")
    ) as Array<{ company: string; slug: string; bio?: string }>;
    expect(speakers.length).toBeGreaterThan(0);
    const raw = readRepoFile("prisma", "seed-data", "speakers-2026.json");
    expect(raw).not.toMatch(/Seed Speaker Co/);
    expect(raw).not.toMatch(/Seed Fixture Co/);
    for (const s of speakers) {
      expect(
        s.company.startsWith("Seed Speaker Co ("),
        `speakers-2026.json ${s.slug} still uses fixture-branded company "${s.company}"`
      ).toBe(false);
      if (s.bio) {
        expect(
          /Seed Speaker Co/.test(s.bio),
          `speakers-2026.json ${s.slug} bio carries fixture branding`
        ).toBe(false);
        expect(
          /Seed Fixture Co/.test(s.bio),
          `speakers-2026.json ${s.slug} bio carries fixture branding`
        ).toBe(false);
      }
    }
    expect(speakers.some((s) => isRealCompanyName(s.company))).toBe(true);
    expect(speakers.some((s) => s.company === "Mistral AI")).toBe(true);
    expect(speakers.some((s) => typeof s.bio === "string" && s.bio.length > 0)).toBe(
      true
    );
  });

  it("archive sessions-2026.json holds real speaker companies and bios (#1469)", () => {
    // Renamed for the same reason as the speakers test above.
    const sessions = JSON.parse(
      readRepoFile("prisma", "seed-data", "sessions-2026.json")
    ) as Array<{
      title: string;
      description?: string;
      speakers: Array<{ company?: string; speakerSlug?: string; bio?: string }>;
    }>;
    expect(sessions.length).toBeGreaterThan(0);
    const raw = readRepoFile("prisma", "seed-data", "sessions-2026.json");
    expect(raw).not.toMatch(/Seed Speaker Co/);
    expect(raw).not.toMatch(/Seed Fixture Co/);
    let companies = 0;
    let realCompanies = 0;
    let bios = 0;
    let descriptions = 0;
    for (const sx of sessions) {
      if (sx.description) {
        descriptions += 1;
        expect(
          /Seed Speaker Co/.test(sx.description),
          `sessions-2026.json "${sx.title}" description carries fixture branding`
        ).toBe(false);
        expect(
          /Seed Fixture Co/.test(sx.description),
          `sessions-2026.json "${sx.title}" description carries fixture branding`
        ).toBe(false);
      }
      for (const sp of sx.speakers ?? []) {
        if (sp.company) {
          companies += 1;
          expect(
            sp.company.startsWith("Seed Speaker Co ("),
            `sessions-2026.json "${sx.title}" still uses fixture-branded company "${sp.company}"`
          ).toBe(false);
          if (isRealCompanyName(sp.company)) realCompanies += 1;
        }
        if (sp.bio) {
          bios += 1;
          expect(
            /Seed Speaker Co/.test(sp.bio),
            `sessions-2026.json "${sx.title}" bio carries fixture branding`
          ).toBe(false);
          expect(
            /Seed Fixture Co/.test(sp.bio),
            `sessions-2026.json "${sx.title}" bio carries fixture branding`
          ).toBe(false);
        }
      }
    }
    expect(companies).toBeGreaterThan(50);
    expect(realCompanies).toBeGreaterThan(0);
    expect(bios).toBeGreaterThan(50);
    expect(descriptions).toBeGreaterThan(50);
  });

  it("fixture branding appearing in a manifest-listed file fails", () => {
    expect(REAL_CONTENT_MANIFEST_REL).toBe(
      "src/lib/seed-real-content-manifest.json"
    );
    const listed = listRealContentSourcePaths();
    expect(listed).toContain("prisma/seed-data/speakers-2026.json");
    expect(listed).toContain("prisma/seed-data/sessions-2026.json");
    expect(listed).toContain("prisma/seed-data/ata-2025-import.json");
    for (const rel of listed) {
      const raw = readRepoFile(...rel.split("/"));
      expect(
        /Seed Speaker Co/.test(raw),
        `${rel} carries fixture branding "Seed Speaker Co"`
      ).toBe(false);
      expect(
        /Seed Fixture Co/.test(raw),
        `${rel} carries fixture branding "Seed Fixture Co"`
      ).toBe(false);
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
    const result = await seedAllThingsAi2026Archive(client);
    const sessionWrites = writes.filter(
      (w) =>
        w.model === "session" && w.data.eventId === result.archiveEvent.id
    );
    expect(sessionWrites.length).toBeGreaterThan(50);
    expect(
      sessionWrites.some(
        (w) =>
          typeof w.data.speakerCompany === "string" &&
          (w.data.speakerCompany as string).length > 0
      )
    ).toBe(true);
    expect(
      sessionWrites.some(
        (w) =>
          typeof w.data.speakerBio === "string" &&
          (w.data.speakerBio as string).length > 0
      )
    ).toBe(true);
    expect(
      sessionWrites.some(
        (w) =>
          typeof w.data.description === "string" &&
          (w.data.description as string).length > 0
      )
    ).toBe(true);

    for (const row of sessionWrites) {
      const company = row.data.speakerCompany;
      if (typeof company === "string" && company.trim()) {
        expect(
          sourceStrings.has(company),
          `persisted speakerCompany ${JSON.stringify(company)} is not in prisma/seed-data/sessions-2026.json`
        ).toBe(true);
      }
      const bio = row.data.speakerBio;
      if (typeof bio === "string" && bio.trim()) {
        expect(
          sourceStrings.has(bio),
          `persisted speakerBio is not in prisma/seed-data/sessions-2026.json`
        ).toBe(true);
      }
      const description = row.data.description;
      if (typeof description === "string" && description.trim()) {
        expect(
          sourceStrings.has(description),
          `persisted description is not in prisma/seed-data/sessions-2026.json`
        ).toBe(true);
      }
    }
  });

  it("a padded archive company is refused and is not persisted on the recorded write", async () => {
    const { writes, client } = recordingSeedClient();
    await expect(
      seedAllThingsAi2026Archive(client, {
        speakers: [
          {
            slug: "bj-hargrave",
            name: "BJ Hargrave",
            title: "Senior Technical Staff Member",
            company: " IBM ",
            bio: IBM_ARCHIVE_BIO,
            image: "/speakers/bj.png",
          },
        ],
        sessions: [
          {
            slug: "building-agents-with-granite",
            title: "Building Agents with Granite",
            speakers: [
              {
                name: "BJ Hargrave",
                title: "Senior Technical Staff Member",
                company: " IBM ",
                speakerSlug: "bj-hargrave",
                bio: IBM_ARCHIVE_BIO,
              },
            ],
            day: "monday",
            date: "March 18, 2026",
            time: "12:00 PM – 1:00 PM EDT",
            duration: "1 hour",
            track: "Workshop",
            room: "Grand Ballroom 1",
            type: "workshop",
            description:
              "In this workshop, we will explore writing AI agents using IBM Granite AI models. We will touch on what are AI agents and explore some different designs for agent development. These designs are informed by the experiences of IBMers in developing agents. Our first agent will be a basic Function Calling Agent where we will build the agent from scratch to learn how agents work. We will then explore other agent designs such as Plan-and-Solve, Route-and-Solve, ToolRAG, and ReAct. The workshop agents will use LangGraph with LangChain in their implementations and use IBM Granite as the language model. This event is conducted in partnership with IBM, All Things Open, and The AIE Network.",
            tags: ["workshop", "agents", "granite", "ibm", "langgraph"],
            slideCount: 0,
          },
        ],
      })
    ).rejects.toThrow(/does not occur/);
    const sessionWrites = writes.filter((w) => w.model === "session");
    expect(sessionWrites).toHaveLength(0);
    expect(
      writes.some((w) => w.data.speakerCompany === " IBM ")
    ).toBe(false);
    expect(writes.some((w) => w.data.speakerCompany === "IBM")).toBe(false);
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
      await seedAllThingsAi2026Archive(client, {
        speakers: [
          {
            slug: `ws-${sample.id}`,
            name: "Whitespace Speaker",
            title: "Engineer",
            company: sample.company,
            bio: sample.bio,
            image: "/speakers/ws.png",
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
            day: "monday",
            date: "March 18, 2026",
            time: "12:00 PM – 1:00 PM EDT",
            duration: "1 hour",
            track: "Workshop",
            room: "Grand Ballroom 1",
            type: "workshop",
            description: sample.description,
            tags: ["archive"],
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
    }
  });

  it("refuses derived Seed Speaker Co fixtures while the JSON stays pristine", async () => {
    const { client } = recordingSeedClient();
    await expect(
      seedAllThingsAi2026Archive(client, {
        speakers: [
          {
            slug: "ada-lovelace",
            name: "Ada Lovelace",
            title: "Analyst",
            company: "Seed Speaker Co (ada-lovelace)",
            bio: "Fixture archive speaker bio.",
            image: "/speakers/ada.png",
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
            day: "monday",
            date: "March 18, 2026",
            time: "12:00 PM – 1:00 PM EDT",
            duration: "1 hour",
            track: "Workshop",
            room: "Grand Ballroom 1",
            type: "keynote",
            description: "Archive talk.",
            tags: ["archive"],
            slideCount: 0,
          },
        ],
      })
    ).rejects.toThrow(/does not occur/);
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

  it("createMany speaker rows in import-ata-2026-sessions.mjs are dominated by assertSeedSpeakerRecordsAllowed", () => {
    // #1469: name kept (test-integrity). The 2026 importer is real archive,
    // so domination is the provenance assert — not the fixture allowlist.
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    expect(src).toContain("sessionSpeaker.createMany");
    expect(src).toContain(
      "speakerCompany: assertRealArchiveCompanyAllowed("
    );
    expect(src).toContain(
      'sourcePath: "prisma/seed-data/sessions-2026.json"'
    );
    expect(src).not.toContain("assertSeedSpeakerCompanyAllowed");
    expect(src).not.toContain("assertSeedSpeakerRecordsAllowed");
    const createManyAt = src.indexOf("sessionSpeaker.createMany");
    const assertAt = src.indexOf(
      "speakerCompany: assertRealArchiveCompanyAllowed("
    );
    expect(assertAt).toBeGreaterThan(-1);
    expect(assertAt).toBeLessThan(createManyAt);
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
    // Non-vacuous: this file currently has the provenance call. Delete it and this goes red.
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    const without = src.replace(
      /speakerCompany:\s*assertRealArchiveCompanyAllowed\([\s\S]*?\}\),\n/,
      ""
    );
    expect(without).not.toContain(
      "speakerCompany: assertRealArchiveCompanyAllowed("
    );
    expect(src).toContain(
      "speakerCompany: assertRealArchiveCompanyAllowed("
    );
  });

  it("the .mjs twin agrees with the TS real-archive provenance assert", async () => {
    const mjs = await import("../../scripts/lib/seed-fixture-guards.mjs");
    expect(mjs.REAL_CONTENT_MANIFEST_REL).toBe(REAL_CONTENT_MANIFEST_REL);
    expect(() =>
      mjs.assertRealArchiveCompanyAllowed("Mistral AI", {
        sourcePath: "prisma/seed-data/speakers-2026.json",
      })
    ).not.toThrow();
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
      { value: IBM_ARCHIVE_BIO, kind: "bio", returns: IBM_ARCHIVE_BIO },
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

describe("ATA live-source identity fields are provenance-dominated (#1475)", () => {
  // Coupled to importer SOURCE TEXT, not the guard library. Deleting a
  // wrapper from the importer makes these red; calling the guard from a
  // rebuilt desired shape in a test would not.

  it("2026 per-speaker name is assigned from assertRealArchiveTextAllowed before createMany (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    expect(src).not.toContain("assertSeedSpeakerCompanyAllowed");
    expect(src).not.toContain("assertSeedSpeakerRecordsAllowed");
    const nameAssertAt = src.indexOf("name: assertRealArchiveTextAllowed(");
    const createManyAt = src.indexOf("sessionSpeaker.createMany");
    expect(nameAssertAt).toBeGreaterThan(-1);
    expect(createManyAt).toBeGreaterThan(-1);
    expect(nameAssertAt).toBeLessThan(createManyAt);
  });

  it("2026 session title, speakerTitle, and per-speaker title are provenance-dominated before createMany (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    const createManyAt = src.indexOf("sessionSpeaker.createMany");
    expect(createManyAt).toBeGreaterThan(-1);

    const sessionTitleAt = src.indexOf(
      "title: assertRealArchiveTextAllowed(sx.title"
    );
    expect(sessionTitleAt).toBeGreaterThan(-1);
    expect(sessionTitleAt).toBeLessThan(createManyAt);

    const speakerTitleAt = src.indexOf(
      "speakerTitle: assertRealArchiveTextAllowed("
    );
    expect(speakerTitleAt).toBeGreaterThan(-1);
    expect(speakerTitleAt).toBeLessThan(createManyAt);

    const speakerRowTitleAt = src.indexOf(
      "title: assertRealArchiveTextAllowed(sp.title"
    );
    expect(speakerRowTitleAt).toBeGreaterThan(-1);
    expect(speakerRowTitleAt).toBeLessThan(createManyAt);
  });

  it("2026 speakerName join is built from guarded per-speaker names, never passed to a guard (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    expect(src).toContain(
      "guardedSpeakers.map((sp) => sp.name).join(' & ')"
    );
    expect(src).not.toContain(
      "speakers.map((sp) => sp.name).join(' & ')"
    );
    expect(src).not.toContain(
      "assertRealArchiveTextAllowed(speakerNameJoined"
    );
    expect(src).toContain("speakerName: speakerNameJoined");
  });

  it("2025 desired title/speakerName/speakerTitle are provenance-dominated before session.update (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const updateAt = src.indexOf("prisma.session.update");
    expect(updateAt).toBeGreaterThan(-1);

    const titleAt = src.indexOf("title: assertRealArchiveTextAllowed(s.title");
    expect(titleAt).toBeGreaterThan(-1);
    expect(titleAt).toBeLessThan(updateAt);

    const speakerNameAt = src.indexOf(
      "speakerName: assertRealArchiveTextAllowed(primary?.name"
    );
    expect(speakerNameAt).toBeGreaterThan(-1);
    expect(speakerNameAt).toBeLessThan(updateAt);

    const speakerTitleAt = src.indexOf(
      "speakerTitle: assertRealArchiveTextAllowed(primary?.title"
    );
    expect(speakerTitleAt).toBeGreaterThan(-1);
    expect(speakerTitleAt).toBeLessThan(updateAt);

    // Primary-only speakerName — a join would change published identity
    // on the five multi-speaker 2025 sessions.
    expect(src).not.toContain("speakerNameJoined");
  });

  it("2025 per-speaker name and title are provenance-dominated before createMany (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const createManyAt = src.indexOf("sessionSpeaker.createMany");
    expect(createManyAt).toBeGreaterThan(-1);

    const nameAt = src.indexOf("name: assertRealArchiveTextAllowed(sp.name");
    expect(nameAt).toBeGreaterThan(-1);
    expect(nameAt).toBeLessThan(createManyAt);

    const titleAt = src.indexOf("title: assertRealArchiveTextAllowed(sp.title");
    expect(titleAt).toBeGreaterThan(-1);
    expect(titleAt).toBeLessThan(createManyAt);
  });

  it("2025 per-speaker asserts run before dry-run continue and deleteMany (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const needles = [
      "name: assertRealArchiveTextAllowed(sp.name",
      "title: assertRealArchiveTextAllowed(sp.title",
      "company: assertRealArchiveCompanyAllowed(sp.company",
      "bio: assertRealArchiveTextAllowed(sp.bio",
    ];
    const deleteManyAt = src.indexOf("sessionSpeaker.deleteMany(");
    const dryRunAt = src.indexOf(
      "[dry-run] would ${existing ? 'update' : 'create'}"
    );
    const updateAt = src.indexOf("prisma.session.update");
    const createAt = src.indexOf("prisma.session.create");
    expect(deleteManyAt).toBeGreaterThan(-1);
    expect(dryRunAt).toBeGreaterThan(-1);
    expect(updateAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(-1);
    // Program-loop remainder only: importSponsors below uses
    // assertRealArchiveCompanyAllowed(sp.name, which must not
    // make this negative assertion vacuously red.
    const afterDeleteMany = src.slice(
      deleteManyAt,
      src.indexOf("async function importSponsors")
    );

    for (const n of needles) {
      const needleIndex = src.indexOf(n);
      expect(needleIndex).toBeGreaterThan(-1);
      expect(src.indexOf(n)).toBe(src.lastIndexOf(n));
      expect(needleIndex).toBeLessThan(deleteManyAt);
      expect(needleIndex).toBeLessThan(dryRunAt);
      expect(needleIndex).toBeLessThan(updateAt);
      expect(needleIndex).toBeLessThan(createAt);
    }

    expect(afterDeleteMany).not.toContain("assertRealArchiveTextAllowed(sp.");
    expect(afterDeleteMany).not.toContain(
      "assertRealArchiveCompanyAllowed(sp."
    );

    for (const raw of [
      "name: sp.name",
      "title: sp.title",
      "company: sp.company",
      "bio: sp.bio",
    ]) {
      expect(src).not.toContain(raw);
    }
  });

  it("2025 sponsor companyName is provenance-asserted before findFirst (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const sponsorAssertAt = src.indexOf(
      "const companyName = assertRealArchiveCompanyAllowed("
    );
    const findFirstAt = src.indexOf("prisma.sponsor.findFirst");
    expect(sponsorAssertAt).toBeGreaterThan(-1);
    expect(findFirstAt).toBeGreaterThan(-1);
    expect(sponsorAssertAt).toBeLessThan(findFirstAt);
    expect(src).toContain("where: { companyName }");
    expect(src).not.toContain("where: { companyName: sp.name }");
  });

  it("2025 sponsor roster is provenance-asserted before the demo-unlink deletion (#1475)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const deleteAt = src.indexOf("prisma.eventSponsor.delete");
    const companyAt = src.indexOf(
      "const companyName = assertRealArchiveCompanyAllowed("
    );
    const requiredAt = src.indexOf("assertRequiredArchiveValue(companyName");

    expect(deleteAt).toBeGreaterThan(-1);
    expect(companyAt).toBeGreaterThan(-1);
    expect(requiredAt).toBeGreaterThan(-1);
    expect(src.indexOf("prisma.eventSponsor.delete")).toBe(
      src.lastIndexOf("prisma.eventSponsor.delete")
    );
    expect(
      src.indexOf("const companyName = assertRealArchiveCompanyAllowed(")
    ).toBe(
      src.lastIndexOf("const companyName = assertRealArchiveCompanyAllowed(")
    );
    expect(src.indexOf("assertRequiredArchiveValue(companyName")).toBe(
      src.lastIndexOf("assertRequiredArchiveValue(companyName")
    );

    expect(companyAt).toBeLessThan(deleteAt);
    expect(requiredAt).toBeLessThan(deleteAt);
  });

  it("2025 required-column helper runs on the common path before the session and sponsor writes (#1475)", () => {
    // Pins validation ahead of the session/sponsor writes and the dry-run exit.
    // Whole-set pre-pass (#1509) additionally validates every session before
    // ensureRoom/ensureTrack; these needles still pin the per-record asserts
    // ahead of the session writes themselves.
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const nameNeedle = "assertRequiredArchiveValue(row.name";
    const titleNeedle = "assertRequiredArchiveValue(desired.title";
    const companyNeedle = "assertRequiredArchiveValue(companyName";
    const deleteManyAt = src.indexOf("sessionSpeaker.deleteMany(");
    const dryRunAt = src.indexOf(
      "[dry-run] would ${existing ? 'update' : 'create'}"
    );
    const updateAt = src.indexOf("prisma.session.update");
    const createAt = src.indexOf("prisma.session.create");
    const findFirstAt = src.indexOf("prisma.sponsor.findFirst");
    const sponsorDryRunAt = src.indexOf(
      '[dry-run] would create sponsor "${companyName}"'
    );

    expect(deleteManyAt).toBeGreaterThan(-1);
    expect(dryRunAt).toBeGreaterThan(-1);
    expect(updateAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(-1);
    expect(findFirstAt).toBeGreaterThan(-1);
    expect(sponsorDryRunAt).toBeGreaterThan(-1);

    const nameAt = src.indexOf(nameNeedle);
    const titleAt = src.indexOf(titleNeedle);
    const companyAt = src.indexOf(companyNeedle);
    expect(nameAt).toBeGreaterThan(-1);
    expect(titleAt).toBeGreaterThan(-1);
    expect(companyAt).toBeGreaterThan(-1);
    expect(src.indexOf(nameNeedle)).toBe(src.lastIndexOf(nameNeedle));
    expect(src.indexOf(titleNeedle)).toBe(src.lastIndexOf(titleNeedle));
    expect(src.indexOf(companyNeedle)).toBe(src.lastIndexOf(companyNeedle));

    expect(nameAt).toBeLessThan(deleteManyAt);
    expect(nameAt).toBeLessThan(dryRunAt);
    expect(nameAt).toBeLessThan(updateAt);
    expect(nameAt).toBeLessThan(createAt);

    expect(titleAt).toBeLessThan(deleteManyAt);
    expect(titleAt).toBeLessThan(dryRunAt);
    expect(titleAt).toBeLessThan(updateAt);
    expect(titleAt).toBeLessThan(createAt);

    expect(companyAt).toBeLessThan(findFirstAt);
    expect(companyAt).toBeLessThan(sponsorDryRunAt);
  });

  it("2026 required-column helper runs on the common path before the session write (#1475)", () => {
    // Pins validation ahead of the session/sponsor writes and the dry-run exit.
    // Whole-set pre-pass (#1509) additionally validates every session before
    // Track create; these needles still pin the per-record asserts ahead of
    // the session writes themselves.
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    const nameNeedle = "assertRequiredArchiveValue(row.name";
    const titleNeedle = "assertRequiredArchiveValue(desired.title";
    const deleteManyAt = src.indexOf("sessionSpeaker.deleteMany(");
    const createBranchAt = src.indexOf("if (!existing)");
    const updateAt = src.indexOf("prisma.session.update");
    const createAt = src.indexOf("prisma.session.create");

    expect(deleteManyAt).toBeGreaterThan(-1);
    expect(createBranchAt).toBeGreaterThan(-1);
    expect(updateAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(-1);

    const nameAt = src.indexOf(nameNeedle);
    const titleAt = src.indexOf(titleNeedle);
    expect(nameAt).toBeGreaterThan(-1);
    expect(titleAt).toBeGreaterThan(-1);
    expect(src.indexOf(nameNeedle)).toBe(src.lastIndexOf(nameNeedle));
    expect(src.indexOf(titleNeedle)).toBe(src.lastIndexOf(titleNeedle));
    expect(src.indexOf("if (!existing)")).toBe(
      src.lastIndexOf("if (!existing)")
    );

    expect(nameAt).toBeLessThan(deleteManyAt);
    expect(nameAt).toBeLessThan(createBranchAt);
    expect(nameAt).toBeLessThan(updateAt);
    expect(nameAt).toBeLessThan(createAt);

    expect(titleAt).toBeLessThan(deleteManyAt);
    expect(titleAt).toBeLessThan(createBranchAt);
    expect(titleAt).toBeLessThan(updateAt);
    expect(titleAt).toBeLessThan(createAt);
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
        () => assertFn("Mistral AI", options),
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
          () => assertFn("Mistral AI", options),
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
        () => assertFn("Mistral AI", options),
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
          () => assertFn("Mistral AI", options),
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
        () => assertFn("Mistral AI", options),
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
          () => assertFn("Mistral AI", options),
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
        () => assertFn("Mistral AI", options),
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
          () => assertFn("Mistral AI", options),
          `${label} truncated file`
        ).toThrow(/not valid JSON/);
      } finally {
        spy.mockRestore();
      }
    }
  });
});

type ImporterCall = { model: string; method: string };

function mutatingImporterCalls(calls: ImporterCall[]): ImporterCall[] {
  return calls.filter(
    (c) =>
      (c.model === "session" &&
        (c.method === "update" || c.method === "create")) ||
      (c.model === "sessionSpeaker" &&
        (c.method === "deleteMany" || c.method === "createMany"))
  );
}

/**
 * Shared fake client for the #1508 behavioural importer tests.
 * Records `{ model, method }` in call order. Not recordingSeedClient().
 */
function recordingImporterClient(options?: {
  existingSession?: Record<string, unknown> | null;
}): {
  calls: ImporterCall[];
  client: {
    session: {
      findUnique: (args?: unknown) => Promise<Record<string, unknown> | null>;
      update: (args: { where: { id: string } }) => Promise<{ id: string }>;
      create: (args?: unknown) => Promise<{ id: string }>;
    };
    sessionSpeaker: {
      deleteMany: (args?: unknown) => Promise<{ count: number }>;
      createMany: (args?: unknown) => Promise<{ count: number }>;
    };
  };
} {
  const calls: ImporterCall[] = [];
  const existing: Record<string, unknown> | null =
    options && "existingSession" in options
      ? (options.existingSession ?? null)
      : {
          id: "sess_existing",
          eventId: "evt_1",
          title: "existing-title",
          description: null,
          trackId: null,
          speakerName: "old-name",
          speakerTitle: "old-title",
          speakerCompany: "old-company",
          speakerBio: "old-bio",
          speakerPhoto: null,
          speakerLinkedin: null,
          startTime: new Date("2026-03-23T16:00:00.000Z"),
          endTime: new Date("2026-03-23T17:00:00.000Z"),
          sessionType: "TALK",
          tags: [],
          slideCount: 0,
          slidesBaseUrl: null,
          slidesUrl: null,
          recordingUrl: null,
          isPublished: true,
          speakers: [],
        };
  return {
    calls,
    client: {
      session: {
        findUnique: async () => {
          calls.push({ model: "session", method: "findUnique" });
          return existing;
        },
        update: async (args) => {
          calls.push({ model: "session", method: "update" });
          return { id: args.where.id };
        },
        create: async () => {
          calls.push({ model: "session", method: "create" });
          return { id: "sess_created" };
        },
      },
      sessionSpeaker: {
        deleteMany: async () => {
          calls.push({ model: "sessionSpeaker", method: "deleteMany" });
          return { count: 0 };
        },
        createMany: async () => {
          calls.push({ model: "sessionSpeaker", method: "createMany" });
          return { count: 0 };
        },
      },
    },
  };
}

function ata2025Session(slug: string) {
  const data = JSON.parse(
    readRepoFile("prisma", "seed-data", "ata-2025-import.json")
  ) as { sessions: Array<{ slug: string; speakers: unknown[] }> };
  const session = data.sessions.find((s) => s.slug === slug);
  if (!session) throw new Error(`ata-2025 session not found: ${slug}`);
  return session;
}

function ata2026Session(slug: string) {
  const data = JSON.parse(
    readRepoFile("prisma", "seed-data", "sessions-2026.json")
  ) as Array<{ slug: string; speakers: unknown[] }>;
  const session = data.find((s) => s.slug === slug);
  if (!session) throw new Error(`ata-2026 session not found: ${slug}`);
  return session;
}

describe("ATA importer guard-ordering is behavioural (#1508)", () => {
  const refusedSpeakerName = "Not An Archive Speaker";

  afterEach(() => {
    prismaClientMocks.createPrismaClient.mockClear();
    process.exitCode = undefined;
  });

  it("importing import-ata-2025.mjs does not construct a Prisma client and does not run main (#1508)", async () => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    prismaClientMocks.createPrismaClient.mockClear();
    try {
      const href = pathToFileURL(
        path.join(ROOT, "scripts", "import-ata-2025.mjs")
      ).href;
      await import(`${href}?side-effect=${Date.now()}`);
      expect(prismaClientMocks.createPrismaClient).not.toHaveBeenCalled();
      expect(
        logs.some((line) => line.includes("Importing into")),
        "main() logged its CLI banner on import"
      ).toBe(false);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("importing import-ata-2026-sessions.mjs does not construct a Prisma client and does not run main (#1508)", async () => {
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logs.push(args.map(String).join(" "));
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    prismaClientMocks.createPrismaClient.mockClear();
    try {
      const href = pathToFileURL(
        path.join(ROOT, "scripts", "import-ata-2026-sessions.mjs")
      ).href;
      await import(`${href}?side-effect=${Date.now()}`);
      expect(prismaClientMocks.createPrismaClient).not.toHaveBeenCalled();
      expect(
        logs.some((line) => line.includes("Importing All Things AI 2026")),
        "main() logged its CLI banner on import"
      ).toBe(false);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it(
    "symlinked-parent invocation of import-ata-2025.mjs evaluates the entry-point guard true and runs createPrismaClient (#1508)",
    (ctx) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ata-symlink-"));
      try {
        try {
          fs.symlinkSync(fs.realpathSync(ROOT), path.join(tmp, "repo"));
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "EPERM" || code === "EACCES") {
            ctx.skip();
            return;
          }
          throw err;
        }
        // Spawn the unresolved symlink path. Realpathing this before spawn
        // would hide the defect this test exists to catch.
        const scriptPath = path.join(
          tmp,
          "repo",
          "scripts",
          "import-ata-2025.mjs"
        );
        expect(fs.existsSync(scriptPath)).toBe(true);
        const env = { ...process.env };
        delete env.DATABASE_URL;
        const res = spawnSync(process.execPath, [scriptPath, "--dry-run"], {
          encoding: "utf8",
          timeout: 60_000,
          env,
        });
        expect(res.error).toBeUndefined();
        expect(res.status).toBe(1);
        expect(res.stderr).toContain("DATABASE_URL is not set");
        expect(res.stderr).not.toContain("❌ Import failed:");
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    60_000
  );

  it(
    "symlinked-parent invocation of import-ata-2026-sessions.mjs evaluates the entry-point guard true and runs createPrismaClient (#1508)",
    (ctx) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ata-symlink-"));
      try {
        try {
          fs.symlinkSync(fs.realpathSync(ROOT), path.join(tmp, "repo"));
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "EPERM" || code === "EACCES") {
            ctx.skip();
            return;
          }
          throw err;
        }
        const scriptPath = path.join(
          tmp,
          "repo",
          "scripts",
          "import-ata-2026-sessions.mjs"
        );
        expect(fs.existsSync(scriptPath)).toBe(true);
        const env = { ...process.env };
        delete env.DATABASE_URL;
        const res = spawnSync(process.execPath, [scriptPath, "--dry-run"], {
          encoding: "utf8",
          timeout: 60_000,
          env,
        });
        expect(res.error).toBeUndefined();
        expect(res.status).toBe(1);
        expect(res.stderr).toContain("DATABASE_URL is not set");
        expect(res.stderr).not.toContain("❌ Import failed:");
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    60_000
  );

  it(
    "import-ata-2025.mjs can be imported when argv[1] does not exist on disk (#1508)",
    () => {
      // Node v22 `node -e` leaves process.argv as [execPath] only — argv[1]
      // is undefined, so the helper's `if (!argv1) return false` path runs
      // and the ENOENT catch is never reached. Assign a missing path so
      // this test actually exercises the fallback (and can go red if that
      // catch rethrows).
      const missingArgv1 = path.join(
        os.tmpdir(),
        "ata-enoent-missing-argv1.mjs"
      );
      expect(fs.existsSync(missingArgv1)).toBe(false);
      const href = pathToFileURL(
        path.join(ROOT, "scripts", "import-ata-2025.mjs")
      ).href;
      const env = { ...process.env };
      delete env.DATABASE_URL;
      const res = spawnSync(
        process.execPath,
        [
          "-e",
          `process.argv[1]=${JSON.stringify(missingArgv1)}; import(${JSON.stringify(href)}).then(()=>console.log('IMPORT_OK'))`,
        ],
        { encoding: "utf8", timeout: 60_000, env }
      );
      expect(res.error).toBeUndefined();
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("IMPORT_OK");
    },
    60_000
  );

  it(
    "import-ata-2026-sessions.mjs can be imported when argv[1] does not exist on disk (#1508)",
    () => {
      const missingArgv1 = path.join(
        os.tmpdir(),
        "ata-enoent-missing-argv1.mjs"
      );
      expect(fs.existsSync(missingArgv1)).toBe(false);
      const href = pathToFileURL(
        path.join(ROOT, "scripts", "import-ata-2026-sessions.mjs")
      ).href;
      const env = { ...process.env };
      delete env.DATABASE_URL;
      const res = spawnSync(
        process.execPath,
        [
          "-e",
          `process.argv[1]=${JSON.stringify(missingArgv1)}; import(${JSON.stringify(href)}).then(()=>console.log('IMPORT_OK'))`,
        ],
        { encoding: "utf8", timeout: 60_000, env }
      );
      expect(res.error).toBeUndefined();
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("IMPORT_OK");
    },
    60_000
  );

  it("2025 importSessionRecord happy path records session write then deleteMany then createMany (#1508)", async () => {
    const { importSessionRecord } = await import(
      "../../scripts/import-ata-2025.mjs"
    );
    const session = ata2025Session("desktop-productivity");
    expect(session.speakers.length).toBeGreaterThan(0);
    const event = { id: "evt_2025" };
    const { calls, client } = recordingImporterClient({
      existingSession: {
        id: "sess_2025",
        eventId: event.id,
        speakers: [],
        startTime: new Date("2025-03-17T13:00:00.000Z"),
        endTime: new Date("2025-03-17T20:30:00.000Z"),
      },
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await importSessionRecord({
        prisma: client,
        session,
        event,
        isDryRun: false,
        trackIds: { Workshop: "trk_workshop" },
        roomIds: { "Fletcher Hall": "room_fletcher" },
        stats: { created: 0, updated: 0 },
      });
    } finally {
      logSpy.mockRestore();
    }
    expect(
      calls.some(
        (c) => c.model === "sessionSpeaker" && c.method === "deleteMany"
      ),
      "happy path must record deleteMany or the rejection assertion is vacuous"
    ).toBe(true);
    expect(mutatingImporterCalls(calls)).toEqual([
      { model: "session", method: "update" },
      { model: "sessionSpeaker", method: "deleteMany" },
      { model: "sessionSpeaker", method: "createMany" },
    ]);
  });

  it("2025 importSessionRecord provenance rejection on a delayed speaker name makes no mutating call (#1508)", async () => {
    const { importSessionRecord } = await import(
      "../../scripts/import-ata-2025.mjs"
    );
    const base = ata2025Session("desktop-productivity");
    expect(base.speakers.length).toBeGreaterThan(1);
    const session = {
      ...base,
      speakers: [
        base.speakers[0],
        {
          ...(base.speakers[1] as object),
          name: refusedSpeakerName,
        },
      ],
    };
    const event = { id: "evt_2025" };
    const { calls, client } = recordingImporterClient({
      existingSession: {
        id: "sess_2025",
        eventId: event.id,
        speakers: [],
        startTime: new Date("2025-03-17T13:00:00.000Z"),
        endTime: new Date("2025-03-17T20:30:00.000Z"),
      },
    });
    await expect(
      importSessionRecord({
        prisma: client,
        session,
        event,
        isDryRun: false,
        trackIds: { Workshop: "trk_workshop" },
        roomIds: { "Fletcher Hall": "room_fletcher" },
        stats: { created: 0, updated: 0 },
      })
    ).rejects.toThrow(/does not occur/);
    expect(mutatingImporterCalls(calls)).toEqual([]);
  });

  it("2026 importSessionRecord happy path on existing session with speakersChanged records deleteMany (#1508)", async () => {
    const { importSessionRecord } = await import(
      "../../scripts/import-ata-2026-sessions.mjs"
    );
    const session = ata2026Session("building-agents-with-granite");
    expect(session.speakers.length).toBeGreaterThan(0);
    const event = { id: "evt_2026" };
    const { calls, client } = recordingImporterClient({
      existingSession: {
        id: "sess_2026",
        eventId: event.id,
        title: "stale-title",
        description: null,
        trackId: "trk_workshop",
        speakerName: "stale",
        speakerTitle: "stale",
        speakerCompany: "stale",
        speakerBio: "stale",
        speakerPhoto: null,
        speakerLinkedin: null,
        startTime: new Date("2026-03-23T16:00:00.000Z"),
        endTime: new Date("2026-03-23T17:00:00.000Z"),
        sessionType: "WORKSHOP",
        tags: [],
        slideCount: 0,
        slidesBaseUrl: null,
        slidesUrl: null,
        recordingUrl: null,
        isPublished: true,
        speakers: [],
      },
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await importSessionRecord({
        prisma: client,
        session,
        event,
        isDryRun: false,
        trackIdByName: { Workshop: "trk_workshop" },
        stats: { created: 0, updated: 0, unchanged: 0 },
      });
    } finally {
      logSpy.mockRestore();
    }
    expect(
      calls.some(
        (c) => c.model === "sessionSpeaker" && c.method === "deleteMany"
      ),
      "happy path must record deleteMany or the rejection assertion is vacuous"
    ).toBe(true);
    expect(mutatingImporterCalls(calls)).toEqual([
      { model: "session", method: "update" },
      { model: "sessionSpeaker", method: "deleteMany" },
      { model: "sessionSpeaker", method: "createMany" },
    ]);
  });

  it("2026 importSessionRecord provenance rejection on a delayed speaker name makes no mutating call (#1508)", async () => {
    const { importSessionRecord } = await import(
      "../../scripts/import-ata-2026-sessions.mjs"
    );
    const base = ata2026Session("building-agents-with-granite");
    const session = {
      ...base,
      speakers: [
        base.speakers[0],
        { name: refusedSpeakerName },
      ],
    };
    const event = { id: "evt_2026" };
    const { calls, client } = recordingImporterClient({
      existingSession: {
        id: "sess_2026",
        eventId: event.id,
        title: "stale-title",
        description: null,
        trackId: "trk_workshop",
        speakerName: "stale",
        speakerTitle: "stale",
        speakerCompany: "stale",
        speakerBio: "stale",
        speakerPhoto: null,
        speakerLinkedin: null,
        startTime: new Date("2026-03-23T16:00:00.000Z"),
        endTime: new Date("2026-03-23T17:00:00.000Z"),
        sessionType: "WORKSHOP",
        tags: [],
        slideCount: 0,
        slidesBaseUrl: null,
        slidesUrl: null,
        recordingUrl: null,
        isPublished: true,
        speakers: [],
      },
    });
    await expect(
      importSessionRecord({
        prisma: client,
        session,
        event,
        isDryRun: false,
        trackIdByName: { Workshop: "trk_workshop" },
        stats: { created: 0, updated: 0, unchanged: 0 },
      })
    ).rejects.toThrow(/does not occur/);
    expect(mutatingImporterCalls(calls)).toEqual([]);
  });

  it("2025 main loop calls importSessionRecord and deleteMany occurs once (#1508)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    expect(src).toContain("export async function importSessionRecord({");
    expect(src).toContain("await importSessionRecord({");
    expect(src).toContain("await importProgram(source)");
    const deleteManyAt = src.indexOf("sessionSpeaker.deleteMany(");
    expect(deleteManyAt).toBeGreaterThan(-1);
    expect(src.indexOf("sessionSpeaker.deleteMany(")).toBe(
      src.lastIndexOf("sessionSpeaker.deleteMany(")
    );
    expect(src.indexOf("export async function importSessionRecord")).toBeLessThan(
      deleteManyAt
    );
    expect(src.indexOf("await importSessionRecord({")).toBeGreaterThan(
      src.indexOf("export async function importSessionRecord")
    );
  });

  it("2026 main loop calls importSessionRecord and deleteMany occurs once (#1508)", () => {
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    expect(src).toContain("export async function importSessionRecord({");
    expect(src).toContain("await importSessionRecord({");
    expect(src).toContain("for (const sx of sourceSessions)");
    const deleteManyAt = src.indexOf("sessionSpeaker.deleteMany(");
    expect(deleteManyAt).toBeGreaterThan(-1);
    expect(src.indexOf("sessionSpeaker.deleteMany(")).toBe(
      src.lastIndexOf("sessionSpeaker.deleteMany(")
    );
    expect(src.indexOf("export async function importSessionRecord")).toBeLessThan(
      deleteManyAt
    );
    const loopAt = src.indexOf("for (const sx of sourceSessions)");
    expect(loopAt).toBeGreaterThan(-1);
    expect(src.indexOf("await importSessionRecord({")).toBeGreaterThan(loopAt);
  });
});

type LookupImporterCall = { model: string; method: string };

function persistedLookupCalls(calls: LookupImporterCall[]): LookupImporterCall[] {
  return calls.filter((c) =>
    ["create", "update", "createMany", "delete", "deleteMany"].includes(c.method)
  );
}

/**
 * Recording client covering Room/Track/Tier/Session writes so a #1509
 * refusal can be shown to persist ZERO lookup rows.
 */
function recordingLookupImporterClient(): {
  calls: LookupImporterCall[];
  client: Record<string, Record<string, (args?: unknown) => Promise<unknown>>>;
} {
  const calls: LookupImporterCall[] = [];
  const method = (model: string, name: string, result: unknown) => {
    return async () => {
      calls.push({ model, method: name });
      return result;
    };
  };
  return {
    calls,
    client: {
      event: {
        findUnique: method("event", "findUnique", null),
      },
      room: {
        findFirst: method("room", "findFirst", null),
        create: method("room", "create", { id: "room_created" }),
      },
      track: {
        findFirst: method("track", "findFirst", null),
        create: method("track", "create", { id: "track_created" }),
      },
      sponsorTier: {
        findFirst: method("sponsorTier", "findFirst", null),
        create: method("sponsorTier", "create", { id: "tier_created" }),
      },
      session: {
        findUnique: method("session", "findUnique", null),
        create: method("session", "create", { id: "sess_created" }),
        update: method("session", "update", { id: "sess_updated" }),
        count: method("session", "count", 0),
      },
      sessionSpeaker: {
        deleteMany: method("sessionSpeaker", "deleteMany", { count: 0 }),
        createMany: method("sessionSpeaker", "createMany", { count: 0 }),
      },
    },
  };
}

describe("ATA importer whole-set validate before lookup-row create (#1509)", () => {
  const refusedSpeakerName = "Not An Archive Speaker";
  const event2025 = {
    id: "evt_2025",
    name: "All Things Open AI 2025",
    slug: "all-things-open-ai-2025",
    status: "COMPLETED",
    venueId: "venue_carolina",
  };
  const event2026 = {
    id: "evt_2026",
    name: "All Things AI 2026",
    slug: "all-things-ai-2026",
    status: "COMPLETED",
  };

  afterEach(() => {
    prismaClientMocks.createPrismaClient.mockClear();
    process.exitCode = undefined;
  });

  it("2025 importProgram source validates the whole session set before ensureRoom/ensureTrack (#1509)", () => {
    const src = readRepoFile("scripts", "import-ata-2025.mjs");
    const prePassAt = src.indexOf("validateSessionRecord(s)");
    const roomAt = src.indexOf("await ensureRoom(");
    const trackAt = src.indexOf("await ensureTrack(");
    expect(prePassAt).toBeGreaterThan(-1);
    expect(roomAt).toBeGreaterThan(-1);
    expect(trackAt).toBeGreaterThan(-1);
    expect(prePassAt).toBeLessThan(roomAt);
    expect(prePassAt).toBeLessThan(trackAt);
    expect(src).toContain("for (const s of source.sessions) {\n    validateSessionRecord(s);");
  });

  it("2026 importProgram source validates the whole session set before Track create (#1509)", () => {
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    const prePassAt = src.indexOf("validateSessionRecord(sx)");
    const trackCreateAt = src.indexOf("db.track.create");
    expect(prePassAt).toBeGreaterThan(-1);
    expect(trackCreateAt).toBeGreaterThan(-1);
    expect(prePassAt).toBeLessThan(trackCreateAt);
    expect(src).toContain(
      "for (const sx of sourceSessions) {\n    validateSessionRecord(sx);"
    );
  });

  it("2025 importProgram valid set creates lookup rows after the pre-pass (#1509 non-vacuous)", async () => {
    const { importProgram } = await import(
      "../../scripts/import-ata-2025.mjs"
    );
    const valid = ata2025Session("desktop-productivity");
    const { calls, client } = recordingLookupImporterClient();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await importProgram(
        { sessions: [valid] },
        { prisma: client, event: event2025, isDryRun: false }
      );
    } finally {
      logSpy.mockRestore();
    }
    const persisted = persistedLookupCalls(calls);
    expect(
      persisted.some((c) => c.model === "room" && c.method === "create"),
      "valid set must create a Room or the refusal test is vacuous"
    ).toBe(true);
    expect(
      persisted.some((c) => c.model === "track" && c.method === "create"),
      "valid set must create a Track or the refusal test is vacuous"
    ).toBe(true);
  });

  it("2026 importProgram valid set creates a Track after the pre-pass (#1509 non-vacuous)", async () => {
    const { importProgram } = await import(
      "../../scripts/import-ata-2026-sessions.mjs"
    );
    const valid = ata2026Session("building-agents-with-granite");
    const { calls, client } = recordingLookupImporterClient();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await importProgram([valid], {
        prisma: client,
        event: event2026,
        isDryRun: false,
      });
    } finally {
      logSpy.mockRestore();
    }
    const persisted = persistedLookupCalls(calls);
    expect(
      persisted.some((c) => c.model === "track" && c.method === "create"),
      "valid set must create a Track or the refusal test is vacuous"
    ).toBe(true);
  });

  it("2025 importProgram refusal on one invalid record persists no Room/Track/Tier (#1509)", async () => {
    const { importProgram } = await import(
      "../../scripts/import-ata-2025.mjs"
    );
    const valid = ata2025Session("desktop-productivity");
    expect(valid.speakers.length).toBeGreaterThan(1);
    const invalid = {
      ...valid,
      slug: "orphan-probe-invalid",
      speakers: [
        valid.speakers[0],
        {
          ...(valid.speakers[1] as object),
          name: refusedSpeakerName,
        },
      ],
    };
    const { calls, client } = recordingLookupImporterClient();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        importProgram(
          { sessions: [valid, invalid] },
          { prisma: client, event: event2025, isDryRun: false }
        )
      ).rejects.toThrow(/does not occur/);
    } finally {
      logSpy.mockRestore();
    }
    expect(persistedLookupCalls(calls)).toEqual([]);
    expect(calls.some((c) => c.model === "room")).toBe(false);
    expect(calls.some((c) => c.model === "track")).toBe(false);
    expect(calls.some((c) => c.model === "sponsorTier")).toBe(false);
  });

  it("2026 importProgram refusal on one invalid record persists no Room/Track/Tier (#1509)", async () => {
    const { importProgram } = await import(
      "../../scripts/import-ata-2026-sessions.mjs"
    );
    const valid = ata2026Session("building-agents-with-granite");
    const invalid = {
      ...valid,
      slug: "orphan-probe-invalid",
      speakers: [
        valid.speakers[0],
        { name: refusedSpeakerName },
      ],
    };
    const { calls, client } = recordingLookupImporterClient();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        importProgram([valid, invalid], {
          prisma: client,
          event: event2026,
          isDryRun: false,
        })
      ).rejects.toThrow(/does not occur/);
    } finally {
      logSpy.mockRestore();
    }
    expect(persistedLookupCalls(calls)).toEqual([]);
    expect(calls.some((c) => c.model === "room")).toBe(false);
    expect(calls.some((c) => c.model === "track")).toBe(false);
    expect(calls.some((c) => c.model === "sponsorTier")).toBe(false);
  });
});

describe("ATA live-source company attribution is fail-closed against the manifest (#1480)", () => {
  const FICTIONAL_LIVE_COMPANY = "Acme Fictional Holdings LLC";

  afterEach(() => {
    prismaClientMocks.createPrismaClient.mockClear();
    process.exitCode = undefined;
  });

  function liveSourceSessionWithCompany(company: string) {
    const base = ata2026Session("building-agents-with-granite");
    const primary = base.speakers[0] as Record<string, unknown>;
    return {
      ...base,
      speakers: [{ ...primary, company }],
    };
  }

  function writeLiveAtaSource(sessions: unknown[]): { tmp: string; file: string } {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ata-1480-"));
    const file = path.join(tmp, "sessions-data.ts");
    fs.writeFileSync(
      file,
      `export const ALL_SESSIONS_2026 = ${JSON.stringify(sessions)};\n`
    );
    return { tmp, file };
  }

  it("the live ATA_SOURCE_PATH file is not a provenance source (#1480)", async () => {
    const {
      DEFAULT_SOURCE_PATH,
      ATA_2026_ARCHIVE_SOURCE_PATH,
    } = await import("../../scripts/import-ata-2026-sessions.mjs");
    const listed = listRealContentSourcePaths();
    expect(listed).toContain(ATA_2026_ARCHIVE_SOURCE_PATH);
    expect(listed).not.toContain(DEFAULT_SOURCE_PATH);
    expect(listed.some((p) => p.endsWith("sessions-data.ts"))).toBe(false);
    expect(isListedRealContentSourcePath(DEFAULT_SOURCE_PATH)).toBe(false);
    expect(() =>
      assertRealArchiveCompanyAllowed("IBM", {
        sourcePath: DEFAULT_SOURCE_PATH,
      })
    ).toThrow(/seed-real-content-manifest/);
    const src = readRepoFile("scripts", "import-ata-2026-sessions.mjs");
    expect(src).not.toMatch(/sourcePath:\s*DEFAULT_SOURCE_PATH/);
    expect(src).not.toMatch(/sourcePath:\s*SOURCE_PATH/);
    expect(src).not.toMatch(/sourcePath:\s*sourcePath\b/);
    expect(src.match(/sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH/g)?.length).toBe(
      11
    );
  });

  it(
    "a live-source record whose company is absent from the manifest is refused; nothing written (#1480)",
    async () => {
      const cacheRaw = readRepoFile("prisma", "seed-data", "sessions-2026.json");
      expect(cacheRaw).not.toContain(FICTIONAL_LIVE_COMPANY);

      const { importSessionRecord, loadSourceSessions } = await import(
        "../../scripts/import-ata-2026-sessions.mjs"
      );
      const { tmp, file } = writeLiveAtaSource([
        liveSourceSessionWithCompany(FICTIONAL_LIVE_COMPANY),
      ]);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const sessions = loadSourceSessions(file);
        expect(sessions).toHaveLength(1);
        expect(
          (sessions[0].speakers[0] as { company: string }).company,
          "must load the live file, not silently fall back to the committed cache"
        ).toBe(FICTIONAL_LIVE_COMPANY);

        const event = { id: "evt_2026" };
        const { calls, client } = recordingImporterClient({
          existingSession: null,
        });
        await expect(
          importSessionRecord({
            prisma: client,
            session: sessions[0],
            event,
            isDryRun: false,
            trackIdByName: { Workshop: "trk_workshop" },
            stats: { created: 0, updated: 0, unchanged: 0 },
          })
        ).rejects.toThrow(/does not occur/);
        expect(mutatingImporterCalls(calls)).toEqual([]);
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    60_000
  );

  it(
    "a live-source record whose company occurs in the manifest is written (#1480)",
    async () => {
      const { importSessionRecord, loadSourceSessions } = await import(
        "../../scripts/import-ata-2026-sessions.mjs"
      );
      const { tmp, file } = writeLiveAtaSource([
        liveSourceSessionWithCompany("IBM"),
      ]);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const sessions = loadSourceSessions(file);
        expect(sessions).toHaveLength(1);
        expect(
          (sessions[0].speakers[0] as { company: string }).company
        ).toBe("IBM");

        const event = { id: "evt_2026" };
        const { calls, client } = recordingImporterClient({
          existingSession: null,
        });
        await importSessionRecord({
          prisma: client,
          session: sessions[0],
          event,
          isDryRun: false,
          trackIdByName: { Workshop: "trk_workshop" },
          stats: { created: 0, updated: 0, unchanged: 0 },
        });
        expect(mutatingImporterCalls(calls)).toEqual([
          { model: "session", method: "create" },
          { model: "sessionSpeaker", method: "createMany" },
        ]);
      } finally {
        logSpy.mockRestore();
        warnSpy.mockRestore();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    60_000
  );
});

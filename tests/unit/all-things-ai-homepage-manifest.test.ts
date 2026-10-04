/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  MAX_HOMEPAGE_SECTION_KEY_LENGTH,
  MIN_HOMEPAGE_SECTION_KEY_LENGTH,
  run,
  type HomepageSeedDatabase,
  type HomepageSeedReceipt,
} from "../../scripts/seed-homepage-sections";
import { parseHomepageSectionConfig } from "@/lib/homepage-config-schema";
import {
  HOMEPAGE_SECTION_TYPES,
  isHomepageSectionType,
  type HomepageSectionType,
} from "@/lib/homepage-section-types";

const MANIFEST_PATH = path.resolve(
  process.cwd(),
  "config/homepage/all-things-ai.json",
);
const MANIFEST_BYTES = readFileSync(MANIFEST_PATH);
const SAFE_DATABASE_URL =
  "postgresql://manifest-test:manifest-test@localhost:5432/manifest_test";
const ORGANIZATION = { id: "fixture-organization", name: "All Things AI" };

interface ManifestSection {
  key: string;
  type: HomepageSectionType;
  isVisible: boolean;
  config: Record<string, unknown>;
}

interface Manifest {
  version: 1;
  sections: ManifestSection[];
}

interface StoredSection extends ManifestSection {
  orderIndex: number;
}

interface CreatedSection extends StoredSection {
  organizationId: string;
}

interface MutableManifestSection {
  key: unknown;
  type: unknown;
  isVisible: unknown;
  config: unknown;
  id?: unknown;
}

interface MutableManifest {
  version: number;
  sections: MutableManifestSection[];
}

/**
 * Owner-approved row identity for the All Things AI root homepage: the
 * 2027 comp approved 2026-09-05 (order, type, visibility). Content lives in
 * the manifest and is pinned by APPROVED_MANIFEST_SHA256 below — the same
 * value the production apply workflow (#1947) requires as its dispatch
 * input — so a content change is a deliberate, reviewed edit to this pin.
 *
 * Display-only types (PHOTO_COLLAGE, TESTIMONIALS, EVENTS_DIRECTORY,
 * SPONSOR_MARQUEE, SPONSORSHIP, NEWSLETTER, CONTACT) have no config schema
 * and can only be seeded hidden; TICKETS / SESSION_LIBRARY stay hidden until
 * their data exists. They are flipped visible after adoption, not here.
 *
 * The `home-*` rows are the events.allthingsai.org root (#1983): the homepage
 * surface split renders them on `/` only, and the featured event page keeps
 * the rows above.
 */
interface ExpectedSection {
  readonly key: string;
  readonly type: HomepageSectionType;
  readonly isVisible: boolean;
}

const EXPECTED_SECTIONS: readonly ExpectedSection[] = [
  { key: "hero", type: "HERO", isVisible: true },
  { key: "audience", type: "AUDIENCE_BAND", isVisible: true },
  { key: "collage", type: "PHOTO_COLLAGE", isVisible: false },
  { key: "testimonials", type: "TESTIMONIALS", isVisible: false },
  { key: "speakers", type: "SPEAKERS", isVisible: true },
  { key: "story", type: "MANIFESTO", isVisible: true },
  { key: "place", type: "PLACE", isVisible: true },
  { key: "theme", type: "MANIFESTO", isVisible: true },
  { key: "days", type: "PROGRAM_DAYS", isVisible: true },
  { key: "tracks", type: "TRACKS", isVisible: true },
  { key: "events", type: "EVENTS_DIRECTORY", isVisible: false },
  { key: "tickets", type: "TICKETS", isVisible: false },
  { key: "sponsors", type: "SPONSOR_MARQUEE", isVisible: false },
  { key: "sponsorship", type: "SPONSORSHIP", isVisible: false },
  { key: "commitment", type: "COMMITMENT", isVisible: true },
  { key: "watch", type: "SESSION_LIBRARY", isVisible: false },
  { key: "join", type: "NEWSLETTER", isVisible: false },
  { key: "contact", type: "CONTACT", isVisible: false },
  { key: "home-hero", type: "HOME_HERO", isVisible: true },
  { key: "home-speakers", type: "SPEAKERS", isVisible: true },
  { key: "home-track-record", type: "TRACK_RECORD", isVisible: true },
  { key: "home-proof", type: "AUDIENCE_BAND", isVisible: true },
  { key: "home-events", type: "EVENTS_DIRECTORY", isVisible: false },
  { key: "home-join", type: "NEWSLETTER", isVisible: false },
];

const ROW_COUNT = EXPECTED_SECTIONS.length;

/** SHA-256 of config/homepage/all-things-ai.json as approved. Update deliberately. */
const APPROVED_MANIFEST_SHA256 =
  "43968ce1b85a54f98d1e4d07eeb08b982cd1d6b798209ca7ac444982b153b9fa";

/**
 * Config keys that name tenant-internal rows. A manifest is portable content;
 * it must never carry database identity, which the seed assigns at apply time.
 * Checked on KEYS at every depth — a value-substring scan trips on ordinary
 * copy ("expectation" contains "cta") and on fields the schemas require
 * (AUDIENCE_BAND tiles need `source`, PLACE facts need an https `sourceHref`).
 */
const RESTRICTED_CONFIG_KEY = /^(id|organizationId|eventId|sectionId)$/u;

function collectKeys(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.push(key);
      collectKeys(child, into);
    }
  }
  return into;
}

function isPlainOwnDataRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Reflect.ownKeys(value).every((key) => {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      descriptor?.enumerable === true && Object.hasOwn(descriptor, "value")
    );
  });
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validateManifestContract(value: unknown): asserts value is Manifest {
  if (!isPlainOwnDataRecord(value)) throw new Error("invalid envelope");
  if (Reflect.ownKeys(value).sort().join(",") !== "sections,version") {
    throw new Error("invalid envelope keys");
  }
  if (value.version !== 1 || !Array.isArray(value.sections)) {
    throw new Error("invalid envelope");
  }
  if (value.sections.length !== EXPECTED_SECTIONS.length) {
    throw new Error("invalid section count");
  }

  const seen = new Set<string>();
  for (const [index, candidate] of value.sections.entries()) {
    if (!isPlainOwnDataRecord(candidate)) throw new Error("invalid section");
    if (
      Reflect.ownKeys(candidate).sort().join(",") !==
      "config,isVisible,key,type"
    ) {
      throw new Error("invalid section keys");
    }

    const expected = EXPECTED_SECTIONS[index]!;
    if (
      candidate.key !== expected.key ||
      candidate.type !== expected.type ||
      candidate.isVisible !== expected.isVisible
    ) {
      throw new Error("invalid section order or identity");
    }
    if (
      typeof candidate.key !== "string" ||
      candidate.key.length < MIN_HOMEPAGE_SECTION_KEY_LENGTH ||
      candidate.key.length > MAX_HOMEPAGE_SECTION_KEY_LENGTH ||
      seen.has(candidate.key) ||
      !isHomepageSectionType(candidate.type) ||
      !HOMEPAGE_SECTION_TYPES.includes(candidate.type)
    ) {
      throw new Error("invalid section identity");
    }
    if (!isPlainOwnDataRecord(candidate.config))
      throw new Error("invalid config");
    const restrictedKeys = collectKeys(candidate.config).filter((key) =>
      RESTRICTED_CONFIG_KEY.test(key),
    );
    if (restrictedKeys.length > 0) {
      throw new Error("restricted tenant identity in config");
    }

    if (candidate.isVisible) {
      const normalized = parseHomepageSectionConfig(
        candidate.type,
        candidate.config,
      );
      if (!normalized) throw new Error("visible config does not parse");
      // The organizer save action's round-trip gate: normalizing the
      // normalized output must be a fixed point, or the row would drift on
      // its first admin save.
      const again = parseHomepageSectionConfig(candidate.type, normalized);
      if (JSON.stringify(again) !== JSON.stringify(normalized)) {
        throw new Error("visible config is not idempotent");
      }
      // The event page keeps its flip tiles; the root shows the wall of years.
      const speakerStyle = candidate.key.startsWith("home-") ? "wall" : "flip";
      if (candidate.type === "SPEAKERS" && normalized.style !== speakerStyle) {
        throw new Error(`speakers must use the ${speakerStyle} style here`);
      }
    } else if (Reflect.ownKeys(candidate.config).length !== 0) {
      throw new Error("hidden config must stay inert");
    }
    seen.add(candidate.key);
  }
}

function parseManifest(bytes: Uint8Array = MANIFEST_BYTES): Manifest {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
  validateManifestContract(value);
  return value;
}

function createDatabaseHarness(initialRows: readonly StoredSection[] = []) {
  const committed: StoredSection[] = cloneJson([...initialRows]);
  const created: CreatedSection[] = [];
  const eventReads: string[] = [];

  function readClient(rows: StoredSection[]) {
    return {
      organization: {
        async findMany() {
          return [{ ...ORGANIZATION }];
        },
      },
      event: {
        async findUnique(args: { where: { slug: string } }) {
          eventReads.push(args.where.slug);
          return null;
        },
      },
      homepageSection: {
        async findMany(args: {
          where: { organizationId: string; key: { in: string[] } };
        }) {
          const keys = new Set(args.where.key.in);
          return cloneJson(rows.filter((row) => keys.has(row.key)));
        },
      },
    };
  }

  const outer = readClient(committed);
  const database = {
    ...outer,
    async $transaction<T>(callback: (tx: never) => Promise<T>): Promise<T> {
      const working = cloneJson(committed);
      const transaction = readClient(working);
      const tx = {
        ...transaction,
        homepageSection: {
          ...transaction.homepageSection,
          async create(args: { data: CreatedSection }) {
            const data = cloneJson(args.data);
            created.push(data);
            const { organizationId: _organizationId, ...row } = data;
            working.push(row);
            return { id: `created-${working.length}` };
          },
        },
      };
      const result = await callback(tx as never);
      committed.splice(0, committed.length, ...working);
      return result;
    },
    async $disconnect() {},
  } as unknown as HomepageSeedDatabase;

  return { database, committed, created, eventReads };
}

async function execute(
  harness: ReturnType<typeof createDatabaseHarness>,
  apply: boolean,
) {
  const output: string[] = [];
  const code = await run({
    argv: ["all-things-ai", MANIFEST_PATH, ...(apply ? ["--apply"] : [])],
    env: { DATABASE_URL: SAFE_DATABASE_URL },
    manifestBytes: MANIFEST_BYTES,
    createDatabase: () => harness.database,
    writeReceipt: (json) => {
      output.push(json);
    },
    writeFallbackReceipt: () => {
      throw new Error("unexpected fallback receipt");
    },
  });
  return {
    code,
    receipt: JSON.parse(output[0]!) as HomepageSeedReceipt,
  };
}

/** Mutants start from the REAL approved manifest so each change is the only defect. */
function mutate(change: (manifest: MutableManifest) => void) {
  const value = cloneJson(parseManifest()) as unknown as MutableManifest;
  change(value);
  return value;
}

const HIDDEN_COLLAGE = 2;
const SPEAKERS = 4;
const HIDDEN_TICKETS = 11;
const HIDDEN_SPONSORSHIP = 13;
const HOME_SPEAKERS = 19;
const HIDDEN_HOME_EVENTS = 22;
const LAST = ROW_COUNT - 1;

const MANIFEST_MUTANTS: Array<[string, (manifest: MutableManifest) => void]> = [
  [
    "visible inert row",
    (manifest) => {
      manifest.sections[HIDDEN_COLLAGE]!.isVisible = true;
    },
  ],
  [
    "nonempty inert row",
    (manifest) => {
      manifest.sections[HIDDEN_TICKETS]!.config = { invented: true };
    },
  ],
  [
    "hidden row flipped visible with content",
    (manifest) => {
      manifest.sections[HIDDEN_SPONSORSHIP]!.isVisible = true;
    },
  ],
  [
    "duplicate key",
    (manifest) => {
      manifest.sections[LAST]!.key = "hero";
    },
  ],
  [
    "reordered row",
    (manifest) => {
      [manifest.sections[0], manifest.sections[1]] = [
        manifest.sections[1]!,
        manifest.sections[0]!,
      ];
    },
  ],
  [
    "dropped row",
    (manifest) => {
      manifest.sections.pop();
    },
  ],
  [
    "unknown type",
    (manifest) => {
      manifest.sections[LAST]!.type = "UNKNOWN";
    },
  ],
  [
    "database id field on a section",
    (manifest) => {
      manifest.sections[0]!.id = "internal-id";
    },
  ],
  [
    "tenant identity inside a visible config",
    (manifest) => {
      (manifest.sections[0]!.config as Record<string, unknown>).organizationId =
        "org_internal";
    },
  ],
  [
    "tenant identity nested inside config content",
    (manifest) => {
      const config = manifest.sections[0]!.config as { slides: unknown[] };
      (config.slides[0] as Record<string, unknown>).eventId = "evt_internal";
    },
  ],
  [
    "visible config the parser rejects (nested past the depth budget)",
    (manifest) => {
      let deep: Record<string, unknown> = { leaf: true };
      for (let level = 0; level < 10; level += 1) deep = { deeper: deep };
      manifest.sections[0]!.config = {
        ...(manifest.sections[0]!.config as Record<string, unknown>),
        deep,
      };
    },
  ],
  [
    "speaker default regression",
    (manifest) => {
      manifest.sections[SPEAKERS]!.config = { style: "grid" };
    },
  ],
  [
    "root speakers without the wall",
    (manifest) => {
      manifest.sections[HOME_SPEAKERS]!.config = { style: "flip" };
    },
  ],
  [
    "display-only root row flipped visible",
    (manifest) => {
      manifest.sections[HIDDEN_HOME_EVENTS]!.isVisible = true;
    },
  ],
];

describe("All Things AI homepage manifest (#1851)", () => {
  it("is the exact owner-approved versioned twenty-four-row contract at the pinned content SHA", () => {
    const manifest = parseManifest();

    expect(manifest.version).toBe(1);
    expect(createHash("sha256").update(MANIFEST_BYTES).digest("hex")).toBe(
      APPROVED_MANIFEST_SHA256,
    );
    expect(
      manifest.sections.map((section, orderIndex) => ({
        key: section.key,
        type: section.type,
        orderIndex,
        isVisible: section.isVisible,
      })),
    ).toEqual(
      EXPECTED_SECTIONS.map((section, orderIndex) => ({
        key: section.key,
        type: section.type,
        orderIndex,
        isVisible: section.isVisible,
      })),
    );
  });

  it("plans all twenty-four creates in the default dry run without writing", async () => {
    const harness = createDatabaseHarness();
    const result = await execute(harness, false);

    expect(result.code).toBe(0);
    expect(result.receipt).toMatchObject({
      mode: "dry-run",
      applyRequested: false,
      mutationPerformed: false,
      state: "planned",
      creates: EXPECTED_SECTIONS.map((section) => section.key),
      noOps: [],
      conflicts: [],
      counts: { creates: ROW_COUNT, noOps: 0, conflicts: 0 },
    });
    expect(harness.created).toEqual([]);
    expect(harness.committed).toEqual([]);
  });

  it("applies all twenty-four rows through the real seed engine and keeps hidden rows inert", async () => {
    const manifest = parseManifest();
    const harness = createDatabaseHarness();
    const result = await execute(harness, true);

    expect(result.code).toBe(0);
    expect(result.receipt).toMatchObject({
      version: 1,
      manifestSha256: createHash("sha256").update(MANIFEST_BYTES).digest("hex"),
      target: "nonproduction",
      mode: "apply",
      applyRequested: true,
      mutationPerformed: true,
      state: "applied",
      creates: EXPECTED_SECTIONS.map((section) => section.key),
      noOps: [],
      conflicts: [],
      counts: { creates: ROW_COUNT, noOps: 0, conflicts: 0 },
    });
    expect(harness.created).toHaveLength(ROW_COUNT);
    expect(harness.eventReads).toEqual([]);

    for (const [orderIndex, created] of harness.created.entries()) {
      const source = manifest.sections[orderIndex]!;
      const expectedConfig = source.isVisible
        ? cloneJson(parseHomepageSectionConfig(source.type, source.config))
        : {};
      expect(created).toEqual({
        organizationId: ORGANIZATION.id,
        ...source,
        orderIndex,
        config: expectedConfig,
      });
      if (!source.isVisible)
        expect(Reflect.ownKeys(created.config)).toEqual([]);
    }
  });

  it("plans twenty-four no-ops on the second run without mutating rows", async () => {
    const harness = createDatabaseHarness();
    expect((await execute(harness, true)).code).toBe(0);
    const before = cloneJson(harness.committed);
    const second = await execute(harness, false);

    expect(second.code).toBe(0);
    expect(second.receipt).toMatchObject({
      mode: "dry-run",
      applyRequested: false,
      mutationPerformed: false,
      state: "planned",
      creates: [],
      noOps: EXPECTED_SECTIONS.map((section) => section.key),
      conflicts: [],
      counts: { creates: 0, noOps: ROW_COUNT, conflicts: 0 },
    });
    expect(harness.committed).toEqual(before);
    expect(harness.created).toHaveLength(ROW_COUNT);
  });

  it.each(MANIFEST_MUTANTS)("rejects the %s mutation", (_name, change) => {
    const mutated = mutate(change);
    expect(() => validateManifestContract(mutated)).toThrow();
  });
});

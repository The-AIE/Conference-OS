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

const EXPECTED_SECTIONS: readonly ManifestSection[] = [
  { key: "hero", type: "HERO", isVisible: true, config: {} },
  { key: "audience", type: "AUDIENCE_BAND", isVisible: false, config: {} },
  { key: "collage", type: "PHOTO_COLLAGE", isVisible: false, config: {} },
  { key: "testimonials", type: "TESTIMONIALS", isVisible: false, config: {} },
  {
    key: "speakers",
    type: "SPEAKERS",
    isVisible: true,
    config: { style: "flip" },
  },
  { key: "story", type: "MANIFESTO", isVisible: false, config: {} },
  { key: "place", type: "PLACE", isVisible: false, config: {} },
  { key: "theme", type: "MANIFESTO", isVisible: true, config: {} },
  { key: "days", type: "PROGRAM_DAYS", isVisible: true, config: {} },
  { key: "tracks", type: "TRACKS", isVisible: true, config: {} },
  { key: "tickets", type: "TICKETS", isVisible: false, config: {} },
  { key: "sponsorship", type: "SPONSORSHIP", isVisible: false, config: {} },
  { key: "commitment", type: "COMMITMENT", isVisible: true, config: {} },
  { key: "watch", type: "SESSION_LIBRARY", isVisible: false, config: {} },
  { key: "join", type: "NEWSLETTER", isVisible: false, config: {} },
];

const RESTRICTED_CONFIG_CONTENT =
  /price|seat|scarcity|consent|legal|testimonial|media|https?:|eventslug|recording|source|cta|destination|organizationid|eventid|sectionid/iu;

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
    if (JSON.stringify(candidate.config) !== JSON.stringify(expected.config)) {
      throw new Error("unexpected config");
    }

    if (candidate.isVisible) {
      const normalized = parseHomepageSectionConfig(
        candidate.type,
        candidate.config,
      );
      if (!normalized) throw new Error("visible config does not parse");
      if (candidate.type === "SPEAKERS" && normalized.style !== "flip") {
        throw new Error("speakers must use flip style");
      }
    } else if (Reflect.ownKeys(candidate.config).length !== 0) {
      throw new Error("hidden config must stay inert");
    }
    seen.add(candidate.key);
  }

  const serializedConfigs = JSON.stringify(
    value.sections.map((section) => section.config),
  );
  if (RESTRICTED_CONFIG_CONTENT.test(serializedConfigs)) {
    throw new Error("restricted tenant or business value");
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

function mutate(change: (manifest: MutableManifest) => void) {
  const value: MutableManifest = cloneJson({
    version: 1,
    sections: [...EXPECTED_SECTIONS],
  });
  change(value);
  return value;
}

const MANIFEST_MUTANTS: Array<[string, (manifest: MutableManifest) => void]> = [
  [
    "visible inert row",
    (manifest) => {
      manifest.sections[1]!.isVisible = true;
    },
  ],
  [
    "nonempty inert row",
    (manifest) => {
      manifest.sections[10]!.config = { invented: true };
    },
  ],
  [
    "duplicate key",
    (manifest) => {
      manifest.sections[14]!.key = "hero";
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
    "unknown type",
    (manifest) => {
      manifest.sections[14]!.type = "UNKNOWN";
    },
  ],
  [
    "database id field",
    (manifest) => {
      manifest.sections[0]!.id = "internal-id";
    },
  ],
  [
    "restricted value",
    (manifest) => {
      manifest.sections[11]!.config = { cta: "/sponsors" };
    },
  ],
  [
    "speaker default regression",
    (manifest) => {
      manifest.sections[4]!.config = { style: "grid" };
    },
  ],
];

describe("All Things AI homepage manifest (#1851)", () => {
  it("is the exact owner-approved versioned fifteen-row contract", () => {
    const manifest = parseManifest();

    expect(manifest).toEqual({ version: 1, sections: EXPECTED_SECTIONS });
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

  it("plans all fifteen creates in the default dry run without writing", async () => {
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
      counts: { creates: 15, noOps: 0, conflicts: 0 },
    });
    expect(harness.created).toEqual([]);
    expect(harness.committed).toEqual([]);
  });

  it("applies all fifteen rows through the real seed engine and keeps hidden rows inert", async () => {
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
      counts: { creates: 15, noOps: 0, conflicts: 0 },
    });
    expect(harness.created).toHaveLength(15);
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

  it("plans fifteen no-ops on the second run without mutating rows", async () => {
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
      counts: { creates: 0, noOps: 15, conflicts: 0 },
    });
    expect(harness.committed).toEqual(before);
    expect(harness.created).toHaveLength(15);
  });

  it.each(MANIFEST_MUTANTS)("rejects the %s mutation", (_name, change) => {
    const mutated = mutate(change);
    expect(() => validateManifestContract(mutated)).toThrow();
  });
});

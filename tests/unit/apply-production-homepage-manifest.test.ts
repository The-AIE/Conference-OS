/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { load } from "js-yaml";
import { describe, expect, it, vi } from "vitest";

import { loadInstallProductionNeonTarget } from "../../scripts/apply-production-migrations.mjs";
import {
  run,
  runProductionApply,
  __testOnlyRunProductionApplyWithDependencies,
  type HomepageSeedDatabase,
  type HomepageSeedReceipt,
} from "../../scripts/seed-homepage-sections";
import { PRODUCTION_DATABASE_HOST_MARKER } from "../../scripts/protected-database-hosts.mjs";

const MANIFEST_PATH = "config/homepage/all-things-ai.json";
const MANIFEST_BYTES = readFileSync(path.resolve(process.cwd(), MANIFEST_PATH));
// The manifest is the contract (its row identity and content hash are pinned
// by tests/unit/all-things-ai-homepage-manifest.test.ts); this suite exercises
// the apply engine, so it follows the manifest's row count rather than
// restating it. A hardcoded 15 broke the moment #1972 grew the manifest to 18.
const MANIFEST_ROW_COUNT = (
  JSON.parse(MANIFEST_BYTES.toString("utf8")) as { sections: unknown[] }
).sections.length;
const MANIFEST_DIGEST = createHash("sha256")
  .update(MANIFEST_BYTES)
  .digest("hex");
const WRONG_DIGEST = "0".repeat(64);
const ORGANIZATION = { id: "fixture-organization", name: "All Things AI" };
const SAFE_NONPROD_URL =
  "postgresql://manifest-test:manifest-test@localhost:5432/manifest_test";
const WORKFLOW_PATH = path.join(
  process.cwd(),
  ".github",
  "workflows",
  "production-apply-homepage-ata.yml",
);
const CLI_PATH = path.join(
  process.cwd(),
  "scripts",
  "apply-production-homepage-manifest.ts",
);
const TSX_BIN = path.join(process.cwd(), "node_modules", ".bin", "tsx");

const ATA_TARGET = loadInstallProductionNeonTarget("conference-os-ata") as {
  endpointFingerprint: string;
  databaseName: string;
};
const CANONICAL_TARGET = loadInstallProductionNeonTarget(
  "conference-os-vercel",
) as {
  endpointFingerprint: string;
  databaseName: string;
};

const ATA_PROD_URL = `postgresql://u:p@${ATA_TARGET.endpointFingerprint}.us-east-1.aws.neon.tech/${ATA_TARGET.databaseName}?sslmode=require`;
const ATA_WRONG_DATABASE_URL = `postgresql://u:p@${ATA_TARGET.endpointFingerprint}.us-east-1.aws.neon.tech/otherdb?sslmode=require`;
const CANONICAL_PROD_URL = `postgresql://u:p@${CANONICAL_TARGET.endpointFingerprint}.us-east-1.aws.neon.tech/${CANONICAL_TARGET.databaseName}?sslmode=require`;

type StoredRow = {
  key: string;
  type: string;
  orderIndex: number;
  isVisible: boolean;
  config: unknown;
};

type CreateData = StoredRow & { organizationId: string };

type WorkflowStep = {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: boolean;
};

type WorkflowJob = {
  steps?: WorkflowStep[];
  env?: Record<string, string>;
  environment?: string;
  permissions?: unknown;
};

type WorkflowDispatchInputs = Record<
  string,
  { default?: unknown; type?: unknown; required?: unknown }
>;

type WorkflowDoc = {
  on?: Record<string, unknown>;
  jobs?: Record<string, WorkflowJob>;
  permissions?: unknown;
  concurrency?: unknown;
};

function cloneRows(rows: readonly StoredRow[]): StoredRow[] {
  return rows.map((row) => ({
    ...row,
    config: JSON.parse(JSON.stringify(row.config)) as unknown,
  }));
}

function createHarness(options?: {
  organizations?: Array<{ id: string; name: string }>;
  rows?: StoredRow[];
}) {
  const organizations = options?.organizations ?? [{ ...ORGANIZATION }];
  const committed = cloneRows(options?.rows ?? []);
  const calls = {
    organizationReads: 0,
    eventReads: [] as string[],
    sectionReads: 0,
    transactionCount: 0,
    creates: [] as CreateData[],
    disconnects: 0,
  };

  function readClient(sourceRows: StoredRow[]) {
    return {
      organization: {
        async findMany() {
          calls.organizationReads += 1;
          return organizations.map((organization) => ({ ...organization }));
        },
      },
      event: {
        async findUnique(args: { where: { slug: string } }) {
          calls.eventReads.push(args.where.slug);
          return null;
        },
      },
      homepageSection: {
        async findMany(args: {
          where: { organizationId: string; key: { in: string[] } };
        }) {
          calls.sectionReads += 1;
          const keys = new Set(args.where.key.in);
          return cloneRows(sourceRows.filter((row) => keys.has(row.key)));
        },
      },
    };
  }

  const outer = readClient(committed);
  const database = {
    ...outer,
    async $transaction<T>(
      callback: (tx: never) => Promise<T>,
      _txOptions: unknown,
    ): Promise<T> {
      calls.transactionCount += 1;
      const working = cloneRows(committed);
      const txRead = readClient(working);
      const tx = {
        ...txRead,
        homepageSection: {
          ...txRead.homepageSection,
          async create(args: { data: CreateData }) {
            const data = {
              ...args.data,
              config: JSON.parse(JSON.stringify(args.data.config)) as unknown,
            };
            const { organizationId: _organizationId, ...row } = data;
            working.push(row);
            calls.creates.push(data);
            return { id: `created-${calls.creates.length}` };
          },
        },
      };
      const result = await callback(tx as never);
      committed.splice(0, committed.length, ...cloneRows(working));
      return result;
    },
    async $disconnect() {
      calls.disconnects += 1;
    },
  } as unknown as HomepageSeedDatabase;

  return {
    database,
    committed,
    calls,
    replaceRows(rows: StoredRow[]) {
      committed.splice(0, committed.length, ...cloneRows(rows));
    },
  };
}

async function executeApply(options?: {
  argv?: string[];
  bytes?: Uint8Array;
  omitManifestBytes?: boolean;
  readManifest?: (path: string) => Promise<Uint8Array>;
  harness?: ReturnType<typeof createHarness>;
  resolvedUrl?: string;
  resolveImpl?: () => Promise<string>;
  resolveError?: Error;
  createDatabase?: (url: string) => HomepageSeedDatabase;
  env?: Record<string, string | undefined>;
}) {
  const harness = options?.harness ?? createHarness();
  const resolver = vi.fn(async () => {
    if (options?.resolveError) throw options.resolveError;
    if (options?.resolveImpl) return options.resolveImpl();
    return options?.resolvedUrl ?? ATA_PROD_URL;
  });
  const createDatabase =
    options?.createDatabase ?? vi.fn(() => harness.database);
  const output: string[] = [];
  const errors: string[] = [];
  const code = await __testOnlyRunProductionApplyWithDependencies({
    argv: options?.argv ?? [`--manifest-sha256=${MANIFEST_DIGEST}`],
    env: options?.env ?? { NEON_API_KEY: "test-neon-key" },
    ...(options?.omitManifestBytes
      ? {}
      : { manifestBytes: options?.bytes ?? MANIFEST_BYTES }),
    readManifest: options?.readManifest,
    createDatabase,
    resolveProductionDatabaseUrl: resolver,
    writeReceipt: (json) => {
      output.push(json);
    },
    writeFallbackReceipt: () => {
      throw new Error("unexpected fallback receipt");
    },
    writeError: (text) => {
      errors.push(text);
    },
  });
  return {
    code,
    output,
    errors,
    receipt: output[0]
      ? (JSON.parse(output[0]) as HomepageSeedReceipt)
      : undefined,
    harness,
    resolver,
    createDatabase,
  };
}

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, keys);
    return keys;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

function collectEnvVarNames(
  value: unknown,
  names = new Set<string>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) collectEnvVarNames(entry, names);
    return names;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.env && typeof record.env === "object" && record.env !== null) {
      for (const key of Object.keys(record.env)) names.add(key);
    }
    for (const child of Object.values(record)) collectEnvVarNames(child, names);
  }
  return names;
}

function workflowDispatchInputs(doc: WorkflowDoc): WorkflowDispatchInputs {
  const on = doc.on ?? {};
  const dispatch = on.workflow_dispatch;
  if (!dispatch || typeof dispatch !== "object") return {};
  const inputs = (dispatch as { inputs?: unknown }).inputs;
  if (!inputs || typeof inputs !== "object") return {};
  return inputs as WorkflowDispatchInputs;
}

function workflowShapeErrors(doc: WorkflowDoc): string[] {
  const errors: string[] = [];
  const onKeys = Object.keys(doc.on ?? {});
  if (onKeys.length !== 1 || onKeys[0] !== "workflow_dispatch") {
    errors.push(`on keys: ${onKeys.join(",")}`);
  }
  const inputs = workflowDispatchInputs(doc);
  if (inputs.apply?.default !== "false") {
    errors.push(`apply.default=${String(inputs.apply?.default)}`);
  }
  if (Object.hasOwn(inputs.manifest_sha256 ?? {}, "default")) {
    errors.push("manifest_sha256 has a default");
  }
  if (collectKeys(doc).has("install")) {
    errors.push("install key present");
  }
  const envNames = collectEnvVarNames(doc);
  if (envNames.has("DATABASE_URL")) errors.push("DATABASE_URL env");
  if (envNames.has("PRODUCTION_DATABASE_URL")) {
    errors.push("PRODUCTION_DATABASE_URL env");
  }
  const requireStep = (firstJob(doc).steps ?? []).find(
    (step) => step.name === "Require dispatch from refs/heads/main",
  );
  errors.push(...mainRefGateInterpolationErrors(requireStep));
  return errors;
}

function mainRefGateInterpolationErrors(
  step: WorkflowStep | undefined,
): string[] {
  const errors: string[] = [];
  const run = step?.run ?? "";
  if (run.includes("${{ github.ref")) {
    errors.push("run interpolates ${{ github.ref");
  }
  if (run.includes("${{ github.ref_type")) {
    errors.push("run interpolates ${{ github.ref_type");
  }
  return errors;
}

function firstJob(doc: WorkflowDoc): WorkflowJob {
  const jobs = Object.values(doc.jobs ?? {});
  const job = jobs[0];
  expect(job).toBeDefined();
  return job as WorkflowJob;
}

function spawnCli(args: string[]) {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.PRODUCTION_DATABASE_URL;
  delete env.NEON_API_KEY;
  return spawnSync(TSX_BIN, [CLI_PATH, ...args], {
    encoding: "utf8",
    timeout: 30_000,
    cwd: process.cwd(),
    env,
  });
}

describe("runProductionApply (#1947)", () => {
  it("refuses a hash mismatch before resolver or db construction", async () => {
    const result = await executeApply({
      argv: [`--manifest-sha256=${WRONG_DIGEST}`],
    });

    expect(result.code).not.toBe(0);
    expect(result.errors.join("\n")).toContain(WRONG_DIGEST);
    expect(result.errors.join("\n")).toContain(MANIFEST_DIGEST);
    expect(result.resolver).not.toHaveBeenCalled();
    expect(result.createDatabase).not.toHaveBeenCalled();
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("refuses a non-hex --manifest-sha256 before resolver or db construction", async () => {
    const result = await executeApply({
      argv: ["--manifest-sha256=not-a-digest"],
    });

    expect(result.code).not.toBe(0);
    expect(result.errors.join("\n")).toMatch(/64 hexadecimal/);
    expect(result.resolver).not.toHaveBeenCalled();
    expect(result.createDatabase).not.toHaveBeenCalled();
  });

  it("refuses a missing --manifest-sha256 before resolver or db construction", async () => {
    const readManifest = vi.fn(async () => MANIFEST_BYTES);
    const result = await executeApply({
      argv: [],
      omitManifestBytes: true,
      readManifest,
    });

    expect(result.code).not.toBe(0);
    expect(result.errors.join("\n")).toMatch(/missing --manifest-sha256/);
    expect(readManifest).not.toHaveBeenCalled();
    expect(result.resolver).not.toHaveBeenCalled();
    expect(result.createDatabase).not.toHaveBeenCalled();
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("refuses ATA host with a different database name before constructing a client", async () => {
    const result = await executeApply({
      resolvedUrl: ATA_WRONG_DATABASE_URL,
    });

    expect(result.code).not.toBe(0);
    expect(result.errors.join("\n")).toContain(ATA_TARGET.databaseName);
    expect(result.errors.join("\n")).toContain("otherdb");
    expect(result.errors.join("\n")).not.toContain("postgresql://");
    expect(result.resolver).toHaveBeenCalledTimes(1);
    expect(result.createDatabase).not.toHaveBeenCalled();
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("refuses a wholly different install fingerprint before constructing a client", async () => {
    const result = await executeApply({
      resolvedUrl: CANONICAL_PROD_URL,
    });

    expect(result.code).not.toBe(0);
    expect(result.errors.join("\n")).toContain(ATA_TARGET.endpointFingerprint);
    expect(result.errors.join("\n")).toContain(
      CANONICAL_TARGET.endpointFingerprint,
    );
    expect(result.createDatabase).not.toHaveBeenCalled();
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("refuses a throwing resolver without crashing", async () => {
    const result = await executeApply({
      resolveError: new Error("Neon API HTTP 500"),
    });

    expect(result.code).not.toBe(0);
    expect(result.errors.join("\n")).toMatch(/failed to resolve/i);
    expect(result.createDatabase).not.toHaveBeenCalled();
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("refuses zero Organization rows after reading, with zero creates", async () => {
    const harness = createHarness({ organizations: [] });
    const result = await executeApply({ harness });

    expect(result.code).not.toBe(0);
    expect(result.harness.calls.organizationReads).toBeGreaterThan(0);
    expect(result.errors.join("\n")).toMatch(/organization mismatch/);
    expect(result.errors.join("\n")).toMatch(/none/);
    expect(result.harness.calls.creates).toEqual([]);
    expect(result.harness.calls.transactionCount).toBe(0);
  });

  it("refuses two Organization rows after reading, with zero creates", async () => {
    const harness = createHarness({
      organizations: [
        { id: "one", name: "All Things AI" },
        { id: "two", name: "Other Org" },
      ],
    });
    const result = await executeApply({ harness });

    expect(result.code).not.toBe(0);
    expect(result.harness.calls.organizationReads).toBeGreaterThan(0);
    expect(result.errors.join("\n")).toMatch(/organization mismatch/);
    expect(result.harness.calls.creates).toEqual([]);
    expect(result.harness.calls.transactionCount).toBe(0);
  });

  it("refuses a single Organization whose name does not slugify to all-things-ai", async () => {
    const harness = createHarness({
      organizations: [{ id: "wrong", name: "Canonical Conference" }],
    });
    const result = await executeApply({ harness });

    expect(result.code).not.toBe(0);
    expect(result.harness.calls.organizationReads).toBeGreaterThan(0);
    expect(result.errors.join("\n")).toMatch(/organization mismatch/);
    expect(result.errors.join("\n")).toContain("canonical-conference");
    expect(result.harness.calls.creates).toEqual([]);
    expect(result.harness.calls.transactionCount).toBe(0);
  });

  it("treats absent --apply as a successful dry-run, not a refusal", async () => {
    const result = await executeApply({
      argv: [`--manifest-sha256=${MANIFEST_DIGEST}`],
    });

    expect(result.code).toBe(0);
    expect(result.receipt).toMatchObject({
      applyRequested: false,
      mutationPerformed: false,
      target: "production",
      mode: "dry-run",
      state: "planned",
    });
    expect(result.harness.calls.creates).toEqual([]);
    expect(result.harness.calls.transactionCount).toBe(0);
    expect(result.createDatabase).toHaveBeenCalledTimes(1);
  });

  it("is idempotent across empty, matching, and conflicting state in one harness", async () => {
    const harness = createHarness();

    const first = await executeApply({
      harness,
      argv: [`--manifest-sha256=${MANIFEST_DIGEST}`, "--apply"],
    });
    expect(first.code).toBe(0);
    expect(harness.calls.creates).toHaveLength(MANIFEST_ROW_COUNT);
    expect(first.receipt?.counts.creates).toBe(MANIFEST_ROW_COUNT);
    expect(first.receipt?.mutationPerformed).toBe(true);
    expect(first.receipt?.target).toBe("production");

    const createdAfterFirst = harness.calls.creates.length;
    const second = await executeApply({
      harness,
      argv: [`--manifest-sha256=${MANIFEST_DIGEST}`, "--apply"],
    });
    expect(second.code).toBe(0);
    expect(harness.calls.creates.length).toBe(createdAfterFirst);
    expect(second.receipt?.counts.noOps).toBe(MANIFEST_ROW_COUNT);
    expect(second.receipt?.counts.creates).toBe(0);
    expect(second.receipt?.mutationPerformed).toBe(false);

    harness.replaceRows([
      {
        key: "hero",
        type: "NEWS",
        orderIndex: 0,
        isVisible: true,
        config: {},
      },
    ]);
    const createsBeforeConflict = harness.calls.creates.length;
    const third = await executeApply({
      harness,
      argv: [`--manifest-sha256=${MANIFEST_DIGEST}`, "--apply"],
    });
    expect(third.code).not.toBe(0);
    expect(third.receipt?.state).toBe("conflict");
    expect(third.errors.join("\n")).toContain("hero");
    expect(harness.calls.creates.length).toBe(createsBeforeConflict);
    expect(harness.calls.creates.slice(createsBeforeConflict)).toEqual([]);
  });

  it("refuses --org, --manifest-path, and positional arguments", async () => {
    for (const argv of [
      ["--org=foo", `--manifest-sha256=${MANIFEST_DIGEST}`],
      ["--manifest-path=foo", `--manifest-sha256=${MANIFEST_DIGEST}`],
      ["all-things-ai", `--manifest-sha256=${MANIFEST_DIGEST}`],
    ]) {
      const result = await executeApply({ argv });
      expect(result.code).not.toBe(0);
      expect(result.errors.join("\n")).toMatch(/invalid-arguments/);
      expect(result.resolver).not.toHaveBeenCalled();
      expect(result.createDatabase).not.toHaveBeenCalled();
    }
  });

  it("uses the hardcoded manifest path when no manifestBytes override is injected", async () => {
    const readPaths: string[] = [];
    const result = await executeApply({
      omitManifestBytes: true,
      readManifest: async (filePath) => {
        readPaths.push(filePath);
        return MANIFEST_BYTES;
      },
    });

    expect(result.code).toBe(0);
    expect(readPaths).toEqual([MANIFEST_PATH]);
    expect(result.receipt?.target).toBe("production");
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("prefers injected manifestBytes over a different file at the default path", async () => {
    const injected = Buffer.from(
      JSON.stringify({
        version: 1,
        sections: [
          { key: "hero", type: "HERO", isVisible: false, config: {} },
        ],
      }),
      "utf8",
    );
    const injectedDigest = createHash("sha256").update(injected).digest("hex");
    const readManifest = vi.fn(async () => MANIFEST_BYTES);
    const result = await executeApply({
      bytes: injected,
      argv: [`--manifest-sha256=${injectedDigest}`],
      readManifest,
    });

    expect(result.code).toBe(0);
    expect(readManifest).not.toHaveBeenCalled();
    expect(result.receipt?.creates).toEqual(["hero"]);
    expect(result.receipt?.counts.creates).toBe(1);
    expect(result.harness.calls.creates).toEqual([]);
  });

  it("does not read ambient DATABASE_URL as the connection string", async () => {
    const createDatabase = vi.fn(() => createHarness().database);
    const result = await executeApply({
      createDatabase,
      env: {
        NEON_API_KEY: "test-neon-key",
        DATABASE_URL: CANONICAL_PROD_URL,
        PRODUCTION_DATABASE_URL: CANONICAL_PROD_URL,
      },
    });

    expect(result.code).toBe(0);
    expect(createDatabase).toHaveBeenCalledTimes(1);
    expect(createDatabase).toHaveBeenCalledWith(ATA_PROD_URL);
    expect(createDatabase).not.toHaveBeenCalledWith(CANONICAL_PROD_URL);
  });
});

describe("exported runProductionApply options are not injectable (#1947)", () => {
  it("is a compile error to pass createDatabase to the public function", () => {
    const typeCheckPublicSurface = () =>
      runProductionApply({
        argv: [`--manifest-sha256=${MANIFEST_DIGEST}`],
        env: { NEON_API_KEY: "test-neon-key" },
        // @ts-expect-error public HomepageProductionApplyRunOptions rejects createDatabase
        createDatabase: () => {
          throw new Error("public surface must not accept a database factory");
        },
      });
    expect(typeCheckPublicSurface).toEqual(expect.any(Function));
  });
});

describe("run() is unaffected by the production apply sibling (#1947)", () => {
  it("still dry-runs the ATA fixture against a nonproduction DATABASE_URL", async () => {
    const harness = createHarness();
    const output: string[] = [];
    const code = await run({
      argv: ["all-things-ai", MANIFEST_PATH],
      env: { DATABASE_URL: SAFE_NONPROD_URL },
      manifestBytes: MANIFEST_BYTES,
      createDatabase: () => harness.database,
      writeReceipt: (json) => {
        output.push(json);
      },
      writeFallbackReceipt: () => {
        throw new Error("unexpected fallback receipt");
      },
    });
    const receipt = JSON.parse(output[0] ?? "{}") as HomepageSeedReceipt;

    expect(code).toBe(0);
    expect(receipt.target).toBe("nonproduction");
    expect(receipt.applyRequested).toBe(false);
    expect(receipt.mutationPerformed).toBe(false);
    expect(receipt.counts.creates).toBe(MANIFEST_ROW_COUNT);
    expect(harness.calls.creates).toEqual([]);
  });

  it("still refuses a production DATABASE_URL even with --apply", async () => {
    const createDatabase = vi.fn();
    const output: string[] = [];
    const code = await run({
      argv: ["all-things-ai", MANIFEST_PATH, "--apply"],
      env: {
        DATABASE_URL: `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/neondb?sslmode=require`,
      },
      manifestBytes: MANIFEST_BYTES,
      createDatabase,
      writeReceipt: (json) => {
        output.push(json);
      },
      writeFallbackReceipt: () => {
        throw new Error("unexpected fallback receipt");
      },
    });
    const receipt = JSON.parse(output[0] ?? "{}") as HomepageSeedReceipt;

    expect(code).not.toBe(0);
    expect(receipt.state).toBe("refused");
    expect(receipt.target).toBe("nonproduction");
    expect(createDatabase).not.toHaveBeenCalled();
  });
});

describe("CLI wrapper argv shape (#1947)", () => {
  it("refuses --org=foo, --manifest-path=foo, and a positional via the CLI", () => {
    for (const args of [
      ["--org=foo"],
      ["--manifest-path=foo"],
      ["all-things-ai"],
    ]) {
      const spawned = spawnCli(args);
      expect(spawned.error).toBeUndefined();
      expect(spawned.status).not.toBe(0);
      expect(`${spawned.stdout}\n${spawned.stderr}`).toMatch(
        /invalid-arguments/,
      );
    }
  });

  it("accepts the workflow argv shape and refuses on hash mismatch without a database", () => {
    const dry = spawnCli([`--manifest-sha256=${WRONG_DIGEST}`]);
    expect(dry.error).toBeUndefined();
    expect(dry.status).not.toBe(0);
    expect(`${dry.stdout}\n${dry.stderr}`).toContain(WRONG_DIGEST);
    expect(`${dry.stdout}\n${dry.stderr}`).toContain(MANIFEST_DIGEST);

    const apply = spawnCli([
      `--manifest-sha256=${WRONG_DIGEST}`,
      "--apply",
    ]);
    expect(apply.error).toBeUndefined();
    expect(apply.status).not.toBe(0);
    expect(`${apply.stdout}\n${apply.stderr}`).toContain(WRONG_DIGEST);
  });
});

describe("production-apply-homepage-ata.yml shape (#1947)", () => {
  const workflowSource = readFileSync(WORKFLOW_PATH, "utf8");
  const doc = load(workflowSource) as WorkflowDoc;

  it("is workflow_dispatch only, with string apply default false and no install or DATABASE_URL", () => {
    expect(workflowShapeErrors(doc)).toEqual([]);
  });

  it("goes red against a mutated copy with push, install, or DATABASE_URL", () => {
    const withPush = load(workflowSource) as WorkflowDoc;
    (withPush.on as Record<string, unknown>).push = { branches: ["main"] };
    expect(workflowShapeErrors(withPush)).toContain(
      "on keys: workflow_dispatch,push",
    );

    const withInstall = load(`
on:
  workflow_dispatch:
    inputs:
      manifest_sha256:
        type: string
        required: true
      apply:
        type: string
        default: "false"
      install:
        type: string
        default: conference-os-vercel
jobs:
  apply:
    steps: []
`) as WorkflowDoc;
    expect(workflowShapeErrors(withInstall)).toContain("install key present");

    const withDatabaseUrl = load(`
on:
  workflow_dispatch:
    inputs:
      manifest_sha256:
        type: string
        required: true
      apply:
        type: string
        default: "false"
jobs:
  apply:
    steps:
      - name: Apply
        env:
          DATABASE_URL: postgresql://example/db
        run: echo hi
`) as WorkflowDoc;
    expect(workflowShapeErrors(withDatabaseUrl)).toContain("DATABASE_URL env");

    const withRunInterpolation = load(workflowSource) as WorkflowDoc;
    const requireStep = (firstJob(withRunInterpolation).steps ?? [])[0];
    expect(requireStep?.name).toBe("Require dispatch from refs/heads/main");
    if (requireStep) {
      requireStep.run =
        'REF_TYPE="${{ github.ref_type }}"\nREF="${{ github.ref }}"';
    }
    expect(workflowShapeErrors(withRunInterpolation)).toContain(
      "run interpolates ${{ github.ref",
    );
    expect(workflowShapeErrors(withRunInterpolation)).toContain(
      "run interpolates ${{ github.ref_type",
    );
  });

  it("requires refs/heads/main and HEAD-equals-dispatched-SHA before checkout", () => {
    expect(workflowSource).toMatch(/github\.ref_type/);
    expect(workflowSource).toMatch(/refs\/heads\/main/);
    const requireIndex = workflowSource.indexOf(
      "Require dispatch from refs/heads/main",
    );
    const checkoutIndex = workflowSource.indexOf(
      "Check out the dispatched SHA",
    );
    const assertIndex = workflowSource.indexOf(
      "Assert checkout is the dispatched SHA",
    );
    expect(requireIndex).toBeGreaterThan(0);
    expect(checkoutIndex).toBeGreaterThan(requireIndex);
    expect(assertIndex).toBeGreaterThan(checkoutIndex);

    expect(workflowSource).toMatch(/ref:\s*\$\{\{\s*github\.sha\s*\}\}/);
    expect(workflowSource).toContain("git rev-parse HEAD");
    expect(workflowSource).toContain("${{ github.sha }}");
    expect(workflowSource).toContain("persist-credentials: false");

    const steps = firstJob(doc).steps ?? [];
    expect(steps[0]?.name).toBe("Require dispatch from refs/heads/main");
    expect(steps[0]?.uses).toBeUndefined();
    expect(steps[0]?.env?.REF_TYPE).toBe("${{ github.ref_type }}");
    expect(steps[0]?.env?.REF).toBe("${{ github.ref }}");
    expect(mainRefGateInterpolationErrors(steps[0])).toEqual([]);
    expect(steps[1]?.name).toBe("Check out the dispatched SHA");
    expect(String(steps[1]?.uses ?? "")).toMatch(/^actions\/checkout@/);
    expect(steps[1]?.with?.ref).toBe("${{ github.sha }}");
    expect(steps[2]?.name).toBe("Assert checkout is the dispatched SHA");
    expect(steps[2]?.run).toContain("git rev-parse HEAD");
  });

  it("does not set continue-on-error on the apply step and never interpolates apply as a boolean", () => {
    const steps = firstJob(doc).steps ?? [];
    const applyStep = steps.find((step) =>
      String(step.run ?? "").includes(
        "scripts/apply-production-homepage-manifest.ts",
      ),
    );
    expect(applyStep).toBeDefined();
    expect(applyStep?.["continue-on-error"]).toBeFalsy();
    expect(applyStep?.env?.NEON_API_KEY).toBe("${{ secrets.NEON_API_KEY }}");
    expect(workflowSource).not.toContain("inputs.apply == true");
    expect(applyStep?.run).not.toContain("${{ inputs.apply }}");
    expect(applyStep?.run).not.toContain("${{ inputs.manifest_sha256 }}");
    expect(applyStep?.env?.MANIFEST_SHA256).toBe(
      "${{ inputs.manifest_sha256 }}",
    );
    expect(applyStep?.env?.APPLY_FLAG).toBe(
      "${{ steps.apply_flag.outputs.flag }}",
    );
    const flagStep = steps.find((step) => step.id === "apply_flag");
    expect(flagStep?.env?.APPLY_INPUT).toBe("${{ inputs.apply }}");
    expect(flagStep?.run).toContain('"${APPLY_INPUT}" = "true"');
    expect(firstJob(doc).environment).toBe("production-apply-homepage-ata");
  });

  it("uses serializable apply through the same transaction isolation as run()", async () => {
    const harness = createHarness();
    const isolation: unknown[] = [];
    const original = harness.database.$transaction.bind(harness.database);
    harness.database.$transaction = (async (fn, options) => {
      isolation.push(options);
      return original(fn, options);
    }) as HomepageSeedDatabase["$transaction"];

    const result = await executeApply({
      harness,
      argv: [`--manifest-sha256=${MANIFEST_DIGEST}`, "--apply"],
    });
    expect(result.code).toBe(0);
    expect(isolation).toEqual([
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ]);
  });
});

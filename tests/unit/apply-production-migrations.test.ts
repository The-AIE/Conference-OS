/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  DEFAULT_INSTALL,
  INSTALL_CHOICE_MISMATCH_MESSAGE,
  INSTALL_HOST_MISMATCH_MESSAGE,
  INSTALL_NOT_CHOICE_MESSAGE,
  INSTALL_ENV_VAR,
  MISSING_EXPECTED_HOST_MESSAGE,
  MISSING_SHADOW_DATABASE_URL_MESSAGE,
  PINNED_PREFIX_DIVERGED_MESSAGE,
  PINNED_SQL_MISMATCH_MESSAGE,
  PRESET_DATABASE_URL_REFUSED_MESSAGE,
  REHEARSAL_DATABASE_URL_REFUSED_MESSAGE,
  REHEARSAL_NOT_DISTINCT_MESSAGE,
  SHADOW_DATABASE_ENV_VAR,
  SHADOW_DATABASE_PROTECTED_HOST_MESSAGE,
  SHADOW_DATABASE_SAME_AS_TARGET_MESSAGE,
  UNKNOWN_CLI_ARGUMENT_MESSAGE,
  WORKFLOW_INSTALL_REQUIRED_MESSAGE,
  applyProductionMigrations,
  assertInstallInWorkflowContext,
  assertPinnedMigrationsAreTrustedPrefix,
  assertPresetDatabaseUrlMatchesMappedTarget,
  assertProductionDatabaseUrl,
  assertShadowDatabaseConfigured,
  assertWorkflowInstallChoicesMatchMap,
  assertCommittedWorkflowInstallChoices,
  assertInstallHasControlledApplyPath,
  databaseUrlHostFingerprint,
  dispatchTrustedCli,
  loadCanonicalProductionNeonTarget,
  loadInstallProductionNeonTarget,
  migrateDiffArgs,
  resolveInstallName,
  resolveProductionDatabaseUrl,
  stagePinnedMigrationSql,
} from "../../scripts/apply-production-migrations.mjs";
import { PRODUCTION_DATABASE_HOST_MARKER } from "../../scripts/protected-database-hosts.mjs";

const PROD_URL = `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const NONPROD_URL =
  "postgresql://u:p@ep-example-nonprod.us-east-1.aws.neon.tech/neondb?sslmode=require";
const ATA_PROD_HOST = "ep-misty-poetry-awxezivj";
const ATA_PROD_URL =
  `postgresql://u:p@${ATA_PROD_HOST}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const CANONICAL_INSTALL = DEFAULT_INSTALL;
const CANONICAL_EXPECTED_HOST = PRODUCTION_DATABASE_HOST_MARKER;
const SHADOW_OK_URL = "postgresql://shadow.example/db";

describe("apply-production-migrations (#1290)", () => {
  it("loads the canonical production Neon target from an injected install map", () => {
    const fsModule = {
      readFileSync: () =>
        JSON.stringify({
          defaultDatabaseName: "fixture-db",
          installs: {
            "conference-os-vercel": {
              neon: {
                production: {
                  projectId: "fixture-project",
                  branch: "prod",
                  endpointFingerprint: "ep-fixture-canonical",
                },
              },
            },
          },
        }),
    };
    const target = loadCanonicalProductionNeonTarget("fixture-map.json", fsModule);
    expect(target).toEqual({
      projectId: "fixture-project",
      branch: "prod",
      databaseName: "fixture-db",
    });
  });

  it("refuses an install map entry with no production endpoint fingerprint", () => {
    const fsModule = {
      readFileSync: () =>
        JSON.stringify({
          defaultDatabaseName: "fixture-db",
          installs: {
            "conference-os-vercel": {
              neon: { production: { projectId: "fixture-project", branch: "prod" } },
            },
          },
        }),
    };
    expect(() =>
      loadInstallProductionNeonTarget(
        "conference-os-vercel",
        "fixture-map.json",
        fsModule
      )
    ).toThrow(/endpointFingerprint/);
  });

  it("parses the committed install-database-map", () => {
    expect(() => loadCanonicalProductionNeonTarget()).not.toThrow();
    const canonical = loadInstallProductionNeonTarget(CANONICAL_INSTALL);
    const ata = loadInstallProductionNeonTarget("conference-os-ata");
    const demo = loadInstallProductionNeonTarget("conference-os-demo");
    expect(canonical.endpointFingerprint).toBe(PRODUCTION_DATABASE_HOST_MARKER);
    expect(ata.endpointFingerprint).toBe(ATA_PROD_HOST);
    expect(canonical.endpointFingerprint).not.toBe(ata.endpointFingerprint);
    expect(canonical.controlledApplyBranch).toBe("release");
    expect(ata.controlledApplyBranch).toBe("ata/release");
    expect(demo.controlledApplyBranch).toBe("release");
    expect(demo.pinBranch).toBeNull();
    expect(assertInstallHasControlledApplyPath(demo)).toBe(demo);
  });

  it("accepts only the named install's mapped host, not any protected host", () => {
    // Codex #1405 round-3 residual B: membership in the protected set
    // accepted a canonical secret mispointed at ATA.
    expect(
      assertProductionDatabaseUrl(PROD_URL, {
        expectedHost: CANONICAL_EXPECTED_HOST,
      })
    ).toContain(PRODUCTION_DATABASE_HOST_MARKER);
    expect(() =>
      assertProductionDatabaseUrl(ATA_PROD_URL, {
        expectedHost: CANONICAL_EXPECTED_HOST,
      })
    ).toThrow(INSTALL_HOST_MISMATCH_MESSAGE);
    expect(() =>
      assertProductionDatabaseUrl(NONPROD_URL, {
        expectedHost: CANONICAL_EXPECTED_HOST,
      })
    ).toThrow(INSTALL_HOST_MISMATCH_MESSAGE);
    expect(() => assertProductionDatabaseUrl(PROD_URL, {})).toThrow(
      MISSING_EXPECTED_HOST_MESSAGE
    );
    expect(() =>
      assertProductionDatabaseUrl("not-a-url", {
        expectedHost: CANONICAL_EXPECTED_HOST,
      })
    ).toThrow(/valid URL/);
  });

  it("refuses apply when the URL is a different install's protected host", async () => {
    // Codex #1405 round-4 residual B: expected host comes from the trusted
    // map for the named install, not a hand-supplied value and not the
    // resolved URL's own host (that comparison is a tautology).
    const mapped = loadInstallProductionNeonTarget(CANONICAL_INSTALL);
    expect(mapped.endpointFingerprint).toBe(PRODUCTION_DATABASE_HOST_MARKER);
    expect(mapped.endpointFingerprint).not.toBe(ATA_PROD_HOST);
    const runCommand = vi.fn();
    const rejection = await applyProductionMigrations({
      databaseUrl: ATA_PROD_URL,
      install: CANONICAL_INSTALL,
      runCommand,
      readDiff: async () => ({ stdout: "", stderr: "", code: 0 }),
    }).then(
      () => {
        throw new Error("expected mapped-host refusal");
      },
      (error: unknown) => error
    );
    expect(rejection).toBeInstanceOf(Error);
    const message = rejection instanceof Error ? rejection.message : String(rejection);
    expect(message).toContain(INSTALL_HOST_MISMATCH_MESSAGE);
    expect(message).toContain(`EXPECTED host ${mapped.endpointFingerprint}`);
    expect(message).toContain(`ACTUAL host ${ATA_PROD_HOST}`);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("prefers DATABASE_URL when resolving the production connection", async () => {
    const previous = process.env.DATABASE_URL;
    const previousActions = process.env.GITHUB_ACTIONS;
    process.env.DATABASE_URL = PROD_URL;
    delete process.env.GITHUB_ACTIONS;
    try {
      const mappedUrl = `postgresql://mapped:mappedpass@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
      const fetchImpl = vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/branches") && !url.includes("connection_uri")) {
          return {
            ok: true,
            json: async () => ({
              branches: [{ id: "br-prod", name: "main" }],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({ uri: mappedUrl }),
        };
      });
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        })
      ).resolves.toBe(PROD_URL);
      expect(fetchImpl).toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
    }
  });

  it("resolves via Neon API when DATABASE_URL is unset", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        const url = String(input);
        if (url.includes("/branches") && !url.includes("connection_uri")) {
          return {
            ok: true,
            json: async () => ({
              branches: [{ id: "br-prod", name: "main" }],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({ uri: PROD_URL }),
        };
      });
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
        })
      ).resolves.toBe(PROD_URL);
      expect(fetchImpl).toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("refuses apply against a non-production host before any command runs", async () => {
    const runCommand = vi.fn();
    const renameLedger = vi.fn(async () => []);
    await expect(
      applyProductionMigrations({
        databaseUrl: NONPROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff: async () => ({ stdout: "", stderr: "", code: 0 }),
        renameLedger,
      })
    ).rejects.toThrow(INSTALL_HOST_MISMATCH_MESSAGE);
    expect(runCommand).not.toHaveBeenCalled();
    expect(renameLedger).not.toHaveBeenCalled();
  });

  it("runs migrate deploy and verifies zero drift on a production host", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "Applied 0 migrations\n",
      stderr: "",
      code: 0,
    }));
    // Empty diff script = zero drift both before and after.
    const readDiff = vi.fn(async () => ({
      stdout: "",
      stderr: "",
      code: 0,
    }));

    await applyProductionMigrations({
      databaseUrl: PROD_URL,
      expectedHost: CANONICAL_EXPECTED_HOST,
      runCommand,
      readDiff,
      renameLedger: async () => [],
    });

    expect(runCommand).toHaveBeenCalled();
    const firstCall = runCommand.mock.calls[0] as unknown as [
      string,
      string[],
      string,
    ];
    expect(firstCall[1]).toEqual(["migrate", "deploy"]);
    expect(readDiff).toHaveBeenCalled();
  });

  it("renames the ledger after the host guard and before migrate diff and deploy", async () => {
    const order: string[] = [];
    const renameLedger = vi.fn(async (url: string) => {
      order.push(`rename:${url}`);
      return [];
    });
    const readDiff = vi.fn(async () => {
      order.push("diff");
      return { stdout: "", stderr: "", code: 0 };
    });
    const runCommand = vi.fn(async () => {
      order.push("deploy");
      return { stdout: "", stderr: "", code: 0 };
    });

    await applyProductionMigrations({
      databaseUrl: PROD_URL,
      expectedHost: CANONICAL_EXPECTED_HOST,
      runCommand,
      readDiff,
      renameLedger,
    });

    expect(renameLedger).toHaveBeenCalledTimes(1);
    expect(renameLedger).toHaveBeenCalledWith(PROD_URL);
    expect(order).toEqual([`rename:${PROD_URL}`, "diff", "deploy", "diff"]);
  });

  it("does not diff or deploy when the ledger rename fails closed", async () => {
    const runCommand = vi.fn();
    const readDiff = vi.fn();
    const renameLedger = vi.fn(async () => {
      throw new Error(
        'Refusing to rename _prisma_migrations row "old" to "new": both names are already recorded.'
      );
    });

    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        renameLedger,
      })
    ).rejects.toThrow(/both names are already recorded/);
    expect(readDiff).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("uses an injected runner for default drift checks and migrate deploy", async () => {
    const runCommand = vi.fn(
      async (_command: string, _args: string[], _databaseUrl: string) => ({
        stdout: "",
        stderr: "",
        code: 0,
      })
    );

    await applyProductionMigrations({
      databaseUrl: PROD_URL,
      expectedHost: CANONICAL_EXPECTED_HOST,
      runCommand,
      renameLedger: async () => [],
    });

    expect(runCommand).toHaveBeenCalledTimes(3);
    expect(runCommand.mock.calls.map((call) => call[1])).toEqual([
      [
        "migrate",
        "diff",
        "--from-config-datasource",
        "--to-schema",
        "prisma/schema.prisma",
        "--script",
      ],
      ["migrate", "deploy"],
      [
        "migrate",
        "diff",
        "--from-config-datasource",
        "--to-schema",
        "prisma/schema.prisma",
        "--script",
      ],
    ]);
  });

  it("rejects destructive committed migrations before running commands", async () => {
    const runCommand = vi.fn();
    const readDiff = vi.fn();
    const renameLedger = vi.fn(async () => []);
    const fsModule = {
      readdirSync: () => [{ name: "dangerous", isDirectory: () => true }],
      readFileSync: (filePath: string) =>
        filePath.endsWith("migration.sql") ? 'DROP TABLE "Registration";' : "[]",
    };

    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        renameLedger,
        fsModule: fsModule as never,
      })
    ).rejects.toThrow(/Refusing destructive SQL/);
    expect(readDiff).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    expect(renameLedger).not.toHaveBeenCalled();
  });

  it("rejects non-additive pre-apply drift without running migrate deploy", async () => {
    const runCommand = vi.fn();
    const readDiff = vi.fn(async () => ({
      stdout: 'ALTER TABLE "Registration" DROP COLUMN "email";',
      stderr: "",
      code: 0,
    }));

    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        renameLedger: async () => [],
      })
    ).rejects.toThrow(/Refusing non-additive or unknown schema drift/);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("rejects residual drift after migrate deploy exits successfully", async () => {
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "", code: 0 }));
    const readDiff = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "", stderr: "", code: 0 })
      .mockResolvedValueOnce({
        stdout: 'CREATE TABLE "Residual" ("id" TEXT PRIMARY KEY);',
        stderr: "",
        code: 0,
      });

    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        renameLedger: async () => [],
      })
    ).rejects.toThrow(/database still differs/);
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(readDiff).toHaveBeenCalledTimes(2);
  });
});

const FIXTURE_MAP = {
  defaultDatabaseName: "fixture-db",
  installs: {
    "conference-os-vercel": {
      pinBranch: "release",
      controlledApplyBranch: "release",
      neon: {
        production: {
          projectId: "fixture-project",
          branch: "prod",
          endpointFingerprint: "ep-fixture-canonical",
        },
      },
    },
    "conference-os-ata": {
      pinBranch: "ata/release",
      controlledApplyBranch: "ata/release",
      neon: {
        production: {
          projectId: "ata-project",
          branch: "main",
          endpointFingerprint: "ep-fixture-ata",
        },
      },
    },
    "conference-os-demo": {
      pinBranch: null,
      controlledApplyBranch: "release",
      neon: {
        production: {
          projectId: "demo-project",
          branch: "main",
          endpointFingerprint: "ep-fixture-demo",
        },
      },
    },
  },
};

function writeMigrationTree(
  root: string,
  migrations: Array<{ name: string; sql: string }>,
  lockContents = 'provider = "postgresql"\n'
) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "migration_lock.toml"), lockContents);
  for (const migration of migrations) {
    mkdirSync(join(root, migration.name), { recursive: true });
    writeFileSync(join(root, migration.name, "migration.sql"), migration.sql);
  }
}

describe("pinned migration prefix check (#1375)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function scratch(label: string) {
    const dir = mkdtempSync(join(tmpdir(), `cos-1375-${label}-`));
    dirs.push(dir);
    return dir;
  }

  it("accepts a pinned list that is an exact ordered prefix with identical bytes", () => {
    const pinned = join(scratch("ok-pin"), "migrations");
    const trusted = join(scratch("ok-trust"), "migrations");
    const shared = [
      { name: "20240101000000_a", sql: "SELECT 1;\n" },
      { name: "20240102000000_b", sql: "SELECT 2;\n" },
    ];
    writeMigrationTree(pinned, shared);
    writeMigrationTree(trusted, [
      ...shared,
      { name: "20240103000000_c", sql: "SELECT 3;\n" },
    ]);

    const result = assertPinnedMigrationsAreTrustedPrefix(pinned, trusted);
    expect(result.pinned).toEqual(["20240101000000_a", "20240102000000_b"]);
    expect(result.strictPrefix).toBe(true);
  });

  it("refuses when a shared migration's bytes differ", () => {
    const pinned = join(scratch("bytes-pin"), "migrations");
    const trusted = join(scratch("bytes-trust"), "migrations");
    writeMigrationTree(pinned, [
      { name: "20240101000000_a", sql: "SELECT 1;\n" },
      { name: "20240102000000_b", sql: "SELECT rewritten;\n" },
    ]);
    writeMigrationTree(trusted, [
      { name: "20240101000000_a", sql: "SELECT 1;\n" },
      { name: "20240102000000_b", sql: "SELECT 2;\n" },
    ]);

    expect(() =>
      assertPinnedMigrationsAreTrustedPrefix(pinned, trusted)
    ).toThrow(PINNED_SQL_MISMATCH_MESSAGE);
    expect(() =>
      assertPinnedMigrationsAreTrustedPrefix(pinned, trusted)
    ).toThrow(/20240102000000_b/);
  });

  it("refuses when the pinned list diverges mid-sequence", () => {
    const pinned = join(scratch("div-pin"), "migrations");
    const trusted = join(scratch("div-trust"), "migrations");
    writeMigrationTree(pinned, [
      { name: "20240101000000_a", sql: "SELECT 1;\n" },
      { name: "20240102000000_fork", sql: "SELECT 2;\n" },
    ]);
    writeMigrationTree(trusted, [
      { name: "20240101000000_a", sql: "SELECT 1;\n" },
      { name: "20240102000000_b", sql: "SELECT 2;\n" },
    ]);

    expect(() =>
      assertPinnedMigrationsAreTrustedPrefix(pinned, trusted)
    ).toThrow(PINNED_PREFIX_DIVERGED_MESSAGE);
    expect(() =>
      assertPinnedMigrationsAreTrustedPrefix(pinned, trusted)
    ).toThrow(/20240102000000_fork/);
  });
});

describe("install choice list lockstep (#1375)", () => {
  const workflowHeader = `
on:
  workflow_dispatch:
    inputs:
      install:
        description: which install
        type: choice
        required: true
        default: conference-os-vercel
        options:
`.trimStart();

  it("refuses when the install map has a key the workflow choice list lacks", () => {
    const workflow = `${workflowHeader}          - conference-os-vercel
          - conference-os-ata
      rehearsal_target:
        type: string
`;
    const map = JSON.stringify({
      installs: {
        "conference-os-vercel": {},
        "conference-os-ata": {},
        "conference-os-demo": {},
      },
    });
    expect(() =>
      assertWorkflowInstallChoicesMatchMap(workflow, map)
    ).toThrow(INSTALL_CHOICE_MISMATCH_MESSAGE);
    expect(() =>
      assertWorkflowInstallChoicesMatchMap(workflow, map)
    ).toThrow(/conference-os-demo/);
  });

  it("refuses when the workflow choice list has a key the map lacks", () => {
    const workflow = `${workflowHeader}          - conference-os-vercel
          - conference-os-ata
          - conference-os-extra
`;
    const map = JSON.stringify({
      installs: {
        "conference-os-vercel": {},
        "conference-os-ata": {},
      },
    });
    expect(() =>
      assertWorkflowInstallChoicesMatchMap(workflow, map)
    ).toThrow(INSTALL_CHOICE_MISMATCH_MESSAGE);
    expect(() =>
      assertWorkflowInstallChoicesMatchMap(workflow, map)
    ).toThrow(/conference-os-extra/);
  });

  it("refuses when install is not a type: choice input", () => {
    const workflow = `
on:
  workflow_dispatch:
    inputs:
      install:
        type: string
        options:
          - conference-os-vercel
`;
    const map = JSON.stringify({
      installs: { "conference-os-vercel": {} },
    });
    expect(() =>
      assertWorkflowInstallChoicesMatchMap(workflow, map)
    ).toThrow(INSTALL_NOT_CHOICE_MESSAGE);
  });

  it("accepts the committed workflow choice list and install map", () => {
    expect(() => assertCommittedWorkflowInstallChoices()).not.toThrow();
  });
});

describe("migration_lock.toml trusted ownership (#1375)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the trusted lock file and copies only pinned migration.sql", () => {
    const root = mkdtempSync(join(tmpdir(), "cos-1375-stage-"));
    dirs.push(root);
    const pinned = join(root, "pinned");
    const workspace = join(root, "workspace");
    writeMigrationTree(
      pinned,
      [{ name: "20240101000000_a", sql: "SELECT pinned;\n" }],
      'provider = "postgresql"\n# pinned lock must not win\n'
    );
    writeMigrationTree(
      workspace,
      [
        { name: "20240101000000_a", sql: "SELECT stale;\n" },
        { name: "20240102000000_trusted_only", sql: "SELECT extra;\n" },
      ],
      'provider = "postgresql"\n# trusted lock\n'
    );

    const result = stagePinnedMigrationSql({
      pinnedMigrationsDir: pinned,
      workspaceMigrationsDir: workspace,
    });

    expect(result.copied).toEqual(["20240101000000_a"]);
    expect(readFileSync(join(workspace, "migration_lock.toml"), "utf8")).toBe(
      'provider = "postgresql"\n# trusted lock\n'
    );
    expect(readFileSync(join(workspace, "20240101000000_a", "migration.sql"), "utf8")).toBe(
      "SELECT pinned;\n"
    );
    expect(() =>
      readFileSync(join(workspace, "20240102000000_trusted_only", "migration.sql"))
    ).toThrow();
  });
});

describe("rehearsal target resolution (#1375)", () => {
  const fsModule = {
    readFileSync: () => JSON.stringify(FIXTURE_MAP),
  };

  function branchFetch(branches: Array<{ id: string; name: string }>, uri = PROD_URL) {
    return vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/branches") && !url.includes("connection_uri")) {
        return { ok: true, json: async () => ({ branches }) };
      }
      return { ok: true, json: async () => ({ uri }) };
    });
  }

  it("resolves the same production URL and Neon calls when rehearsal target is absent", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const branches = [{ id: "br-prod", name: "prod" }];
      const fetchAbsent = branchFetch(branches);
      const fetchEmpty = branchFetch(branches);
      const fetchOmitted = branchFetch(branches);

      const absent = await resolveProductionDatabaseUrl({
        apiKey: "test-key",
        install: CANONICAL_INSTALL,
        fetchImpl: fetchAbsent as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
      });
      const empty = await resolveProductionDatabaseUrl({
        apiKey: "test-key",
        install: CANONICAL_INSTALL,
        fetchImpl: fetchEmpty as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
        rehearsalTarget: "",
      });
      const omitted = await resolveProductionDatabaseUrl({
        apiKey: "test-key",
        install: CANONICAL_INSTALL,
        fetchImpl: fetchOmitted as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
        rehearsalTarget: undefined,
      });

      expect(absent).toBe(PROD_URL);
      expect(empty).toBe(absent);
      expect(omitted).toBe(absent);

      const urlsOf = (impl: ReturnType<typeof branchFetch>) =>
        impl.mock.calls.map((call) => String(call[0]));
      expect(urlsOf(fetchEmpty)).toEqual(urlsOf(fetchAbsent));
      expect(urlsOf(fetchOmitted)).toEqual(urlsOf(fetchAbsent));
      expect(urlsOf(fetchAbsent).some((url) => url.includes("branch_id=br-prod"))).toBe(
        true
      );
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("refuses a rehearsal target that resolves to the production branch id", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const fetchImpl = branchFetch([
        { id: "br-prod", name: "prod" },
        { id: "br-prod", name: "rehearse-1375" },
      ]);
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "rehearse-1375",
        })
      ).rejects.toThrow(REHEARSAL_NOT_DISTINCT_MESSAGE);
      const connectionCalls = fetchImpl.mock.calls.filter((call) =>
        String(call[0]).includes("connection_uri")
      );
      expect(connectionCalls).toHaveLength(0);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("refuses a rehearsal target whose name is the configured production branch", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const fetchImpl = branchFetch([{ id: "br-prod", name: "prod" }]);
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "prod",
        })
      ).rejects.toThrow(REHEARSAL_NOT_DISTINCT_MESSAGE);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("resolves a distinct rehearsal branch id in the same project", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const rehearsalUrl = `postgresql://u:p@ep-rehearse-clone.us-east-1.aws.neon.tech/neondb?sslmode=require`;
    try {
      const fetchImpl = branchFetch(
        [
          { id: "br-prod", name: "prod" },
          { id: "br-rehearse", name: "rehearse-1375" },
        ],
        rehearsalUrl
      );
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "rehearse-1375",
        })
      ).resolves.toBe(rehearsalUrl);
      const uriCall = fetchImpl.mock.calls
        .map((call) => String(call[0]))
        .find((url) => url.includes("connection_uri"));
      expect(uriCall).toContain("branch_id=br-rehearse");
      expect(uriCall).not.toContain("branch_id=br-prod");
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("refuses DATABASE_URL when a rehearsal target is set", async () => {
    const previous = process.env.DATABASE_URL;
    const previousActions = process.env.GITHUB_ACTIONS;
    process.env.DATABASE_URL = PROD_URL;
    delete process.env.GITHUB_ACTIONS;
    try {
      const fetchImpl = vi.fn();
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "rehearse-1375",
        })
      ).rejects.toThrow(REHEARSAL_DATABASE_URL_REFUSED_MESSAGE);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
    }
  });

  it("still prefers DATABASE_URL for the canonical install when rehearsal is absent", async () => {
    const previous = process.env.DATABASE_URL;
    const previousActions = process.env.GITHUB_ACTIONS;
    process.env.DATABASE_URL = PROD_URL;
    delete process.env.GITHUB_ACTIONS;
    try {
      const fetchImpl = branchFetch(
        [{ id: "br-prod", name: "prod" }],
        PROD_URL
      );
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "",
        })
      ).resolves.toBe(PROD_URL);
      expect(fetchImpl).toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
    }
  });

  it("accepts DATABASE_URL when its host fingerprint matches the mapped Neon target", async () => {
    const previous = process.env.DATABASE_URL;
    const previousActions = process.env.GITHUB_ACTIONS;
    const presetUrl = `postgresql://preset:s3cret@${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
    const mappedUrl = `postgresql://mapped:otherpass@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
    process.env.DATABASE_URL = presetUrl;
    delete process.env.GITHUB_ACTIONS;
    try {
      const fetchImpl = branchFetch(
        [{ id: "br-prod", name: "prod" }],
        mappedUrl
      );
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          install: CANONICAL_INSTALL,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "",
        })
      ).resolves.toBe(presetUrl);
      expect(fetchImpl).toHaveBeenCalled();
      expect(
        assertPresetDatabaseUrlMatchesMappedTarget(presetUrl, mappedUrl)
      ).toEqual({
        expected: databaseUrlHostFingerprint(mappedUrl),
        actual: databaseUrlHostFingerprint(presetUrl),
      });
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
    }
  });

  it("refuses DATABASE_URL when its host fingerprint does not match the mapped Neon target", async () => {
    const previous = process.env.DATABASE_URL;
    const previousActions = process.env.GITHUB_ACTIONS;
    const presetUrl =
      "postgresql://preset:s3cret@ep-stale-rotated.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const mappedUrl = PROD_URL;
    process.env.DATABASE_URL = presetUrl;
    delete process.env.GITHUB_ACTIONS;
    try {
      const fetchImpl = branchFetch(
        [{ id: "br-prod", name: "prod" }],
        mappedUrl
      );
      const options = {
        apiKey: "test-key",
        install: CANONICAL_INSTALL,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
        rehearsalTarget: "",
      };
      await expect(resolveProductionDatabaseUrl(options)).rejects.toThrow(
        PRESET_DATABASE_URL_REFUSED_MESSAGE
      );
      await expect(resolveProductionDatabaseUrl(options)).rejects.toThrow(
        `EXPECTED host ${databaseUrlHostFingerprint(mappedUrl)} ACTUAL host ${databaseUrlHostFingerprint(presetUrl)}.`
      );
      const rejection = await resolveProductionDatabaseUrl(options).then(
        () => {
          throw new Error("expected mapped-target refusal");
        },
        (error: unknown) => error
      );
      expect(rejection).toBeInstanceOf(Error);
      const message = rejection instanceof Error ? rejection.message : String(rejection);
      expect(message).not.toContain("s3cret");
      expect(message).not.toContain("postgresql://");
      expect(message).not.toContain("preset:");
      expect(message).not.toContain(presetUrl);
      expect(message).not.toContain(mappedUrl);
      expect(fetchImpl).toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
    }
  });

  it("ignores ambient DATABASE_URL in workflow context and uses the trusted-map URI", async () => {
    // Codex #1405 round-3 residual B: a preset DATABASE_URL outranked the
    // trusted map for the canonical install, so a canonical secret
    // mispointed at the pinned install would apply to the pinned install.
    const mappedUrl = `postgresql://mapped:mappedpass@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
    const fetchImpl = branchFetch(
      [{ id: "br-prod", name: "prod" }],
      mappedUrl
    );
    await expect(
      resolveProductionDatabaseUrl({
        apiKey: "test-key",
        install: CANONICAL_INSTALL,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
        rehearsalTarget: "",
        env: {
          GITHUB_ACTIONS: "true",
          DATABASE_URL: ATA_PROD_URL,
        },
      })
    ).resolves.toBe(mappedUrl);
    expect(fetchImpl).toHaveBeenCalled();
  });
});

describe("trusted install targeting (#1375)", () => {
  const fsModule = {
    readFileSync: () => JSON.stringify(FIXTURE_MAP),
  };

  it("resolves ATA to a different Neon project and pin than canonical", () => {
    const canonical = loadInstallProductionNeonTarget(
      "conference-os-vercel",
      "fixture-map.json",
      fsModule as never
    );
    const ata = loadInstallProductionNeonTarget(
      "conference-os-ata",
      "fixture-map.json",
      fsModule as never
    );
    expect(ata.projectId).toBe("ata-project");
    expect(ata.pinBranch).toBe("ata/release");
    expect(ata.controlledApplyBranch).toBe("ata/release");
    expect(ata.projectId).not.toBe(canonical.projectId);
    expect(ata.pinBranch).not.toBe(canonical.pinBranch);
    expect(canonical.controlledApplyBranch).toBe("release");
    expect(canonical.endpointFingerprint).toBe("ep-fixture-canonical");
    expect(ata.endpointFingerprint).toBe("ep-fixture-ata");
    expect(ata.endpointFingerprint).not.toBe(canonical.endpointFingerprint);
  });

  it("allows demo's release-controlled apply without opting into pin promotion", () => {
    const demo = loadInstallProductionNeonTarget(
      "conference-os-demo",
      "fixture-map.json",
      fsModule as never
    );
    expect(demo.pinBranch).toBeNull();
    expect(demo.controlledApplyBranch).toBe("release");
    expect(assertInstallHasControlledApplyPath(demo)).toBe(demo);
  });

  it("refuses an install with no controlledApplyBranch", () => {
    const map = structuredClone(FIXTURE_MAP);
    delete (map.installs["conference-os-demo"] as Partial<
      typeof map.installs["conference-os-demo"]
    >).controlledApplyBranch;
    const demo = loadInstallProductionNeonTarget(
      "conference-os-demo",
      "fixture-map.json",
      { readFileSync: () => JSON.stringify(map) } as never
    );
    expect(() => assertInstallHasControlledApplyPath(demo)).toThrow(
      /no controlledApplyBranch/
    );
  });

  it("keeps loadCanonicalProductionNeonTarget on the original three-field shape", () => {
    const target = loadCanonicalProductionNeonTarget(
      "fixture-map.json",
      fsModule as never
    );
    expect(target).toEqual({
      projectId: "fixture-project",
      branch: "prod",
      databaseName: "fixture-db",
    });
    expect(target).not.toHaveProperty("pinBranch");
  });
});

describe("rehearsal apply host exception (#1375)", () => {
  it("applies to a Neon rehearsal host only when allowNonProductionHost is set", async () => {
    const rehearsalUrl =
      "postgresql://u:p@ep-rehearse-clone.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "",
      code: 0,
    }));
    const readDiff = vi.fn(async () => ({ stdout: "", stderr: "", code: 0 }));

    await expect(
      applyProductionMigrations({
        databaseUrl: rehearsalUrl,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
      })
    ).rejects.toThrow(INSTALL_HOST_MISMATCH_MESSAGE);
    expect(runCommand).not.toHaveBeenCalled();

    await applyProductionMigrations({
      databaseUrl: rehearsalUrl,
      runCommand,
      readDiff,
      allowNonProductionHost: true,
      renameLedger: async () => [],
    });
    expect(runCommand).toHaveBeenCalled();
    const firstCall = runCommand.mock.calls[0] as unknown as [
      string,
      string[],
      string,
    ];
    expect(firstCall[1]).toEqual(["migrate", "deploy"]);
  });
});

describe("dispatchTrustedCli refuse-unknown and required install (#1375)", () => {
  it("returns null only when argv has zero script arguments so main() can apply", () => {
    expect(
      dispatchTrustedCli(["node", "scripts/apply-production-migrations.mjs"])
    ).toBeNull();
  });

  it("throws naming an unrecognized argument instead of falling through to apply", () => {
    expect(() =>
      dispatchTrustedCli([
        "node",
        "scripts/apply-production-migrations.mjs",
        "--apply-now",
      ])
    ).toThrow(UNKNOWN_CLI_ARGUMENT_MESSAGE);
    expect(() =>
      dispatchTrustedCli([
        "node",
        "scripts/apply-production-migrations.mjs",
        "--apply-now",
      ])
    ).toThrow(/"--apply-now"/);
    expect(() =>
      dispatchTrustedCli([
        "node",
        "scripts/apply-production-migrations.mjs",
        "main",
      ])
    ).toThrow(/"main"/);
  });

  it("throws naming an extra token after a known command", () => {
    expect(() =>
      dispatchTrustedCli([
        "node",
        "scripts/apply-production-migrations.mjs",
        "--assert-install-choices",
        "--also-apply",
      ])
    ).toThrow(/"--also-apply"/);
  });

  it("throws when install is missing or blank in workflow context", () => {
    const previousActions = process.env.GITHUB_ACTIONS;
    const previousInstall = process.env[INSTALL_ENV_VAR];
    process.env.GITHUB_ACTIONS = "true";
    delete process.env[INSTALL_ENV_VAR];
    try {
      expect(() => assertInstallInWorkflowContext()).toThrow(
        WORKFLOW_INSTALL_REQUIRED_MESSAGE
      );
      expect(() =>
        dispatchTrustedCli([
          "node",
          "scripts/apply-production-migrations.mjs",
          "--resolve-install",
        ])
      ).toThrow(WORKFLOW_INSTALL_REQUIRED_MESSAGE);

      process.env[INSTALL_ENV_VAR] = "   ";
      expect(() => assertInstallInWorkflowContext()).toThrow(
        WORKFLOW_INSTALL_REQUIRED_MESSAGE
      );
      expect(() =>
        dispatchTrustedCli([
          "node",
          "scripts/apply-production-migrations.mjs",
          "--resolve-install",
        ])
      ).toThrow(WORKFLOW_INSTALL_REQUIRED_MESSAGE);
    } finally {
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
      if (previousInstall === undefined) delete process.env[INSTALL_ENV_VAR];
      else process.env[INSTALL_ENV_VAR] = previousInstall;
    }
  });

  it("refuses a missing install in every context, including outside GitHub Actions", () => {
    // Codex #1405 round-3 residual E: a no-argument run still defaulted to
    // canonical outside Actions, and this test locked that in. Missing
    // install always throws; the caller must name the install explicitly.
    const previousActions = process.env.GITHUB_ACTIONS;
    const previousInstall = process.env[INSTALL_ENV_VAR];
    delete process.env.GITHUB_ACTIONS;
    delete process.env[INSTALL_ENV_VAR];
    try {
      expect(() => resolveInstallName({})).toThrow(
        WORKFLOW_INSTALL_REQUIRED_MESSAGE
      );
      expect(() => assertInstallInWorkflowContext({})).toThrow(
        WORKFLOW_INSTALL_REQUIRED_MESSAGE
      );
      expect(WORKFLOW_INSTALL_REQUIRED_MESSAGE).not.toMatch(/workflow context/i);
    } finally {
      if (previousActions === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = previousActions;
      if (previousInstall === undefined) delete process.env[INSTALL_ENV_VAR];
      else process.env[INSTALL_ENV_VAR] = previousInstall;
    }
  });
});

describe("strict-prefix --to-migrations pre-apply check (#1375)", () => {
  it("constructs prisma migrate diff --to-migrations args without invoking prisma", () => {
    expect(migrateDiffArgs("migrations")).toEqual([
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-migrations",
      "prisma/migrations",
      "--script",
    ]);
    expect(migrateDiffArgs("schema")).toEqual([
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-schema",
      "prisma/schema.prisma",
      "--script",
    ]);
  });

  it("refuses the --to-migrations pre-apply check when SHADOW_DATABASE_URL is absent (does not invoke prisma migrate diff)", async () => {
    const runCommand = vi.fn();
    const readDiff = vi.fn();
    const renameLedger = vi.fn(async () => []);
    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        renameLedger,
        driftTarget: "migrations",
        env: {},
      })
    ).rejects.toThrow(MISSING_SHADOW_DATABASE_URL_MESSAGE);
    expect(renameLedger).not.toHaveBeenCalled();
    expect(() => assertShadowDatabaseConfigured({})).toThrow(
      SHADOW_DATABASE_ENV_VAR
    );
    expect(runCommand).not.toHaveBeenCalled();
    expect(readDiff).not.toHaveBeenCalled();
  });

  it("refuses a shadow URL whose host and database match the apply target", async () => {
    // Codex #1405 round-3 residual C: presence-only let a same-as-target
    // shadow through, so Prisma would run untested DDL on production.
    const runCommand = vi.fn();
    const readDiff = vi.fn();
    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        driftTarget: "migrations",
        env: { [SHADOW_DATABASE_ENV_VAR]: PROD_URL },
      })
    ).rejects.toThrow(SHADOW_DATABASE_SAME_AS_TARGET_MESSAGE);
    expect(() =>
      assertShadowDatabaseConfigured(
        { [SHADOW_DATABASE_ENV_VAR]: PROD_URL },
        PROD_URL
      )
    ).toThrow(SHADOW_DATABASE_SAME_AS_TARGET_MESSAGE);
    expect(runCommand).not.toHaveBeenCalled();
    expect(readDiff).not.toHaveBeenCalled();
  });

  it("refuses a shadow URL whose host is a protected production host", async () => {
    // Codex #1405 round-3 residual C: a shadow on the pinned install while applying
    // canonical is a distinct database name/host pair but still production.
    const runCommand = vi.fn();
    const readDiff = vi.fn();
    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        expectedHost: CANONICAL_EXPECTED_HOST,
        runCommand,
        readDiff,
        driftTarget: "migrations",
        env: { [SHADOW_DATABASE_ENV_VAR]: ATA_PROD_URL },
      })
    ).rejects.toThrow(SHADOW_DATABASE_PROTECTED_HOST_MESSAGE);
    expect(() =>
      assertShadowDatabaseConfigured(
        { [SHADOW_DATABASE_ENV_VAR]: ATA_PROD_URL },
        PROD_URL
      )
    ).toThrow(SHADOW_DATABASE_PROTECTED_HOST_MESSAGE);
    expect(runCommand).not.toHaveBeenCalled();
    expect(readDiff).not.toHaveBeenCalled();
  });

  it("uses injected runner --to-migrations args when SHADOW_DATABASE_URL is set (does not run a real prisma migrate diff)", async () => {
    const runCommand = vi.fn(
      async (_command: string, _args: string[], _databaseUrl: string) => ({
        stdout: "",
        stderr: "",
        code: 0,
      })
    );

    await applyProductionMigrations({
      databaseUrl: PROD_URL,
      expectedHost: CANONICAL_EXPECTED_HOST,
      runCommand,
      driftTarget: "migrations",
      env: { [SHADOW_DATABASE_ENV_VAR]: SHADOW_OK_URL },
      renameLedger: async () => [],
    });

    expect(runCommand).toHaveBeenCalledTimes(3);
    expect(runCommand.mock.calls.map((call) => call[1])).toEqual([
      migrateDiffArgs("migrations"),
      ["migrate", "deploy"],
      migrateDiffArgs("migrations"),
    ]);
  });

  it("prisma migrate diff help lists --to-migrations (real CLI help, no database)", () => {
    const result = spawnSync(
      process.execPath,
      [
        join(process.cwd(), "node_modules", "prisma", "build", "index.js"),
        "migrate",
        "diff",
        "-h",
      ],
      {
        encoding: "utf8",
        timeout: 30_000,
      }
    );
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    expect(result.status).toBe(0);
    expect(output).toMatch(/--to-migrations/);
  });

  it("prisma.config.ts maps SHADOW_DATABASE_URL onto datasource.shadowDatabaseUrl", () => {
    const source = readFileSync(
      join(process.cwd(), "prisma.config.ts"),
      "utf8"
    );
    expect(source).toContain("shadowDatabaseUrl");
    expect(source).toContain("SHADOW_DATABASE_URL");
  });
});

describe("production-migrate workflow pins the dispatched SHA (#1375)", () => {
  const workflow = readFileSync(
    join(process.cwd(), ".github", "workflows", "production-migrate.yml"),
    "utf8"
  );

  it("requires github.ref_type == branch and github.ref == refs/heads/main before any other step", () => {
    expect(workflow).toMatch(/github\.ref_type/);
    expect(workflow).toMatch(/refs\/heads\/main/);
    const requireIndex = workflow.indexOf(
      "Require dispatch from refs/heads/main"
    );
    const checkoutIndex = workflow.indexOf("Check out the dispatched SHA");
    expect(requireIndex).toBeGreaterThan(0);
    expect(checkoutIndex).toBeGreaterThan(requireIndex);
  });

  it("checks out github.sha and asserts HEAD equals that SHA", () => {
    expect(workflow).toMatch(/ref:\s*\$\{\{\s*github\.sha\s*\}\}/);
    expect(workflow).toContain('git rev-parse HEAD');
    expect(workflow).toContain("${{ github.sha }}");
    expect(workflow).toContain("Assert checkout is the dispatched SHA");
    expect(workflow).not.toMatch(
      /Check out trusted default branch[\s\S]*ref:\s*\$\{\{\s*github\.event\.repository\.default_branch/
    );
  });

  it("requires payload_sha, checks out that SHA, and asserts HEAD equals the input", () => {
    // Codex #1405 round-3 residual D: checking out the pin branch and
    // asserting HEAD against the tracking ref the same fetch created was
    // tautological; a rerun resolved a moving tip.
    expect(workflow).toMatch(/payload_sha:/);
    expect(workflow).toMatch(
      /payload_sha:[\s\S]*?required:\s*true/
    );
    expect(workflow).toMatch(/ref:\s*\$\{\{\s*inputs\.payload_sha\s*\}\}/);
    expect(workflow).toContain("git -C pinned-payload rev-parse HEAD");
    expect(workflow).toContain("payload_sha must be a full 40-character hex");
    expect(workflow).not.toMatch(
      /ref:\s*\$\{\{\s*steps\.apply_source\.outputs\.branch\s*\}\}/
    );
    expect(workflow).not.toContain(
      'ORIGIN_REF="refs/remotes/origin/${PIN_BRANCH}"'
    );
  });

  it("does not inject PRODUCTION_DATABASE_URL into the apply step", () => {
    expect(workflow).not.toMatch(
      /DATABASE_URL:\s*\$\{\{\s*inputs\.rehearsal_target/
    );
    expect(workflow).toContain("Ambient DATABASE_URL is ignored");
  });
});

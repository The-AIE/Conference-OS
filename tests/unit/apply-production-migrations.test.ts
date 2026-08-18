/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INSTALL_CHOICE_MISMATCH_MESSAGE,
  INSTALL_NOT_CHOICE_MESSAGE,
  PINNED_PREFIX_DIVERGED_MESSAGE,
  PINNED_SQL_MISMATCH_MESSAGE,
  REHEARSAL_DATABASE_URL_REFUSED_MESSAGE,
  REHEARSAL_NOT_DISTINCT_MESSAGE,
  applyProductionMigrations,
  assertPinnedMigrationsAreTrustedPrefix,
  assertProductionDatabaseUrl,
  assertWorkflowInstallChoicesMatchMap,
  assertCommittedWorkflowInstallChoices,
  assertInstallHasControlledApplyPath,
  loadCanonicalProductionNeonTarget,
  loadInstallProductionNeonTarget,
  resolveProductionDatabaseUrl,
  stagePinnedMigrationSql,
} from "../../scripts/apply-production-migrations.mjs";
import { PRODUCTION_DATABASE_HOST_MARKER } from "../../scripts/protected-database-hosts.mjs";

const PROD_URL = `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const NONPROD_URL =
  "postgresql://u:p@ep-example-nonprod.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("apply-production-migrations (#1290)", () => {
  it("loads the canonical production Neon target from an injected install map", () => {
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
    const target = loadCanonicalProductionNeonTarget("fixture-map.json", fsModule);
    expect(target).toEqual({
      projectId: "fixture-project",
      branch: "prod",
      databaseName: "fixture-db",
    });
  });

  it("parses the committed install-database-map", () => {
    expect(() => loadCanonicalProductionNeonTarget()).not.toThrow();
  });

  it("accepts only protected production hosts", () => {
    expect(assertProductionDatabaseUrl(PROD_URL)).toContain(
      PRODUCTION_DATABASE_HOST_MARKER
    );
    expect(() => assertProductionDatabaseUrl(NONPROD_URL)).toThrow(
      /non-production host/
    );
    expect(() => assertProductionDatabaseUrl("not-a-url")).toThrow(/valid URL/);
  });

  it("prefers DATABASE_URL when resolving the production connection", async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = PROD_URL;
    try {
      await expect(resolveProductionDatabaseUrl()).resolves.toBe(PROD_URL);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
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
    await expect(
      applyProductionMigrations({
        databaseUrl: NONPROD_URL,
        runCommand,
        readDiff: async () => ({ stdout: "", stderr: "", code: 0 }),
      })
    ).rejects.toThrow(/non-production host/);
    expect(runCommand).not.toHaveBeenCalled();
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
      runCommand,
      readDiff,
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
      runCommand,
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
    const fsModule = {
      readdirSync: () => [{ name: "dangerous", isDirectory: () => true }],
      readFileSync: (filePath: string) =>
        filePath.endsWith("migration.sql") ? 'DROP TABLE "Registration";' : "[]",
    };

    await expect(
      applyProductionMigrations({
        databaseUrl: PROD_URL,
        runCommand,
        readDiff,
        fsModule: fsModule as never,
      })
    ).rejects.toThrow(/Refusing destructive SQL/);
    expect(readDiff).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("rejects non-additive pre-apply drift without running migrate deploy", async () => {
    const runCommand = vi.fn();
    const readDiff = vi.fn(async () => ({
      stdout: 'ALTER TABLE "Registration" DROP COLUMN "email";',
      stderr: "",
      code: 0,
    }));

    await expect(
      applyProductionMigrations({ databaseUrl: PROD_URL, runCommand, readDiff })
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
      applyProductionMigrations({ databaseUrl: PROD_URL, runCommand, readDiff })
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
      neon: { production: { projectId: "fixture-project", branch: "prod" } },
    },
    "conference-os-ata": {
      pinBranch: "ata/release",
      neon: { production: { projectId: "ata-project", branch: "main" } },
    },
    "conference-os-demo": {
      pinBranch: null,
      neon: { production: { projectId: "demo-project", branch: "main" } },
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
        fetchImpl: fetchAbsent as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
      });
      const empty = await resolveProductionDatabaseUrl({
        apiKey: "test-key",
        fetchImpl: fetchEmpty as unknown as typeof fetch,
        fsModule: fsModule as never,
        mapPath: "fixture-map.json",
        rehearsalTarget: "",
      });
      const omitted = await resolveProductionDatabaseUrl({
        apiKey: "test-key",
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
    process.env.DATABASE_URL = PROD_URL;
    try {
      const fetchImpl = vi.fn();
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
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
    }
  });

  it("still prefers DATABASE_URL for the canonical install when rehearsal is absent", async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = PROD_URL;
    try {
      const fetchImpl = vi.fn();
      await expect(
        resolveProductionDatabaseUrl({
          apiKey: "test-key",
          fetchImpl: fetchImpl as unknown as typeof fetch,
          fsModule: fsModule as never,
          mapPath: "fixture-map.json",
          rehearsalTarget: "",
        })
      ).resolves.toBe(PROD_URL);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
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
    expect(ata.projectId).not.toBe(canonical.projectId);
    expect(ata.pinBranch).not.toBe(canonical.pinBranch);
  });

  it("refuses an install with no pinBranch", () => {
    const demo = loadInstallProductionNeonTarget(
      "conference-os-demo",
      "fixture-map.json",
      fsModule as never
    );
    expect(() => assertInstallHasControlledApplyPath(demo)).toThrow(/no pinBranch/);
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
        runCommand,
        readDiff,
      })
    ).rejects.toThrow(/non-production host/);
    expect(runCommand).not.toHaveBeenCalled();

    await applyProductionMigrations({
      databaseUrl: rehearsalUrl,
      runCommand,
      readDiff,
      allowNonProductionHost: true,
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

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it, vi } from "vitest";
import {
  applyProductionMigrations,
  assertProductionDatabaseUrl,
  loadCanonicalProductionNeonTarget,
  resolveProductionDatabaseUrl,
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

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it, vi } from "vitest";
import { globSync } from "node:fs";
import baseConfig from "../../vitest.config";
import integrationConfig from "../../vitest.integration.config";
import {
  integrationStrictReporterPlugin,
  type IntegrationStrictPluginContext,
} from "../helpers/integration-strict-reporter";

type InstalledPlugin = {
  name?: string;
  configureVitest?: (context: IntegrationStrictPluginContext) => void;
};

describe("vitest integration config", () => {
  it("reuses the unit alias and env objects and overrides include", () => {
    expect(integrationConfig.resolve).toBe(baseConfig.resolve);
    expect(integrationConfig.test?.env).toBe(baseConfig.test?.env);
    expect(integrationConfig.test?.environment).toBe("node");
    expect(integrationConfig.test?.fileParallelism).toBe(false);
    expect(integrationConfig.test?.passWithNoTests).toBe(false);
    expect(integrationConfig.test?.include).toEqual([
      "tests/integration/**/*.{test,integration}.ts",
    ]);
    expect(integrationConfig.test?.include).not.toEqual(baseConfig.test?.include);
    const includeText = JSON.stringify(integrationConfig.test?.include);
    expect(includeText).not.toContain("tests/unit");
    expect(includeText).not.toContain("tests/spec");
  });

  it("collects the seven-writer PostgreSQL proof in the mandatory integration lane", () => {
    const files = globSync(integrationConfig.test!.include!, { exclude: integrationConfig.test!.exclude });
    expect(files).toContain("tests/integration/mcp-write-receipts-postgres.test.ts");
  });

  it.each(["skipped", "pending"])("rejects a silently %s seven-writer proof even with other passing integration tests", state => {
    const plugins = integrationConfig.plugins as InstalledPlugin[];
    const reporters: unknown[] = [["verbose", {}]];
    plugins[0].configureVitest!({ vitest: { config: { reporters } } });
    const reporter = reporters[1] as { onTestRunEnd: (modules: unknown[]) => void };
    const exitCode = process.exitCode;
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(() => reporter.onTestRunEnd([{ children: { allTests: () => [
        { fullName: "another integration proof", options: { mode: "run" }, result: () => ({ state: "passed" }) },
        { fullName: "Seven published MCP writers resolve to PostgreSQL audits (#224)", options: { mode: "run" }, result: () => ({ state }) },
      ] } }])).toThrow(`integration run failed:`);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = exitCode;
      stdout.mockRestore(); stderr.mockRestore();
    }
  });

  it("excludes the volunteer proof scripts that exit on import", () => {
    const exclude = integrationConfig.test?.exclude ?? [];
    expect(exclude).toContain("tests/integration/volunteer-privacy.integration.ts");
    expect(exclude).toContain("tests/integration/volunteer-program.integration.ts");
    expect(exclude).toContain("tests/integration/volunteer-purge.integration.ts");
  });

  it("installs the strict reporter plugin that survives a CLI reporter override", () => {
    const plugins = integrationConfig.plugins as InstalledPlugin[] | undefined;
    expect(Array.isArray(plugins)).toBe(true);
    const plugin = plugins?.[0];
    expect(plugin?.name).toBe(integrationStrictReporterPlugin().name);
    expect(typeof plugin?.configureVitest).toBe("function");
    const reporters: unknown[] = [["verbose", {}]];
    if (!plugin?.configureVitest) {
      throw new Error("integration config is missing configureVitest");
    }
    plugin.configureVitest({ vitest: { config: { reporters } } });
    expect(reporters).toHaveLength(2);
    const injected = reporters[1] as {
      onTestRunEnd: (modules: unknown[]) => void;
    };
    expect(() => injected.onTestRunEnd([])).toThrow(/collected=0/);
  });
});

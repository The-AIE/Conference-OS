/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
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

  it("excludes the data-subject proof scripts that exit on import", () => {
    const exclude = integrationConfig.test?.exclude ?? [];
    expect(exclude).toContain("tests/integration/data-subject-coverage.integration.ts");
    expect(exclude).toContain("tests/integration/data-subject-erasure.integration.ts");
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

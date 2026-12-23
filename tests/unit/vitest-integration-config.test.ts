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

describe("dispute proof CLI selectors", () => {
  const history = "tests/integration/invoice-dispute-history.integration.ts";
  const capture = "tests/integration/invoice-capture-index.integration.ts";
  const root = process.cwd();
  const vitestArgv = ["/usr/local/bin/node", `${root}/node_modules/vitest/vitest.mjs`, "run"];

  it.each([
    ["exact relative path", history],
    ["./-prefixed path", `./${history}`],
    ["absolute path", `${root}/${history}`],
    ["file:line selector", `${history}:665`],
    ["./-prefixed file:line selector", `./${history}:665`],
    ["partial selector", "invoice-dispute-history"],
    ["partial path selector", "integration/invoice-dispute-history.integration"],
  ])("keeps the requested proof collected for a %s", async (_label, selector) => {
    const { disputeProofExclusions } = await import("../../vitest.integration.config");
    const excluded = disputeProofExclusions([...vitestArgv, "--config", "vitest.integration.config.ts", selector, "--maxWorkers=2"], root);
    expect(excluded).not.toContain(history);
    expect(excluded).toContain(capture);
  });

  it("recognizes backslash-separated selectors on Windows", async () => {
    const { cliSelectorMatches, disputeProofExclusions } = await import("../../vitest.integration.config");
    expect(cliSelectorMatches(history.replaceAll("/", "\\"), history, root)).toBe(true);
    expect(cliSelectorMatches(`.\\${history.replaceAll("/", "\\")}:12`, history, root)).toBe(true);
    // The default exclusion path still honors POSIX selectors on this platform.
    expect(disputeProofExclusions([`./${capture}`], root)).not.toContain(capture);
  });

  it("matches Windows relative paths that node:path returns with backslashes", async () => {
    const { cliSelectorMatches } = await import("../../vitest.integration.config");
    const { win32 } = await import("node:path");
    const winRoot = "C:\\repo";
    // Simulate Windows semantics: relative() yields backslash-separated paths.
    const relativeFile = win32.relative(winRoot, win32.resolve(winRoot, history));
    expect(relativeFile).toContain("\\");
    expect(cliSelectorMatches("tests/integration/", history, winRoot)).toBe(true);
    expect(cliSelectorMatches("tests\\integration\\", history, winRoot)).toBe(true);
    expect(cliSelectorMatches("tests/integration/", capture, winRoot)).toBe(true);
  });

  it("includes a trailing-directory selector under Windows path separators and excludes an unselected proof", async () => {
    const { cliSelectorMatches, disputeProofExclusions } = await import("../../vitest.integration.config");
    const { win32 } = await import("node:path");
    const winRoot = "C:\\repo";
    const directory = ".\\tests\\integration\\";
    const relativeFile = win32.relative(winRoot, win32.resolve(winRoot, history));
    const relativeFilter = `${win32.relative(winRoot, win32.resolve(winRoot, directory.replaceAll("\\", "/")))}/`;
    expect(relativeFile).toContain("\\");
    expect(relativeFilter).toBe("tests\\integration/");
    // A raw compare misses: Windows relative() keeps a backslash before the appended slash.
    expect(relativeFile.includes(relativeFilter)).toBe(false);
    expect(relativeFile.includes(directory.replaceAll("\\", "/"))).toBe(false);
    expect(cliSelectorMatches(directory, history, winRoot, "win32")).toBe(true);
    expect(cliSelectorMatches(directory, capture, winRoot, "win32")).toBe(true);
    expect(cliSelectorMatches(".\\tests\\unit\\", history, winRoot, "win32")).toBe(false);
    expect(cliSelectorMatches("C:\\repo\\tests\\integration\\", history, winRoot, "win32")).toBe(true);
    expect(cliSelectorMatches("C:\\repo\\tests\\unit\\", history, winRoot, "win32")).toBe(false);
    expect(disputeProofExclusions([".\\tests\\unit\\"], winRoot, "win32")).toEqual([history, capture]);
    const selected = disputeProofExclusions([directory], winRoot, "win32");
    expect(selected).not.toContain(history);
    expect(selected).not.toContain(capture);
    const one = disputeProofExclusions([history.replaceAll("/", "\\")], winRoot, "win32");
    expect(one).not.toContain(history);
    expect(one).toContain(capture);
  });

  it("keeps both proofs excluded for option values such as --root .", async () => {
    const { disputeProofExclusions, positionalFilters } = await import("../../vitest.integration.config");
    const broad = [...vitestArgv, "--config", "vitest.integration.config.ts", "--root", ".", "--reporter", "verbose"];
    expect(positionalFilters(broad)).toEqual([]);
    expect(disputeProofExclusions(broad, root)).toEqual([history, capture]);
    expect(positionalFilters([...broad, history])).toEqual([history]);
    expect(disputeProofExclusions([...broad, history], root)).toEqual([capture]);
    expect(disputeProofExclusions([...vitestArgv, "--root=.", `--dir`, "."], root)).toEqual([history, capture]);
  });

  it("keeps both proofs excluded for short option values such as -r .", async () => {
    const { disputeProofExclusions, positionalFilters } = await import("../../vitest.integration.config");
    for (const short of ["-r", "-c", "-p", "-t"]) {
      const broad = [...vitestArgv, "--config", "vitest.integration.config.ts", short, "."];
      expect(positionalFilters(broad), short).toEqual([]);
      expect(disputeProofExclusions(broad, root), short).toEqual([history, capture]);
      // An explicit proof selector after a short option value still selects that proof.
      expect(positionalFilters([...broad, history]), short).toEqual([history]);
      expect(disputeProofExclusions([...broad, history], root), short).toEqual([capture]);
    }
  });

  it("treats negated options such as --no-browser as booleans, not value options", async () => {
    const { disputeProofExclusions, positionalFilters } = await import("../../vitest.integration.config");
    for (const negated of ["--no-browser", "-no-browser"]) {
      const broad = [...vitestArgv, "--config", "vitest.integration.config.ts", negated];
      expect(positionalFilters(broad), negated).toEqual([]);
      expect(disputeProofExclusions(broad, root), negated).toEqual([history, capture]);
      // A proof selector after a negated option is still a positional filter.
      expect(positionalFilters([...broad, history]), negated).toEqual([history]);
      expect(disputeProofExclusions([...broad, history], root), negated).toEqual([capture]);
    }
  });

  it("still excludes both proofs from unselected broad collection", async () => {
    const { disputeProofExclusions } = await import("../../vitest.integration.config");
    const broad = [...vitestArgv, "--config", "vitest.integration.config.ts", "--reporter=verbose", "--maxWorkers=2"];
    expect(disputeProofExclusions(broad, root)).toEqual([history, capture]);
    expect(disputeProofExclusions([...broad, "tests/integration/invoice-refunds.integration.ts"], root)).toEqual([history, capture]);
  });
});

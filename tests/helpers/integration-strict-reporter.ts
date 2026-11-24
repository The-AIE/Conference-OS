/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Fail the integration Vitest run when it collects nothing or reports a
 * skipped, todo, or pending test. Vitest's CLI `--reporter` flag replaces
 * config reporters, so the integration config injects this reporter from
 * `configureVitest` after that replacement.
 */

const ATTACHED = Symbol.for("conference-os.integration-strict-reporter");

export type IntegrationTestState = "passed" | "failed" | "skipped" | "pending";

export type IntegrationTestMode = "run" | "only" | "skip" | "todo";

export type IntegrationTestView = {
  fullName: string;
  mode: IntegrationTestMode;
  state: IntegrationTestState;
};

export type IntegrationRunCounts = {
  collected: number;
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  pending: number;
};

type ResultLike = { state: string };

type TestLike = {
  fullName: string;
  options: { mode: string };
  result: () => ResultLike;
};

type ModuleLike = {
  children: {
    allTests: () => Iterable<TestLike>;
  };
};

const STATES = new Set<IntegrationTestState>([
  "passed",
  "failed",
  "skipped",
  "pending",
]);

const MODES = new Set<IntegrationTestMode>(["run", "only", "skip", "todo"]);

export function formatIntegrationCounts(counts: IntegrationRunCounts): string {
  return (
    `integration-counts collected=${counts.collected}` +
    ` passed=${counts.passed} failed=${counts.failed}` +
    ` skipped=${counts.skipped} todo=${counts.todo} pending=${counts.pending}`
  );
}

/**
 * Null when the run collected at least one test and none were skipped,
 * todo, or pending. Failed tests are left to Vitest's own exit code.
 * Anything that cannot be classified throws.
 */
export function integrationRunFailure(counts: IntegrationRunCounts): string | null {
  if (
    counts.collected === 0 ||
    counts.skipped > 0 ||
    counts.todo > 0 ||
    counts.pending > 0
  ) {
    return `integration run failed: ${formatIntegrationCounts(counts)}`;
  }
  return null;
}

export function countIntegrationTests(
  tests: readonly IntegrationTestView[],
): IntegrationRunCounts {
  const counts: IntegrationRunCounts = {
    collected: tests.length,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
    pending: 0,
  };
  for (const test of tests) {
    if (test.mode === "todo") counts.todo += 1;
    else if (test.mode === "skip" || test.state === "skipped") counts.skipped += 1;
    else if (test.state === "pending") counts.pending += 1;
    else if (test.state === "passed") counts.passed += 1;
    else if (test.state === "failed") counts.failed += 1;
    else {
      throw new Error(
        `integration run failed: unknown test state ${JSON.stringify(test.state)} for ${test.fullName}`,
      );
    }
  }
  return counts;
}

export function viewsFromModules(modules: readonly ModuleLike[]): IntegrationTestView[] {
  const views: IntegrationTestView[] = [];
  for (const testModule of modules) {
    let tests: Iterable<TestLike>;
    try {
      tests = testModule.children.allTests();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `integration run failed: cannot list tests in a module: ${detail}`,
      );
    }
    for (const test of tests) {
      views.push(viewFromTest(test));
    }
  }
  return views;
}

function viewFromTest(testCase: TestLike): IntegrationTestView {
  if (typeof testCase.fullName !== "string" || testCase.fullName.length === 0) {
    throw new Error("integration run failed: a collected test has no fullName");
  }
  const mode = testCase.options?.mode;
  if (!MODES.has(mode as IntegrationTestMode)) {
    throw new Error(
      `integration run failed: unknown test mode ${JSON.stringify(mode)} for ${testCase.fullName}`,
    );
  }
  let result: ResultLike;
  try {
    result = testCase.result();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `integration run failed: cannot read result for ${testCase.fullName}: ${detail}`,
    );
  }
  if (!STATES.has(result?.state as IntegrationTestState)) {
    throw new Error(
      `integration run failed: unknown test state ${JSON.stringify(result?.state)} for ${testCase.fullName}`,
    );
  }
  return {
    fullName: testCase.fullName,
    mode: mode as IntegrationTestMode,
    state: result.state as IntegrationTestState,
  };
}

export function enforceIntegrationRun(
  testModules: readonly ModuleLike[] | undefined,
): IntegrationRunCounts {
  if (!testModules) {
    const failure = "integration run failed: test modules were not reported";
    process.stderr.write(`${failure}\n`);
    process.exitCode = 1;
    throw new Error(failure);
  }
  const views = viewsFromModules(testModules);
  const counts = countIntegrationTests(views);
  process.stdout.write(`${formatIntegrationCounts(counts)}\n`);
  for (const view of views) {
    if (view.state === "passed" && view.mode !== "todo" && view.mode !== "skip") {
      process.stdout.write(`integration-passed: ${view.fullName}\n`);
    }
  }
  const failure = integrationRunFailure(counts);
  if (failure) {
    process.stderr.write(`${failure}\n`);
    process.exitCode = 1;
    throw new Error(failure);
  }
  return counts;
}

type ReporterList = unknown[] & { [ATTACHED]?: true };

/**
 * Append the strict reporter once. Throws when reporters were not resolved
 * to an array: a missing gate must not look like a pass.
 */
export function attachIntegrationStrictReporter(reporters: unknown): void {
  if (!Array.isArray(reporters)) {
    throw new Error(
      "integration strict reporter: resolved reporters is not an array; refusing to run without the skip gate",
    );
  }
  const list = reporters as ReporterList;
  if (list[ATTACHED]) return;
  Object.defineProperty(list, ATTACHED, { value: true });
  list.push({
    onTestRunEnd(testModules: readonly ModuleLike[] | undefined) {
      enforceIntegrationRun(testModules);
    },
  });
}

export type IntegrationStrictPluginContext = {
  vitest: { config: { reporters?: unknown } };
};

export function integrationStrictReporterPlugin(): {
  name: string;
  configureVitest: (context: IntegrationStrictPluginContext) => void;
} {
  return {
    name: "conference-os-integration-strict-reporter",
    configureVitest(context) {
      attachIntegrationStrictReporter(context.vitest.config.reporters);
    },
  };
}

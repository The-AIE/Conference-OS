/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  attachIntegrationStrictReporter,
  countIntegrationTests,
  enforceIntegrationRun,
  integrationRunFailure,
  integrationStrictReporterPlugin,
} from "../helpers/integration-strict-reporter";
import type { IntegrationTestView } from "../helpers/integration-strict-reporter";

function view(
  fullName: string,
  state: IntegrationTestView["state"],
  mode: IntegrationTestView["mode"] = "run",
): IntegrationTestView {
  return { fullName, state, mode };
}

function moduleOf(
  tests: ReadonlyArray<{
    fullName: string;
    state: string;
    mode?: string;
    resultThrows?: boolean;
  }>,
) {
  return {
    children: {
      allTests: () =>
        tests.map((test) => ({
          fullName: test.fullName,
          options: { mode: test.mode ?? "run" },
          result: () => {
            if (test.resultThrows) throw new Error("result exploded");
            return { state: test.state };
          },
        })),
    },
  };
}

describe("integration run counts", () => {
  it("fails a zero-test, skipped, todo, or pending run and passes a clean one", () => {
    expect(
      integrationRunFailure({
        collected: 0,
        passed: 0,
        failed: 0,
        skipped: 0,
        todo: 0,
        pending: 0,
      }),
    ).toMatch(/collected=0/);
    expect(
      integrationRunFailure(
        countIntegrationTests([view("suite > kept", "passed"), view("suite > later", "skipped")]),
      ),
    ).toMatch(/skipped=1/);
    expect(
      integrationRunFailure(countIntegrationTests([view("suite > later", "skipped", "todo")])),
    ).toMatch(/todo=1/);
    expect(
      integrationRunFailure(countIntegrationTests([view("suite > waiting", "pending")])),
    ).toMatch(/pending=1/);
    expect(
      integrationRunFailure(countIntegrationTests([view("suite > ok", "passed")])),
    ).toBeNull();
    expect(
      integrationRunFailure(countIntegrationTests([view("suite > bad", "failed")])),
    ).toBeNull();
  });

  it("counts a skip mode as skipped even when the result state says passed", () => {
    expect(
      countIntegrationTests([view("suite > hidden", "passed", "skip")]),
    ).toMatchObject({ collected: 1, skipped: 1, passed: 0 });
  });

  it("fails closed when a result or mode cannot be classified", () => {
    expect(() =>
      enforceIntegrationRun([moduleOf([{ fullName: "suite > x", state: "weird" }])]),
    ).toThrow(/unknown test state/);
    expect(() =>
      enforceIntegrationRun([
        moduleOf([{ fullName: "suite > x", state: "passed", mode: "nope" }]),
      ]),
    ).toThrow(/unknown test mode/);
    expect(() =>
      enforceIntegrationRun([
        moduleOf([{ fullName: "suite > x", state: "passed", resultThrows: true }]),
      ]),
    ).toThrow(/cannot read result for suite > x/);
    expect(() => enforceIntegrationRun(undefined)).toThrow(/were not reported/);
  });

  it("injects one reporter after a CLI reporter list and fails that reporter on a skip", () => {
    const reporters: unknown[] = [["verbose", {}]];
    const plugin = integrationStrictReporterPlugin();
    plugin.configureVitest({ vitest: { config: { reporters } } });
    plugin.configureVitest({ vitest: { config: { reporters } } });
    expect(reporters).toHaveLength(2);
    const injected = reporters[1] as {
      onTestRunEnd: (modules: ReturnType<typeof moduleOf>[]) => void;
    };
    expect(() =>
      injected.onTestRunEnd([moduleOf([{ fullName: "suite > skipped", state: "skipped" }])]),
    ).toThrow(/skipped=1/);
    expect(() =>
      injected.onTestRunEnd([moduleOf([{ fullName: "suite > ok", state: "passed" }])]),
    ).not.toThrow();
  });

  it("refuses to attach when reporters were not resolved to an array", () => {
    expect(() => attachIntegrationStrictReporter(undefined)).toThrow(/not an array/);
    expect(() => attachIntegrationStrictReporter("verbose")).toThrow(/not an array/);
  });
});

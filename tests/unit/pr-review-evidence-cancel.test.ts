/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  githubIfRuns,
  publishedCommitState,
} from "../../scripts/github-if-runs.mjs";
import {
  DIFFERENTLY_NAMED_COPY_FIXTURE,
  DUPLICATE_BINDING_PROOF_FIXTURE,
  GITHUB_IF_RUNS_EVASION_FIXTURES,
  GITHUB_IF_RUNS_POSITIVE_FIXTURES,
  formatGithubIfRunsViolations,
  formatModuleDiagnostics,
  formatSyntacticDiagnostics,
  inspectSharedGithubIfRunsUsage,
  legacyRegexWouldReject,
  parseGithubIfRunsSource,
  validateGithubIfRunsModule,
  validateGithubIfRunsModules,
} from "../../scripts/github-if-runs-source-check.mjs";

type WorkflowStep = {
  name?: string;
  id?: string;
  if?: unknown;
  run?: string;
  env?: Record<string, string>;
  "continue-on-error"?: boolean;
};

type WorkflowJob = {
  steps?: WorkflowStep[];
};

type WorkflowDoc = {
  jobs?: Record<string, WorkflowJob>;
};

const workflowPath = resolve(
  process.cwd(),
  ".github/workflows/pr-review-evidence.yml",
);

const HEAD_RESOLVED = {
  "evidence.head_sha": true,
  "pull.head_sha": true,
};

const HEAD_MISSING = {
  "evidence.head_sha": false,
  "pull.head_sha": false,
};

function loadWorkflow(): WorkflowDoc {
  const yml = readFileSync(workflowPath, "utf8");
  const doc = load(yml) as WorkflowDoc;
  expect(doc?.jobs, "workflow has no jobs").toBeTruthy();
  return doc;
}

function jobSteps(doc: WorkflowDoc): WorkflowStep[] {
  const job = doc.jobs?.["review-evidence"];
  expect(job, "missing review-evidence job").toBeTruthy();
  expect(job!.steps?.length, "review-evidence job has no steps").toBeGreaterThan(
    0,
  );
  return job!.steps!;
}

function stepByName(doc: WorkflowDoc, name: string): WorkflowStep {
  const step = jobSteps(doc).find((entry) => entry.name === name);
  expect(step, `missing step: ${name}`).toBeTruthy();
  return step!;
}

// The publish step's cancellation predicate, pinned as an EXACT string.
//
// Not a regex. Three separate false-greens were found trying to express this as
// a pattern, and each one let a runtime-broken workflow keep the suite green:
//   * a substring pin admits `${{ !(job.status == 'cancelled') }}` — inverted,
//     so cancellation resolves false and the publish script's `case` falls
//     through to `*) state=failure`: the spurious red #1458 removed;
//   * anchoring the TRIMMED value admits `"  ${{ ... }}  "` — GitHub keeps the
//     literal padding, so the shell sees `  true  `, which does not match
//     `true:*)` at :174 and is also `!= "true"` at :188;
//   * `['"]` admits `${{ job.status == "cancelled" }}` — GitHub expressions
//     require single quotes ("Wrapping with double quotes (\") will throw an
//     error"), so that form does not even evaluate.
// The value is consumed by an exact shell `case` match, so pin it exactly.
const CANCELLED_EXPRESSION = "${{ job.status == 'cancelled' }}";

describe("pr-review-evidence status publish (#1458)", () => {
  const doc = loadWorkflow();
  const publish = stepByName(doc, "Publish exact-head status");
  const evaluate = stepByName(doc, "Evaluate current-head review evidence");

  it("does not run the status publish step when the job is cancelled", () => {
    // No resolved SHA: there is nothing to stamp, so the step must not run.
    expect(
      githubIfRuns(publish.if, "cancelled", HEAD_MISSING),
      String(publish.if),
    ).toBe(false);
    // With a resolved SHA the step MUST run (`always()`). Skipping it is the
    // fail-open that leaves a stale success on the head. Policy is stamp
    // pending, not skip; the name is kept for the test-integrity sensor.
    expect(
      githubIfRuns(publish.if, "cancelled", HEAD_RESOLVED),
      String(publish.if),
    ).toBe(true);
  });

  it("still runs the status publish step on a genuine job failure", () => {
    expect(
      githubIfRuns(publish.if, "failure", HEAD_RESOLVED),
      String(publish.if),
    ).toBe(true);
  });

  it("still runs the status publish step on success (continue-on-error evaluate crash looks like success)", () => {
    expect(evaluate["continue-on-error"], "evaluate continue-on-error").toBe(
      true,
    );
    expect(
      githubIfRuns(publish.if, "success", HEAD_RESOLVED),
      String(publish.if),
    ).toBe(true);
  });

  it("fail-closes an empty STATUS to a red review-evidence commit status", () => {
    expect(publish.run, "publish step has no run script").toBeTruthy();
    const run = publish.run!;
    expect(run).toMatch(/case "\$\{CANCELLED\}:\$\{STATUS\}" in/);
    expect(run).toMatch(/\*:success\) state=success ;;/);
    expect(run).toMatch(/\*:pending\) state=pending ;;/);
    expect(run).toMatch(/^\s*\*\) state=failure ;;/m);
    expect(run).toMatch(/-f state="\$state"/);
    expect(run).toMatch(/-f context="review-evidence"/);
    expect(publish.env?.REASON).toMatch(
      /review evidence evaluation failed closed/,
    );
    expect(publishedCommitState(run, { status: "", cancelled: "false" })).toBe(
      "failure",
    );
  });

  it("the condition evaluator is non-vacuous: always() and if:false are distinguished from the live if", () => {
    const live = String(publish.if);
    const skipOnCancel = `(success() || failure()) && (steps.evidence.outputs.head_sha != '' || steps.pull.outputs.head_sha != '')`;
    expect(
      githubIfRuns(live, "cancelled", HEAD_RESOLVED),
      "live if must reach the step on cancel so a prior success cannot survive",
    ).toBe(true);
    expect(
      githubIfRuns(skipOnCancel, "cancelled", HEAD_RESOLVED),
      "skip-on-cancel must be distinguishable from always() — otherwise this suite cannot catch a re-narrow",
    ).toBe(false);

    expect(githubIfRuns(false, "failure", HEAD_RESOLVED)).toBe(false);
    expect(githubIfRuns("false", "failure", HEAD_RESOLVED)).toBe(false);
    expect(githubIfRuns("!success()", "cancelled", HEAD_RESOLVED)).toBe(true);
    expect(
      githubIfRuns(live, "failure", HEAD_RESOLVED),
      "live if must still reach the step on failure — otherwise fail-closed is gone",
    ).toBe(true);
  });

  it("a cancelled run publishes pending, never nothing and never failure (#1458)", () => {
    const run = publish.run!;
    expect(
      githubIfRuns(publish.if, "cancelled", HEAD_RESOLVED),
      "cancelled runs must still reach publish; skipping writes nothing",
    ).toBe(true);
    // `cancelled()` is a status-check FUNCTION and is only valid in an `if:`
    // conditional — never in `env:`. Pinning it here is what let #1501's real
    // fix land against a red suite. Pin the valid form, and negative-assert the
    // invalid one so a revert to `cancelled()` reddens instead of loading a
    // broken workflow.
    // Exact, untrimmed. See CANCELLED_EXPRESSION above for why this is not a
    // pattern and why the raw value is compared rather than a trimmed one.
    expect(publish.env?.CANCELLED).toBe(CANCELLED_EXPRESSION);
    // Redundant under exact equality, kept as an explicit epitaph for the
    // #1462 form so the specific regression is named at the assertion site.
    expect(String(publish.env?.CANCELLED)).not.toMatch(/cancelled\(\)/);
    expect(run).toMatch(/true:\*\)/);
    expect(publishedCommitState(run, { status: "", cancelled: "true" })).toBe(
      "pending",
    );
    expect(
      publishedCommitState(run, { status: "success", cancelled: "true" }),
    ).toBe("pending");
    expect(
      publishedCommitState(run, { status: "failure", cancelled: "true" }),
    ).toBe("pending");
    expect(
      publishedCommitState(run, { status: "", cancelled: "false" }),
    ).toBe("failure");
  });

  it("githubIfRuns models implicit success() and throws on unknown remainder", () => {
    expect(githubIfRuns("true", "cancelled")).toBe(false);
    expect(githubIfRuns("true", "success")).toBe(true);
    expect(githubIfRuns(true, "cancelled")).toBe(false);
    expect(githubIfRuns("always()", "cancelled")).toBe(true);
    expect(() =>
      githubIfRuns(
        "always() && steps.evidence.outputs.status != ''",
        "cancelled",
      ),
    ).toThrow(/Unknown step output/);
    expect(() => githubIfRuns("steps.nope.outputs.nope != ''", "success")).toThrow(
      /Unknown step output/,
    );
    expect(() => githubIfRuns("github.event_name == 'x'", "success")).toThrow(
      /Cannot evaluate GitHub if remainder/,
    );
  });

  it("neither review-evidence test suite defines its own githubIfRuns", () => {
    const nodeSuite = readFileSync(
      resolve("scripts/pr-review-workflows.test.mjs"),
      "utf8",
    );
    const vitestSuite = readFileSync(
      resolve("tests/unit/pr-review-evidence-cancel.test.ts"),
      "utf8",
    );
    for (const [label, source] of [
      ["scripts/pr-review-workflows.test.mjs", nodeSuite],
      ["tests/unit/pr-review-evidence-cancel.test.ts", vitestSuite],
    ] as const) {
      const result = inspectSharedGithubIfRunsUsage(source, label);
      expect(
        result.ok,
        `${label} must import and use shared githubIfRuns without a local copy\n${formatGithubIfRunsViolations(result)}`,
      ).toBe(true);
    }
  });

  it("every githubIfRuns fixture is a valid module", () => {
    const fixtures = [
      ...GITHUB_IF_RUNS_EVASION_FIXTURES,
      ...GITHUB_IF_RUNS_POSITIVE_FIXTURES,
      DIFFERENTLY_NAMED_COPY_FIXTURE,
    ];
    const results = validateGithubIfRunsModules(fixtures);
    for (const [index, fixture] of fixtures.entries()) {
      const formatted = formatModuleDiagnostics(results[index].diagnostics);
      expect(
        formatted,
        `${fixture.id} must be a legal module (no syntactic or semantic diagnostics)\n${formatted}`,
      ).toBe("");
    }
  });

  it("module validation rejects a duplicate githubIfRuns binding that parseDiagnostics miss", () => {
    const { source, path } = DUPLICATE_BINDING_PROOF_FIXTURE;
    const parseOnly = formatSyntacticDiagnostics(parseGithubIfRunsSource(source, path));
    expect(parseOnly).toBe("");
    const { diagnostics } = validateGithubIfRunsModule(source, path);
    const formatted = formatModuleDiagnostics(diagnostics);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(formatted).toMatch(
      /Duplicate identifier|Cannot redeclare|conflicts with local declaration/i,
    );
  });

  for (const fixture of GITHUB_IF_RUNS_POSITIVE_FIXTURES) {
    it(`AST check accepts ${fixture.id}`, () => {
      const result = inspectSharedGithubIfRunsUsage(fixture.source, fixture.path);
      expect(result.ok, formatGithubIfRunsViolations(result)).toBe(true);
    });
  }

  it(`AST check does not claim ${DIFFERENTLY_NAMED_COPY_FIXTURE.id}`, () => {
    const result = inspectSharedGithubIfRunsUsage(
      DIFFERENTLY_NAMED_COPY_FIXTURE.source,
      DIFFERENTLY_NAMED_COPY_FIXTURE.path,
    );
    expect(
      result.ok,
      "a rewritten helper under a different identifier is outside the claimed guarantee\n" +
        formatGithubIfRunsViolations(result),
    ).toBe(true);
  });

  for (const fixture of GITHUB_IF_RUNS_EVASION_FIXTURES) {
    it(`AST check rejects ${fixture.id}`, () => {
      const full = inspectSharedGithubIfRunsUsage(fixture.source, fixture.path);
      expect(
        full.ok,
        `${fixture.id} must be rejected\n${formatGithubIfRunsViolations(full)}`,
      ).toBe(false);
      expect(
        full.violations.some((violation) => violation.kind === fixture.branch),
        `${fixture.id} expected kind ${fixture.branch}, got:\n${formatGithubIfRunsViolations(full)}`,
      ).toBe(true);

      const ablated = inspectSharedGithubIfRunsUsage(fixture.source, fixture.path, {
        [fixture.branch]: false,
      });
      expect(
        ablated.ok,
        `${fixture.id} must pass when ${fixture.branch} is disabled\n${formatGithubIfRunsViolations(ablated)}`,
      ).toBe(true);

      if (fixture.legacyMisses) {
        expect(
          legacyRegexWouldReject(fixture.source),
          `${fixture.id} must be a form the legacy regex misses`,
        ).toBe(false);
      }
    });
  }
});

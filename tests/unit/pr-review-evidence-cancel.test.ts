/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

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

type JobStatus = "success" | "failure" | "cancelled";

const workflowPath = resolve(
  process.cwd(),
  ".github/workflows/pr-review-evidence.yml",
);

const HEAD_RESOLVED = {
  "evidence.head_sha": true,
  "pull.head_sha": true,
} as const;

const HEAD_MISSING = {
  "evidence.head_sha": false,
  "pull.head_sha": false,
} as const;

/**
 * Evaluate a GitHub Actions `if:` expression for the three job conclusions
 * that matter to #1458. Status-check functions are substituted from
 * `jobStatus`; remaining boolean operators are parsed. Unknown remainder
 * throws — a silently-green evaluator is how #1430-class tests rot.
 */
function githubIfRuns(
  ifExpr: unknown,
  jobStatus: JobStatus,
  outputs: Record<string, boolean> = HEAD_RESOLVED,
): boolean {
  if (ifExpr === undefined || ifExpr === null || ifExpr === "") {
    return jobStatus === "success";
  }
  if (typeof ifExpr === "boolean") {
    return ifExpr;
  }
  if (typeof ifExpr !== "string") {
    throw new Error(`Unsupported if expression type: ${typeof ifExpr}`);
  }

  let expr = ifExpr.trim();
  const wrapped = expr.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/);
  if (wrapped) {
    expr = wrapped[1]!.trim();
  }

  expr = expr.replace(/\balways\s*\(\s*\)/g, "true");
  expr = expr.replace(
    /\bsuccess\s*\(\s*\)/g,
    jobStatus === "success" ? "true" : "false",
  );
  expr = expr.replace(
    /\bfailure\s*\(\s*\)/g,
    jobStatus === "failure" ? "true" : "false",
  );
  expr = expr.replace(
    /\bcancelled\s*\(\s*\)/g,
    jobStatus === "cancelled" ? "true" : "false",
  );
  expr = expr.replace(
    /steps\.(\w+)\.outputs\.(\w+)\s*!=\s*(?:''|"")/g,
    (_match, step: string, name: string) =>
      outputs[`${step}.${name}`] ? "true" : "false",
  );

  return evalBooleanExpr(expr, ifExpr);
}

function evalBooleanExpr(expr: string, original: string): boolean {
  const tokens: string[] = [];
  const re = /\s*(true|false|&&|\|\||!|\(|\))/y;
  let pos = 0;
  const source = expr.trim();
  while (pos < source.length) {
    re.lastIndex = pos;
    const match = re.exec(source);
    if (!match) {
      throw new Error(
        `Cannot evaluate GitHub if remainder ${JSON.stringify(source.slice(pos))} in ${JSON.stringify(original)}`,
      );
    }
    tokens.push(match[1]!);
    pos = re.lastIndex;
  }

  let i = 0;
  const peek = () => tokens[i];
  const eat = (expected?: string) => {
    const token = tokens[i];
    if (expected !== undefined && token !== expected) {
      throw new Error(
        `Expected ${expected} got ${token} in ${JSON.stringify(original)}`,
      );
    }
    i += 1;
    return token;
  };

  const parseOr = (): boolean => {
    let left = parseAnd();
    while (peek() === "||") {
      eat("||");
      const right = parseAnd();
      left = left || right;
    }
    return left;
  };
  const parseAnd = (): boolean => {
    let left = parseNot();
    while (peek() === "&&") {
      eat("&&");
      const right = parseNot();
      left = left && right;
    }
    return left;
  };
  const parseNot = (): boolean => {
    if (peek() === "!") {
      eat("!");
      return !parseNot();
    }
    return parseAtom();
  };
  const parseAtom = (): boolean => {
    if (peek() === "(") {
      eat("(");
      const value = parseOr();
      eat(")");
      return value;
    }
    if (peek() === "true") {
      eat("true");
      return true;
    }
    if (peek() === "false") {
      eat("false");
      return false;
    }
    throw new Error(
      `Unexpected token ${JSON.stringify(peek())} in ${JSON.stringify(original)}`,
    );
  };

  const value = parseOr();
  if (i !== tokens.length) {
    throw new Error(
      `Trailing tokens ${JSON.stringify(tokens.slice(i))} in ${JSON.stringify(original)}`,
    );
  }
  return value;
}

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

describe("pr-review-evidence status publish (#1458)", () => {
  const doc = loadWorkflow();
  const publish = stepByName(doc, "Publish exact-head status");
  const evaluate = stepByName(doc, "Evaluate current-head review evidence");

  it("does not run the status publish step when the job is cancelled", () => {
    expect(
      githubIfRuns(publish.if, "cancelled", HEAD_RESOLVED),
      String(publish.if),
    ).toBe(false);
    expect(
      githubIfRuns(publish.if, "cancelled", HEAD_MISSING),
      String(publish.if),
    ).toBe(false);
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
    expect(run).toMatch(/case "\$STATUS" in/);
    expect(run).toMatch(/success\) state=success ;;/);
    expect(run).toMatch(/pending\) state=pending ;;/);
    expect(run).toMatch(/^\s*\*\) state=failure ;;/m);
    expect(run).toMatch(/-f state="\$state"/);
    expect(run).toMatch(/-f context="review-evidence"/);
    expect(publish.env?.REASON).toMatch(
      /review evidence evaluation failed closed/,
    );
  });

  it("the condition evaluator is non-vacuous: always() and if:false are distinguished from the live if", () => {
    const live = String(publish.if);
    const broadened = `always() && (steps.evidence.outputs.head_sha != '' || steps.pull.outputs.head_sha != '')`;
    expect(
      githubIfRuns(broadened, "cancelled", HEAD_RESOLVED),
      "always() must reach the step on cancel — otherwise this suite cannot catch a re-broaden",
    ).toBe(true);
    expect(
      githubIfRuns(live, "cancelled", HEAD_RESOLVED),
      live,
    ).toBe(false);

    expect(githubIfRuns(false, "failure", HEAD_RESOLVED)).toBe(false);
    expect(githubIfRuns("false", "failure", HEAD_RESOLVED)).toBe(false);
    expect(githubIfRuns("!success()", "cancelled", HEAD_RESOLVED)).toBe(true);
    expect(
      githubIfRuns(live, "failure", HEAD_RESOLVED),
      "live if must still reach the step on failure — otherwise fail-closed is gone",
    ).toBe(true);
  });
});

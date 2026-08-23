/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFileSync } from "node:child_process";

export const DEFAULT_HEAD_OUTPUTS = {
  "evidence.head_sha": true,
  "pull.head_sha": true,
};

const STATUS_FUNCTION = /\b(?:always|success|failure|cancelled)\s*\(\s*\)/;

/**
 * Evaluate a GitHub Actions `if:` expression for the job conclusions that
 * matter to #1458.
 *
 * Status-check functions (`always`, `success`, `failure`, `cancelled`) are
 * substituted from `jobStatus`. GitHub wraps a condition that names none of
 * those functions in an implicit `success()`, so `githubIfRuns("true",
 * "cancelled")` is false. Remaining boolean operators are parsed.
 *
 * Unknown remainder throws — including `steps.X.outputs.Y != ''` when
 * `${step}.${name}` is not in `outputs`. A silently-green evaluator is how
 * #1430-class tests rot.
 *
 * @param {unknown} ifExpr
 * @param {"success" | "failure" | "cancelled"} jobStatus
 * @param {Record<string, boolean>} [outputs]
 * @returns {boolean}
 */
export function githubIfRuns(
  ifExpr,
  jobStatus,
  outputs = DEFAULT_HEAD_OUTPUTS,
) {
  if (ifExpr === undefined || ifExpr === null || ifExpr === "") {
    return jobStatus === "success";
  }
  if (typeof ifExpr === "boolean") {
    return ifExpr && jobStatus === "success";
  }
  if (typeof ifExpr !== "string") {
    throw new Error(`Unsupported if expression type: ${typeof ifExpr}`);
  }

  let expr = ifExpr.trim();
  const wrapped = expr.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/);
  if (wrapped) {
    expr = wrapped[1].trim();
  }

  const hasStatusFunction = STATUS_FUNCTION.test(expr);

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
    (_match, step, name) => {
      const key = `${step}.${name}`;
      if (!Object.hasOwn(outputs, key)) {
        throw new Error(
          `Unknown step output ${JSON.stringify(key)} in ${JSON.stringify(ifExpr)}`,
        );
      }
      return outputs[key] ? "true" : "false";
    },
  );

  const value = evalBooleanExpr(expr, ifExpr);
  if (!hasStatusFunction && jobStatus !== "success") {
    return false;
  }
  return value;
}

function evalBooleanExpr(expr, original) {
  const tokens = [];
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
    tokens.push(match[1]);
    pos = re.lastIndex;
  }

  let i = 0;
  const peek = () => tokens[i];
  const eat = (expected) => {
    const token = tokens[i];
    if (expected !== undefined && token !== expected) {
      throw new Error(
        `Expected ${expected} got ${token} in ${JSON.stringify(original)}`,
      );
    }
    i += 1;
    return token;
  };

  const parseOr = () => {
    let left = parseAnd();
    while (peek() === "||") {
      eat("||");
      const right = parseAnd();
      left = left || right;
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseNot();
    while (peek() === "&&") {
      eat("&&");
      const right = parseNot();
      left = left && right;
    }
    return left;
  };
  const parseNot = () => {
    if (peek() === "!") {
      eat("!");
      return !parseNot();
    }
    return parseAtom();
  };
  const parseAtom = () => {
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

/**
 * Run the publish step's `case` arms against a STATUS/CANCELLED pair and
 * return the `state` they would POST. Executes the YAML-extracted bash so a
 * cancelled-run pin cannot drift from a copy of the mapping.
 *
 * @param {string} run
 * @param {{ status?: string, cancelled?: string }} [env]
 * @returns {string}
 */
export function publishedCommitState(run, { status = "", cancelled = "false" } = {}) {
  if (typeof run !== "string" || !run.trim()) {
    throw new Error("Publish step has no run script");
  }
  const match = /case\s+"([^"]+)"\s+in\s+([\s\S]*?)\nesac/.exec(run);
  if (!match) {
    throw new Error("Publish step is missing a case statement");
  }
  const script = [
    "set -euo pipefail",
    `STATUS=${shellQuote(status)}`,
    `CANCELLED=${shellQuote(cancelled)}`,
    `case "${match[1]}" in`,
    match[2],
    "esac",
    'printf "%s" "$state"',
  ].join("\n");
  return execFileSync("bash", ["-c", script], { encoding: "utf8" });
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

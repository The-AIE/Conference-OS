/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Trusted mutation-proof verifier (#1519).
 *
 * Re-derives the reportable (post-cap, post-parse-filter) mutant set
 * from trusted-base pure functions and GitHub-sourced SHAs. Never
 * executes or import()s PR-authored files — only git fetch / git show /
 * git diff of blob text as data.
 *
 * The only write is an advisory commit status (`mutation-proof-trusted`).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolveComparisonCommits } from "./agent-quality-sensors-lib.mjs";
import {
  DEFAULT_MUTANT_CAP,
  EXECUTE_WORKFLOW_PATH,
  deriveMutantPlan,
  gitShow,
  listChangedFiles,
  readUnifiedDiff,
} from "./agent-mutation-proof-execute-lib.mjs";

export const VERIFY_CLI_PATH = "scripts/agent-mutation-proof-verify.mjs";
export const VERIFY_LIB_PATH = "scripts/agent-mutation-proof-verify-lib.mjs";
export const VERIFY_WORKFLOW_PATH =
  ".github/workflows/agent-mutation-proof-verify.yml";
export const VERIFY_JOB_NAME = "Mutation-proof verify (trusted)";
export const TRUSTED_STATUS_CONTEXT = "mutation-proof-trusted";
export const GITHUB_DESCRIPTION_MAX = 140;
export const DEFAULT_REPOSITORY = "The-AIE/conference-os";

const VERIFY_FLAGS = Object.freeze({
  "--pr": "pr",
  "--workflow-run-id": "workflowRunId",
  "--workflow-head-sha": "workflowHeadSha",
  "--workflow-path": "workflowPath",
  "--artifact-path": "artifactPath",
});

export function parseVerifyArgs(argv) {
  const options = {
    pr: null,
    workflowRunId: null,
    workflowHeadSha: null,
    workflowPath: null,
    artifactPath: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const key = VERIFY_FLAGS[argument];
    if (!key) {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${argument} requires a value.`);
    }
    options[key] = value;
    index += 1;
  }
  return options;
}

export function mutantIdentityKey(mutant) {
  return `${mutant.operator}|${mutant.path}|${mutant.line}|${mutant.start}`;
}

export function compareMutantSets(expectedMutants, reportedMutants) {
  const expected = new Set((expectedMutants ?? []).map(mutantIdentityKey));
  const reported = new Set((reportedMutants ?? []).map(mutantIdentityKey));
  const dropped = [...expected].filter((key) => !reported.has(key));
  const phantom = [...reported].filter((key) => !expected.has(key));
  return {
    equal: dropped.length === 0 && phantom.length === 0,
    dropped,
    phantom,
    expected,
    reported,
  };
}

function clipDescription(text) {
  const value = String(text);
  if (value.length <= GITHUB_DESCRIPTION_MAX) return value;
  return value.slice(0, GITHUB_DESCRIPTION_MAX);
}

function repositoryFromEnv(env) {
  return env.GITHUB_REPOSITORY || DEFAULT_REPOSITORY;
}

function gitAuthEnv(env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token) return env;
  return {
    ...env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(
      `x-access-token:${token}`
    ).toString("base64")}`,
  };
}

function defaultGetPull(prNumber, env) {
  const repo = repositoryFromEnv(env);
  const raw = execFileSync(
    "gh",
    [
      "api",
      `repos/${repo}/pulls/${prNumber}`,
      "--jq",
      "{baseSha:.base.sha,headSha:.head.sha}",
    ],
    { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }
  );
  return JSON.parse(raw);
}

function defaultPostStatus({ sha, state, description, context }, env) {
  const repo = repositoryFromEnv(env);
  execFileSync(
    "gh",
    ["api", `repos/${repo}/statuses/${sha}`, "--input", "-"],
    {
      encoding: "utf8",
      env,
      input: JSON.stringify({
        state,
        description: clipDescription(description),
        context,
      }),
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
}

function defaultFetchPrHead(prNumber, cwd, env) {
  execFileSync(
    "git",
    ["fetch", "--no-tags", "origin", `refs/pull/${prNumber}/head`],
    {
      cwd,
      encoding: "utf8",
      env: gitAuthEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
}

function gitTextCwd(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function mutantCap(env) {
  const raw = env?.MUTATION_PROOF_MUTANT_CAP;
  const parsed =
    raw === undefined || raw === "" ? DEFAULT_MUTANT_CAP : Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_MUTANT_CAP;
}

function noop(reason) {
  return { kind: "noop", reason, exitCode: 0 };
}

function posted(postStatus, { sha, state, description }) {
  const clipped = clipDescription(description);
  postStatus({
    sha,
    state,
    description: clipped,
    context: TRUSTED_STATUS_CONTEXT,
  });
  return {
    kind: "posted",
    state,
    description: clipped,
    sha,
    exitCode: state === "success" ? 0 : 1,
  };
}

function logSetMismatch(comparison) {
  console.error("mutation-proof-trusted set mismatch");
  console.error(`dropped:\n${comparison.dropped.join("\n") || "(none)"}`);
  console.error(`phantom:\n${comparison.phantom.join("\n") || "(none)"}`);
  console.error(
    `expected:\n${[...comparison.expected].sort().join("\n") || "(none)"}`
  );
  console.error(
    `reported:\n${[...comparison.reported].sort().join("\n") || "(none)"}`
  );
}

function isVerifiableMutantEntry(mutant) {
  return (
    mutant !== null &&
    typeof mutant === "object" &&
    !Array.isArray(mutant) &&
    typeof mutant.operator === "string" &&
    typeof mutant.path === "string" &&
    typeof mutant.line === "number" &&
    typeof mutant.start === "number" &&
    typeof mutant.status === "string"
  );
}

function mutantsFieldIsMalformed(mutants) {
  // A well-formed artifact (toVerifiableResult) always includes `mutants`,
  // even as `[]` for a genuine SKIP. An omitted field is not a benign
  // absence -- it's indistinguishable from a malicious/corrupt artifact
  // trying to skip the empty-mutants check on a SKIP verdict, so it must
  // fail the same way a non-array value does (#1519 review round 3).
  if (!Array.isArray(mutants)) return true;
  return !mutants.every(isVerifiableMutantEntry);
}

/**
 * @param {{
 *   argv?: string[],
 *   env?: NodeJS.ProcessEnv,
 *   cwd?: string,
 *   deps?: {
 *     getPull?: Function,
 *     postStatus?: Function,
 *     fetchPrHead?: Function,
 *     listChangedFiles?: Function,
 *     readUnifiedDiff?: Function,
 *     gitShow?: Function,
 *     deriveMutantPlan?: Function,
 *     resolveComparisonCommits?: Function,
 *     readFile?: Function,
 *     fileExists?: Function,
 *     cap?: number,
 *   },
 * }} [options]
 */
export function verifyMutationProof({
  argv = process.argv.slice(2),
  env = process.env,
  cwd = process.cwd(),
  deps = {},
} = {}) {
  const options = parseVerifyArgs(argv);
  const getPull = deps.getPull ?? defaultGetPull;
  const postStatus = deps.postStatus ?? ((body) => defaultPostStatus(body, env));
  const fetchPrHead = deps.fetchPrHead ?? defaultFetchPrHead;
  const listChanged =
    deps.listChangedFiles ??
    ((base, head, repoCwd) => listChangedFiles(base, head, repoCwd));
  const readDiff =
    deps.readUnifiedDiff ??
    ((base, head, repoCwd) => readUnifiedDiff(base, head, repoCwd));
  const showFile =
    deps.gitShow ?? ((revision, path, repoCwd) => gitShow(revision, path, repoCwd));
  const derivePlan = deps.deriveMutantPlan ?? deriveMutantPlan;
  const resolveCommits =
    deps.resolveComparisonCommits ?? resolveComparisonCommits;
  const readFile = deps.readFile ?? ((path) => readFileSync(path, "utf8"));
  const fileExists = deps.fileExists ?? existsSync;
  const cap = deps.cap ?? mutantCap(env);

  if (options.workflowPath !== EXECUTE_WORKFLOW_PATH) {
    return noop("workflow-path");
  }

  const prNumber = Number(options.pr);
  let apiBaseSha;
  let apiHeadSha;
  try {
    const pull = getPull(prNumber, env);
    apiBaseSha = pull.baseSha;
    apiHeadSha = pull.headSha;
  } catch (error) {
    return posted(postStatus, {
      sha: options.workflowHeadSha,
      state: "error",
      description: `could not resolve PR SHAs from GitHub API: ${error.message ?? error}`,
    });
  }

  if (apiHeadSha !== options.workflowHeadSha) {
    return noop("stale-head");
  }

  const downloadOutcome = env.ARTIFACT_DOWNLOAD_OUTCOME;
  if (downloadOutcome && downloadOutcome !== "success") {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "no result artifact found for this run",
    });
  }

  const artifactPath = options.artifactPath;
  if (!artifactPath || !fileExists(artifactPath)) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "no result artifact found for this run",
    });
  }

  let artifact;
  try {
    artifact = JSON.parse(readFile(artifactPath));
  } catch {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "result artifact unreadable",
    });
  }
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "result artifact unreadable",
    });
  }

  if (artifact.headSha !== apiHeadSha) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "artifact headSha does not match the confirmed current head",
    });
  }
  if (artifact.baseSha !== apiBaseSha) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "baseSha mismatch",
    });
  }
  if (Number(artifact.prNumber) !== prNumber) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "prNumber mismatch",
    });
  }
  if (mutantsFieldIsMalformed(artifact.mutants)) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: "artifact mutants field is malformed",
    });
  }

  try {
    fetchPrHead(prNumber, cwd, env);
  } catch (error) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "error",
      description: `could not fetch PR head: ${error.message ?? error}`,
    });
  }

  let revisions;
  try {
    revisions = resolveCommits(apiBaseSha, apiHeadSha, (args) =>
      gitTextCwd(args, cwd)
    );
  } catch (error) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "error",
      description: `could not resolve merge-base: ${error.message ?? error}`,
    });
  }

  let diffText;
  let changedFiles;
  try {
    diffText = readDiff(revisions.base, revisions.head, cwd);
    changedFiles = listChanged(revisions.base, revisions.head, cwd);
  } catch (error) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "error",
      description: `could not read PR diff: ${error.message ?? error}`,
    });
  }

  let plan;
  try {
    plan = derivePlan({ changedFiles, diffText, cap }, (path) =>
      showFile(revisions.head, path, cwd)
    );
  } catch (error) {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "error",
      description: `could not derive mutant plan: ${error.message ?? error}`,
    });
  }

  const verdict = artifact.verdict;

  if (plan.kind === "error") {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "error",
      description: plan.message || `trusted derivation error: ${plan.reason}`,
    });
  }

  if (plan.kind === "skip") {
    if (verdict === "SKIP") {
      const listed = (artifact.mutants ?? []).length;
      if (listed !== 0) {
        return posted(postStatus, {
          sha: apiHeadSha,
          state: "failure",
          description: `artifact reported SKIP but listed ${listed} mutants`,
        });
      }
      return posted(postStatus, {
        sha: apiHeadSha,
        state: "success",
        description: "trusted skip: no mutation subjects",
      });
    }
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: `artifact reported ${verdict}; trusted derivation found no subjects`,
    });
  }

  const expectedCount = plan.runnable.length;

  if (verdict === "SKIP") {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: `expected ${expectedCount} mutants, artifact reported SKIP`,
    });
  }

  if (verdict === "ERROR") {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "error",
      description: `expected ${expectedCount} mutants, artifact reported ERROR`,
    });
  }

  if (verdict !== "KILLED" && verdict !== "SURVIVED") {
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description: `unrecognized artifact verdict: ${verdict}`,
    });
  }

  const comparison = compareMutantSets(plan.runnable, artifact.mutants ?? []);
  if (!comparison.equal) {
    logSetMismatch(comparison);
    const droppedKey = comparison.dropped[0];
    const phantomKey = comparison.phantom[0];
    const description = droppedKey
      ? `dropped mutant ${droppedKey}`
      : `phantom mutant ${phantomKey}`;
    return posted(postStatus, {
      sha: apiHeadSha,
      state: "failure",
      description,
    });
  }

  const survived = (artifact.mutants ?? []).filter(
    (mutant) => mutant.status === "survived"
  ).length;
  return posted(postStatus, {
    sha: apiHeadSha,
    state: "success",
    description: `${expectedCount}/${expectedCount} mutants match; artifact verdict ${verdict} (${survived})`,
  });
}

export function verifyMutationProofMain(
  argv = process.argv.slice(2),
  options = {}
) {
  const result = verifyMutationProof({ argv, ...options });
  if (result.kind === "posted") {
    const line = `${TRUSTED_STATUS_CONTEXT}=${result.state} ${result.description}`;
    if (result.state === "success") {
      console.log(line);
    } else {
      console.error(line);
    }
  }
  return result;
}

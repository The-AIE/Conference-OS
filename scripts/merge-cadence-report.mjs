/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const REQUIRED_CHECKS = [
  {
    key: "dco",
    label: "DCO",
    matches: (check) =>
      checkName(check) === "DCO" &&
      check.workflowPath === ".github/workflows/dco.yml" &&
      check.workflowEvent === "pull_request",
  },
  {
    key: "quality",
    label: "quality",
    matches: (check) =>
      checkName(check) === "quality" &&
      check.workflowPath === ".github/workflows/ci.yml" &&
      check.workflowEvent === "pull_request",
  },
  {
    key: "build",
    label: "build-e2e-required",
    matches: (check) =>
      checkName(check) === "build-e2e-required" &&
      check.workflowPath === ".github/workflows/ci.yml" &&
      check.workflowEvent === "pull_request",
  },
  {
    key: "preview",
    label: "canonical Vercel preview",
    matches: (check) => isCanonicalVercelPreview(check),
  },
];

const IGNORED_OVERLAP_FILES = new Set(["docs/active-work.md"]);
const REQUIRED_ACTION_CHECK_NAMES = new Set([
  "DCO",
  "quality",
  "build-e2e-required",
]);
const SUCCESS_STATES = new Set(["SUCCESS"]);
const PENDING_STATES = new Set(["EXPECTED", "PENDING", "IN_PROGRESS", "QUEUED"]);

function parseArguments(argv) {
  const args = {
    repo: process.env.GITHUB_REPOSITORY ?? "mrhinkle/conference-os",
    output: null,
    staleDays: 3,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--repo") {
      args.repo = argv[index + 1];
      index += 1;
    } else if (value === "--output") {
      args.output = argv[index + 1];
      index += 1;
    } else if (value === "--stale-days") {
      args.staleDays = Number(argv[index + 1]);
      index += 1;
    } else if (value === "--help") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${value}`);
    }
  }

  if (!/^[^/\s]+\/[^/\s]+$/.test(args.repo)) {
    throw new Error("--repo must be an owner/name repository identifier");
  }
  if (!Number.isFinite(args.staleDays) || args.staleDays <= 0) {
    throw new Error("--stale-days must be a positive number");
  }

  return args;
}

async function ghJson(args) {
  const { stdout } = await execFileAsync("gh", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    env: process.env,
  });
  return JSON.parse(stdout);
}

function checkName(check) {
  return check.name ?? check.context ?? "unknown";
}

function isCanonicalVercelPreview(check) {
  const name = checkName(check);
  if (name !== "Vercel" && name !== "Vercel – conference-os-vercel") {
    return false;
  }
  try {
    const url = new URL(check.targetUrl ?? check.detailsUrl ?? "");
    return (
      url.origin === "https://vercel.com" &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      /^\/the-aie\/conference-os-vercel\/[A-Za-z0-9_-]+\/?$/.test(
        url.pathname
      )
    );
  } catch {
    return false;
  }
}

function checkState(check) {
  return (
    [check.conclusion, check.state, check.status].find(
      (value) => typeof value === "string" && value.length > 0
    ) ?? "UNKNOWN"
  );
}

function checkTimestamp(check) {
  for (const value of [
    check.startedAt,
    check.createdAt,
    check.completedAt,
    check.updatedAt,
  ]) {
    if (typeof value !== "string" || value.length === 0) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return 0;
}

function actionsJobReference(detailsUrl, repo) {
  if (typeof detailsUrl !== "string" || detailsUrl.length === 0) return null;
  try {
    const url = new URL(detailsUrl);
    const prefix = `/${repo}/actions/runs/`;
    if (url.hostname !== "github.com" || !url.pathname.startsWith(prefix)) {
      return null;
    }
    const [runId, jobSegment, jobId] = url.pathname
      .slice(prefix.length)
      .split("/");
    if (
      !/^\d+$/.test(runId) ||
      jobSegment !== "job" ||
      !/^\d+$/.test(jobId)
    ) {
      return null;
    }
    return { runId, jobId };
  } catch {
    return null;
  }
}

function isRepositoryActionsUrl(detailsUrl, repo) {
  if (typeof detailsUrl !== "string" || detailsUrl.length === 0) return false;
  try {
    const url = new URL(detailsUrl);
    return (
      url.hostname === "github.com" &&
      url.pathname.startsWith(`/${repo}/actions/`)
    );
  } catch {
    return false;
  }
}

export function attachWorkflowProvenance(
  pullRequests,
  repo,
  workflowRuns,
  workflowJobs
) {
  return pullRequests.map((pr) => ({
    ...pr,
    statusCheckRollup: (pr.statusCheckRollup ?? []).map((check) => {
      const reference = actionsJobReference(check.detailsUrl, repo);
      const run = reference ? workflowRuns.get(reference.runId) : null;
      const job = reference ? workflowJobs.get(reference.jobId) : null;
      if (
        !reference ||
        !run ||
        !job ||
        String(job.id) !== reference.jobId ||
        String(job.run_id) !== reference.runId ||
        typeof run.path !== "string" ||
        run.path.length === 0 ||
        typeof run.event !== "string" ||
        run.event.length === 0 ||
        typeof run.head_sha !== "string" ||
        run.head_sha.length === 0 ||
        typeof job.name !== "string" ||
        job.name.length === 0
      ) {
        const provenanceMustBeVerified =
          isRepositoryActionsUrl(check.detailsUrl, repo) ||
          REQUIRED_ACTION_CHECK_NAMES.has(checkName(check));
        return provenanceMustBeVerified
          ? {
              ...check,
              workflowProvenanceError:
                "GitHub Actions run/job provenance could not be verified",
            }
          : check;
      }
      return {
        ...check,
        name: job.name,
        status:
          typeof job.status === "string" ? job.status.toUpperCase() : "UNKNOWN",
        conclusion:
          typeof job.conclusion === "string"
            ? job.conclusion.toUpperCase()
            : "",
        startedAt: job.started_at ?? "",
        completedAt: job.completed_at ?? "",
        workflowRunId: reference.runId,
        workflowJobId: reference.jobId,
        workflowPath: run.path,
        workflowEvent: run.event,
        workflowHeadSha: run.head_sha,
      };
    }),
  }));
}

export function evaluateRequiredChecks(checks = [], expectedHead = null) {
  const results = REQUIRED_CHECKS.map((required) => {
    const matches = checks.filter(
      (check) =>
        required.matches(check) &&
        (required.key === "preview" ||
          expectedHead === null ||
          check.workflowHeadSha === expectedHead)
    );
    if (matches.length === 0) {
      return { ...required, state: "MISSING" };
    }

    const latestTimestamp = Math.max(...matches.map(checkTimestamp));
    const withoutTimestamp = matches.filter(
      (check) => checkTimestamp(check) === 0
    );
    const latestTimestamped = matches.filter(
      (check) => checkTimestamp(check) === latestTimestamp
    );
    const applicable =
      latestTimestamp > 0
        ? [...withoutTimestamp, ...latestTimestamped]
        : matches;
    const states = applicable.map(checkState);
    if (states.some((state) => PENDING_STATES.has(state))) {
      return { ...required, state: "PENDING" };
    }
    if (states.every((state) => SUCCESS_STATES.has(state))) {
      return { ...required, state: "SUCCESS" };
    }
    return { ...required, state: states.join(", ") };
  });
  if (checks.some((check) => check.workflowProvenanceError)) {
    results.push({
      key: "actionsProvenance",
      label: "Actions workflow provenance",
      state: "UNVERIFIED",
    });
  }

  return {
    results,
    success: results.every(({ state }) => state === "SUCCESS"),
    pending: results.some(({ state }) => state === "PENDING"),
    missing: results.filter(({ state }) => state === "MISSING"),
    failed: results.filter(
      ({ state }) => !["SUCCESS", "PENDING", "MISSING"].includes(state)
    ),
  };
}

export function classifyPullRequest(pr, now = new Date(), staleDays = 3) {
  const checks = evaluateRequiredChecks(pr.statusCheckRollup, pr.headRefOid);
  const linkedIssues = pr.closingIssuesReferences ?? [];
  const updatedAt = new Date(pr.updatedAt);
  const ageDays = Math.floor((now.getTime() - updatedAt.getTime()) / 86_400_000);
  const stale = ageDays >= staleDays;
  const conflicting =
    pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY";
  const clean = pr.mergeable === "MERGEABLE" && pr.mergeStateStatus === "CLEAN";

  let queue;
  let reason;
  if (pr.isDraft) {
    queue = "draft";
    reason = "draft; finish or explicitly park";
  } else if (linkedIssues.length === 0) {
    queue = "attention";
    reason = "no closing issue";
  } else if (conflicting) {
    queue = "attention";
    reason = "conflicts with current main";
  } else if (checks.failed.length > 0) {
    queue = "attention";
    reason = `failed: ${checks.failed.map(({ label }) => label).join(", ")}`;
  } else if (checks.pending) {
    queue = "waiting";
    reason = "required checks still running";
  } else if (checks.missing.length > 0) {
    queue = "attention";
    reason = `missing: ${checks.missing.map(({ label }) => label).join(", ")}`;
  } else if (!clean) {
    queue = "waiting";
    reason = "GitHub mergeability is not clean yet";
  } else if (checks.success) {
    queue = "automated-ready";
    reason = "all automated exact-head gates are green";
  } else {
    queue = "attention";
    reason = "gate state needs inspection";
  }

  return { ...pr, checks, ageDays, stale, queue, reason };
}

export function findPullRequestOverlaps(pullRequests) {
  const overlaps = [];
  for (let leftIndex = 0; leftIndex < pullRequests.length; leftIndex += 1) {
    const left = pullRequests[leftIndex];
    const leftFiles = new Set(
      (left.files ?? [])
        .map((file) => file.path ?? file)
        .filter((path) => !IGNORED_OVERLAP_FILES.has(path))
    );

    for (
      let rightIndex = leftIndex + 1;
      rightIndex < pullRequests.length;
      rightIndex += 1
    ) {
      const right = pullRequests[rightIndex];
      const shared = (right.files ?? [])
        .map((file) => file.path ?? file)
        .filter((path) => leftFiles.has(path))
        .sort();
      if (shared.length > 0) {
        overlaps.push({ left: left.number, right: right.number, shared });
      }
    }
  }
  return overlaps;
}

export function classifyBranch(branch, comparison, now = new Date(), staleDays = 7) {
  const protectedBranch =
    branch.protected || ["main", "release", "staging"].includes(branch.name);
  const preservationBranch = branch.name.startsWith("wip/");
  const headCommit = (comparison.commits ?? []).find(
    (commit) => commit.sha === branch.commit.sha
  );
  const fallbackCommit = comparison.merge_base_commit;
  const committedAt =
    headCommit?.commit?.committer?.date ??
    headCommit?.commit?.author?.date ??
    fallbackCommit?.commit?.committer?.date ??
    fallbackCommit?.commit?.author?.date ??
    null;
  const ageDays = committedAt
    ? Math.floor((now.getTime() - new Date(committedAt).getTime()) / 86_400_000)
    : null;

  let disposition;
  if (protectedBranch) {
    disposition = "keep: protected/persistent branch";
  } else if (preservationBranch) {
    disposition = "keep: preservation snapshot; owner decision only";
  } else if (comparison.ahead_by === 0) {
    disposition = "delete candidate: fully contained in main";
  } else if (ageDays !== null && ageDays >= staleDays) {
    disposition = "owner decision: unmerged branch is stale";
  } else {
    disposition = "active/unmerged: open or link an issue before continuing";
  }

  return {
    name: branch.name,
    ahead: comparison.ahead_by,
    behind: comparison.behind_by,
    committedAt,
    ageDays,
    disposition,
  };
}

function priorityFor(pr, issueMap) {
  const labels = new Set(
    (pr.closingIssuesReferences ?? []).flatMap((issue) =>
      (issueMap.get(issue.number)?.labels ?? []).map((label) => label.name)
    )
  );
  if (labels.has("blocks-launch")) return { rank: 0, label: "blocks-launch" };
  if (labels.has("risk")) return { rank: 1, label: "risk" };
  if (labels.has("compliance")) return { rank: 2, label: "compliance" };
  return { rank: 3, label: "normal" };
}

function sortQueue(pullRequests, issueMap) {
  return [...pullRequests].sort((left, right) => {
    const priorityDelta = priorityFor(left, issueMap).rank - priorityFor(right, issueMap).rank;
    if (priorityDelta !== 0) return priorityDelta;
    return new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  });
}

function markdownTable(headers, rows) {
  if (rows.length === 0) return "_None._\n";
  const header = `| ${headers.join(" | ")} |`;
  const divider = `| ${headers.map(() => "---").join(" | ")} |`;
  return `${header}\n${divider}\n${rows
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n")}\n`;
}

function escapeTable(value) {
  return String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
}

function prRows(pullRequests, issueMap) {
  return pullRequests.map((pr) => [
    `[#${pr.number}](${pr.url})`,
    escapeTable(pr.title),
    priorityFor(pr, issueMap).label,
    `\`${pr.headRefOid.slice(0, 12)}\``,
    pr.stale ? `${pr.ageDays}d **stale**` : `${pr.ageDays}d`,
    escapeTable(pr.reason),
  ]);
}

export function renderReport({
  repo,
  generatedAt,
  pullRequests,
  issueMap,
  overlaps,
  orphanBranches,
}) {
  const queues = {
    automatedReady: sortQueue(
      pullRequests.filter(({ queue }) => queue === "automated-ready"),
      issueMap
    ),
    waiting: sortQueue(
      pullRequests.filter(({ queue }) => queue === "waiting"),
      issueMap
    ),
    attention: sortQueue(
      pullRequests.filter(({ queue }) => queue === "attention"),
      issueMap
    ),
    draft: sortQueue(
      pullRequests.filter(({ queue }) => queue === "draft"),
      issueMap
    ),
  };
  const remoteBranches = orphanBranches.length + pullRequests.length + 1;

  const lines = [
    `# Merge cadence report: ${repo}`,
    "",
    `Generated ${generatedAt.toISOString()} from live GitHub state.`,
    "",
    `- Open PRs: **${pullRequests.length}** (${queues.draft.length} draft)`,
    `- Automated-gate ready: **${queues.automatedReady.length}**`,
    `- Waiting: **${queues.waiting.length}**`,
    `- Needs attention: **${queues.attention.length}**`,
    `- Remote branches represented in this report: **${remoteBranches}**`,
    "",
    "> Automated-gate ready means the machine checks passed; it is not approval to merge. The merge captain still verifies the separate exact-head review gate, overlap/Tier C evidence, and preview before merging — Claude authorizes schema and auth/consent/security-surface Tier-C PRs directly (delegated by Mark); major-version bumps and any secrets/billing/pricing-surface Tier-C still route to Mark.",
    "",
    "## 1. Automated-gate ready",
    "",
    markdownTable(
      ["PR", "Title", "Priority", "Exact head", "Idle", "Why"],
      prRows(queues.automatedReady, issueMap)
    ).trimEnd(),
    "",
    "## 2. Waiting on GitHub/Vercel",
    "",
    markdownTable(
      ["PR", "Title", "Priority", "Exact head", "Idle", "Why"],
      prRows(queues.waiting, issueMap)
    ).trimEnd(),
    "",
    "## 3. Needs attention",
    "",
    markdownTable(
      ["PR", "Title", "Priority", "Exact head", "Idle", "Why"],
      prRows(queues.attention, issueMap)
    ).trimEnd(),
    "",
    "## 4. Draft intake",
    "",
    markdownTable(
      ["PR", "Title", "Priority", "Exact head", "Idle", "Why"],
      prRows(queues.draft, issueMap)
    ).trimEnd(),
    "",
    "## Open-PR file overlaps",
    "",
    markdownTable(
      ["PRs", "Shared files"],
      overlaps.map(({ left, right, shared }) => [
        `#${left} / #${right}`,
        shared.map((path) => `\`${path}\``).join("<br>"),
      ])
    ).trimEnd(),
    "",
    "## Remote branches without an open PR",
    "",
    markdownTable(
      ["Branch", "Ahead / behind main", "Tip age", "Disposition"],
      orphanBranches.map((branch) => [
        `\`${escapeTable(branch.name)}\``,
        `${branch.ahead} / ${branch.behind}`,
        branch.ageDays === null ? "unknown" : `${branch.ageDays}d`,
        escapeTable(branch.disposition),
      ])
    ).trimEnd(),
    "",
    "Required PR-head checks: DCO, quality, build-e2e-required, and the canonical `conference-os-vercel` Preview. The separate exact-head review gate requires Vercel Agent Review or the documented independent Codex replacement. After merge, verify that the exact merge commit reaches READY as the `main` integration Preview before cleanup. This is not a Production deployment: Production changes only when `release` is deliberately advanced, after which the exact promoted SHA must reach READY in Production. See `docs/runbooks/merge-cadence.md` for the owner gate, promotion boundary, and cleanup protocol.",
    "",
  ];

  return lines.join("\n");
}

async function collectReport(repo, staleDays) {
  const prFields = [
    "number",
    "title",
    "url",
    "author",
    "createdAt",
    "updatedAt",
    "isDraft",
    "headRefName",
    "headRefOid",
    "mergeable",
    "mergeStateStatus",
    "closingIssuesReferences",
    "statusCheckRollup",
    "files",
  ].join(",");
  const [rawPullRequests, openIssues, branchPages] = await Promise.all([
    ghJson([
      "pr",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      prFields,
    ]),
    ghJson([
      "issue",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--limit",
      "500",
      "--json",
      "number,title,labels",
    ]),
    ghJson([
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/branches?per_page=100`,
    ]),
  ]);

  const generatedAt = new Date();
  const jobReferences = new Map(
    rawPullRequests.flatMap((pr) =>
      (pr.statusCheckRollup ?? [])
        .map((check) => actionsJobReference(check.detailsUrl, repo))
        .filter(Boolean)
        .map((reference) => [reference.jobId, reference])
    )
  );
  const runIds = new Set(
    [...jobReferences.values()].map(({ runId }) => runId)
  );
  const [workflowRunEntries, workflowJobPages] = await Promise.all([
    Promise.all(
    [...runIds].map(async (runId) => {
      try {
        return [
          runId,
          await ghJson(["api", `repos/${repo}/actions/runs/${runId}`]),
        ];
      } catch {
        return [runId, null];
      }
    })
    ),
    Promise.all(
      [...runIds].map(async (runId) => {
        try {
          const pages = await ghJson([
            "api",
            "--paginate",
            "--slurp",
            `repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`,
          ]);
          return pages.flatMap((page) => page.jobs ?? []);
        } catch {
          return [];
        }
      })
    ),
  ]);
  const workflowRuns = new Map(
    workflowRunEntries.filter(([, run]) => run !== null)
  );
  const workflowJobs = new Map(
    workflowJobPages.flat().map((job) => [String(job.id), job])
  );
  const pullRequestsWithProvenance = attachWorkflowProvenance(
    rawPullRequests,
    repo,
    workflowRuns,
    workflowJobs
  );
  const pullRequests = pullRequestsWithProvenance.map((pr) =>
    classifyPullRequest(pr, generatedAt, staleDays)
  );
  const issueMap = new Map(openIssues.map((issue) => [issue.number, issue]));
  const openPrBranches = new Set(pullRequests.map(({ headRefName }) => headRefName));
  const branches = branchPages.flat().filter(
    ({ name }) => name !== "main" && !openPrBranches.has(name)
  );
  const orphanBranches = await Promise.all(
    branches.map(async (branch) => {
      const comparison = await ghJson([
        "api",
        `repos/${repo}/compare/main...${encodeURIComponent(branch.name)}`,
      ]);
      return classifyBranch(branch, comparison, generatedAt);
    })
  );
  orphanBranches.sort((left, right) => left.name.localeCompare(right.name));

  return {
    repo,
    generatedAt,
    pullRequests,
    issueMap,
    overlaps: findPullRequestOverlaps(pullRequests),
    orphanBranches,
  };
}

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: node scripts/merge-cadence-report.mjs [--repo owner/name] [--output file] [--stale-days 3]"
    );
    return;
  }

  const report = renderReport(await collectReport(args.repo, args.staleDays));
  if (args.output) {
    await writeFile(args.output, report, "utf8");
  } else {
    process.stdout.write(report);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

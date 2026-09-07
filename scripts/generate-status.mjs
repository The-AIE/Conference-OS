#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Renders "what's the current state of this repo" from live GitHub state
 * (issues, PRs, and open-PR-body claims) via `gh` — for a human or for any AI
 * agent (Claude, Codex, Hermes, etc.) picking up work here cold.
 *
 * THIS SCRIPT is the source of truth, not a file it writes. Derived state
 * is not committed: an earlier design pushed docs/STATUS.md to `main` on
 * every run, which branch protection now rejects (GH006), so the committed
 * file went silently stale for two days while docs/CODEX-HANDOFF.md still
 * told agents to trust it (#672). A command that always re-derives beats a
 * file carrying a freshness promise it cannot keep.
 *
 * Usage: node scripts/generate-status.mjs [options]
 *   (no flag)          print the report to stdout — the canonical read path.
 *                      Default issue set is the **active fleet** (M0–M2 +
 *                      unassigned non-later). Pass --include-later or
 *                      --milestone all for the full open backlog.
 *   --milestone M0|M1|M2|M3|ATA_LAUNCH|GENERAL_RELEASE|HOMEPAGE_1_1|VENUS|EARTH|OPEN_SOURCE|MERCURY_SHIPPED|UNSCHEDULED|all
 *                      Restrict open issues to one classified milestone key.
 *   --include-later    Include M3 / later-labeled issues in the default view
 *   --publish          upsert the report into the `status-report`-labeled
 *                      mirror (always full backlog so the mirror stays complete)
 *   --summary          also append the report to $GITHUB_STEP_SUMMARY
 *   --write            write docs/STATUS.md locally (do not commit)
 */

import { execFileSync } from "node:child_process";
import { writeFileSync, appendFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { isMainModule } from "./lib/is-main.mjs";

import {
  filterIssuesForFleet,
  milestoneKeyFromIssue,
  EXECUTION_MILESTONE_TITLES,
  MILESTONE_FILTER_KEYS,
  UNSCHEDULED_MILESTONE_KEY,
} from "./agent-harness-lib.mjs";
import { collectLivePullRequestClaims } from "./check-active-work.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Label identifying the mirror issue this script publishes into. */
export const MIRROR_LABEL = "status-report";
export const MIRROR_TITLE = "ConferenceOS status (auto-generated mirror)";

function gh(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function ghJson(args) {
  return JSON.parse(gh(args));
}

function formatDate(iso) {
  return iso ? iso.slice(0, 10) : "unknown";
}

/**
 * Drop the mirror issue from the issue set.
 *
 * The mirror's body IS this whole report, so it necessarily mentions every
 * epic number — and `groupEpics` treats any body matching `#<epic>` as a child
 * of that epic. Left in, the report lists itself as a child of all 12 epics
 * and makes childless epics look occupied (#680). The mirror is a rendering
 * surface, not project work, so it is filtered at the source rather than
 * special-cased in each section.
 */
export function withoutMirrorIssue(issues) {
  return (Array.isArray(issues) ? issues : []).filter(
    (issue) => !(issue.labels ?? []).some((label) => label.name === MIRROR_LABEL)
  );
}

function fetchOpenIssues() {
  return withoutMirrorIssue(
    ghJson([
      "issue",
      "list",
      "--state",
      "open",
      "--limit",
      "300",
      "--json",
      "number,title,labels,body,createdAt,milestone",
    ])
  );
}

/**
 * Parse CLI flags for milestone filtering.
 * @returns {{ milestone: string|null, includeLater: boolean, publish: boolean, write: boolean, summary: boolean }}
 */
export function parseStatusArgs(argv = process.argv.slice(2)) {
  const args = {
    milestone: null,
    includeLater: false,
    publish: false,
    write: false,
    summary: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--publish") args.publish = true;
    else if (a === "--write") args.write = true;
    else if (a === "--summary") args.summary = true;
    else if (a === "--include-later") args.includeLater = true;
    else if (a === "--milestone") {
      const v = (argv[i + 1] ?? "").trim();
      i += 1;
      const normalized = v.toUpperCase();
      const allowed = new Set([
        ...MILESTONE_FILTER_KEYS.map((k) => k.toUpperCase()),
        "ALL",
      ]);
      if (!v || !allowed.has(normalized)) {
        throw new Error(
          `--milestone requires M0, M1, M2, M3, ${MILESTONE_FILTER_KEYS.filter((k) => !/^M[0-3]$/.test(k)).join(", ")}, or all`
        );
      }
      args.milestone = normalized === "ALL" ? "all" : normalized;
    } else if (a === "--help" || a === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return args;
}

/**
 * Count issues by execution milestone key (plus unassigned).
 * Exported for tests.
 */
export function countByMilestone(issues) {
  const counts = {
    M0: 0,
    M1: 0,
    M2: 0,
    M3: 0,
    ATA_LAUNCH: 0,
    GENERAL_RELEASE: 0,
    HOMEPAGE_1_1: 0,
    VENUS: 0,
    EARTH: 0,
    OPEN_SOURCE: 0,
    MERCURY_SHIPPED: 0,
    unscheduled: 0,
    unassigned: 0,
  };
  for (const issue of Array.isArray(issues) ? issues : []) {
    const key = milestoneKeyFromIssue(issue);
    if (key === UNSCHEDULED_MILESTONE_KEY) counts.unscheduled += 1;
    else if (key && Object.hasOwn(counts, key)) counts[key] += 1;
    else counts.unassigned += 1;
  }
  return counts;
}

function fetchOpenPrs() {
  return ghJson([
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    "200",
    "--json",
    "number,title,body,labels,isDraft,createdAt,updatedAt,url,headRefName",
  ]);
}

function fetchRecentMergedPrs(limit) {
  return ghJson([
    "pr",
    "list",
    "--state",
    "merged",
    "--limit",
    String(limit),
    "--json",
    "number,title,mergedAt,closingIssuesReferences",
  ]);
}

function groupEpics(issues) {
  const epics = issues.filter((i) => /\bEPIC\b/i.test(i.title));
  const nonEpics = issues.filter((i) => !/\bEPIC\b/i.test(i.title));

  return epics
    .map((epic) => {
      const children = nonEpics.filter((i) =>
        new RegExp(`#${epic.number}\\b`).test(i.body ?? "")
      );
      return { epic, children };
    })
    .sort((a, b) => a.epic.number - b.epic.number);
}

function standaloneIssues(issues, epics) {
  const childNumbers = new Set(
    epics.flatMap(({ children }) => children.map((c) => c.number))
  );
  const epicNumbers = new Set(epics.map(({ epic }) => epic.number));
  return issues.filter(
    (i) => !childNumbers.has(i.number) && !epicNumbers.has(i.number)
  );
}

function bucketPrsByGate(prs) {
  const buckets = {
    schema: [],
    tierc: [],
    majorBump: [],
    draft: [],
    routine: [],
  };
  for (const pr of prs) {
    const labels = pr.labels.map((l) => l.name);
    if (pr.isDraft) buckets.draft.push(pr);
    else if (labels.includes("owner-gate-schema")) buckets.schema.push(pr);
    else if (labels.includes("owner-gate-tierc")) buckets.tierc.push(pr);
    else if (labels.includes("owner-gate-major-bump"))
      buckets.majorBump.push(pr);
    else buckets.routine.push(pr);
  }
  return buckets;
}

export function render({
  issues,
  allIssues,
  prs,
  merged,
  claims,
  filterNote,
}) {
  const epics = groupEpics(issues);
  const standalone = standaloneIssues(issues, epics);
  const buckets = bucketPrsByGate(prs);
  const now = process.env.STATUS_GENERATED_AT ?? new Date().toISOString();
  const milestoneCounts = countByMilestone(allIssues ?? issues);

  const lines = [];
  lines.push("# ConferenceOS status");
  lines.push("");
  lines.push(
    "**Auto-generated. Do not hand-edit — edit `scripts/generate-status.mjs` " +
      "instead.** This report is a point-in-time render, refreshed by " +
      "`.github/workflows/status-refresh.yml` on every push to `main` and " +
      "on a schedule. If the timestamp below is not recent, do not trust it " +
      "— re-derive with `node scripts/generate-status.mjs` (#672)."
  );
  lines.push("");
  lines.push(`_Generated: ${now}_`);
  if (filterNote) {
    lines.push("");
    lines.push(`_Issue filter: ${filterNote}_`);
  }
  lines.push("");
  lines.push("## Start here (any agent, any session)");
  lines.push("");
  lines.push(
    "1. Read `docs/CODEX-HANDOFF.md` — the operating protocol (worktree " +
      "isolation, open-PR-body claims, schema/Tier-C gating, DCO)."
  );
  lines.push("2. Read `AGENTS.md` — IP posture and repo-wide conventions.");
  lines.push(
    "3. Read `docs/MILESTONES.md` — execution milestones M0–M3. Fleet " +
      "default is M0 → M1 → M2; skip M3 unless asked."
  );
  lines.push(
    "4. Before spending model tokens on an issue: " +
      "`node scripts/agent-preflight.mjs --issue <n>` then " +
      "`node scripts/agent-dispatch-packet.mjs --issue <n>` " +
      "(see `docs/runbooks/agent-efficiency.md`)."
  );
  lines.push(
    "5. Read `docs/concurrent-agents.md` — the full claim/worktree protocol " +
      "this status doc's \"In-flight claims\" section reflects."
  );
  lines.push(
    "6. Check `docs/design/` for the current schema batch plan(s) before " +
      "touching `prisma/schema.prisma` on any epic listed below — a design " +
      "pass already resolved cross-issue field/model coupling for planned " +
      "waves; don't redesign from scratch."
  );
  lines.push(
    "7. Every PR needs authenticated review evidence for its exact current " +
      "head before merge. `.github/workflows/pr-risk-triage.yml` labels risk " +
      "but never merges; schema and auth/consent/security-surface Tier-C " +
      "PRs need explicit manual authorization from Claude (delegated); " +
      "secrets- or billing-surface Tier-C PRs still need Mark — see " +
      "`docs/runbooks/merge-cadence.md`."
  );
  lines.push("");

  lines.push("## Execution milestones (M0–M3)");
  lines.push("");
  lines.push(
    `Open counts (full backlog): **M0** ${milestoneCounts.M0}, **M1** ${milestoneCounts.M1}, **M2** ${milestoneCounts.M2}, **M3** ${milestoneCounts.M3}, **ATA_LAUNCH** ${milestoneCounts.ATA_LAUNCH}, **GENERAL_RELEASE** ${milestoneCounts.GENERAL_RELEASE}, **HOMEPAGE_1_1** ${milestoneCounts.HOMEPAGE_1_1}, **VENUS** ${milestoneCounts.VENUS}, **EARTH** ${milestoneCounts.EARTH}, **OPEN_SOURCE** ${milestoneCounts.OPEN_SOURCE}, **MERCURY_SHIPPED** ${milestoneCounts.MERCURY_SHIPPED}, unscheduled ${milestoneCounts.unscheduled}, unassigned ${milestoneCounts.unassigned}.`
  );
  lines.push("");
  lines.push(
    `- ${EXECUTION_MILESTONE_TITLES.M0}: https://github.com/The-AIE/conference-os/milestone/6`
  );
  lines.push(
    `- ${EXECUTION_MILESTONE_TITLES.M1}: https://github.com/The-AIE/conference-os/milestone/7`
  );
  lines.push(
    `- ${EXECUTION_MILESTONE_TITLES.M2}: https://github.com/The-AIE/conference-os/milestone/8`
  );
  lines.push(
    `- ${EXECUTION_MILESTONE_TITLES.M3}: https://github.com/The-AIE/conference-os/milestone/9`
  );
  lines.push("");
  lines.push(
    "Filter locally: `node scripts/generate-status.mjs --milestone M0` " +
      "(or M1/M2/M3). Default stdout hides M3; use `--include-later` or " +
      "`--milestone all` for the full set. Scheduled `--publish` always " +
      "includes later."
  );
  lines.push("");

  lines.push("## Open epics");
  lines.push("");
  if (epics.length === 0) {
    lines.push("_None currently open._");
  } else {
    for (const { epic, children } of epics) {
      const openChildren = children.length;
      lines.push(`### #${epic.number} — ${epic.title}`);
      lines.push("");
      lines.push(`${openChildren} open child issue(s) reference this epic:`);
      if (openChildren > 0) {
        for (const child of children) {
          lines.push(`- #${child.number} — ${child.title}`);
        }
      }
      lines.push("");
    }
  }

  lines.push("## Other open issues (not part of a listed epic)");
  lines.push("");
  if (standalone.length === 0) {
    lines.push("_None._");
  } else {
    for (const issue of standalone.slice(0, 60)) {
      const labels = issue.labels.map((l) => l.name).join(", ");
      lines.push(
        `- #${issue.number} — ${issue.title}${labels ? ` _(${labels})_` : ""}`
      );
    }
    if (standalone.length > 60) {
      lines.push(`- _...and ${standalone.length - 60} more._`);
    }
  }
  lines.push("");

  lines.push("## Open pull requests");
  lines.push("");
  lines.push(
    `${prs.length} open — ${buckets.schema.length} schema (Claude-authorized), ` +
      `${buckets.tierc.length} Tier-C (manual auth — Claude for auth/consent/security, Mark for secrets/billing), ` +
      `${buckets.majorBump.length} major dependency bump (owner-gated), ` +
      `${buckets.draft.length} draft, ${buckets.routine.length} routine ` +
      `(exact-head review required).`
  );
  lines.push("");

  const prSection = (title, list, note) => {
    if (list.length === 0) return;
    lines.push(`### ${title}`);
    if (note) lines.push(`_${note}_`);
    lines.push("");
    for (const pr of list) {
      lines.push(`- #${pr.number} — ${pr.title} (\`${pr.headRefName}\`)`);
    }
    lines.push("");
  };

  prSection(
    "Schema — Claude authorization required",
    buckets.schema,
    "Merging to main applies committed migrations only to shared nonproduction (delegated to Claude, 2026-08-02, per cos-schema's single-claimant discipline). A later authorized release promotion may apply them to Production via `prisma migrate deploy` in scripts/build.mjs — that promotion remains Mark's separate, drift-checked call. Ship the migration file, rehearse, and never merge two schema PRs concurrently."
  );
  prSection(
    "Tier-C — manual authorization required",
    buckets.tierc,
    "Touches auth, money, consent, or security-sensitive surfaces. Authorized by Claude directly for auth/consent/security-surface reasons (delegated by Mark, 2026-08-03), same review rigor as before — EXCEPT when flagged for secrets/API-keys/env-vars or billing/pricing/payments specifically, which stay Mark's; check the actual changed files, the flag alone doesn't distinguish the reason."
  );
  prSection(
    "Major dependency bump — owner review required",
    buckets.majorBump,
    "Dependabot major-version bumps require exact-head review plus explicit owner authorization before landing."
  );
  prSection("Draft", buckets.draft);
  prSection("Routine — exact-head review required", buckets.routine);

  lines.push("## In-flight claims (open PR bodies)");
  lines.push("");
  if (claims.length === 0) {
    lines.push("_No current open-PR-body claims._");
  } else {
    lines.push("| PR | Claim slug | Last activity (UTC) |");
    lines.push("|---|---|---|");
    for (const claim of claims) {
      const pr = claim.url
        ? `[#${claim.pullRequestNumber}](${claim.url})`
        : `#${claim.pullRequestNumber}`;
      lines.push(
        `| ${pr} | \`${claim.slug}\` | ${claim.signal.toISOString()} |`
      );
    }
  }
  lines.push("");

  lines.push("## Recently merged");
  lines.push("");
  for (const pr of merged.slice(0, 20)) {
    const closed = pr.closingIssuesReferences
      ?.map((i) => `#${i.number}`)
      .join(", ");
    lines.push(
      `- ${formatDate(pr.mergedAt)} — #${pr.number} ${pr.title}${
        closed ? ` (closes ${closed})` : ""
      }`
    );
  }
  lines.push("");

  return lines.join("\n") + "\n";
}

/**
 * Find the mirror issue by label. Returns its number, or null.
 *
 * Matched by label rather than title so a retitle by hand does not orphan
 * the mirror and start a duplicate. Only open issues are considered: if the
 * mirror is deliberately closed, publishing should open a fresh one rather
 * than resurrect it.
 */
export function findMirrorIssue(listJson) {
  const issues = Array.isArray(listJson) ? listJson : [];
  const withLabel = issues.filter((issue) =>
    (issue.labels ?? []).some((label) => label.name === MIRROR_LABEL)
  );
  if (withLabel.length === 0) return null;
  // Oldest wins, so repeated runs converge on one mirror instead of
  // ping-ponging between duplicates if two ever exist.
  return withLabel.sort((a, b) => a.number - b.number)[0].number;
}

function publishMirror(output) {
  // The label must exist before it can be applied. `gh label create` exits
  // non-zero and writes to stderr when it already does — which is the normal
  // steady state, so stderr is discarded. Letting that surface would print an
  // "error" line on every scheduled run, and a log that cries wolf is a log
  // nobody reads.
  try {
    execFileSync(
      "gh",
      [
        "label",
        "create",
        MIRROR_LABEL,
        "--description",
        "Auto-generated repo status mirror (#672)",
        "--color",
        "0e8a16",
      ],
      { cwd: repoRoot, stdio: "ignore" }
    );
  } catch {
    // Already present — nothing to do.
  }

  // Staged outside the repo so a failed run can never leave an untracked
  // artifact behind for the next agent to trip over.
  const bodyPath = resolve(tmpdir(), `cos-status-mirror-${process.pid}.md`);
  writeFileSync(bodyPath, output);

  try {
    const existing = findMirrorIssue(
      ghJson(["issue", "list", "--state", "open", "--label", MIRROR_LABEL, "--json", "number,labels"])
    );

    if (existing) {
      gh(["issue", "edit", String(existing), "--body-file", bodyPath]);
      console.log(`Updated mirror issue #${existing}.`);
    } else {
      const url = gh([
        "issue",
        "create",
        "--title",
        MIRROR_TITLE,
        "--label",
        MIRROR_LABEL,
        "--body-file",
        bodyPath,
      ]).trim();
      console.log(`Created mirror issue ${url}. Pin it once by hand so it stays discoverable.`);
    }
  } finally {
    try {
      unlinkSync(bodyPath);
    } catch {
      // Best effort; a leftover file in tmpdir is harmless.
    }
  }
}

function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseStatusArgs(argv);
  } catch (err) {
    console.error(err.message ?? err);
    process.exit(2);
  }

  if (args.help) {
    console.log(`Usage: node scripts/generate-status.mjs [options]

  (default)           Active fleet issues only (M0–M2 + unassigned non-later)
  --milestone M0|…|all  Filter open issues to one milestone (or all)
  --include-later     Include M3 / later in the default view
  --publish           Upsert full-backlog mirror issue (always includes later)
  --summary           Append to $GITHUB_STEP_SUMMARY
  --write             Write docs/STATUS.md locally (do not commit)
`);
    process.exit(0);
  }

  const shouldWrite = args.write;
  const shouldPublish = args.publish;
  const shouldSummarize = args.summary;

  // Publish always uses the full open set so the mirror issue stays a complete
  // inventory; interactive default stays token-cheap (active fleet only).
  const allIssues = fetchOpenIssues();
  const filterOpts = shouldPublish
    ? { milestone: "all", includeLater: true }
    : {
        milestone: args.milestone,
        includeLater: args.includeLater || args.milestone === "all",
      };

  // When --milestone all, filterIssuesForFleet returns everything.
  const issues = filterIssuesForFleet(allIssues, filterOpts);

  let filterNote = null;
  if (shouldPublish) {
    filterNote = "full backlog (publish mode)";
  } else if (args.milestone && args.milestone !== "all") {
    filterNote = `milestone ${args.milestone} only`;
  } else if (args.milestone === "all" || args.includeLater) {
    filterNote = "full backlog (--include-later / --milestone all)";
  } else {
    filterNote = `active fleet only (M0–M2); ${countByMilestone(allIssues).M3} M3 issues hidden — pass --include-later`;
  }

  const prs = fetchOpenPrs();
  const merged = fetchRecentMergedPrs(30);
  const claims = collectLivePullRequestClaims(prs);

  const output = render({
    issues,
    allIssues,
    prs,
    merged,
    claims,
    filterNote,
  });

  if (shouldSummarize && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, output);
  }

  if (shouldPublish) {
    publishMirror(output);
  }

  if (shouldWrite) {
    writeFileSync(resolve(repoRoot, "docs/STATUS.md"), output);
    console.log("Wrote docs/STATUS.md");
  }

  // Default read path: no side-effect flags means print the report.
  if (!shouldWrite && !shouldPublish && !shouldSummarize) {
    process.stdout.write(output);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}

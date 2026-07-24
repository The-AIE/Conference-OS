#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Regenerates docs/STATUS.md from live GitHub state (issues, PRs,
 * docs/active-work.md) via `gh`. This file is the source of truth for
 * "what's the current state of this repo" — for a human or for any AI
 * agent (Claude, Codex, Hermes, etc.) picking up work here cold.
 *
 * It is regenerated automatically by .github/workflows/status-refresh.yml
 * on every push to main and on a schedule, so it cannot go stale the way
 * a hand-written snapshot doc does. Never hand-edit docs/STATUS.md —
 * edit this script instead.
 *
 * Usage: node scripts/generate-status.mjs [--write]
 *   (no flag) prints to stdout; --write writes docs/STATUS.md.
 */

import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

function fetchOpenIssues() {
  return ghJson([
    "issue",
    "list",
    "--state",
    "open",
    "--limit",
    "300",
    "--json",
    "number,title,labels,body,createdAt",
  ]);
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
    "number,title,labels,isDraft,createdAt,headRefName",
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

function readActiveWorkClaims() {
  try {
    const content = readFileSync(
      resolve(repoRoot, "docs/active-work.md"),
      "utf8"
    );
    const rows = content
      .split("\n")
      .filter((line) => line.trim().startsWith("|"))
      .filter((line) => !line.includes("Claimed at") && !/^\|[\s-]+\|/.test(line));
    return rows;
  } catch {
    return [];
  }
}

function render({ issues, prs, merged, claims }) {
  const epics = groupEpics(issues);
  const standalone = standaloneIssues(issues, epics);
  const buckets = bucketPrsByGate(prs);
  const now = process.env.STATUS_GENERATED_AT ?? new Date().toISOString();

  const lines = [];
  lines.push("# ConferenceOS status");
  lines.push("");
  lines.push(
    "**Auto-generated. Do not hand-edit — edit `scripts/generate-status.mjs` " +
      "instead.** Regenerated on every push to `main` and on a schedule by " +
      "`.github/workflows/status-refresh.yml`, so this always reflects live " +
      "GitHub state, not a point-in-time snapshot."
  );
  lines.push("");
  lines.push(`_Generated: ${now}_`);
  lines.push("");
  lines.push("## Start here (any agent, any session)");
  lines.push("");
  lines.push(
    "1. Read `docs/CODEX-HANDOFF.md` — the operating protocol (worktree " +
      "isolation, active-work claims, schema/Tier-C gating, DCO)."
  );
  lines.push("2. Read `AGENTS.md` — IP posture and repo-wide conventions.");
  lines.push(
    "3. Read `docs/concurrent-agents.md` — the full claim/worktree protocol " +
      "this status doc's \"In-flight claims\" section reflects."
  );
  lines.push(
    "4. Check `docs/design/` for the current schema batch plan(s) before " +
      "touching `prisma/schema.prisma` on any epic listed below — a design " +
      "pass already resolved cross-issue field/model coupling for planned " +
      "waves; don't redesign from scratch."
  );
  lines.push(
    "5. Schema PRs and Tier-C (auth/money/consent/security) PRs never " +
      "auto-merge — they need explicit owner authorization. Everything else " +
      "auto-merges on green required checks via `.github/workflows/pr-auto-merge.yml`."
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
    `${prs.length} open — ${buckets.schema.length} schema (owner-gated), ` +
      `${buckets.tierc.length} Tier-C (owner-gated), ` +
      `${buckets.majorBump.length} major dependency bump (owner-gated), ` +
      `${buckets.draft.length} draft, ${buckets.routine.length} routine ` +
      `(auto-merges on green).`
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
    "Schema — owner authorization required",
    buckets.schema,
    "Merging fires a live `prisma db push` at production. Rehearse via the Neon schema rehearsal workflow before merge; never merge two schema PRs concurrently."
  );
  prSection(
    "Tier-C — owner authorization required",
    buckets.tierc,
    "Touches auth, money, consent, or security-sensitive surfaces."
  );
  prSection(
    "Major dependency bump — owner review required",
    buckets.majorBump,
    "Dependabot major-version bumps are excluded from auto-merge by design; review before landing."
  );
  prSection("Draft", buckets.draft);
  prSection("Routine — auto-merges on green required checks", buckets.routine);

  lines.push("## In-flight claims (docs/active-work.md)");
  lines.push("");
  if (claims.length === 0) {
    lines.push("_No active claims — trunk is quiescent._");
  } else {
    lines.push("| Claimed at (UTC) | Slug | Scope | Session |");
    lines.push("|---|---|---|---|");
    for (const row of claims) {
      lines.push(row);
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

function main() {
  const shouldWrite = process.argv.includes("--write");

  const issues = fetchOpenIssues();
  const prs = fetchOpenPrs();
  const merged = fetchRecentMergedPrs(30);
  const claims = readActiveWorkClaims();

  const output = render({ issues, prs, merged, claims });

  if (shouldWrite) {
    writeFileSync(resolve(repoRoot, "docs/STATUS.md"), output);
    console.log("Wrote docs/STATUS.md");
  } else {
    process.stdout.write(output);
  }
}

main();

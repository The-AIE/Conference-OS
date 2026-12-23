/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared helpers for the agent efficiency harness: milestone classification,
 * issue readiness, and dispatch sizing. Pure functions only — no `gh` calls —
 * so unit tests stay offline.
 */

export const UNSCHEDULED_MILESTONE_KEY = "UNSCHEDULED";
export const LATER_MILESTONE_KEY = "M3";
export const MERCURY_SHIPPED_KEY = "MERCURY_SHIPPED";
export const LAUNCH_MILESTONE_KEY = "LAUNCH";

/**
 * Neutral default for the LAUNCH class: a JavaScript regular expression
 * matched against the trimmed milestone title. Override with
 * LAUNCH_MILESTONE_TITLE_PATTERN. Anchored so a title that merely contains
 * the word does not collide with legacy milestones.
 */
export const DEFAULT_LAUNCH_MILESTONE_TITLE_PATTERN = "^Launch$";
export const LAUNCH_MILESTONE_TITLE_PATTERN_ENV =
  "LAUNCH_MILESTONE_TITLE_PATTERN";

/**
 * Compile the launch-title pattern.
 * Unset → the neutral default.
 * Set but empty, or not a valid regular expression → throw.
 * A pattern that cannot be compiled must not be treated as "no match":
 * that is the same answer as "not a launch milestone".
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {RegExp}
 */
export function compileLaunchMilestonePattern(env = process.env) {
  if (!env || typeof env !== "object") {
    throw new Error(
      `${LAUNCH_MILESTONE_TITLE_PATTERN_ENV} could not be read; refusing to classify unmatched milestones.`
    );
  }
  const hasOverride = Object.prototype.hasOwnProperty.call(
    env,
    LAUNCH_MILESTONE_TITLE_PATTERN_ENV
  );
  if (!hasOverride) {
    return new RegExp(DEFAULT_LAUNCH_MILESTONE_TITLE_PATTERN);
  }
  const raw = env[LAUNCH_MILESTONE_TITLE_PATTERN_ENV];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(
      `${LAUNCH_MILESTONE_TITLE_PATTERN_ENV} is set but empty; refusing to classify unmatched milestones.`
    );
  }
  try {
    return new RegExp(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `${LAUNCH_MILESTONE_TITLE_PATTERN_ENV} is not a valid regular expression (${message}); refusing to classify unmatched milestones.`
    );
  }
}

/**
 * @param {string} title
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
function titleMatchesLaunchMilestone(title, env) {
  const re = compileLaunchMilestonePattern(env);
  re.lastIndex = 0;
  return re.test(title);
}

/**
 * Exact GitHub milestone title → key → disposition.
 *
 * LAUNCH is not a row here. classifyMilestoneTitle matches it with
 * LAUNCH_MILESTONE_TITLE_PATTERN, or with
 * DEFAULT_LAUNCH_MILESTONE_TITLE_PATTERN when that env var is unset.
 * Legacy M0–M3 aliasing runs first, so a legacy title that contains
 * "launch" stays on its legacy key.
 *
 * Disposition:
 *   legacy-active — M0–M2: always in the default fleet set (historical behavior)
 *   active        — current-era: in the default set unless the issue is `later`
 *   parked        — M3: excluded unless includeLater
 *   unscheduled   — shipped / not a dispatch target (Mercury); excluded like M3
 *                   but isLaterIssue stays false
 *
 * Unknown titles are not in this table; classifyMilestoneTitle returns
 * UNSCHEDULED for them. Missing/blank titles stay null.
 */
export const MILESTONE_TABLE = Object.freeze([
  Object.freeze({
    title: "1.0 — General Release",
    key: "GENERAL_RELEASE",
    disposition: "active",
  }),
  Object.freeze({
    title: "1.1 — Configurable Homepage",
    key: "HOMEPAGE_1_1",
    disposition: "active",
  }),
  Object.freeze({ title: "Venus (2.0)", key: "VENUS", disposition: "active" }),
  Object.freeze({ title: "Earth (3.0)", key: "EARTH", disposition: "active" }),
  Object.freeze({
    title: "Open Source Release",
    key: "OPEN_SOURCE",
    disposition: "active",
  }),
  Object.freeze({
    title: "Mercury (shipped 2026-08)",
    key: MERCURY_SHIPPED_KEY,
    disposition: "unscheduled",
  }),
  Object.freeze({
    title: "M0 — Launch foundation",
    key: "M0",
    disposition: "legacy-active",
  }),
  Object.freeze({
    title: "M1 — Luma path",
    key: "M1",
    disposition: "legacy-active",
  }),
  Object.freeze({ title: "M2 — Core OS", key: "M2", disposition: "legacy-active" }),
  Object.freeze({
    title: "M3 — Later / nice-to-have",
    key: LATER_MILESTONE_KEY,
    disposition: "parked",
  }),
]);

const TITLE_TO_KEY = new Map(MILESTONE_TABLE.map((row) => [row.title, row.key]));
const LEGACY_MILESTONE_KEYS = Object.freeze(["M0", "M1", "M2", "M3"]);
const LEGACY_ACTIVE_MILESTONE_KEYS = Object.freeze(["M0", "M1", "M2"]);

/** Legacy routing aliases, defined alongside current milestones in docs/MILESTONES.md. */
export const EXECUTION_MILESTONE_TITLES = Object.freeze({
  M0: "M0 — Launch foundation",
  M1: "M1 — Luma path",
  M2: "M2 — Core OS",
  M3: "M3 — Later / nice-to-have",
});

export const ACTIVE_MILESTONE_KEYS = Object.freeze([
  ...LEGACY_ACTIVE_MILESTONE_KEYS,
  LAUNCH_MILESTONE_KEY,
  "GENERAL_RELEASE",
  "HOMEPAGE_1_1",
  "VENUS",
  "EARTH",
  "OPEN_SOURCE",
]);

/** Keys accepted by `--milestone` (plus `all`) and by filterIssuesForFleet. */
export const MILESTONE_FILTER_KEYS = Object.freeze([
  LAUNCH_MILESTONE_KEY,
  ...new Set(MILESTONE_TABLE.map((row) => row.key)),
  UNSCHEDULED_MILESTONE_KEY,
]);

const TIER_C_LABELS = new Set([
  "owner-gate-tierc",
  "blocks-launch",
  "risk",
  "compliance",
]);

const TIER_C_TITLE_RE =
  /\b(stripe|clerk|webhook|encrypt|pii|consent|checkout|payment|authz|acl|ticket.?tailor)\b/i;

/**
 * Map a GitHub milestone title to a classification key.
 * Exact table titles win, then legacy M0–M3 aliases, then the launch
 * pattern. Missing/blank → null. Anything else → "UNSCHEDULED".
 * Legacy M0–M3 keys still accept the bare key and key-as-prefix aliases.
 *
 * @param {string|null|undefined} title
 * @param {NodeJS.ProcessEnv} [env]
 */
export function classifyMilestoneTitle(title, env = process.env) {
  if (!title || typeof title !== "string") return null;
  const t = title.trim();
  if (!t) return null;

  const exact = TITLE_TO_KEY.get(t);
  if (exact) return exact;

  // Preserve legacy M0–M3 aliasing only (bare key and key-as-prefix).
  // Open-ended substring matching is intentionally gone — it collides with
  // current titles (e.g. both M0 and a launch title contain "launch").
  // Legacy wins over the launch pattern for the same reason.
  for (const key of LEGACY_MILESTONE_KEYS) {
    if (
      t === key ||
      t.startsWith(`${key} `) ||
      t.startsWith(`${key}—`) ||
      t.startsWith(`${key}–`) ||
      t.startsWith(`${key} -`)
    ) {
      return key;
    }
    if (t.replace(/–|—/g, "-").toLowerCase().startsWith(key.toLowerCase())) {
      return key;
    }
  }

  if (titleMatchesLaunchMilestone(t, env)) return LAUNCH_MILESTONE_KEY;

  return UNSCHEDULED_MILESTONE_KEY;
}

export function milestoneKeyFromIssue(issue, env = process.env) {
  const title = issue?.milestone?.title ?? null;
  return classifyMilestoneTitle(title, env);
}

export function labelNames(issue) {
  return (issue?.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name)).filter(Boolean);
}

export function hasLabel(issue, name) {
  return labelNames(issue).includes(name);
}

/** Heuristic size for model routing. Prefer explicit size:* labels. */
export function estimateIssueSize(issue) {
  const labels = labelNames(issue);
  for (const l of labels) {
    const m = /^size:(s|m|l)$/i.exec(l);
    if (m) return m[1].toUpperCase();
  }

  const title = issue?.title ?? "";
  if (/\bEPIC\b/i.test(title)) return "L";
  if (hasLabel(issue, "bug") && !/\bEPIC\b/i.test(title)) return "S";

  const smallRe =
    /\b(footer|link|faq|header|overlap|lighthouse|ci cost|avatar|typo|copy|label)\b/i;
  if (smallRe.test(title)) return "S";

  const largeRe =
    /\b(integration|prisma 7|workflow|matchmaking|certificate|credly|pwa|scale|acl|segment|wizard|completion|automation|webhook|catalog)\b/i;
  if (largeRe.test(title) || hasLabel(issue, "integration")) return "L";

  return "M";
}

export function isTierCIssue(issue) {
  const labels = labelNames(issue);
  if (labels.some((l) => TIER_C_LABELS.has(l) || l.startsWith("owner-gate"))) {
    // risk/compliance alone is not always Tier C money path, but for dispatch
    // we mark review-heavy. owner-gate-tierc is definitive.
    if (labels.includes("owner-gate-tierc")) return true;
    if (labels.includes("blocks-launch")) return true;
  }
  const title = issue?.title ?? "";
  const body = issue?.body ?? "";
  if (/\bTier C\b/i.test(title) || /\bTier C\b/i.test(body)) return true;
  if (TIER_C_TITLE_RE.test(title) && (labels.includes("risk") || labels.includes("compliance") || labels.includes("integration"))) {
    return true;
  }
  // Ticketing integrations are money-path Tier C
  if (/\b(ticket\s*tailor|ticketing)\b/i.test(title) && labels.includes("integration")) return true;
  return false;
}

export function isLaterIssue(issue) {
  if (hasLabel(issue, "later")) return true;
  return milestoneKeyFromIssue(issue) === LATER_MILESTONE_KEY;
}

export function isMetaIssue(issue) {
  return hasLabel(issue, "status-report");
}

/**
 * Filter issues for status / fleet queues.
 * @param {object[]} issues
 * @param {{ milestone?: string|null, includeLater?: boolean }} opts
 *   milestone: a MILESTONE_FILTER_KEYS value, "all", or null
 *     null/undefined with includeLater false → default active set
 *       (legacy M0–M2, current-era active keys unless `later`, unassigned
 *       non-later). M3, MERCURY_SHIPPED, and UNSCHEDULED are excluded.
 *     "all" → everything
 */
export function filterIssuesForFleet(issues, opts = {}) {
  const list = Array.isArray(issues) ? issues : [];
  const milestone = opts.milestone ?? null;
  const includeLater = Boolean(opts.includeLater);

  if (milestone === "all") return list;

  if (milestone) {
    const key = String(milestone).toUpperCase();
    return list.filter((issue) => milestoneKeyFromIssue(issue) === key);
  }

  // Default active set: legacy M0–M2, current-era active keys (unless
  // later-labeled), plus unassigned that are not later/meta.
  return list.filter((issue) => {
    if (isMetaIssue(issue)) return false;
    const key = milestoneKeyFromIssue(issue);
    if (
      key === LATER_MILESTONE_KEY ||
      key === UNSCHEDULED_MILESTONE_KEY ||
      key === MERCURY_SHIPPED_KEY
    ) {
      return includeLater;
    }
    if (key && LEGACY_ACTIVE_MILESTONE_KEYS.includes(key)) return true;
    if (key && ACTIVE_MILESTONE_KEYS.includes(key)) {
      return includeLater ? true : !isLaterIssue(issue);
    }
    if (!key) return includeLater ? true : !isLaterIssue(issue);
    return false;
  });
}

/**
 * Evaluate whether an agent may start work on an issue (no side effects).
 * @returns {{ ok: boolean, blockers: string[], warnings: string[], meta: object }}
 */
export function evaluatePreflight(issue, context = {}) {
  const blockers = [];
  const warnings = [];
  const allowLater = Boolean(context.allowLater);
  const allowClaimed = Boolean(context.allowClaimed);
  const allowExistingPr = Boolean(context.allowExistingPr);
  const maxMutatingLanes = context.maxMutatingLanes ?? 3;

  if (!issue) {
    return {
      ok: false,
      blockers: ["Issue not found or not provided."],
      warnings: [],
      meta: {},
    };
  }

  if (issue.state && issue.state !== "OPEN" && issue.state !== "open") {
    blockers.push(`Issue #${issue.number} is not open (state=${issue.state}).`);
  }

  if (isMetaIssue(issue)) {
    blockers.push(`Issue #${issue.number} is a status-report mirror — not product work.`);
  }

  const milestoneKey = milestoneKeyFromIssue(issue);
  const size = estimateIssueSize(issue);
  const tierC = isTierCIssue(issue);
  const labels = labelNames(issue);

  if (isLaterIssue(issue) && !allowLater) {
    blockers.push(
      `Issue #${issue.number} is parked (later / M3). Pass --allow-later only if Mark re-prioritized it.`
    );
  }

  if (!allowLater && milestoneKey === LATER_MILESTONE_KEY) {
    if (!blockers.some((b) => b.includes("parked"))) {
      blockers.push(`Issue #${issue.number} is on M3 — Later. Not in the active fleet queue.`);
    }
  }

  if (milestoneKey === UNSCHEDULED_MILESTONE_KEY) {
    const unrecognizedTitle = issue.milestone?.title ?? "";
    blockers.push(
      `Issue #${issue.number} has an unrecognized milestone ("${unrecognizedTitle}") — needs triage before dispatch.`
    );
  }

  if (!allowClaimed && hasLabel(issue, "agent-claimed")) {
    blockers.push(
      `Issue #${issue.number} has label agent-claimed — another agent owns it.`
    );
  }

  if (!allowClaimed && hasLabel(issue, "mini-pool")) {
    blockers.push(
      `Issue #${issue.number} is reserved for mini-pool — do not dispatch from this machine.`
    );
  }

  const openPrs = Array.isArray(context.openPrs) ? context.openPrs : [];
  const relatedPrs = openPrs.filter((pr) => {
    const title = pr.title ?? "";
    const body = pr.body ?? "";
    const head = pr.headRefName ?? "";
    const n = issue.number;
    return (
      new RegExp(`#${n}\\b`).test(title) ||
      new RegExp(`#${n}\\b`).test(body) ||
      head.includes(`issue-${n}`) ||
      head.includes(`/${n}-`) ||
      head.endsWith(`-${n}`)
    );
  });

  if (relatedPrs.length > 0 && !allowExistingPr) {
    blockers.push(
      `Open PR already targets #${issue.number}: ${relatedPrs
        .map((p) => `#${p.number} (${p.headRefName ?? "?"})`)
        .join(", ")}. Pass --allow-existing-pr to continue.`
    );
  } else if (relatedPrs.length > 0) {
    warnings.push(
      `Open PR(s) already reference #${issue.number}: ${relatedPrs
        .map((p) => `#${p.number}`)
        .join(", ")}.`
    );
  }

  const claims = Array.isArray(context.claims) ? context.claims : [];
  const issueClaimHits = claims.filter((row) => {
    const text = typeof row === "string" ? row : JSON.stringify(row);
    return new RegExp(`#${issue.number}\\b`).test(text) || text.includes(`issue-${issue.number}`);
  });
  if (issueClaimHits.length > 0 && !allowClaimed) {
    warnings.push(
      `An open PR body may already claim #${issue.number} (${issueClaimHits.length} live claim(s)). Confirm before double-claiming.`
    );
  }

  if (claims.length >= maxMutatingLanes) {
    warnings.push(
      `${claims.length} open-PR-body claims are live (soft cap ${maxMutatingLanes}). Prefer waiting or finishing a lane before starting another.`
    );
  }

  if (!milestoneKey) {
    warnings.push(
      `Issue #${issue.number} has no recognized routing milestone. See docs/MILESTONES.md for legacy M0–M3 aliases and current milestones before a large fan-out.`
    );
  }

  if (tierC) {
    warnings.push(
      "Tier-C / high-review surface — use a strong model, cross-vendor review, no unattended auto-merge."
    );
  }

  if (size === "L") {
    warnings.push("Estimated size L — consider splitting before a single PR if scope creeps.");
  }

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    meta: {
      number: issue.number,
      title: issue.title,
      milestoneKey,
      milestoneTitle: issue.milestone?.title ?? null,
      size,
      tierC,
      labels,
      relatedPrNumbers: relatedPrs.map((p) => p.number),
    },
  };
}

/**
 * Build a bounded dispatch packet (markdown) for one issue.
 */
export function buildDispatchPacket(issue, preflightResult, options = {}) {
  const meta = preflightResult?.meta ?? {};
  const size = meta.size ?? estimateIssueSize(issue);
  const tierC = meta.tierC ?? isTierCIssue(issue);
  const milestoneKey = meta.milestoneKey ?? milestoneKeyFromIssue(issue);
  const body = (issue.body ?? "").trim();
  const maxBody = options.maxBodyChars ?? 2500;
  const bodyTrimmed =
    body.length > maxBody
      ? `${body.slice(0, maxBody)}\n\n…_[truncated ${body.length - maxBody} chars — open the issue for full text]_`
      : body;

  const modelHint =
    tierC || size === "L"
      ? "strong / top tier (Tier C or large)"
      : size === "S"
        ? "fast / cheap tier"
        : "mid tier (default)";

  const lines = [];
  lines.push(`# Dispatch packet — #${issue.number}`);
  lines.push("");
  lines.push(`**Title:** ${issue.title}`);
  lines.push(
    `**Milestone:** ${milestoneKey ?? "unassigned"}${
      meta.milestoneTitle ? ` (${meta.milestoneTitle})` : ""
    }`
  );
  lines.push(`**Size (heuristic):** ${size}`);
  lines.push(`**Tier C:** ${tierC ? "yes — full review required" : "no"}`);
  lines.push(`**Model hint:** ${modelHint}`);
  lines.push(
    `**Labels:** ${(meta.labels ?? labelNames(issue)).join(", ") || "(none)"}`
  );
  lines.push(`**URL:** ${issue.url ?? `https://github.com/The-AIE/conference-os/issues/${issue.number}`}`);
  lines.push("");
  lines.push("## Contract");
  lines.push("");
  lines.push("- **One issue → one worktree → one PR → exit.** Do not chain other issues in this session.");
  lines.push("- Open the PR before mutating and put exactly one `- Active-work claim: <lowercase-kebab-slug>` line in its body; PR closure releases it.");
  lines.push("- Read `AGENTS.md`, `docs/README.md`, and the legacy/current milestone definitions in `docs/MILESTONES.md` only as needed — do not dump full logs or re-summarize the whole repo.");
  lines.push("- Files: stay within the issue scope; schema is single-claimant additive-only.");
  lines.push("");
  lines.push("## Done when");
  lines.push("");
  lines.push("- Acceptance criteria in the issue body are met (or gaps called out explicitly).");
  lines.push("- `npx prisma generate && npm run typecheck:ci` clean for **new** errors vs branch point.");
  lines.push("- `npm run build` succeeds — production build catches parse-level errors typecheck alone can miss.");
  lines.push("- `npx vitest run` passes **in full**, not just tests you touched — an unrelated same-day feature once broke 7 tests across 4 files with no overlap in the diff.");
  lines.push("- `npm run auth:boundary:check` and `npm run lint` clean.");
  lines.push("- PR opened with DCO (`git commit -s`) and a short summary.");
  lines.push("");
  lines.push("## Return format (only)");
  lines.push("");
  lines.push("```");
  lines.push("PASS|FAIL");
  lines.push("SHA: <head>");
  lines.push("PR: <url or none>");
  lines.push("Files: <comma-separated paths>");
  lines.push("Verify: <commands + result>");
  lines.push("Blocker: <none or one line>");
  lines.push("```");
  lines.push("");
  lines.push("Do **not** paste green CI logs, full diffs, or successful verbose test output.");
  lines.push("");

  if (preflightResult?.warnings?.length) {
    lines.push("## Preflight warnings");
    lines.push("");
    for (const w of preflightResult.warnings) lines.push(`- ${w}`);
    lines.push("");
  }

  if (preflightResult?.blockers?.length) {
    lines.push("## Preflight blockers");
    lines.push("");
    for (const b of preflightResult.blockers) lines.push(`- ${b}`);
    lines.push("");
    lines.push("_Packet emitted for inspection only — do not start work until blockers clear._");
    lines.push("");
  }

  lines.push("## Issue body");
  lines.push("");
  lines.push(bodyTrimmed || "_(empty body)_");
  lines.push("");
  lines.push("## References");
  lines.push("");
  lines.push("- `docs/MILESTONES.md` — legacy M0–M3 routing aliases and current release milestones");
  lines.push("- `AGENTS.md` — worktree, claims, gates, and contribution rules");
  lines.push("- `docs/README.md` — documentation index and precedence");
  lines.push("");

  return lines.join("\n");
}

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// sensor-health.mjs — daily CI sensor-health audit.
//
// A required lane that has never been
// green is BLIND, not passing — its failures carry no information because
// nobody is reacting to them. This loop makes blindness visible within a day
// instead of after weeks (see conference-os#1336, where the authz matrix was
// red for its entire life and nobody noticed the sensor had never worked).
//
// Classification per active workflow (sampled from its most recent runs):
//   BLIND   — >=3 completed runs with a trustworthy id and attempt, and
//             zero successes ever in the sample. A run whose id or attempt
//             is invalid cannot establish BLIND.
//   FAILING — was green once, but latest completed run failed and no
//             success within the last SENSOR_WINDOW_DAYS days.
//   IDLE    — no in-window activity, OR every observation of each retained
//             attempt is a non-target skip on a declared workflow and no
//             superseded success falls inside the window.
//   OK      — everything else.
//
// Actor-filtered workflows: TARGET_ACTORS_BY_WORKFLOW is a static,
// hand-maintained map from workflow path (or name) to the login(s) that
// workflow's job `if:` actually admits. It is not inferred by parsing
// the workflow YAML. A retained attempt is exempt only when every
// observation is a completed skip on a mapped workflow whose actor is
// outside that entry's target set. A newer duplicate cannot exempt it.
// Undeclared workflows keep today's classification — every skip counts.
//
// Approximation: GitHub's workflow_run.actor (and triggering_actor) is
// the account that triggered THAT event (e.g. whoever applied a label).
// That is not always pull_request.user.login, which is what the
// workflow's `if:` filters on. The discriminator uses actor.login
// because that is what the runs API returns.
//
// Advisory first, per doctrine: findings land in a standing issue that is
// updated in place, with a comment (=notification) only when the finding set
// actually changes. Persistently BLIND sensors (≥3 consecutive daily runs)
// additionally get a dedicated issue so the finding cannot sit unread.
// Auto-file failure must not swallow the digest: post the report first,
// escalate second, and only then fail the run (a silent watchdog is the
// disease this treats).
//
// Consecutive BLIND-run counts live on the standing report issue — an HTML
// comment next to the existing fingerprint, the durable artifact this script
// already reads/writes. The only valid persisted shape is the complete
// envelope:
//   <!-- sensor-health-blind-streak: {"date":"YYYY-MM-DD","streaks":{...}} -->
// Anything else (bare maps, extra keys, non-integer values, missing
// fields) is corrupt. If the stored UTC date equals today, do not
// increment — reuse counts so a same-day rerun can still escalate an
// already-≥3 sensor via the open-issue comment path without inflating.
// Daily digest comments fire only when the finding set changes, so they
// cannot represent consecutive unchanged-BLIND days.
//
// ABSENT (no streak comment) is a fresh start. CORRUPT (unparseable JSON
// or wrong shape) is not treated as empty: post the daily report first,
// preserve the corrupt comment (do not write a reset map — that is the
// evidence), then fail the run like an auto-file error. A fresh valid map
// is written only after a run that started from absent-or-valid state.
//
// Streak maps are null-prototype objects so names like `__proto__` and
// `constructor` are own keys. Keys are `name@@path` (workflow path, else
// id). Escalation issue titles still use the display name; two workflows
// that share a name can therefore share one escalation issue — documented
// limit, non-blocking.
//
// Listings paginate per_page=100 up to 50 pages and are exhaustive-or-loud:
// a short page with no title match is an exhaustive miss (create is
// allowed); a full page at the cap with no match is incomplete — refuse to
// create, and for the standing-report lookup refuse all state writes.
// Escalation dedup lists OPEN issues with no label filter. Closed
// escalation issues stay closed; a later ≥3-run streak files a fresh issue.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY. Flags: --post (upsert issue; without
// it, prints the report and exits), SENSOR_WINDOW_DAYS (default 14).

import { isMainModule } from "./lib/is-main.mjs";

const KNOWN_FLAGS = new Set(["--post"]);
export const ISSUE_TITLE = "🩺 Sensor health (daily)";
export const RUN_SAMPLE = 100;
export const MIN_RUNS_FOR_BLIND = 3;
export const MIN_CONSECUTIVE_BLIND = 3;
export const WINDOW_DAYS_DEFAULT = 14;
export const ESCALATION_LABELS = ["bug", "sensor-health"];
export const ISSUE_LIST_PAGE_SIZE = 100;
export const ISSUE_LIST_MAX_PAGES = 50;
export const STREAK_KEY_SEP = "@@";
export const BLIND_STREAK_ABSENT = "absent";
export const BLIND_STREAK_VALID = "valid";
export const BLIND_STREAK_CORRUPT = "corrupt";

// Static declaration of actor-filtered workflows. Keyed by workflow
// path (preferred) or name. Values are the login(s) the workflow admits.
// Only these workflows get any skip exemption; every other workflow's
// classification is unchanged.
export const TARGET_ACTORS_BY_WORKFLOW = Object.freeze({
  ".github/workflows/dependabot-risk-triage.yml": Object.freeze(["dependabot[bot]"]),
});

const UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UTC_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:Z|\+00:00)$/;
const STREAK_COMMENT_RE = /<!-- sensor-health-blind-streak: (.*) -->/;

export function blindIssueTitle(sensorName) {
  return `🩺 Sensor BLIND ≥3 days: ${sensorName}`;
}

export function utcDateString(now = new Date()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function sensorKey(row) {
  const stable = row.path || (row.id != null ? String(row.id) : "");
  if (!stable) return row.name;
  return `${row.name}${STREAK_KEY_SEP}${stable}`;
}

function emptyStreakMap() {
  return Object.create(null);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function copyStreakMap(source) {
  const streaks = emptyStreakMap();
  for (const [key, value] of Object.entries(source)) {
    streaks[key] = value;
  }
  return streaks;
}

function isValidStreakValue(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function extractStreakComment(body) {
  const match = (body || "").match(STREAK_COMMENT_RE);
  return match ? match[0] : null;
}

function createGh({ token, fetchImpl = globalThis.fetch }) {
  return async function gh(path, init = {}) {
    const method = init.method || "GET";
    const res = await fetchImpl(`https://api.github.com${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init.headers || {}),
      },
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`${method} ${path} -> ${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
  };
}

export function runActorLogin(run) {
  const actor = run?.actor;
  if (typeof actor === "string" && actor.length > 0) return actor;
  if (actor && typeof actor.login === "string") return actor.login;
  return "";
}

export function declaredTargetActors(workflow) {
  if (!workflow || typeof workflow !== "object") return null;
  for (const key of [workflow.path, workflow.name]) {
    if (typeof key === "string" && Object.hasOwn(TARGET_ACTORS_BY_WORKFLOW, key)) {
      return TARGET_ACTORS_BY_WORKFLOW[key];
    }
  }
  return null;
}

// A completed `skipped` run is non-target only when the workflow is in
// TARGET_ACTORS_BY_WORKFLOW and the run's actor is not in that entry's
// target set. Missing actor is not a target login, so a skip with no
// actor on a declared workflow is non-target. Failures never qualify.
// Approximation: actor.login is not always pull_request.user.login.
export function isNonTargetSkip(run, workflow) {
  if (run?.status !== "completed" || run?.conclusion !== "skipped") {
    return false;
  }
  const targets = declaredTargetActors(workflow);
  if (targets == null) return false;
  const actor = runActorLogin(run);
  return !targets.includes(actor);
}

// A retained attempt is a non-target skip only when every observation of
// that attempt is one. The representative row can be a newer duplicate;
// its actor and conclusion alone must not grant the exemption.
function attemptIsNonTargetSkip(run, workflow) {
  const observations = run?.sensorAttemptObservations;
  if (!Array.isArray(observations) || observations.length === 0) {
    return isNonTargetSkip(run, workflow);
  }
  return observations.every((observation) => isNonTargetSkip(observation, workflow));
}

function classifyCanonicalRuns(
  runs,
  windowDays,
  workflow,
  cutoff,
  unidentified = []
) {
  const completed = runs.filter((r) => r.status === "completed");
  const unidentifiedSuccesses = unidentified.filter((r) => r.conclusion === "success");
  const unidentifiedDatedInWindow = unidentifiedSuccesses.filter(
    (r) => Number.isFinite(r.sensorTimestamp) && r.sensorTimestamp >= cutoff
  );
  const evidence = completed.filter((r) => !attemptIsNonTargetSkip(r, workflow));
  const successes = completed.filter(
    (r) => r.conclusion === "success" || r.sensorObservedSuccess
  );
  // Canonical rows carry the newest known success across retained and superseded
  // attempts, so use it even when the retained attempt itself succeeded.
  const successTimestamp = (r) => r.sensorSuccessTimestamp ?? r.sensorTimestamp;
  // A retained attempt outside the window can still carry an in-window success
  // from a superseded attempt; that success keeps the sensor in the window.
  const inWindow = completed.filter(
    (r) =>
      r.sensorTimestamp >= cutoff ||
      (r.sensorSuccessTimestamp !== null &&
        r.sensorSuccessTimestamp !== undefined &&
        r.sensorSuccessTimestamp >= cutoff)
  );
  const successInWindow = successes.some((r) => successTimestamp(r) >= cutoff) ||
    unidentifiedDatedInWindow.length > 0;
  const newestSuccess = successes.reduce(
    (best, r) => (best === null || successTimestamp(r) > successTimestamp(best) ? r : best),
    null
  );
  // Use the preserved success date whenever the row carries success metadata,
  // even when it is missing, so an undated success never borrows the date of a
  // newer failure observation. Rows without that metadata keep their own date.
  let newestSuccessDate =
    (newestSuccess && newestSuccess.sensorSuccessDateKnown
      ? newestSuccess.sensorSuccessCreatedAt
      : newestSuccess?.created_at
    )?.slice(0, 10);
  // A dated success without a trustworthy id or attempt still dates the last
  // green. An undated one proves the sensor was green but supplies no date.
  const newestUnidentifiedDated = unidentifiedSuccesses
    .filter((r) => Number.isFinite(r.sensorTimestamp))
    .reduce((best, r) => (best === null || r.sensorTimestamp > best.sensorTimestamp ? r : best), null);
  if (newestUnidentifiedDated !== null) {
    const identifiedStamp = newestSuccess === null ? Number.NEGATIVE_INFINITY : successTimestamp(newestSuccess);
    if (newestSuccess === null || newestUnidentifiedDated.sensorTimestamp > identifiedStamp || newestSuccessDate === undefined) {
      newestSuccessDate = newestUnidentifiedDated.created_at?.slice(0, 10);
    }
  } else if (newestSuccess === null && unidentifiedSuccesses.length > 0) {
    newestSuccessDate = undefined;
  }
  const anySuccess = successes.length > 0 || unidentifiedSuccesses.length > 0;
  const latest = completed[0] ?? null;

  // Exempt only when every observation of each retained attempt is a
  // non-target skip. A newer duplicate must not grant that by itself.
  // An in-window success on a superseded attempt still counts as green.
  // Empty completed still falls through to the existing IDLE.
  const supersededSuccessInWindow = completed.some(
    (r) => Number.isFinite(r.sensorSuccessTimestamp) && r.sensorSuccessTimestamp >= cutoff
  );
  if (completed.length > 0 && evidence.length === 0 && !supersededSuccessInWindow && unidentifiedDatedInWindow.length === 0) {
    return {
      state: "IDLE",
      detail: `${completed.length} completed runs sampled, all non-target skips`,
    };
  }

  if (
    completed.length >= MIN_RUNS_FOR_BLIND &&
    successes.length === 0 &&
    unidentifiedSuccesses.length === 0
  ) {
    return { state: "BLIND", detail: `${completed.length} completed runs sampled, never green` };
  }
  if (
    anySuccess &&
    ((latest &&
    latest.conclusion !== "success" &&
    !successInWindow &&
    inWindow.length > 0) ||
    (successes.length === 0 && unidentifiedSuccesses.length > 0 &&
      unidentifiedDatedInWindow.length === 0 && completed.length > 0))
  ) {
    const lastGreen = newestSuccessDate ?? "unknown";
    return { state: "FAILING", detail: `latest run ${latest.conclusion}; last green ${lastGreen}` };
  }
  if (inWindow.length === 0 && unidentifiedDatedInWindow.length === 0) {
    const last = latest
      ? `; latest ever: ${latest.conclusion} ${latest.created_at?.slice(0, 10)}`
      : "";
    const warn = latest && latest.conclusion !== "success" ? " ⚠️" : "";
    return { state: "IDLE", detail: `no completed runs in ${windowDays}d${last}${warn}` };
  }
  const lastGreen = newestSuccessDate ?? "n/a";
  return { state: "OK", detail: `last green ${lastGreen}` };
}

export function classify(runs, windowDays = WINDOW_DAYS_DEFAULT, workflow = null) {
  const cutoff = Date.now() - windowDays * 86400_000;
  const normalized = canonicalRunObservations(runs, cutoff);
  return classifyCanonicalRuns(
    normalized.runs,
    windowDays,
    workflow,
    cutoff,
    normalized.unidentified
  );
}

export function parseBlindStreaks(body) {
  const match = (body || "").match(STREAK_COMMENT_RE);
  if (!match) {
    return {
      status: BLIND_STREAK_ABSENT,
      date: null,
      streaks: emptyStreakMap(),
    };
  }
  try {
    const parsed = JSON.parse(match[1]);
    if (!isPlainObject(parsed)) {
      return {
        status: BLIND_STREAK_CORRUPT,
        date: null,
        streaks: emptyStreakMap(),
      };
    }
    const keys = Object.keys(parsed);
    if (
      keys.length !== 2 ||
      !Object.hasOwn(parsed, "date") ||
      !Object.hasOwn(parsed, "streaks")
    ) {
      return {
        status: BLIND_STREAK_CORRUPT,
        date: null,
        streaks: emptyStreakMap(),
      };
    }
    if (
      typeof parsed.date !== "string" ||
      !UTC_DATE_RE.test(parsed.date) ||
      !isPlainObject(parsed.streaks)
    ) {
      return {
        status: BLIND_STREAK_CORRUPT,
        date: null,
        streaks: emptyStreakMap(),
      };
    }
    for (const value of Object.values(parsed.streaks)) {
      if (!isValidStreakValue(value)) {
        return {
          status: BLIND_STREAK_CORRUPT,
          date: null,
          streaks: emptyStreakMap(),
        };
      }
    }
    return {
      status: BLIND_STREAK_VALID,
      date: parsed.date,
      streaks: copyStreakMap(parsed.streaks),
    };
  } catch {
    return {
      status: BLIND_STREAK_CORRUPT,
      date: null,
      streaks: emptyStreakMap(),
    };
  }
}

function readStreakCount(previous, row) {
  const key = sensorKey(row);
  if (!Object.hasOwn(previous, key)) return 0;
  return previous[key];
}

export function nextBlindStreaks(previous, blindRows, { previousDate = null, utcDate } = {}) {
  const next = emptyStreakMap();
  const sameDay =
    typeof previousDate === "string" &&
    typeof utcDate === "string" &&
    previousDate === utcDate;
  const rows = [...blindRows].sort((a, b) => sensorKey(a).localeCompare(sensorKey(b)));
  for (const row of rows) {
    const prior = readStreakCount(previous, row);
    next[sensorKey(row)] = sameDay ? prior || 1 : prior + 1;
  }
  return next;
}

function githubUtcTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = value.match(UTC_TIMESTAMP_RE);
  if (!match) return null;
  const parts = match.slice(1, 7).map(Number);
  const fraction = match[7] || "";
  const milliseconds = Number(fraction.padEnd(3, "0").slice(0, 3));
  const instant = new Date(0);
  instant.setUTCFullYear(parts[0], parts[1] - 1, parts[2]);
  instant.setUTCHours(parts[3], parts[4], parts[5], milliseconds);
  if (
    instant.getUTCFullYear() !== parts[0] ||
    instant.getUTCMonth() !== parts[1] - 1 ||
    instant.getUTCDate() !== parts[2] ||
    instant.getUTCHours() !== parts[3] ||
    instant.getUTCMinutes() !== parts[4] ||
    instant.getUTCSeconds() !== parts[5] ||
    instant.getUTCMilliseconds() !== milliseconds
  ) {
    return null;
  }
  // Keep sub-millisecond digits so ordering does not collapse distinct runs.
  const subMillisecond = Number(fraction.padEnd(6, "0").slice(3, 6)) / 1000;
  return instant.getTime() + subMillisecond;
}

function canonicalGitHubId(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && String(parsed) === value ? parsed : null;
}

function canonicalRunAttempt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function canonicalWorkflowText(workflow) {
  const path = typeof workflow.path === "string" ? workflow.path : "";
  const name = typeof workflow.name === "string" ? workflow.name : "";
  return `${path}\u0000${name}`;
}

function compareWorkflowPaths(a, b) {
  const left = typeof a.path === "string" ? a.path : "";
  const right = typeof b.path === "string" ? b.path : "";
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalActiveWorkflows(workflows) {
  const identified = new Map();
  for (const workflow of Array.isArray(workflows) ? workflows : []) {
    if (workflow?.state !== "active") continue;
    const id = canonicalGitHubId(workflow.id);
    if (id === null) continue;
    const candidate = { ...workflow, id };
    const current = identified.get(id);
    if (!current || canonicalWorkflowText(candidate) < canonicalWorkflowText(current)) {
      identified.set(id, candidate);
    }
  }
  return [...identified.values()].sort((a, b) => a.id - b.id);
}

function deterministicObservation(current, candidate) {
  if (candidate.sensorTimestamp !== current.sensorTimestamp) {
    return candidate.sensorTimestamp > current.sensorTimestamp ? candidate : current;
  }
  const observationText = (run) =>
    [run.conclusion, run.event, run.created_at, runActorLogin(run)].join("\u0000");
  const currentText = observationText(current);
  const candidateText = observationText(candidate);
  return candidateText < currentText ? candidate : current;
}

function successesOf(entry) {
  return entry.observations.filter((run) => run.conclusion === "success");
}

function canonicalRunObservations(runs, cutoff) {
  const identified = new Map();
  let inferenceEligible = true;
  // Completed runs without a trustworthy id or attempt are kept apart. They
  // cannot establish BLIND or fill the window by themselves, but a success
  // among them still proves the sensor was green, and a dated in-window
  // success among them is in-window activity. An in-window (or unplaceable)
  // pull_request_target row among them vetoes shared-startup inference.
  const unidentified = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    if (run?.status !== "completed") continue;
    const id = canonicalGitHubId(run.id);
    const attempt = canonicalRunAttempt(run.run_attempt);
    if (id === null || attempt === null) {
      const stamp = githubUtcTimestamp(run.created_at);
      unidentified.push({
        conclusion: run.conclusion,
        sensorTimestamp: stamp ?? Number.NEGATIVE_INFINITY,
        created_at: stamp === null ? null : run.created_at,
      });
      if (
        run.event === "pull_request_target" &&
        (stamp === null || stamp >= cutoff)
      ) {
        inferenceEligible = false;
      }
      continue;
    }
    const parsedTimestamp = githubUtcTimestamp(run.created_at);
    // An unplaceable trusted run still counts for BLIND/FAILING classification:
    // a dropped green run must not turn a healthy sensor BLIND. It only vetoes
    // shared-startup inference when it is itself a pull_request_target run.
    const sensorTimestamp = parsedTimestamp ?? Number.NEGATIVE_INFINITY;
    const candidate = { ...run, id, run_attempt: attempt, sensorTimestamp };
    const current = identified.get(id);
    if (!current || attempt > current.attempt) {
      identified.set(id, {
        attempt,
        run: candidate,
        observations: [candidate],
        // Successes from superseded attempts still prove the sensor was green.
        supersededSuccesses: current ? [...current.supersededSuccesses, ...successesOf(current)] : [],
      });
    } else if (attempt === current.attempt) {
      current.observations.push(candidate);
      current.run = deterministicObservation(current.run, candidate);
    } else if (candidate.conclusion === "success") {
      current.supersededSuccesses.push(candidate);
    }
  }

  const canonical = [...identified.values()].map((entry) => {
    // Only the retained (latest) attempt speaks for a run id. A superseded
    // attempt with an unplaceable created_at must not veto shared-startup
    // inference; an unplaceable pull_request_target observation of the
    // retained attempt still does.
    if (
      entry.observations.some(
        (run) => run.event === "pull_request_target" && run.sensorTimestamp === Number.NEGATIVE_INFINITY
      )
    ) {
      inferenceEligible = false;
    }
    const conclusions = new Set(entry.observations.map((run) => run.conclusion));
    const conflict = conclusions.size > 1;
    // Sampling uses any in-window completed pull_request_target observation
    // of the retained attempt, whatever the conclusion. A newer non-target
    // row must not replace it. The startup_failure veto stays in the sample.
    const samplingTarget = conflict
      ? null
      : entry.observations.reduce((best, run) => {
          if (run.event !== "pull_request_target" || run.status !== "completed") return best;
          if (run.sensorTimestamp === Number.NEGATIVE_INFINITY || run.sensorTimestamp < cutoff) return best;
          return best === null || run.sensorTimestamp > best.sensorTimestamp ? run : best;
        }, null);
    // Any observation of the retained attempt can be the pull_request_target one;
    // a conflict is disputed target evidence whichever observation represents it.
    // The target observation and the window check must describe the same
    // observation: an out-of-window target row must not veto because a
    // conflicting non-target observation is current.
    if (
      conflict &&
      entry.observations.some(
        (run) =>
          run.event === "pull_request_target" &&
          (run.sensorTimestamp === Number.NEGATIVE_INFINITY || run.sensorTimestamp >= cutoff)
      )
    ) {
      inferenceEligible = false;
    }
    // A disputed attempt can pair an older success with a newer failure. The
    // success keeps its own timestamp and created_at so the window check and
    // the last-green date describe the success, not the failure observation.
    const successObservations = [...successesOf(entry), ...entry.supersededSuccesses];
    const latestSuccess = successObservations.reduce(
      (best, run) => (best === null || run.sensorTimestamp > best.sensorTimestamp ? run : best),
      null
    );
    return {
      ...entry.run,
      // Exemption reads every observation. A newer duplicate must not replace
      // the actor or conclusion that decision uses.
      sensorAttemptObservations: entry.observations,
      sensorSamplingEvent: samplingTarget ? samplingTarget.event : entry.run.event,
      sensorSamplingTimestamp: samplingTarget ? samplingTarget.sensorTimestamp : entry.run.sensorTimestamp,
      sensorConclusionConflict: conflict,
      // A disputed attempt that any observation reports green is not "never green".
      sensorObservedSuccess: latestSuccess !== null,
      sensorSuccessTimestamp: latestSuccess ? latestSuccess.sensorTimestamp : null,
      sensorSuccessCreatedAt: latestSuccess ? latestSuccess.created_at ?? null : null,
      sensorSuccessDateKnown: latestSuccess !== null,
    };
  });
  canonical.sort(
    (a, b) =>
      b.sensorTimestamp - a.sensorTimestamp ||
      (canonicalGitHubId(b.id) ?? 0) - (canonicalGitHubId(a.id) ?? 0)
  );
  return { runs: canonical, inferenceEligible, unidentified };
}

// Compare the same event across workflows, even when a different trigger
// succeeded. API conclusions identify the symptom, not the policy decision.
function inWindowSamplingTargets(runs, cutoff, inferenceEligible) {
  if (!inferenceEligible) return null;
  const targets = [];
  for (const run of runs) {
    const event = run.sensorSamplingEvent ?? run.event;
    const timestamp = run.sensorSamplingTimestamp ?? run.sensorTimestamp;
    if (event !== "pull_request_target" || run.status !== "completed") continue;
    if (timestamp < cutoff) continue;
    if (run.sensorConclusionConflict) return null;
    targets.push(run);
  }
  return targets;
}

function newestSamplingTarget(targets) {
  return targets.reduce((best, run) => {
    const stamp = run.sensorSamplingTimestamp ?? run.sensorTimestamp;
    const bestStamp = best.sensorSamplingTimestamp ?? best.sensorTimestamp;
    if (stamp !== bestStamp) return stamp > bestStamp ? run : best;
    const id = canonicalGitHubId(run.id) ?? 0;
    const bestId = canonicalGitHubId(best.id) ?? 0;
    return id > bestId ? run : best;
  });
}

function targetStartupSample(runs, cutoff, inferenceEligible) {
  const targets = inWindowSamplingTargets(runs, cutoff, inferenceEligible);
  if (!targets || targets.length < MIN_RUNS_FOR_BLIND ||
      !targets.every((r) => r.conclusion === "startup_failure")) return null;
  return { count: targets.length, runId: newestSamplingTarget(targets).id };
}

function targetSampleShort(runs, cutoff, inferenceEligible) {
  const targets = inWindowSamplingTargets(runs, cutoff, inferenceEligible);
  if (!targets) return false;
  return targets.length > 0 &&
    targets.length < MIN_RUNS_FOR_BLIND &&
    targets.some((run) => run.conclusion === "startup_failure");
}

function sharedStartupDiagnosis(rows) {
  const sharedRows = Object.freeze(rows.filter((row) => row.targetStartup));
  const signature = sharedRows.length >= 2
    ? `SHARED_STARTUP:${sharedRows.map((row) => row.id).sort((a, b) => a - b).join(",")}`
    : null;
  return Object.freeze({ rows: sharedRows, signature });
}

function renderReport({
  repo,
  windowDays,
  rows,
  fingerprint,
  sharedDiagnosis,
  streakState = null,
  preservedStreakComment = null,
}) {
  const findings = rows.filter((r) => r.state === "BLIND" || r.state === "FAILING");
  const shared = sharedDiagnosis.rows;
  const icon = { BLIND: "🔴", FAILING: "🟠", IDLE: "⚪", OK: "🟢" };
  const lines = [
    `Daily sensor-health audit for \`${repo}\` — window ${windowDays}d, sample ${RUN_SAMPLE} runs/workflow.`,
    "",
    "A **BLIND** sensor has never been green: its failures carry no information and whatever it guards is unverified.",
    "",
    ...(shared.length >= 2 ? [
      `**Shared startup failures** in ${shared.length} workflows. All sampled completed \`pull_request_target\` runs in the window failed at startup.`,
      "Check the linked run annotations together before retrying individual PRs. If GitHub blocked the event, review the [public repository policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target) with a maintainer. Other triggers can still pass.",
      "",
    ] : []),
    "| Sensor | State | Detail |",
    "| --- | --- | --- |",
    ...rows.map((r) => `| ${r.name} (\`${r.path}\`) | ${icon[r.state]} ${r.state} | ${r.detail} |`),
    "",
    findings.length === 0
      ? "**No blind or failing sensors.**"
      : `**${findings.length} sensor(s) need attention.** A blind sensor is fixed by making the lane pass or deleting it — never by ignoring it.`,
    "",
    `<!-- sensor-health-fingerprint: ${fingerprint} -->`,
  ];
  if (streakState) {
    lines.push(`<!-- sensor-health-blind-streak: ${JSON.stringify(streakState)} -->`);
  } else if (preservedStreakComment) {
    lines.push(preservedStreakComment);
  }
  return { body: lines.join("\n"), findings };
}

function escalationBody(row, streak, reportNumber) {
  return [
    `This sensor has been classified **BLIND** for **${streak} consecutive** daily sensor-health runs.`,
    "",
    "A BLIND sensor has never been green: its failures carry no information and whatever it guards is unverified.",
    "",
    "| Sensor | Path | Detail | Consecutive BLIND runs |",
    "| --- | --- | --- | --- |",
    `| ${row.name} | \`${row.path}\` | ${row.detail} | ${streak} |`,
    "",
    `Latest evidence from the daily digest: #${reportNumber}.`,
    "",
    `<!-- sensor-health-escalation: ${row.name} -->`,
  ].join("\n");
}

function isBenignLabelCreateError(err) {
  const text = err instanceof Error ? err.message : String(err);
  return /-> 422:/.test(text) && /already_exists/.test(text);
}

async function ensureLabels(gh, repo) {
  const labels = [
    {
      name: "sensor-health",
      color: "d93f0b",
      description: "Daily CI sensor-health audit",
    },
    {
      name: "bug",
      color: "d73a4a",
      description: "Something isn't working",
    },
  ];
  const errors = [];
  for (const label of labels) {
    try {
      await gh(`/repos/${repo}/labels`, {
        method: "POST",
        body: JSON.stringify(label),
      });
    } catch (err) {
      if (!isBenignLabelCreateError(err)) errors.push(err);
    }
  }
  return errors;
}

async function findIssueByTitlePaged(gh, repo, title, { state, labels } = {}) {
  const labelQuery = labels ? `&labels=${labels}` : "";
  for (let page = 1; page <= ISSUE_LIST_MAX_PAGES; page += 1) {
    const batch = await gh(
      `/repos/${repo}/issues?state=${state}&per_page=${ISSUE_LIST_PAGE_SIZE}${labelQuery}&page=${page}`
    );
    if (!Array.isArray(batch)) {
      throw new Error(
        `sensor-health: issue listing returned non-array (state=${state} page=${page})`
      );
    }
    const found = batch.find((issue) => issue.title === title && !issue.pull_request);
    if (found) {
      return { issue: found, exhaustive: true };
    }
    if (batch.length < ISSUE_LIST_PAGE_SIZE) {
      return { issue: null, exhaustive: true };
    }
  }
  return { issue: null, exhaustive: false };
}

async function findOpenIssueByTitle(gh, repo, title) {
  const result = await findIssueByTitlePaged(gh, repo, title, { state: "open" });
  if (result.issue) return result.issue;
  if (!result.exhaustive) {
    throw new Error(
      `sensor-health: open-issue listing incomplete (hit ${ISSUE_LIST_MAX_PAGES} full pages without finding ${title}); refusing to file a duplicate`
    );
  }
  return null;
}

async function escalateBlindSensor(gh, repo, row, streak, reportNumber) {
  const title = blindIssueTitle(row.name);
  const body = escalationBody(row, streak, reportNumber);
  const existing = await findOpenIssueByTitle(gh, repo, title);
  if (existing) {
    await gh(`/repos/${repo}/issues/${existing.number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
    console.log(`commented on existing BLIND escalation #${existing.number} for ${row.name}`);
    return { action: "comment", number: existing.number };
  }
  const issue = await gh(`/repos/${repo}/issues`, {
    method: "POST",
    body: JSON.stringify({ title, body, labels: ESCALATION_LABELS }),
  });
  console.log(`filed BLIND escalation #${issue.number} for ${row.name}`);
  return { action: "create", number: issue.number };
}

// The shared signature is appended last and is SHARED_STARTUP: followed by at
// least two canonical workflow ids. A workflow filename may itself contain
// "|SHARED_STARTUP:" (e.g. .github/workflows/ci|SHARED_STARTUP:notes.yml).
// A path ending in "|SHARED_STARTUP:<id>,<id>" is ordinary finding text.
// Mark that pipe with "~" so the suffix matcher cannot read it as a
// sensor-appended signature. A path ending in "~" would hide a real
// signature, so that tail is wrapped. Unmarked paths stay raw.
const SHARED_SIGNATURE_SUFFIX = /(?:^|(?<!~)\|)SHARED_STARTUP:[1-9]\d*(?:,[1-9]\d*)+$/;
const PATH_SIGNATURE_PIPE = /\|(?=SHARED_STARTUP:[1-9]\d*(?:,[1-9]\d*)+(?:$|\|))/g;
const MARKED_PATH_SIGNATURE_PIPE = /~\|(?=SHARED_STARTUP:[1-9]\d*(?:,[1-9]\d*)+(?:$|\|))/g;

function encodeFindingPath(path) {
  const text = String(path);
  PATH_SIGNATURE_PIPE.lastIndex = 0;
  const marked = text.replace(PATH_SIGNATURE_PIPE, "~|");
  const hidesAppended = marked.endsWith("~");
  const disguised = text.startsWith("!") && text.endsWith("!") && text.slice(1, -1).endsWith("~");
  if (!hidesAppended && !disguised) return marked;
  return `!${(hidesAppended ? marked : text).replaceAll("!", "!!")}!`;
}

function decodeOrdinaryFindings(ordinary) {
  MARKED_PATH_SIGNATURE_PIPE.lastIndex = 0;
  return ordinary.replace(MARKED_PATH_SIGNATURE_PIPE, "|");
}

export function splitFingerprint(fingerprint) {
  const text = String(fingerprint ?? "");
  const sharedMatch = text.match(SHARED_SIGNATURE_SUFFIX);
  const ordinary = sharedMatch ? text.slice(0, sharedMatch.index) : text;
  const parts = decodeOrdinaryFindings(ordinary).split("|").filter((part) => part && part !== "clean");
  return {
    findings: parts.sort().join("|"),
    shared: sharedMatch !== null,
  };
}

async function postReport(gh, repo, body, fingerprint, findings, existingIssue, sharedCount = 0, sampleWithheld = false) {
  let issue = existingIssue ?? null;

  if (issue && issue.state === "closed") {
    await gh(`/repos/${repo}/issues/${issue.number}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "open" }),
    });
  }

  const labelErrors = await ensureLabels(gh, repo);

  if (!issue) {
    issue = await gh(`/repos/${repo}/issues`, {
      method: "POST",
      body: JSON.stringify({ title: ISSUE_TITLE, body, labels: ["sensor-health"] }),
    });
    console.log(`created issue #${issue.number}`);
    return { issue, labelErrors };
  }

  const prev = (issue.body || "").match(/<!-- sensor-health-fingerprint: (.*) -->/);
  const changed = !prev || prev[1] !== fingerprint;
  const before = splitFingerprint(prev ? prev[1] : "");
  const after = splitFingerprint(fingerprint);
  // Membership churn inside an ongoing shared diagnosis (a workflow entering
  // or leaving the sampled set) updates the body but is not a new incident.
  const sharedPresenceChanged = Boolean(prev) && before.shared !== after.shared;
  const findingsChanged = !prev || before.findings !== after.findings;
  await gh(`/repos/${repo}/issues/${issue.number}`, {
    method: "PATCH",
    body: JSON.stringify({ body }),
  });
  if (changed && (findingsChanged || sharedPresenceChanged)) {
    const current = findings.map((f) => `${f.state} ${f.name}`).join("; ");
    let delta;
    if (sharedPresenceChanged && after.shared) {
      delta = `Shared \`pull_request_target\` startup failures detected in ${sharedCount} workflows.` +
        (findings.length ? ` Current findings: ${current}.` : "");
    } else if (sharedPresenceChanged && !after.shared && findings.length === 0) {
      // A shared-only signature can disappear because the diagnosis was
      // withheld, not because the other workflow recovered. Do not call that health.
      delta = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
    } else if (sharedPresenceChanged && !after.shared && !findingsChanged && findings.length > 0) {
      // A short sample, or a sample withheld because inference is ineligible,
      // can drop the signature while startup failures remain. That is withheld,
      // not a verified clearance. The neutral wording is the same one used when
      // no ordinary finding remains.
      delta = sampleWithheld
        ? "Shared `pull_request_target` startup diagnosis was cleared or withheld."
        : `Shared \`pull_request_target\` startup failures cleared. Current findings: ${current}.`;
    } else if (findings.length === 0) {
      delta = after.shared
        ? `No blind or failing sensors, but shared \`pull_request_target\` startup failures continue in ${sharedCount} workflows.`
        : "All previously reported sensors are healthy again. ✅";
    } else {
      delta = `Finding set changed. Current: ${current}.` +
        (after.shared ? ` Shared \`pull_request_target\` startup failures continue in ${sharedCount} workflows.` : "");
    }
    await gh(`/repos/${repo}/issues/${issue.number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: delta }),
    });
    console.log(`updated issue #${issue.number} (finding set changed — comment posted)`);
  } else {
    console.log(`updated issue #${issue.number} (no change)`);
  }
  return { issue, labelErrors };
}

export async function run({
  token,
  repo,
  post = false,
  windowDays = WINDOW_DAYS_DEFAULT,
  fetchImpl = globalThis.fetch,
  utcDate,
} = {}) {
  if (!token || !repo) {
    throw new Error("sensor-health: GITHUB_TOKEN and GITHUB_REPOSITORY are required");
  }

  const gh = createGh({ token, fetchImpl });
  const { workflows } = await gh(`/repos/${repo}/actions/workflows?per_page=100`);
  if (!Array.isArray(workflows)) {
    throw new Error(
      "sensor-health: workflow listing returned a non-array; refusing to classify or write state"
    );
  }
  const active = canonicalActiveWorkflows(workflows);
  const rows = [];
  const cutoff = Date.now() - windowDays * 86400_000;
  for (const wf of active) {
    const { workflow_runs } = await gh(
      `/repos/${repo}/actions/workflows/${wf.id}/runs?per_page=${RUN_SAMPLE}`
    );
    if (!Array.isArray(workflow_runs)) {
      throw new Error(
        `sensor-health: workflow runs listing for workflow ${wf.id} returned a non-array; refusing to classify or write state`
      );
    }
    const observations = canonicalRunObservations(workflow_runs, cutoff);
    rows.push({
      name: wf.name,
      path: wf.path,
      id: wf.id,
      ...classifyCanonicalRuns(
        observations.runs,
        windowDays,
        wf,
        cutoff,
        observations.unidentified
      ),
      targetStartup: targetStartupSample(
        observations.runs,
        cutoff,
        observations.inferenceEligible
      ),
      targetSampleShort: targetSampleShort(
        observations.runs,
        cutoff,
        observations.inferenceEligible
      ),
      // Visible to the delta selector the same way targetSampleShort is.
      // targetSampleShort stays false once canonicalization has already vetoed inference.
      inferenceIneligible: !observations.inferenceEligible,
    });
  }

  const shared = sharedStartupDiagnosis(rows);
  if (shared.rows.length >= 2) {
    // The same detail reaches existing escalation threads and the digest.
    for (const row of shared.rows) {
      const { count, runId } = row.targetStartup;
      row.detail += `; shared \`pull_request_target\` startup failures (${count} in window)`;
      const linkId = canonicalGitHubId(runId);
      if (linkId !== null) {
        row.detail += ` [run](https://github.com/${repo}/actions/runs/${linkId})`;
      }
    }
  }
  const order = { BLIND: 0, FAILING: 1, IDLE: 2, OK: 3 };
  rows.sort(
    (a, b) =>
      order[a.state] - order[b.state] ||
      a.name.localeCompare(b.name) ||
      compareWorkflowPaths(a, b) ||
      a.id - b.id
  );

  const findingFingerprint = rows
    .filter((r) => r.state === "BLIND" || r.state === "FAILING")
    .map((f) => `${f.state}:${encodeFindingPath(f.path)}`)
    .sort()
    .join("|");
  const fingerprint = [findingFingerprint, shared.signature]
    .filter(Boolean)
    .join("|") || "clean";

  if (!post) {
    const { body } = renderReport({
      repo,
      windowDays,
      rows,
      fingerprint,
      sharedDiagnosis: shared,
    });
    console.log(body);
    return { rows, fingerprint, posted: false };
  }

  // Streaks come from the standing report issue body (existing durable
  // state). Fetch it first so the digest we post already carries the
  // updated counts; escalation then uses those same counts.
  const today = utcDate || utcDateString();
  const reportLookup = await findIssueByTitlePaged(gh, repo, ISSUE_TITLE, {
    state: "all",
    labels: "sensor-health",
  });
  if (!reportLookup.issue && !reportLookup.exhaustive) {
    throw new Error(
      `sensor-health: standing-report listing incomplete (hit ${ISSUE_LIST_MAX_PAGES} full pages without finding ${ISSUE_TITLE}); refusing to create a duplicate or write state`
    );
  }
  const existingReport = reportLookup.issue;
  const previousState = parseBlindStreaks(existingReport?.body || "");
  const corrupt = previousState.status === BLIND_STREAK_CORRUPT;
  const streaks = corrupt
    ? emptyStreakMap()
    : nextBlindStreaks(
        previousState.streaks,
        rows.filter((r) => r.state === "BLIND"),
        { previousDate: previousState.date, utcDate: today }
      );
  const { body, findings } = renderReport({
    repo,
    windowDays,
    rows,
    fingerprint,
    sharedDiagnosis: shared,
    streakState: corrupt ? null : { date: today, streaks },
    preservedStreakComment: corrupt
      ? extractStreakComment(existingReport?.body || "")
      : null,
  });

  const sampleWithheld = rows.some((row) => row.targetSampleShort || row.inferenceIneligible) &&
    rows.some((row) => row.targetStartup || row.targetSampleShort || row.inferenceIneligible);
  const { issue, labelErrors } = await postReport(
    gh,
    repo,
    body,
    fingerprint,
    findings,
    existingReport,
    shared.rows.length,
    sampleWithheld
  );

  const errors = [...labelErrors];
  if (corrupt) {
    errors.push(
      new Error(
        "corrupt blind-streak state (unparseable JSON or wrong shape); refusing to reset stored comment"
      )
    );
  } else {
    const toEscalate = rows.filter(
      (r) => r.state === "BLIND" && (streaks[sensorKey(r)] || 0) >= MIN_CONSECUTIVE_BLIND
    );
    for (const row of toEscalate) {
      try {
        await escalateBlindSensor(gh, repo, row, streaks[sensorKey(row)], issue.number);
      } catch (err) {
        errors.push(err);
      }
    }
  }
  if (errors.length > 0) {
    throw new Error(
      `sensor-health: auto-file failed for ${errors.length} sensor(s): ${errors
        .map((e) => (e instanceof Error ? e.message : String(e)))
        .join("; ")}`
    );
  }

  return { rows, fingerprint, streaks, posted: true, issue };
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  fetchImpl = globalThis.fetch,
  exit = (code) => process.exit(code),
  utcDate,
} = {}) {
  const unknown = argv.filter((a) => !KNOWN_FLAGS.has(a));
  if (unknown.length > 0) {
    console.error(
      `sensor-health: unknown flag: ${unknown.join(" ")}\nusage: node scripts/sensor-health.mjs [--post]`
    );
    exit(2);
    return;
  }

  const token = env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    console.error("sensor-health: GITHUB_TOKEN and GITHUB_REPOSITORY are required");
    exit(1);
    return;
  }

  try {
    await run({
      token,
      repo,
      post: argv.includes("--post"),
      windowDays: Number(env.SENSOR_WINDOW_DAYS || WINDOW_DAYS_DEFAULT),
      fetchImpl,
      utcDate,
    });
  } catch (err) {
    console.error(String(err));
    exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(String(err));
    process.exit(1);
  });
}

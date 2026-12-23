/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  BLIND_STREAK_ABSENT,
  BLIND_STREAK_CORRUPT,
  BLIND_STREAK_VALID,
  ESCALATION_LABELS,
  ISSUE_LIST_MAX_PAGES,
  ISSUE_LIST_PAGE_SIZE,
  ISSUE_TITLE,
  MIN_RUNS_FOR_BLIND,
  TARGET_ACTORS_BY_WORKFLOW,
  blindIssueTitle,
  classify,
  main,
  parseBlindStreaks,
  run,
  sensorKey,
  splitFingerprint,
} from "./sensor-health.mjs";

const REPO = "The-AIE/conference-os";
const TOKEN = "test-token";
const SENSOR_NAME = "Quality";
const SENSOR_PATH = ".github/workflows/ci.yml";
const WORKFLOW_ID = 11;
const SENSOR = { name: SENSOR_NAME, path: SENSOR_PATH, id: WORKFLOW_ID };
const STREAK_KEY = sensorKey(SENSOR);
// Finding 2: same-day reruns no longer increment, so consecutive days must
// be simulated by advancing utcDate (replaces immediate audit(mock, N)).
const THREE_DAYS = ["2026-08-27", "2026-08-28", "2026-08-29"];
const TWO_DAYS = ["2026-08-28", "2026-08-29"];
const TODAY = "2026-08-29";
const SENSOR_SOURCE = await readFile(new URL("./sensor-health.mjs", import.meta.url), "utf8");

function jsonResponse(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
    async json() {
      return typeof body === "string" ? JSON.parse(body) : body;
    },
  };
}

function failedRuns(count = 5) {
  return Array.from({ length: count }, (_, i) => ({
    id: 10_000 + i,
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
    created_at: new Date(Date.now() - i * 86400_000).toISOString(),
  }));
}

function createGitHubMock({
  failCreateTitles = [],
  failLabels = false,
  reportBody = `<!-- sensor-health-fingerprint: clean -->`,
  workflows: workflowList,
  seedStandingReport = true,
} = {}) {
  const calls = [];
  const issues = [];
  let nextNumber = 1343;
  const failCreate = new Set(failCreateTitles);
  const runsByWorkflow = new Map([[String(WORKFLOW_ID), failedRuns()]]);
  const workflows = workflowList ?? [
    {
      id: WORKFLOW_ID,
      name: SENSOR_NAME,
      path: SENSOR_PATH,
      state: "active",
    },
  ];

  function addIssue({ number, title, body = "", labels = [], state = "open" }) {
    const issue = {
      number: number ?? nextNumber++,
      title,
      body,
      state,
      labels: labels.map((name) => (typeof name === "string" ? { name } : name)),
      comments: [],
    };
    if (issue.number >= nextNumber) nextNumber = issue.number + 1;
    issues.push(issue);
    return issue;
  }

  if (seedStandingReport) {
    addIssue({
      number: 1343,
      title: ISSUE_TITLE,
      body: reportBody,
      labels: ["sensor-health"],
    });
  }

  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url);
    const method = (init.method || "GET").toUpperCase();
    const payload = init.body ? JSON.parse(init.body) : null;
    const path = parsed.pathname + parsed.search;
    calls.push({ method, path, pathname: parsed.pathname, body: payload });

    const runsMatch = parsed.pathname.match(/\/actions\/workflows\/([^/]*)\/runs$/);
    const issueMatch = parsed.pathname.match(/\/issues\/(\d+)$/);
    const commentMatch = parsed.pathname.match(/\/issues\/(\d+)\/comments$/);

    if (method === "GET" && parsed.pathname.endsWith("/actions/workflows")) {
      return jsonResponse(200, { workflows });
    }
    if (method === "GET" && runsMatch) {
      return jsonResponse(200, {
        workflow_runs: runsByWorkflow.get(runsMatch[1]) ?? [],
      });
    }
    if (method === "GET" && parsed.pathname.endsWith("/issues")) {
      const state = parsed.searchParams.get("state") || "open";
      const labels = (parsed.searchParams.get("labels") || "")
        .split(",")
        .filter(Boolean);
      const perPage = Number(parsed.searchParams.get("per_page") || 30) || 30;
      const page = Number(parsed.searchParams.get("page") || 1) || 1;
      const filtered = issues.filter((issue) => {
        if (state !== "all" && issue.state !== state) return false;
        return labels.every((label) =>
          issue.labels.some((entry) => entry.name === label)
        );
      });
      const start = (page - 1) * perPage;
      return jsonResponse(200, filtered.slice(start, start + perPage));
    }
    if (method === "POST" && parsed.pathname.endsWith("/labels")) {
      if (failLabels) return jsonResponse(500, { message: "labels API exploded" });
      return jsonResponse(201, payload);
    }
    if (method === "POST" && parsed.pathname.endsWith("/issues")) {
      if (failCreate.has(payload.title)) {
        return jsonResponse(500, { message: "issues API exploded" });
      }
      const created = addIssue({
        title: payload.title,
        body: payload.body,
        labels: payload.labels || [],
      });
      return jsonResponse(201, created);
    }
    if (method === "PATCH" && issueMatch) {
      const issue = issues.find((entry) => entry.number === Number(issueMatch[1]));
      if (!issue) return jsonResponse(404, { message: "Not Found" });
      if (payload.body !== undefined) issue.body = payload.body;
      if (payload.state !== undefined) issue.state = payload.state;
      return jsonResponse(200, issue);
    }
    if (method === "POST" && commentMatch) {
      const issue = issues.find((entry) => entry.number === Number(commentMatch[1]));
      if (!issue) return jsonResponse(404, { message: "Not Found" });
      const comment = { id: issue.comments.length + 1, body: payload.body };
      issue.comments.push(comment);
      return jsonResponse(201, comment);
    }

    throw new Error(`unmocked ${method} ${path}`);
  }

  return { fetchImpl, calls, issues, addIssue, runsByWorkflow };
}

async function audit(mock, { times = 1, utcDate, dates } = {}) {
  let last;
  const schedule = dates ?? Array.from({ length: times }, () => utcDate);
  for (const day of schedule) {
    last = await run({
      token: TOKEN,
      repo: REPO,
      post: true,
      fetchImpl: mock.fetchImpl,
      utcDate: day,
    });
  }
  return last;
}

function createdIssues(mock, title) {
  return mock.calls.filter(
    (call) =>
      call.method === "POST" &&
      call.pathname.endsWith("/issues") &&
      call.body?.title === title
  );
}

function reportIssue(mock) {
  return mock.issues.find((issue) => issue.title === ISSUE_TITLE);
}

test("3 consecutive BLIND → files issue with expected title/labels", async () => {
  const mock = createGitHubMock();
  const title = blindIssueTitle(SENSOR_NAME);

  await audit(mock, { dates: THREE_DAYS });

  const filed = createdIssues(mock, title);
  assert.equal(filed.length, 1);
  assert.equal(filed[0].body.title, title);
  assert.deepEqual(filed[0].body.labels, ESCALATION_LABELS);
  assert.match(filed[0].body.body, /3 consecutive/);
  assert.ok(filed[0].body.body.includes(SENSOR_PATH));
});

test("2 consecutive BLIND → no issue", async () => {
  const mock = createGitHubMock();
  const title = blindIssueTitle(SENSOR_NAME);

  await audit(mock, { dates: TWO_DAYS });

  assert.equal(createdIssues(mock, title).length, 0);
  assert.equal(
    mock.issues.filter((issue) => issue.title === title).length,
    0
  );
});

test("existing open issue with the stable title → comments, does not file", async () => {
  const mock = createGitHubMock();
  const title = blindIssueTitle(SENSOR_NAME);
  const existing = mock.addIssue({
    title,
    body: "previously filed",
    labels: ESCALATION_LABELS,
  });

  await audit(mock, { dates: THREE_DAYS });

  assert.equal(createdIssues(mock, title).length, 0);
  assert.equal(mock.issues.filter((issue) => issue.title === title).length, 1);
  assert.equal(existing.comments.length, 1);
  assert.match(existing.comments[0].body, /3 consecutive/);
  assert.match(existing.comments[0].body, /Latest evidence/);
});

test("auto-file API error → report still posted, process exits non-zero", async () => {
  const title = blindIssueTitle(SENSOR_NAME);
  const mock = createGitHubMock({
    failCreateTitles: [title],
    reportBody: [
      `<!-- sensor-health-fingerprint: BLIND:${SENSOR_PATH} -->`,
      `<!-- sensor-health-blind-streak: ${JSON.stringify({
        date: "2026-08-28",
        streaks: { [STREAK_KEY]: 2 },
      })} -->`,
    ].join("\n"),
  });
  const exits = [];

  await main({
    argv: ["--post"],
    env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO },
    fetchImpl: mock.fetchImpl,
    utcDate: TODAY,
    exit: (code) => {
      exits.push(code);
    },
  });

  assert.deepEqual(exits, [1]);

  const reportPatch = mock.calls.find(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  assert.ok(reportPatch, "daily report must be posted before escalation");
  // Written state is the dated envelope keyed by name@@path, not the legacy map.
  assert.match(
    reportPatch.body.body,
    /<!-- sensor-health-blind-streak: \{"date":"2026-08-29","streaks":\{"Quality@@\.github\/workflows\/ci\.yml":3\}\} -->/
  );

  const escalateAttempt = mock.calls.findIndex(
    (call) =>
      call.method === "POST" &&
      call.pathname.endsWith("/issues") &&
      call.body?.title === title
  );
  const patchIndex = mock.calls.findIndex(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  assert.ok(escalateAttempt >= 0, "escalation must be attempted");
  assert.ok(
    patchIndex < escalateAttempt,
    "report PATCH must precede the escalation attempt"
  );
  assert.equal(
    mock.issues.filter((issue) => issue.title === title).length,
    0,
    "failed auto-file must not leave a created issue"
  );
});

test("corrupt streak state → report posts, exits 1, comment not overwritten", async () => {
  const title = blindIssueTitle(SENSOR_NAME);
  const corruptComment = "<!-- sensor-health-blind-streak: NOT_JSON -->";
  const mock = createGitHubMock({
    reportBody: [
      `<!-- sensor-health-fingerprint: BLIND:${SENSOR_PATH} -->`,
      corruptComment,
    ].join("\n"),
  });
  const exits = [];

  await main({
    argv: ["--post"],
    env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO },
    fetchImpl: mock.fetchImpl,
    utcDate: TODAY,
    exit: (code) => {
      exits.push(code);
    },
  });

  assert.deepEqual(exits, [1]);
  assert.equal(parseBlindStreaks(corruptComment).status, BLIND_STREAK_CORRUPT);

  const reportPatch = mock.calls.find(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  assert.ok(reportPatch, "daily report must be posted before the corrupt-state failure");
  assert.match(reportPatch.body.body, /sensor-health-blind-streak: NOT_JSON/);
  assert.doesNotMatch(reportPatch.body.body, /"date":/);
  assert.doesNotMatch(reportPatch.body.body, /"streaks":/);
  assert.equal(createdIssues(mock, title).length, 0);

  const patchIndex = mock.calls.findIndex(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  const escalateAttempt = mock.calls.findIndex(
    (call) =>
      call.method === "POST" &&
      call.pathname.endsWith("/issues") &&
      call.body?.title === title
  );
  assert.ok(patchIndex >= 0, "report PATCH must run");
  assert.equal(escalateAttempt, -1, "corrupt state must not reset streaks and escalate");
});

test("same-day reruns do not increment the streak or file", async () => {
  const mock = createGitHubMock();
  const title = blindIssueTitle(SENSOR_NAME);

  await audit(mock, { times: 3, utcDate: TODAY });

  assert.equal(createdIssues(mock, title).length, 0);
  const parsed = parseBlindStreaks(reportIssue(mock).body);
  assert.equal(parsed.status, BLIND_STREAK_VALID);
  assert.equal(parsed.date, TODAY);
  assert.equal(parsed.streaks[STREAK_KEY], 1);
});

test("__proto__ sensor name is an own streak key, not prototype pollution", async () => {
  const protoName = "__proto__";
  const mock = createGitHubMock({
    workflows: [
      {
        id: WORKFLOW_ID,
        name: protoName,
        path: SENSOR_PATH,
        state: "active",
      },
    ],
  });

  await audit(mock, { utcDate: TODAY });

  assert.equal(Object.prototype.polluted, undefined);
  const parsed = parseBlindStreaks(reportIssue(mock).body);
  assert.equal(parsed.status, BLIND_STREAK_VALID);
  assert.equal(Object.getPrototypeOf(parsed.streaks), null);
  assert.equal(parsed.streaks[sensorKey({ name: protoName, path: SENSOR_PATH })], 1);
  assert.equal(Object.hasOwn(parsed.streaks, sensorKey({ name: protoName, path: SENSOR_PATH })), true);
  assert.match(
    reportIssue(mock).body,
    /"__proto__@@\.github\/workflows\/ci\.yml":1/
  );
});

test("dedup finds an unlabeled exact-title open issue on page 2", async () => {
  const title = blindIssueTitle(SENSOR_NAME);
  const mock = createGitHubMock({
    reportBody: [
      `<!-- sensor-health-fingerprint: BLIND:${SENSOR_PATH} -->`,
      `<!-- sensor-health-blind-streak: ${JSON.stringify({
        date: "2026-08-28",
        streaks: { [STREAK_KEY]: 2 },
      })} -->`,
    ].join("\n"),
  });
  for (let i = 0; i < ISSUE_LIST_PAGE_SIZE - 1; i += 1) {
    mock.addIssue({ title: `filler-${i}`, body: "noise" });
  }
  const existing = mock.addIssue({
    title,
    body: "previously filed",
    labels: [],
  });

  await audit(mock, { utcDate: TODAY });

  const openIssueLists = mock.calls.filter(
    (call) =>
      call.method === "GET" &&
      call.pathname.endsWith("/issues") &&
      call.path.includes("state=open")
  );
  assert.ok(
    openIssueLists.every((call) => !call.path.includes("labels=")),
    "dedup must list open issues without a label filter"
  );
  assert.ok(
    openIssueLists.some((call) => /[?&]page=2(?:&|$)/.test(call.path)),
    "dedup must paginate to page 2"
  );
  assert.equal(createdIssues(mock, title).length, 0);
  assert.equal(existing.comments.length, 1);
  assert.match(existing.comments[0].body, /3 consecutive/);
});

test("ensureLabels non-benign error → report posted, exit non-zero", async () => {
  const mock = createGitHubMock({ failLabels: true });
  const exits = [];

  await main({
    argv: ["--post"],
    env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO },
    fetchImpl: mock.fetchImpl,
    utcDate: TODAY,
    exit: (code) => {
      exits.push(code);
    },
  });

  assert.deepEqual(exits, [1]);
  const reportPatch = mock.calls.find(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  assert.ok(reportPatch, "daily report must be posted even when ensureLabels fails");
});

async function runPosted(mock, { utcDate = TODAY } = {}) {
  const exits = [];
  await main({
    argv: ["--post"],
    env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO },
    fetchImpl: mock.fetchImpl,
    utcDate,
    exit: (code) => {
      exits.push(code);
    },
  });
  return exits;
}

function streakComment(payload) {
  return `<!-- sensor-health-blind-streak: ${JSON.stringify(payload)} -->`;
}

async function assertCorruptPreserved(corruptComment) {
  const title = blindIssueTitle(SENSOR_NAME);
  const mock = createGitHubMock({
    reportBody: [
      `<!-- sensor-health-fingerprint: BLIND:${SENSOR_PATH} -->`,
      corruptComment,
    ].join("\n"),
  });

  const exits = await runPosted(mock);

  assert.deepEqual(exits, [1]);
  assert.equal(parseBlindStreaks(corruptComment).status, BLIND_STREAK_CORRUPT);
  assert.notEqual(parseBlindStreaks(corruptComment).status, BLIND_STREAK_VALID);
  assert.notEqual(parseBlindStreaks(corruptComment).status, BLIND_STREAK_ABSENT);

  const reportPatch = mock.calls.find(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  assert.ok(reportPatch, "daily report must be posted before the corrupt-state failure");
  assert.ok(
    reportPatch.body.body.includes(corruptComment),
    "corrupt comment must be preserved verbatim"
  );
  assert.equal(
    (reportPatch.body.body.match(/<!-- sensor-health-blind-streak:/g) || []).length,
    1,
    "must not write a replacement envelope alongside the preserved comment"
  );
  assert.equal(createdIssues(mock, title).length, 0);

  const patchIndex = mock.calls.findIndex(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  const escalateAttempt = mock.calls.findIndex(
    (call) =>
      call.method === "POST" &&
      call.pathname.endsWith("/issues") &&
      call.body?.title === title
  );
  assert.ok(patchIndex >= 0, "report PATCH must run");
  assert.equal(escalateAttempt, -1, "corrupt state must not reset streaks and escalate");
}

test("string streak value → corrupt, report posts, comment preserved", async () => {
  await assertCorruptPreserved(
    streakComment({ date: TODAY, streaks: { [STREAK_KEY]: "2" } })
  );
});

test("envelope missing streaks → corrupt, report posts, comment preserved", async () => {
  await assertCorruptPreserved(streakComment({ date: TODAY }));
});

test("bare legacy map → corrupt, report posts, comment preserved", async () => {
  await assertCorruptPreserved(streakComment({ Quality: 2 }));
});

test("standing-report listing hits page cap → no create, no writes, exit 1", async () => {
  const mock = createGitHubMock({ seedStandingReport: false });
  const fillerCount = ISSUE_LIST_MAX_PAGES * ISSUE_LIST_PAGE_SIZE;
  for (let i = 0; i < fillerCount; i += 1) {
    mock.addIssue({
      title: `filler-report-${i}`,
      labels: ["sensor-health"],
    });
  }
  const exits = await runPosted(mock);

  assert.deepEqual(exits, [1]);
  assert.equal(createdIssues(mock, ISSUE_TITLE).length, 0);
  assert.equal(
    mock.calls.filter((call) => call.method === "POST" && call.pathname.endsWith("/issues"))
      .length,
    0,
    "incomplete standing-report listing must not create any issue"
  );
  assert.equal(
    mock.calls.filter((call) => call.method === "PATCH").length,
    0,
    "incomplete standing-report listing must not PATCH state"
  );
  assert.equal(
    mock.calls.filter((call) => call.method === "POST" && call.pathname.endsWith("/labels"))
      .length,
    0,
    "incomplete standing-report listing must not write labels"
  );

  const reportLists = mock.calls.filter(
    (call) =>
      call.method === "GET" &&
      call.pathname.endsWith("/issues") &&
      call.path.includes("state=all") &&
      call.path.includes("labels=sensor-health")
  );
  assert.ok(
    reportLists.some((call) => /[?&]page=50(?:&|$)/.test(call.path)),
    "standing-report lookup must page through the cap"
  );
});

test("escalation listing hits page cap → nothing filed, report posts, exit 1", async () => {
  const title = blindIssueTitle(SENSOR_NAME);
  const mock = createGitHubMock({
    reportBody: [
      `<!-- sensor-health-fingerprint: BLIND:${SENSOR_PATH} -->`,
      streakComment({
        date: "2026-08-28",
        streaks: { [STREAK_KEY]: 2 },
      }),
    ].join("\n"),
  });
  const fillerCount = ISSUE_LIST_MAX_PAGES * ISSUE_LIST_PAGE_SIZE;
  for (let i = 0; i < fillerCount; i += 1) {
    mock.addIssue({ title: `filler-open-${i}`, body: "noise" });
  }

  const exits = await runPosted(mock);

  assert.deepEqual(exits, [1]);
  assert.equal(createdIssues(mock, title).length, 0);
  assert.equal(
    mock.issues.filter((issue) => issue.title === title).length,
    0,
    "incomplete escalation listing must not file the BLIND issue"
  );

  const reportPatch = mock.calls.find(
    (call) => call.method === "PATCH" && call.pathname.endsWith("/issues/1343")
  );
  assert.ok(reportPatch, "standing report can still be posted when only escalation listing is incomplete");

  const openIssueLists = mock.calls.filter(
    (call) =>
      call.method === "GET" &&
      call.pathname.endsWith("/issues") &&
      call.path.includes("state=open")
  );
  assert.ok(
    openIssueLists.every((call) => !call.path.includes("labels=")),
    "dedup must list open issues without a label filter"
  );
  assert.ok(
    openIssueLists.some((call) => /[?&]page=50(?:&|$)/.test(call.path)),
    "escalation dedup must page through the cap"
  );
});

const DEPENDABOT_PATH = ".github/workflows/dependabot-risk-triage.yml";
const DEPENDABOT_WORKFLOW = {
  path: DEPENDABOT_PATH,
  name: "Dependabot risk triage",
};
const UNDECLARED_WORKFLOW = {
  path: ".github/workflows/never-declared-always-skip.yml",
  name: "Never declared always skip",
};

function actorRuns({ count, conclusion, login, status = "completed", idOffset = 0 }) {
  return Array.from({ length: count }, (_, i) => ({
    id: 20_000 + idOffset + i,
    run_attempt: 1,
    status,
    conclusion,
    actor: { login },
    created_at: new Date(Date.now() - i * 60_000).toISOString(),
  }));
}

test("non-target skips don't cause false BLIND", () => {
  // Mutation-proof (#1742): emptying TARGET_ACTORS_BY_WORKFLOW (or
  // removing this path's entry) classifies this fixture BLIND, not IDLE.
  assert.ok(
    Object.hasOwn(TARGET_ACTORS_BY_WORKFLOW, DEPENDABOT_PATH),
    "exemption requires an explicit map entry for dependabot-risk-triage.yml"
  );
  assert.ok(
    TARGET_ACTORS_BY_WORKFLOW[DEPENDABOT_PATH].includes("dependabot[bot]"),
    "declared target actor is dependabot[bot]"
  );
  const runs = actorRuns({
    count: 100,
    conclusion: "skipped",
    login: "mrhinkle",
  });
  const result = classify(runs, 14, DEPENDABOT_WORKFLOW);
  assert.equal(result.state, "IDLE");
  assert.notEqual(result.state, "BLIND");
});

test("target skip still counts", () => {
  // Mutation-proof (#1742): treating every skip on a mapped workflow as
  // non-target (ignoring actor) classifies this fixture IDLE, not BLIND.
  assert.ok(MIN_RUNS_FOR_BLIND >= 3);
  const runs = actorRuns({
    count: MIN_RUNS_FOR_BLIND,
    conclusion: "skipped",
    login: "dependabot[bot]",
  });
  const result = classify(runs, 14, DEPENDABOT_WORKFLOW);
  assert.ok(
    result.state === "BLIND" || result.state === "FAILING",
    `expected BLIND or FAILING, got ${result.state}`
  );
  assert.notEqual(result.state, "IDLE");
  assert.notEqual(result.state, "OK");
});

test("target failure still fires", () => {
  // Mutation-proof (#1742): classifying BLIND from evidence.length after
  // stripping non-target skips (instead of the full completed sample)
  // makes one target failure OK, which this fixture forbids.
  const runs = [
    ...actorRuns({
      count: 1,
      conclusion: "failure",
      login: "dependabot[bot]",
    }),
    ...actorRuns({
      count: 99,
      conclusion: "skipped",
      login: "mrhinkle",
      idOffset: 100,
    }),
  ];
  const result = classify(runs, 14, DEPENDABOT_WORKFLOW);
  assert.ok(
    result.state === "BLIND" || result.state === "FAILING",
    `expected BLIND or FAILING, got ${result.state}`
  );
  assert.notEqual(result.state, "OK");
  assert.notEqual(result.state, "IDLE");
});

test("undeclared always-skip workflow is unaffected", () => {
  // Mutation-proof (#1742): treating undeclared workflows as mapped
  // (isNonTargetSkip true when declaredTargetActors is null) classifies
  // this fixture IDLE, not BLIND.
  assert.equal(
    Object.hasOwn(TARGET_ACTORS_BY_WORKFLOW, UNDECLARED_WORKFLOW.path),
    false
  );
  assert.equal(
    Object.hasOwn(TARGET_ACTORS_BY_WORKFLOW, UNDECLARED_WORKFLOW.name),
    false
  );
  const runs = actorRuns({
    count: 100,
    conclusion: "skipped",
    login: "mrhinkle",
  });
  const result = classify(runs, 14, UNDECLARED_WORKFLOW);
  assert.equal(result.state, "BLIND");
});

// Mutation-proof: see PR body marker -> this file, tracked by #1687 / #1742.

test("public report explains blind sensors without an internal ticket reference", async () => {
  const mock = createGitHubMock();
  await audit(mock, { dates: THREE_DAYS });
  const report = reportIssue(mock);
  assert.match(report.body, /A \*\*BLIND\*\* sensor has never been green/);
  assert.doesNotMatch(report.body, /Doctrine:|doctrine:|[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#\d+/);
});

function targetFixture() {
  const workflows = ["Review", "Triage", "Checks"].map((name, id) => ({
    name, id: id + 1, path: `.github/workflows/${name}.yml`, state: "active",
  }));
  const mock = createGitHubMock({ workflows });
  for (const { id } of workflows) {
    mock.runsByWorkflow.set(String(id), failedRuns(3).map((entry, i) => ({
      ...entry,
      id: id * 10 + i,
      event: "pull_request_target",
      conclusion: "startup_failure",
      run_attempt: 1,
    })));
  }
  return mock;
}

test("one shared startup diagnosis includes mixed triggers and preserves BLIND escalations", async () => {
  const mock = targetFixture();
  mock.runsByWorkflow.get("1").unshift({
    ...failedRuns(1)[0], event: "issue_comment", conclusion: "success",
  });
  const { rows } = await audit(mock, { dates: THREE_DAYS });
  const body = reportIssue(mock).body;
  assert.equal(body.match(/Shared startup failures/g)?.length, 1);
  assert.match(body, /3 workflows/);
  for (const id of [10, 20, 30]) assert.ok(body.includes(`https://github.com/${REPO}/actions/runs/${id}`));
  assert.equal(rows.find((row) => row.name === "Review").state, "OK");
  assert.equal(createdIssues(mock, blindIssueTitle("Review")).length, 0);
  for (const name of ["Triage", "Checks"]) {
    const issues = createdIssues(mock, blindIssueTitle(name));
    assert.equal(issues.length, 1);
    assert.match(issues[0].body.body, /shared.*pull_request_target/);
  }
});

test("do not group sparse, recovered, unrelated, stale or incomplete runs", async () => {
  for (const change of [
    { event: "pull_request" }, { conclusion: "success" }, { conclusion: "failure" },
    { created_at: "2000-01-01T00:00:00Z" }, { status: "in_progress" },
  ]) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      if (change.conclusion) runs.unshift({ ...runs[0], ...change });
      else Object.assign(runs[0], change);
    }
    await audit(mock);
    assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  }
});

test("unplaceable target timestamps disqualify shared grouping without relabeling", async () => {
  const invalidTimestamps = [
    "",
    null,
    undefined,
    "   ",
    "2026-13-40T99:99:99Z",
    new Date().toUTCString(),
  ];

  for (const created_at of invalidTimestamps) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      runs.unshift({
        ...runs[0],
        id: Number(key) * 100,
        conclusion: "cancelled",
        created_at,
      });
    }

    const { rows } = await audit(mock);
    assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
    for (const name of ["Review", "Triage"]) {
      assert.equal(rows.find((row) => row.name === name).state, "BLIND");
    }
  }

  const oldControl = targetFixture();
  for (const key of ["1", "2"]) {
    const runs = oldControl.runsByWorkflow.get(key);
    runs.unshift({
      ...runs[0],
      id: Number(key) * 100,
      conclusion: "cancelled",
      created_at: "2000-01-01T00:00:00Z",
    });
  }
  await audit(oldControl);
  assert.match(reportIssue(oldControl).body, /Shared startup failures/);
});

test("two unique target runs plus a repeated attempt do not form a shared incident", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2"]) {
    const base = mock.runsByWorkflow.get(key);
    mock.runsByWorkflow.set(key, [
      { ...base[0], run_attempt: 2 },
      { ...base[0], created_at: base[1].created_at, run_attempt: 1 },
      { ...base[1], run_attempt: 1 },
    ]);
  }

  const { rows, fingerprint } = await audit(mock, { dates: THREE_DAYS });

  assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  for (const name of ["Review", "Triage"]) {
    assert.notEqual(rows.find((row) => row.name === name).state, "BLIND");
    assert.equal(createdIssues(mock, blindIssueTitle(name)).length, 0);
  }
  assert.doesNotMatch(fingerprint, /Review|Triage/);
  assert.equal(
    mock.calls.filter((call) => call.method === "GET" && call.pathname.endsWith("/runs")).length,
    9
  );
});

test("run dedup retains the latest attempt and deterministic link", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2"]) {
    const base = mock.runsByWorkflow.get(key);
    mock.runsByWorkflow.set(key, [
      {
        ...base[0],
        created_at: base[1].created_at,
        conclusion: "cancelled",
        run_attempt: 1,
      },
      { ...base[1], run_attempt: 1 },
      { ...base[0], run_attempt: 2 },
      { ...base[2], run_attempt: 1 },
    ]);
  }

  await audit(mock);

  const body = reportIssue(mock).body;
  assert.match(body, /Shared startup failures/);
  assert.equal(body.match(/3 in window/g)?.length, 3);
  for (const id of [10, 20, 30]) {
    assert.ok(body.includes(`https://github.com/${REPO}/actions/runs/${id}`));
  }
});

test("mutation proof: duplicate observations retain the newest timestamp", async () => {
  for (const reverse of [false, true]) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      const staleTwin = { ...runs[0], created_at: "2000-01-01T00:00:00Z" };
      const pair = reverse ? [staleTwin, runs[0]] : [runs[0], staleTwin];
      mock.runsByWorkflow.set(key, [...pair, runs[1], runs[2]]);
    }

    await audit(mock);

    assert.match(reportIssue(mock).body, /Shared startup failures/);
  }
});

test("a repeated workflow row does not satisfy the two-workflow minimum", async () => {
  const workflow = {
    name: "Review",
    id: 1,
    path: ".github/workflows/Review.yml",
    state: "active",
  };
  const mock = createGitHubMock({ workflows: [workflow, { ...workflow }] });
  mock.runsByWorkflow.set("1", failedRuns(3).map((entry, index) => ({
    ...entry,
    id: 10 + index,
    event: "pull_request_target",
    conclusion: "startup_failure",
  })));

  const { rows } = await audit(mock);

  assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  assert.equal(rows.length, 1);
  assert.equal(reportIssue(mock).body.match(/Review \(`/g)?.length, 1);
  assert.equal(
    mock.calls.filter((call) => call.method === "GET" && call.pathname.endsWith("/runs")).length,
    1
  );
});

test("an in-window cancelled target run prevents shared grouping", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2"]) {
    const runs = mock.runsByWorkflow.get(key);
    runs.unshift({
      ...runs[0],
      id: Number(key) * 100,
      conclusion: "cancelled",
    });
  }

  await audit(mock);

  assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
});

test("one qualifying workflow adds no shared detail to digest or BLIND text", async () => {
  const mock = targetFixture();
  for (const key of ["2", "3"]) {
    mock.runsByWorkflow.get(key)[0].conclusion = "failure";
  }

  await audit(mock, { dates: THREE_DAYS });

  const sharedDetail = /shared.*pull_request_target/i;
  assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  assert.doesNotMatch(reportIssue(mock).body, sharedDetail);
  for (const name of ["Review", "Triage", "Checks"]) {
    const [issue] = createdIssues(mock, blindIssueTitle(name));
    assert.ok(issue);
    assert.doesNotMatch(issue.body.body, sharedDetail);
  }
});

test("canonical run identities collapse numeric/string twins before the three-run minimum", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2"]) {
    const base = mock.runsByWorkflow.get(key);
    mock.runsByWorkflow.set(key, [
      { ...base[0], id: Number(key) * 10 },
      { ...base[1], id: String(Number(key) * 10) },
      { ...base[2], id: Number(key) * 10 + 1 },
    ]);
  }

  await audit(mock);

  assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
});

test("canonical workflow identities collapse numeric and string aliases", async () => {
  const workflow = {
    name: "Review",
    id: 1,
    path: ".github/workflows/Review.yml",
    state: "active",
  };

  for (const ids of [[1, "1"], ["1", "1"]]) {
    const mock = createGitHubMock({
      workflows: [
        { ...workflow, id: ids[0] },
        { ...workflow, name: "Review alias", id: ids[1] },
      ],
    });
    mock.runsByWorkflow.set("1", targetFixture().runsByWorkflow.get("1"));

    await audit(mock);

    assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  }
});

test("untrustworthy workflow identities never satisfy the workflow minimum", async () => {
  const invalidIds = [undefined, null, "", "malformed", 1.5, 0, -1, Number.MAX_SAFE_INTEGER + 1];

  for (const id of invalidIds) {
    const workflows = [
      { name: "Review", id: 1, path: ".github/workflows/Review.yml", state: "active" },
      { name: "Unknown", id, path: ".github/workflows/Unknown.yml", state: "active" },
    ];
    const mock = createGitHubMock({ workflows });
    mock.runsByWorkflow.set("1", targetFixture().runsByWorkflow.get("1"));
    mock.runsByWorkflow.set(String(id), targetFixture().runsByWorkflow.get("1"));

    await audit(mock);

    assert.doesNotMatch(
      reportIssue(mock).body,
      /Shared startup failures/,
      `invalid workflow id ${String(id)} must not count`
    );
  }
});

test("same-attempt mixed conclusions veto grouping independent of input order", async () => {
  for (const conclusion of ["cancelled", "success", "failure", "skipped"]) {
    for (const reversed of [false, true]) {
      const mock = targetFixture();
      for (const key of ["1", "2"]) {
        const runs = mock.runsByWorkflow.get(key);
        const conflict = { ...runs[0], conclusion, run_attempt: 1 };
        const pair = reversed ? [conflict, runs[0]] : [runs[0], conflict];
        mock.runsByWorkflow.set(key, [...pair, runs[1], runs[2]]);
      }

      await audit(mock);

      assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
    }
  }
});

test("only a provably older conflict is superseded by a later startup retry", async () => {
  for (const olderConclusion of ["failure", "cancelled", "success"]) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      runs.unshift({
        ...runs[0],
        conclusion: olderConclusion,
        run_attempt: 1,
      });
      runs[1].run_attempt = 2;
      runs[1].created_at = runs[2].created_at;
    }

    await audit(mock);

    const body = reportIssue(mock).body;
    assert.match(body, /Shared startup failures/);
    assert.match(body, /3 in window/);
  }
});

test("a higher trustworthy cancelled or successful attempt vetoes grouping", async () => {
  for (const conclusion of ["cancelled", "success"]) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      runs.unshift({
        ...runs[0],
        conclusion,
        run_attempt: 2,
      });
    }

    await audit(mock);

    assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  }
});

test("mutation proof: workflows are canonicalized before run fetches and reporting", async () => {
  const workflows = [
    { id: "1", name: "Zulu alias", path: ".github/workflows/zulu.yml", state: "active" },
    { id: 1, name: "Alpha canonical", path: ".github/workflows/alpha.yml", state: "active" },
    { id: "bad", name: "Invalid", path: ".github/workflows/invalid.yml", state: "active" },
    { id: 2, name: "Distinct", path: ".github/workflows/distinct.yml", state: "active" },
    { id: 3, name: "Inactive", path: ".github/workflows/inactive.yml", state: "disabled_manually" },
  ];
  const mock = createGitHubMock({ workflows });
  mock.runsByWorkflow.set("1", targetFixture().runsByWorkflow.get("1"));
  mock.runsByWorkflow.set("2", targetFixture().runsByWorkflow.get("2"));

  const { rows } = await audit(mock);

  assert.deepEqual(rows.map(({ id, name }) => ({ id, name })), [
    { id: 1, name: "Alpha canonical" },
    { id: 2, name: "Distinct" },
  ]);
  assert.deepEqual(
    mock.calls
      .filter((call) => call.method === "GET" && call.pathname.endsWith("/runs"))
      .map((call) => call.pathname),
    [
      `/repos/${REPO}/actions/workflows/1/runs`,
      `/repos/${REPO}/actions/workflows/2/runs`,
    ]
  );
  assert.equal(reportIssue(mock).body.match(/Alpha canonical \(`/g)?.length, 1);
  assert.doesNotMatch(reportIssue(mock).body, /Zulu alias|Invalid|Inactive/);
});

test("mutation proof: run attempts are canonicalized before BLIND and shared consumers", async () => {
  const workflow = {
    id: 1,
    name: "Review",
    path: ".github/workflows/review.yml",
    state: "active",
  };
  const mock = createGitHubMock({ workflows: [workflow] });
  const [first, second] = targetFixture().runsByWorkflow.get("1");
  mock.runsByWorkflow.set("1", [
    { ...first, run_attempt: 2 },
    { ...first, created_at: second.created_at, run_attempt: 1 },
    second,
  ]);

  const { rows, fingerprint } = await audit(mock, { dates: THREE_DAYS });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "OK");
  assert.match(rows[0].detail, /last green n\/a/);
  assert.equal(fingerprint, "clean");
  assert.equal(createdIssues(mock, blindIssueTitle("Review")).length, 0);
});

test("mutation proof: one strict UTC parser accepts equivalent forms and rejects normalization", async () => {
  const originalNow = Date.now;
  Date.now = () => Date.parse("2026-12-17T12:00:00.000Z");
  try {
    for (const oldTimestamp of [
      "2026-09-01T10:00:00.123456Z",
      "2026-09-01T10:00:00+00:00",
    ]) {
      const mock = targetFixture();
      for (const key of ["1", "2"]) {
        mock.runsByWorkflow.get(key).unshift({
          ...mock.runsByWorkflow.get(key)[0],
          id: Number(key) * 100,
          conclusion: "cancelled",
          created_at: oldTimestamp,
        });
      }
      await audit(mock);
      assert.match(reportIssue(mock).body, /Shared startup failures/);
    }

    const boundary = targetFixture();
    for (const key of ["1", "2"]) {
      boundary.runsByWorkflow.get(key)[2].created_at = "2026-12-03T12:00:00+00:00";
      boundary.runsByWorkflow.get(key)[1].created_at = "2026-12-16T12:00:00.123456Z";
    }
    await audit(boundary);
    assert.match(reportIssue(boundary).body, /Shared startup failures/);

    for (const invalidTimestamp of [
      "2000-01-01T24:00:00Z",
      "2026-02-29T12:00:00Z",
      "2026-12-17T12:00:00+01:00",
      "2026-12-17T12:00:00-00:00",
      "2026-12-17T12:00:00Z trailing",
      "2026-12-17T12:00:00.1234567Z",
    ]) {
      const mock = targetFixture();
      for (const key of ["1", "2"]) {
        mock.runsByWorkflow.get(key).unshift({
          ...mock.runsByWorkflow.get(key)[0],
          id: Number(key) * 100,
          conclusion: "cancelled",
          created_at: invalidTimestamp,
        });
      }
      await audit(mock);
      assert.doesNotMatch(
        reportIssue(mock).body,
        /Shared startup failures/,
        `${invalidTimestamp} must fail closed`
      );
    }
  } finally {
    Date.now = originalNow;
  }
});

test("mutation proof: newest canonical run link is stable across input order", async () => {
  const reports = [];
  for (const reverse of [false, true]) {
    const mock = targetFixture();
    for (const key of ["1", "2", "3"]) {
      const runs = mock.runsByWorkflow.get(key);
      runs[0].id = String(Number(key) * 10);
      runs[1].id = Number(key) * 10 + 1;
      mock.runsByWorkflow.set(key, reverse ? [...runs].reverse() : runs);
    }
    await audit(mock);
    reports.push(reportIssue(mock).body);
  }

  for (const id of [10, 20, 30]) {
    assert.ok(reports[0].includes(`/actions/runs/${id}`));
  }
  assert.deepEqual(
    reports.map((body) => [...body.matchAll(/actions\/runs\/(\d+)/g)].map((match) => match[1])),
    [["30", "10", "20"], ["30", "10", "20"]]
  );
});

test("mutation proof: normalized shared diagnosis renders one byte-stable result", async () => {
  const bodies = [];
  const fingerprints = [];
  for (const reverse of [false, true]) {
    const base = targetFixture();
    const workflows = [
      { id: "1", name: "Zulu alias", path: ".github/workflows/zulu.yml", state: "active" },
      { id: 1, name: "Alpha canonical", path: ".github/workflows/alpha.yml", state: "active" },
      { id: 2, name: "Triage", path: ".github/workflows/Triage.yml", state: "active" },
    ];
    const mock = createGitHubMock({ workflows: reverse ? [...workflows].reverse() : workflows });
    mock.runsByWorkflow.set("1", reverse
      ? [...base.runsByWorkflow.get("1")].reverse()
      : base.runsByWorkflow.get("1"));
    mock.runsByWorkflow.set("2", reverse
      ? [...base.runsByWorkflow.get("2")].reverse()
      : base.runsByWorkflow.get("2"));

    const result = await audit(mock, { utcDate: TODAY });
    bodies.push(reportIssue(mock).body);
    fingerprints.push(result.fingerprint);
  }

  assert.equal(bodies[0], bodies[1]);
  assert.equal(fingerprints[0], fingerprints[1]);
  assert.match(fingerprints[0], /SHARED_STARTUP:1,2/);
  assert.match(bodies[0], /Shared startup failures\*\* in 2 workflows/);
  assert.equal(bodies[0].match(/Alpha canonical \(`/g)?.length, 1);
});

test("mutation proof: identity and shared-diagnosis consumers keep one canonical path", () => {
  assert.equal(
    [...SENSOR_SOURCE.matchAll(/\bsharedStartupDiagnosis\(/g)].length,
    2,
    "one declaration and one production computation are allowed"
  );
  assert.match(SENSOR_SOURCE, /const linkId = canonicalGitHubId\(runId\)/);
  assert.doesNotMatch(SENSOR_SOURCE, /Number\.isSafeInteger\(runId\)/);
  assert.match(SENSOR_SOURCE, /const active = canonicalActiveWorkflows\(workflows\)/);
  assert.match(
    SENSOR_SOURCE,
    /const observations = canonicalRunObservations\(workflow_runs, cutoff\)/
  );
});

// Review follow-ups for #804.

function reportComments(mock) {
  const issue = reportIssue(mock);
  return mock.calls
    .filter((call) => call.method === "POST" && call.pathname === `/repos/${REPO}/issues/${issue.number}/comments`)
    .map((call) => call.body.body);
}

test("review: a green run with an unplaceable timestamp still counts as green", () => {
  const runs = [
    ...failedRuns(3),
    { id: 20_000, run_attempt: 1, status: "completed", conclusion: "success", created_at: null },
  ];
  assert.notEqual(classify(runs).state, "BLIND");
  const offset = [
    ...failedRuns(3),
    { id: 20_001, run_attempt: 1, status: "completed", conclusion: "success", created_at: "2026-12-17T12:00:00+01:00" },
  ];
  assert.notEqual(classify(offset).state, "BLIND");
});

test("review: a disputed attempt observed green does not classify as BLIND", () => {
  const base = failedRuns(3);
  const runs = [
    { ...base[0], conclusion: "failure" },
    { ...base[0], conclusion: "success" },
    base[1],
    base[2],
  ];
  assert.notEqual(classify(runs).state, "BLIND");
});

test("review: an unplaceable or conflicting non-target run does not hide a shared startup incident", async () => {
  for (const extra of [
    { event: "push", conclusion: "success", created_at: null },
    { event: "push", conclusion: "cancelled", created_at: "2000-01-01T00:00:00Z", duplicate: true },
  ]) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      const push = { ...runs[0], ...extra, id: Number(key) * 100, run_attempt: 1 };
      delete push.duplicate;
      runs.push(push);
      if (extra.duplicate) runs.push({ ...push, conclusion: "success" });
    }
    await audit(mock);
    assert.match(reportIssue(mock).body, /Shared startup failures/);
  }
});

test("review: workflows with a missing path and the same name sort without throwing", async () => {
  const workflows = [
    { id: 1, name: "Same", state: "active" },
    { id: 2, name: "Same", path: null, state: "active" },
  ];
  const mock = createGitHubMock({ workflows });
  mock.runsByWorkflow.set("1", failedRuns(1));
  mock.runsByWorkflow.set("2", failedRuns(1));
  const { rows } = await audit(mock);
  assert.equal(rows.length, 2);
});

test("review: sub-millisecond precision decides the newest run link", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2", "3"]) {
    const runs = mock.runsByWorkflow.get(key);
    const at = runs[0].created_at.slice(0, 19);
    // The older run gets the higher id, so an id tie-break cannot pick the newest.
    runs[0].created_at = `${at}.123999Z`;
    runs[1].created_at = `${at}.123001Z`;
    runs[2].created_at = `${at.slice(0, 11)}00:00:00Z`;
  }
  await audit(mock);
  const links = [...reportIssue(mock).body.matchAll(/shared[^\n]*?actions\/runs\/(\d+)/g)].map((m) => m[1]);
  assert.deepEqual(links.sort(), ["10", "20", "30"]);
  for (const id of ["11", "21", "31"]) assert.ok(!links.includes(id), `older run ${id} linked`);
});

test("review: a non-array workflow or runs listing fails before any write", async () => {
  for (const broken of ["workflows", "runs"]) {
    const mock = targetFixture();
    const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (broken === "workflows" && path.endsWith("/actions/workflows")) {
        return jsonResponse(200, { workflows: {} });
      }
      if (broken === "runs" && path.endsWith("/runs")) {
        return jsonResponse(200, { workflow_runs: {} });
      }
      return mock.fetchImpl(url, init);
    };
    await assert.rejects(
      run({ token: TOKEN, repo: REPO, post: true, fetchImpl, utcDate: TODAY }),
      /non-array/
    );
    assert.equal(mock.calls.filter((call) => call.method !== "GET").length, 0);
  }
});

test("review: a shared-only diagnosis never posts 'healthy again', and membership churn posts nothing", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2", "3"]) {
    mock.runsByWorkflow.get(key).unshift({
      ...failedRuns(1)[0], id: Number(key) * 100, event: "push", conclusion: "success",
    });
  }
  const first = await audit(mock, { utcDate: TODAY });
  assert.match(first.fingerprint, /SHARED_STARTUP:1,2,3/);
  assert.ok(first.rows.every((row) => row.state === "OK"));
  const comments = reportComments(mock);
  assert.equal(comments.length, 1);
  assert.doesNotMatch(comments[0], /healthy again/);
  assert.match(comments[0], /Shared `pull_request_target` startup failures detected in 3 workflows/);

  // Checks leaves the target startup_failure set: membership changes, presence does not.
  for (const target of mock.runsByWorkflow.get("3")) {
    if (target.event === "pull_request_target") target.conclusion = "cancelled";
  }
  const second = await audit(mock, { utcDate: TODAY });
  assert.match(second.fingerprint, /SHARED_STARTUP:1,2$/);
  assert.equal(reportComments(mock).length, 1);
});

test("review: clearing the shared diagnosis while a finding persists does not claim the finding set changed", async () => {
  const mock = targetFixture();
  // Review keeps failing ordinary push runs, so it is BLIND throughout.
  mock.runsByWorkflow.set("1", failedRuns(3).map((entry, i) => ({ ...entry, event: "push", run_attempt: 1, id: 500 + i })));
  // Triage and Checks pass on push but fail at pull_request_target startup: shared diagnosis only.
  for (const key of ["2", "3"]) {
    mock.runsByWorkflow.get(key).unshift({
      ...failedRuns(1)[0], id: Number(key) * 100, event: "push", conclusion: "success",
    });
  }
  const first = await audit(mock, { utcDate: TODAY });
  assert.match(first.fingerprint, /SHARED_STARTUP:2,3/);
  assert.deepEqual(first.rows.filter((row) => row.state !== "OK").map((row) => `${row.state} ${row.name}`), ["BLIND Review"]);
  assert.equal(reportComments(mock).length, 1);

  // The shared diagnosis resolves; the Review finding is unchanged.
  for (const key of ["2", "3"]) {
    for (const target of mock.runsByWorkflow.get(key)) {
      if (target.event === "pull_request_target") target.conclusion = "cancelled";
    }
  }
  const second = await audit(mock, { utcDate: TODAY });
  assert.doesNotMatch(second.fingerprint, /SHARED_STARTUP/);
  assert.deepEqual(second.rows.filter((row) => row.state !== "OK").map((row) => `${row.state} ${row.name}`), ["BLIND Review"]);
  const comments = reportComments(mock);
  assert.equal(comments.length, 2);
  assert.doesNotMatch(comments[1], /Finding set changed/);
  assert.doesNotMatch(comments[1], /healthy again/);
  assert.match(comments[1], /shared `pull_request_target` startup failures cleared/i);
  assert.match(comments[1], /BLIND Review/);
});

test("review: a superseded attempt with a missing created_at does not remove a workflow from shared startup diagnosis", async () => {
  for (const olderFirst of [true, false]) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      // runs[0] is retried: attempt 2 is the retained startup_failure.
      const retained = { ...runs[0], run_attempt: 2 };
      const superseded = { ...runs[0], run_attempt: 1, created_at: null };
      mock.runsByWorkflow.set(key, [
        ...(olderFirst ? [superseded, retained] : [retained, superseded]),
        ...runs.slice(1),
      ]);
    }
    const { fingerprint } = await audit(mock, { utcDate: TODAY });
    assert.match(reportIssue(mock).body, /Shared startup failures/, `order olderFirst=${olderFirst}`);
    assert.match(fingerprint, /SHARED_STARTUP:1,2,3/, `order olderFirst=${olderFirst}`);
  }
});

test("review: a retained attempt with a missing created_at still vetoes shared startup diagnosis", async () => {
  for (const missing of [null, undefined, "not-a-timestamp"]) {
    // Latest attempt of a retried run is unplaceable.
    const retried = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = retried.runsByWorkflow.get(key);
      retried.runsByWorkflow.set(key, [
        { ...runs[0], run_attempt: 1 },
        { ...runs[0], run_attempt: 2, created_at: missing },
        ...runs.slice(1),
      ]);
    }
    await audit(retried, { utcDate: TODAY });
    assert.doesNotMatch(reportIssue(retried).body, /Shared startup failures/, `retained retry ${String(missing)}`);

    // Single-attempt run with an unplaceable created_at.
    const single = targetFixture();
    for (const key of ["1", "2"]) {
      single.runsByWorkflow.get(key)[0].created_at = missing;
    }
    await audit(single, { utcDate: TODAY });
    assert.doesNotMatch(reportIssue(single).body, /Shared startup failures/, `single attempt ${String(missing)}`);
  }
});

test("review: a workflow filename containing |SHARED_STARTUP: does not hide a new shared diagnosis", async () => {
  // Review is BLIND on ordinary push runs, and its filename contains the marker text.
  const workflows = ["Review", "Triage", "Checks"].map((name, id) => ({
    name, id: id + 1, path: `.github/workflows/${name}.yml`, state: "active",
  }));
  workflows[0].path = ".github/workflows/ci|SHARED_STARTUP:notes.yml";
  const mock = createGitHubMock({ workflows });
  for (const { id } of workflows) {
    mock.runsByWorkflow.set(String(id), failedRuns(3).map((entry, i) => ({
      ...entry, id: id * 10 + i, event: "pull_request_target", conclusion: "startup_failure", run_attempt: 1,
    })));
  }
  mock.runsByWorkflow.set("1", failedRuns(3).map((entry, i) => ({ ...entry, event: "push", run_attempt: 1, id: 500 + i })));
  // Triage and Checks pass on push; their target runs are not startup failures yet.
  for (const key of ["2", "3"]) {
    mock.runsByWorkflow.get(key).unshift({
      ...failedRuns(1)[0], id: Number(key) * 100, event: "push", conclusion: "success",
    });
    for (const target of mock.runsByWorkflow.get(key)) {
      if (target.event === "pull_request_target") target.conclusion = "cancelled";
    }
  }
  const first = await audit(mock, { utcDate: TODAY });
  assert.equal(first.fingerprint, "BLIND:.github/workflows/ci|SHARED_STARTUP:notes.yml");
  const before = reportComments(mock).length;

  // A real shared diagnosis starts while the Review finding stays unchanged.
  for (const key of ["2", "3"]) {
    for (const target of mock.runsByWorkflow.get(key)) {
      if (target.event === "pull_request_target") target.conclusion = "startup_failure";
    }
  }
  const second = await audit(mock, { utcDate: TODAY });
  assert.equal(second.fingerprint, "BLIND:.github/workflows/ci|SHARED_STARTUP:notes.yml|SHARED_STARTUP:2,3");
  const comments = reportComments(mock);
  assert.equal(comments.length, before + 1);
  assert.match(comments.at(-1), /Shared `pull_request_target` startup failures detected in 2 workflows/);
  assert.match(comments.at(-1), /BLIND Review/);
});

test("review: a workflow path ending in |SHARED_STARTUP:<id>,<id> is an ordinary finding", async () => {
  // Mutation-proof (#732): restoring the suffix regex so a path ending in
  // |SHARED_STARTUP:1,2 matches as the shared signature fails the first case.

  const path12 = ".github/workflows/ci|SHARED_STARTUP:1,2";
  const path13 = ".github/workflows/ci|SHARED_STARTUP:1,3";
  const blindPush = () => failedRuns(3).map((entry, i) => ({
    ...entry, event: "push", run_attempt: 1, id: 500 + i,
  }));
  const workflows = [{ name: "Review", id: 1, path: path12, state: "active" }];
  const mock = createGitHubMock({ workflows });
  mock.runsByWorkflow.set("1", blindPush());

  const first = await audit(mock, { utcDate: TODAY });
  const split = splitFingerprint(first.fingerprint);
  assert.equal(split.shared, false);
  assert.equal(split.findings.includes(path12), true, split.findings);
  assert.equal(reportComments(mock).length, 1);
  assert.equal(reportComments(mock)[0], "Finding set changed. Current: BLIND Review.");
  assert.doesNotMatch(reportComments(mock)[0], /startup failures detected/);

  workflows[0].path = path13;
  const second = await audit(mock, { utcDate: TODAY });
  const changed = splitFingerprint(second.fingerprint);
  assert.equal(changed.shared, false);
  assert.equal(changed.findings.includes(path13), true, changed.findings);
  assert.equal(reportComments(mock).length, 2);
  const delta = reportComments(mock)[1];
  assert.equal(delta, "Finding set changed. Current: BLIND Review.");
  assert.doesNotMatch(delta, /detected|cleared|withheld/);

  // A sensor-appended signature beside this path is still shared diagnosis state.
  const signedWorkflows = ["Review", "Triage", "Checks"].map((name, id) => ({
    name, id: id + 1, path: id === 0 ? path12 : `.github/workflows/${name}.yml`, state: "active",
  }));
  const signed = createGitHubMock({ workflows: signedWorkflows });
  signed.runsByWorkflow.set("1", blindPush());
  for (const id of [2, 3]) {
    signed.runsByWorkflow.set(String(id), failedRuns(3).map((entry, i) => ({
      ...entry, id: id * 10 + i, event: "pull_request_target", conclusion: "startup_failure", run_attempt: 1,
    })));
  }
  const withSignature = await audit(signed, { utcDate: TODAY });
  const signedSplit = splitFingerprint(withSignature.fingerprint);
  assert.equal(signedSplit.shared, true);
  assert.equal(signedSplit.findings.includes(path12), true, signedSplit.findings);
  assert.match(withSignature.fingerprint, /SHARED_STARTUP:2,3$/);

  const notes = splitFingerprint("BLIND:.github/workflows/ci|SHARED_STARTUP:notes.yml|SHARED_STARTUP:2,3");
  assert.equal(notes.shared, true);
  assert.equal(notes.findings.includes(".github/workflows/ci|SHARED_STARTUP:notes.yml"), true);
});

test("review: a conflicting attempt uses the success observation's own timestamp and date", () => {
  const day = 86400_000;
  const iso = (ageDays) => new Date(Date.now() - ageDays * day).toISOString();
  const date = (ageDays) => iso(ageDays).slice(0, 10);
  const mk = (id, conclusion, ageDays) => ({
    id, run_attempt: 1, status: "completed", conclusion, created_at: iso(ageDays), event: "push",
  });

  // Same attempt reported success 20 days ago (outside the 14-day window) and failure 1 day ago.
  for (const reverse of [false, true]) {
    const conflict = [mk(1, "success", 20), mk(1, "failure", 1)];
    const runs = [...(reverse ? conflict.reverse() : conflict), mk(2, "failure", 2), mk(3, "failure", 3)];
    const result = classify(runs);
    assert.equal(result.state, "FAILING", "reverse=" + reverse);
    assert.ok(result.detail.endsWith("last green " + date(20)), result.detail);
  }

  // An older success on a conflicting attempt still prevents BLIND.
  const blindGuard = classify([mk(1, "success", 30), mk(1, "failure", 25), mk(2, "failure", 26), mk(3, "failure", 27)]);
  assert.notEqual(blindGuard.state, "BLIND");

  // An in-window success on a conflicting attempt still prevents FAILING.
  const inWindow = classify([mk(1, "success", 2), mk(1, "failure", 1), mk(2, "failure", 3), mk(3, "failure", 4)]);
  assert.equal(inWindow.state, "OK");
  assert.ok(inWindow.detail.endsWith("last green " + date(2)), inWindow.detail);
});

test("review: an undated success on a conflicting attempt does not borrow the failure's date", () => {
  const day = 86400_000;
  const iso = (ageDays) => new Date(Date.now() - ageDays * day).toISOString();
  const mk = (id, conclusion, created_at) => ({
    id, run_attempt: 1, status: "completed", conclusion, created_at, event: "push",
  });
  for (const undated of [null, undefined]) {
    for (const failureFirst of [false, true]) {
      const pair = [mk(1, "success", undated), mk(1, "failure", iso(1))];
      const result = classify([
        ...(failureFirst ? pair.reverse() : pair),
        mk(2, "failure", iso(2)), mk(3, "failure", iso(3)),
      ]);
      assert.equal(result.state, "FAILING", `${String(undated)} failureFirst=${failureFirst}`);
      assert.ok(result.detail.endsWith("last green unknown"), result.detail);
      assert.equal(result.detail.includes(iso(1).slice(0, 10)), false, result.detail);
    }
  }
  // A dated success on a conflicting attempt still reports its own date.
  const dated = classify([
    mk(1, "success", iso(20)), mk(1, "failure", iso(1)),
    mk(2, "failure", iso(2)), mk(3, "failure", iso(3)),
  ]);
  assert.equal(dated.state, "FAILING");
  assert.ok(dated.detail.endsWith("last green " + iso(20).slice(0, 10)), dated.detail);
});

test("review: a success on a superseded attempt still counts as green", () => {
  const day = 86400_000;
  const iso = (ageDays) => new Date(Date.now() - ageDays * day).toISOString();
  const mk = (id, conclusion, ageDays, run_attempt) => ({
    id, run_attempt, status: "completed", conclusion, created_at: iso(ageDays), event: "push",
  });
  for (const olderFirst of [true, false]) {
    const retried = [mk(1, "success", 3, 1), mk(1, "failure", 1, 2)];
    const runs = [...(olderFirst ? retried : [...retried].reverse()), mk(2, "failure", 2, 1), mk(3, "failure", 3, 1)];
    const result = classify(runs);
    assert.equal(result.state, "OK", "olderFirst=" + olderFirst);
    assert.ok(result.detail.endsWith("last green " + iso(3).slice(0, 10)), result.detail);
  }
  // A superseded success outside the window still prevents BLIND but not FAILING.
  const old = classify([
    mk(1, "success", 30, 1), mk(1, "failure", 1, 2),
    mk(2, "failure", 2, 1), mk(3, "failure", 3, 1),
  ]);
  assert.equal(old.state, "FAILING");
  assert.ok(old.detail.endsWith("last green " + iso(30).slice(0, 10)), old.detail);
});

test("review: a conflicting pull_request_target observation vetoes its workflow whichever event represents it", async () => {
  const fingerprintFor = async (conflict) => {
    const mock = targetFixture();
    for (const key of ["1", "2", "3"]) {
      // Four target startup failures per workflow, so three remain if one is dropped.
      const runs = mock.runsByWorkflow.get(key);
      runs.push({ ...runs[0], id: Number(key) * 10 + 3, created_at: failedRuns(4)[3].created_at });
    }
    if (conflict) mock.runsByWorkflow.get("1").push({ ...mock.runsByWorkflow.get("1")[0], ...conflict });
    const { fingerprint } = await audit(mock, { utcDate: TODAY });
    return fingerprint;
  };
  // Control: the same attempt also observed as a target success vetoes Review.
  const control = await fingerprintFor({ conclusion: "success" });
  assert.match(control, /SHARED_STARTUP:2,3$/);
  for (const conflict of [
    { event: "push", conclusion: "success" },
    { event: "push", conclusion: "success", created_at: new Date(Date.now() + 3600_000).toISOString() },
  ]) {
    assert.equal(await fingerprintFor(conflict), control, JSON.stringify(conflict));
  }
  // "failure" and "cancelled" sort before "startup_failure", so tie-break retains the non-target event.
  const future = new Date(Date.now() + 3600_000).toISOString();
  for (const conflict of [
    { event: "push", conclusion: "failure" },
    { event: "push", conclusion: "cancelled" },
    { event: "push", conclusion: "failure", created_at: future },
    { event: "push", conclusion: "cancelled", created_at: future },
  ]) {
    const fingerprint = await fingerprintFor(conflict);
    assert.match(fingerprint, /SHARED_STARTUP:2,3$/, JSON.stringify(conflict));
    assert.doesNotMatch(fingerprint, /SHARED_STARTUP:1,/, JSON.stringify(conflict));
  }
});

test("review: a target failure with no conclusion conflict stays in the shared diagnosis", async () => {
  const mock = targetFixture();
  const future = new Date(Date.now() + 3600_000).toISOString();
  for (const key of ["1", "2", "3"]) {
    const runs = mock.runsByWorkflow.get(key);
    runs.push({ ...runs[0], id: Number(key) * 10 + 9, created_at: failedRuns(4)[3].created_at });
    runs.push({ ...runs[0], event: "push", created_at: future });
    runs.push({
      ...failedRuns(1)[0], id: Number(key) * 100, event: "push", conclusion: "success",
      created_at: future, run_attempt: 1,
    });
  }
  const { fingerprint, rows } = await audit(mock, { utcDate: TODAY });
  assert.match(fingerprint, /SHARED_STARTUP:1,2,3/);
  assert.match(reportIssue(mock).body, /Shared startup failures/);
  for (const row of rows) assert.ok(row.targetStartup, `${row.name} lost its target failure`);
});

function agedRun(id, conclusion, ageDays, runAttempt, createdAt) {
  const created_at = createdAt === undefined
    ? new Date(Date.now() - ageDays * 86400_000).toISOString()
    : createdAt;
  return { id, run_attempt: runAttempt, status: "completed", conclusion, created_at, event: "push" };
}

function ageDate(ageDays) {
  return new Date(Date.now() - ageDays * 86400_000).toISOString().slice(0, 10);
}

test("review: a superseded success stays visible through the production entry", async () => {
  for (const olderFirst of [true, false]) {
    const mock = createGitHubMock();
    const retried = [agedRun(1, "success", 3, 1), agedRun(1, "failure", 1, 2)];
    mock.runsByWorkflow.set(String(WORKFLOW_ID), [
      ...(olderFirst ? retried : [...retried].reverse()),
      agedRun(2, "failure", 2, 1), agedRun(3, "failure", 4, 1),
    ]);
    const { rows } = await audit(mock, { utcDate: TODAY });
    assert.equal(rows[0].state, "OK", `olderFirst=${olderFirst} ${rows[0].detail}`);
    assert.ok(rows[0].detail.endsWith("last green " + ageDate(3)), rows[0].detail);
    assert.match(reportIssue(mock).body, /🟢 OK \| last green /);
    assert.doesNotMatch(rows[0].detail, /never green/);
  }
  const stale = createGitHubMock();
  stale.runsByWorkflow.set(String(WORKFLOW_ID), [
    agedRun(1, "failure", 1, 2), agedRun(1, "success", 30, 1),
    agedRun(2, "failure", 2, 1), agedRun(3, "failure", 3, 1),
  ]);
  const staleResult = await audit(stale, { utcDate: TODAY });
  assert.equal(staleResult.rows[0].state, "FAILING");
  assert.ok(staleResult.rows[0].detail.endsWith("last green " + ageDate(30)), staleResult.rows[0].detail);
  assert.match(reportIssue(stale).body, /🟠 FAILING \|/);
  assert.doesNotMatch(staleResult.rows[0].detail, /never green/);
  const failureDate = ageDate(1);
  const undated = createGitHubMock();
  undated.runsByWorkflow.set(String(WORKFLOW_ID), [
    agedRun(1, "failure", 1, 2), agedRun(1, "success", 3, 1, null),
    agedRun(2, "failure", 2, 1), agedRun(3, "failure", 3, 1),
  ]);
  const undatedResult = await audit(undated, { utcDate: TODAY });
  assert.equal(undatedResult.rows[0].state, "FAILING");
  assert.ok(undatedResult.rows[0].detail.endsWith("last green unknown"), undatedResult.rows[0].detail);
  assert.equal(undatedResult.rows[0].detail.includes(failureDate), false, undatedResult.rows[0].detail);
  const never = createGitHubMock();
  never.runsByWorkflow.set(String(WORKFLOW_ID), [
    agedRun(1, "failure", 1, 1), agedRun(1, "failure", 1, 2),
    agedRun(2, "failure", 2, 1), agedRun(3, "failure", 3, 1),
  ]);
  const neverResult = await audit(never, { utcDate: TODAY });
  assert.equal(neverResult.rows[0].state, "BLIND");
  assert.match(neverResult.rows[0].detail, /never green/);
  assert.match(reportIssue(never).body, /🔴 BLIND \|/);
});

test("mutation proof: dropping an earlier successful attempt reports the sample never green", async () => {
  const keptMock = createGitHubMock();
  keptMock.runsByWorkflow.set(String(WORKFLOW_ID), [
    agedRun(1, "success", 3, 1), agedRun(1, "failure", 1, 2),
    agedRun(2, "failure", 2, 1), agedRun(3, "failure", 4, 1),
  ]);
  const kept = await audit(keptMock, { utcDate: TODAY });
  assert.notEqual(kept.rows[0].state, "BLIND");
  assert.notEqual(kept.rows[0].state, "FAILING");
  assert.ok(kept.rows[0].detail.endsWith("last green " + ageDate(3)), kept.rows[0].detail);
  const dropped = createGitHubMock();
  dropped.runsByWorkflow.set(String(WORKFLOW_ID), [
    agedRun(1, "failure", 1, 2), agedRun(2, "failure", 2, 1), agedRun(3, "failure", 4, 1),
  ]);
  const without = await audit(dropped, { utcDate: TODAY });
  assert.equal(without.rows[0].state, "BLIND");
  assert.match(without.rows[0].detail, /never green/);
  assert.notEqual(kept.rows[0].state, without.rows[0].state);
});

test("review: a retained success keeps the newest known success from a superseded attempt", () => {
  const day = 86400_000;
  const iso = (ageDays) => new Date(Date.now() - ageDays * day).toISOString();
  const mk = (id, conclusion, ageDays, run_attempt) => ({
    id, run_attempt, status: "completed", conclusion, created_at: iso(ageDays), event: "push",
  });
  // Retained attempt succeeded but is undated; the superseded attempt succeeded in window.
  const undated = classify([
    mk(1, "success", 3, 1), { ...mk(1, "success", 1, 2), created_at: null },
    mk(2, "failure", 2, 1), mk(3, "failure", 1, 1),
  ]);
  assert.equal(undated.state, "OK");
  assert.ok(undated.detail.endsWith("last green " + iso(3).slice(0, 10)), undated.detail);
  // Retained attempt succeeded outside the window; the superseded success is in window.
  const older = classify([
    mk(1, "success", 3, 1), mk(1, "success", 30, 2),
    mk(2, "failure", 2, 1), mk(3, "failure", 1, 1),
  ]);
  assert.equal(older.state, "OK");
  assert.ok(older.detail.endsWith("last green " + iso(3).slice(0, 10)), older.detail);
  // A retained success newer than the superseded one still reports its own date.
  const newer = classify([
    mk(1, "success", 3, 1), mk(1, "success", 1, 2),
    mk(2, "failure", 2, 1), mk(3, "failure", 1, 1),
  ]);
  assert.equal(newer.state, "OK");
  assert.ok(newer.detail.endsWith("last green " + iso(1).slice(0, 10)), newer.detail);
});

test("review: an out-of-window target observation does not veto because a conflicting non-target observation is current", async () => {
  const fp = async (mutate) => {
    const mock = targetFixture();
    for (const key of ["1", "2", "3"]) {
      const runs = mock.runsByWorkflow.get(key);
      runs.push({ ...runs[0], id: Number(key) * 10 + 3, created_at: failedRuns(4)[3].created_at });
    }
    mutate(mock.runsByWorkflow.get("1"));
    const { fingerprint } = await audit(mock, { utcDate: TODAY });
    return fingerprint;
  };
  const old = new Date(Date.now() - 40 * 86400_000).toISOString();
  const baseline = await fp(() => {});
  assert.match(baseline, /SHARED_STARTUP:1,2,3$/);
  const stale = await fp((runs) => {
    runs[0] = { ...runs[0], created_at: old };
    runs.push({ ...runs[0], event: "push", conclusion: "success", created_at: new Date(Date.now() - 3600_000).toISOString() });
  });
  assert.match(stale, /SHARED_STARTUP:1,2,3$/);
  // An in-window target conflict still vetoes its workflow.
  const current = await fp((runs) => {
    runs.push({ ...runs[0], event: "push", conclusion: "success" });
  });
  assert.match(current, /SHARED_STARTUP:2,3$/);
});

// Two OK workflows, each with three in-window target startup failures.
// A recent push success keeps ordinary findings empty so a shared-only
// signature is the whole fingerprint.
function sharedOkPair(reportBody) {
  const workflows = ["Review", "Triage"].map((name, index) => ({
    name,
    id: index + 1,
    path: `.github/workflows/${name}.yml`,
    state: "active",
  }));
  const mock = createGitHubMock({ workflows, reportBody });
  const recent = new Date().toISOString();
  for (const { id } of workflows) {
    mock.runsByWorkflow.set(String(id), [
      ...failedRuns(3).map((entry, i) => ({
        ...entry,
        id: id * 10 + i,
        event: "pull_request_target",
        conclusion: "startup_failure",
        run_attempt: 1,
      })),
      {
        id: id * 100,
        run_attempt: 1,
        status: "completed",
        conclusion: "success",
        event: "push",
        created_at: recent,
      },
    ]);
  }
  return mock;
}

function pushTwin(run, createdAt, conclusion = run.conclusion) {
  return { ...run, event: "push", conclusion, created_at: createdAt };
}

test("review: a newer non-target duplicate keeps the shared startup sample", async () => {
  for (const twinFirst of [false, true]) {
    const mock = sharedOkPair("<!-- sensor-health-fingerprint: SHARED_STARTUP:1,2 -->");
    const runs = mock.runsByWorkflow.get("1");
    const first = runs.find((run) => run.id === 10);
    const twin = pushTwin(first, new Date(Date.parse(first.created_at) + 60_000).toISOString());
    mock.runsByWorkflow.set("1", twinFirst ? [twin, ...runs] : [...runs, twin]);

    const { fingerprint, rows } = await audit(mock, { utcDate: TODAY });
    const review = rows.find((row) => row.id === 1);
    const triage = rows.find((row) => row.id === 2);
    assert.equal(fingerprint, "SHARED_STARTUP:1,2", `twinFirst=${twinFirst}`);
    assert.equal(review.targetStartup.count, 3, `twinFirst=${twinFirst}`);
    assert.equal(triage.targetStartup.count, 3, `twinFirst=${twinFirst}`);
    assert.match(reportIssue(mock).body, /Shared startup failures/);
    assert.equal(reportComments(mock).length, 0, `twinFirst=${twinFirst}`);
    assert.doesNotMatch(reportIssue(mock).body, /healthy again/);
  }
});

test("review: a conflicting conclusion on the newer duplicate still vetoes that workflow", async () => {
  for (const conclusion of ["success", "failure"]) {
    const mock = sharedOkPair();
    const runs = mock.runsByWorkflow.get("1");
    const first = runs.find((run) => run.id === 10);
    runs.push(pushTwin(
      first,
      new Date(Date.parse(first.created_at) + 60_000).toISOString(),
      conclusion,
    ));
    const { fingerprint, rows } = await audit(mock, { utcDate: TODAY });
    assert.equal(rows.find((row) => row.id === 1).targetStartup, null, conclusion);
    assert.equal(rows.find((row) => row.id === 2).targetStartup.count, 3, conclusion);
    assert.doesNotMatch(fingerprint, /SHARED_STARTUP/, conclusion);
  }
});

test("review: a shared-only veto is not announced as healthy again", async () => {
  const withheld = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
  const mock = sharedOkPair();
  const first = await audit(mock, { utcDate: TODAY });
  assert.equal(first.fingerprint, "SHARED_STARTUP:1,2");
  assert.match(
    reportComments(mock)[0],
    /^Shared `pull_request_target` startup failures detected in 2 workflows\.?$/,
  );
  assert.equal(first.rows.find((row) => row.id === 2).targetStartup.count, 3);

  const retained = mock.runsByWorkflow.get("1").find((run) => run.id === 10);
  retained.created_at = null;
  const second = await audit(mock, { utcDate: TODAY });
  const comments = reportComments(mock);
  assert.equal(second.fingerprint, "clean");
  assert.match(reportIssue(mock).body, /No blind or failing sensors/);
  assert.equal(second.rows.find((row) => row.id === 1).targetStartup, null);
  assert.equal(second.rows.find((row) => row.id === 2).targetStartup.count, 3);
  assert.equal(comments.length, 2);
  assert.equal(comments[1], withheld);
  assert.doesNotMatch(comments[1], /healthy again/);
});

test("review: healthy again is reserved for a transition that dropped no shared signature", async () => {
  const mock = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: BLIND:${SENSOR_PATH} -->`,
  });
  mock.runsByWorkflow.set(
    String(WORKFLOW_ID),
    failedRuns(3).map((entry) => ({ ...entry, conclusion: "success", event: "push" })),
  );
  const { fingerprint } = await audit(mock, { utcDate: TODAY });
  assert.equal(fingerprint, "clean");
  assert.deepEqual(reportComments(mock), [
    "All previously reported sensors are healthy again. ✅",
  ]);
});

const HEALTHY_AGAIN = "All previously reported sensors are healthy again. ✅";

function dependabotPair(conclusion, laterMs) {
  const base = Date.now() - 3_600_000;
  const targets = [80, 81, 82].map((id, index) => ({
    id,
    run_attempt: 1,
    status: "completed",
    conclusion,
    actor: { login: "dependabot[bot]" },
    created_at: new Date(base - index * 60_000).toISOString(),
  }));
  const twins = targets.map((run) => ({
    ...run,
    conclusion: "skipped",
    actor: { login: "mrhinkle" },
    created_at: new Date(Date.parse(run.created_at) + laterMs).toISOString(),
  }));
  return { targets, twins };
}

function dependabotMock(runs) {
  const mock = createGitHubMock({
    workflows: [{
      id: 7,
      name: DEPENDABOT_WORKFLOW.name,
      path: DEPENDABOT_PATH,
      state: "active",
    }],
  });
  mock.runsByWorkflow.set("7", runs);
  return mock;
}

test("review: a later non-target skip does not hide a target-actor failure or skip", async () => {
  // Mutation-proof (#732): classifying the exemption from the representative
  // row alone makes this IDLE and posts healthy again.
  for (const conclusion of ["failure", "skipped"]) {
    for (const twinFirst of [false, true]) {
      const { targets, twins } = dependabotPair(conclusion, 60_000);
      const label = `${conclusion} twinFirst=${twinFirst}`;
      const mock = dependabotMock(targets);
      const first = await audit(mock, { utcDate: TODAY });
      assert.equal(first.fingerprint, `BLIND:${DEPENDABOT_PATH}`, label);
      assert.equal(first.rows[0].state, "BLIND", label);
      mock.runsByWorkflow.set("7", twinFirst ? [...twins, ...targets] : [...targets, ...twins]);
      const second = await audit(mock, { utcDate: TODAY });
      assert.equal(second.rows[0].state, "BLIND", `${label} ${second.rows[0].detail}`);
      assert.equal(second.rows[0].detail, "3 completed runs sampled, never green", label);
      assert.equal(second.fingerprint, `BLIND:${DEPENDABOT_PATH}`, label);
      assert.equal(reportComments(mock).includes(HEALTHY_AGAIN), false, label);
      assert.doesNotMatch(reportIssue(mock).body, /healthy again/, label);
      assert.doesNotMatch(reportIssue(mock).body, /all non-target skips/, label);
      assert.doesNotMatch(reportIssue(mock).body, /No blind or failing sensors/, label);
    }
  }
});

test("review: an equal-timestamp non-target skip does not hide a target-actor skip", () => {
  const { targets, twins } = dependabotPair("skipped", 0);
  for (const twinFirst of [false, true]) {
    const runs = twinFirst ? [...twins, ...targets] : [...targets, ...twins];
    const result = classify(runs, 14, DEPENDABOT_WORKFLOW);
    assert.equal(result.state, "BLIND", `twinFirst=${twinFirst} ${result.detail}`);
    assert.equal(result.detail, "3 completed runs sampled, never green");
    assert.notEqual(result.state, "IDLE");
  }
});

test("review: every observation of a non-target skip attempt stays exempt", () => {
  const { targets, twins } = dependabotPair("skipped", 60_000);
  const paired = [...targets, ...twins].map((run) => ({
    ...run,
    actor: { login: "mrhinkle" },
    conclusion: "skipped",
  }));
  const result = classify(paired, 14, DEPENDABOT_WORKFLOW);
  assert.equal(result.state, "IDLE", result.detail);
  assert.equal(result.detail, "3 completed runs sampled, all non-target skips");
  assert.notEqual(result.state, "BLIND");
});

test("review: an in-window superseded success is not dropped when retained attempts are non-target skips", async () => {
  // Mutation-proof (#732): the all-skips return ignores sensorSuccessTimestamp.
  const skips = actorRuns({ count: 3, conclusion: "skipped", login: "mrhinkle" }).map((run, index) => ({
    ...run, id: 80 + index, run_attempt: index === 0 ? 2 : 1,
  }));
  const success = { ...agedRun(80, "success", 2, 1), actor: { login: "dependabot[bot]" } };
  const green = ageDate(2);
  assert.equal(success.created_at.slice(0, 10), green);
  for (const successFirst of [true, false]) {
    const runs = successFirst ? [success, ...skips] : [...skips, success];
    const result = classify(runs, 14, DEPENDABOT_WORKFLOW);
    assert.equal(result.state, "OK", `successFirst=${successFirst} ${result.detail}`);
    assert.equal(result.detail, `last green ${green}`, result.detail);
    assert.doesNotMatch(result.detail, /all non-target skips/);
  }
  const withExtra = (extra) => classify(extra ? [extra, ...skips] : skips, 14, DEPENDABOT_WORKFLOW);
  const none = withExtra();
  assert.equal(none.state, "IDLE", none.detail);
  assert.equal(none.detail, "3 completed runs sampled, all non-target skips");
  const stale = withExtra({ ...agedRun(80, "success", 30, 1), actor: { login: "dependabot[bot]" } });
  assert.equal(stale.state, "IDLE", stale.detail);
  assert.equal(stale.detail, none.detail);
  assert.notEqual(stale.state, "OK");
  assert.notEqual(stale.state, "FAILING");
  assert.equal(stale.detail.includes(green), false, stale.detail);
  const undated = withExtra({ ...agedRun(80, "success", 2, 1, null), actor: { login: "dependabot[bot]" } });
  assert.equal(undated.state, "IDLE", undated.detail);
  assert.equal(undated.detail, none.detail);
  assert.doesNotMatch(undated.detail, /last green|\d{4}-\d{2}-\d{2}/);
  const mock = dependabotMock([success, ...skips]);
  const { rows } = await audit(mock, { utcDate: TODAY });
  assert.equal(rows[0].state, "OK", rows[0].detail);
  assert.equal(rows[0].detail, `last green ${green}`);
  assert.doesNotMatch(reportIssue(mock).body, /all non-target skips/);
});

test("review: a newer same-conclusion non-target twin does not drop a non-startup_failure target", async () => {
  // Mutation-proof (#732): restoring samplingTarget's startup_failure filter emits SHARED_STARTUP.
  for (const conclusion of ["cancelled", "failure", "success", "skipped"]) {
    for (const withTwin of [false, true]) {
      const mock = sharedOkPair();
      const runs = mock.runsByWorkflow.get("1");
      const target = {
        id: 18,
        run_attempt: 1,
        status: "completed",
        conclusion,
        event: "pull_request_target",
        created_at: runs[0].created_at,
      };
      runs.push(target);
      if (withTwin) {
        runs.push(pushTwin(target, new Date(Date.parse(target.created_at) + 60_000).toISOString()));
      }
      const label = `${conclusion} twin=${withTwin}`;
      const { fingerprint, rows } = await audit(mock, { utcDate: TODAY });
      assert.doesNotMatch(fingerprint, /SHARED_STARTUP/, label);
      assert.equal(rows.find((row) => row.id === 1).targetStartup, null, label);
      assert.equal(rows.find((row) => row.id === 2).targetStartup.count, 3, label);
      assert.equal(
        reportComments(mock).some((body) => /startup failures detected/.test(body)),
        false,
        label,
      );
      assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/, label);
    }
  }
});

test("review: the shared startup link is the newest sampled target, not the representative row", async () => {
  // Mutation-proof (#732): linking the representative sensorTimestamp selects the push duplicate.
  const mock = sharedOkPair();
  const runs = mock.runsByWorkflow.get("1");
  const run10 = runs.find((run) => run.id === 10);
  const run11 = runs.find((run) => run.id === 11);
  run10.created_at = new Date(Date.now() - 3 * 86400_000).toISOString();
  run11.created_at = new Date(Date.now() - 86400_000).toISOString();
  runs.push(pushTwin(run10, new Date().toISOString()));
  const { fingerprint, rows } = await audit(mock, { utcDate: TODAY });
  const detail = rows.find((row) => row.id === 1).detail;
  assert.match(fingerprint, /SHARED_STARTUP/);
  assert.match(detail, /\/actions\/runs\/11/);
  assert.doesNotMatch(detail, /\/actions\/runs\/10/);
});

test("review: a withheld shared sample is not announced as startup failures cleared", async () => {
  // Mutation-proof (#732): the cleared branch on a short sample claims a recovery the sample cannot show.
  const neutral = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
  const blindReview = () => failedRuns(3).map((entry, index) => ({
    ...entry, event: "push", run_attempt: 1, id: 500 + index,
  }));
  const withShared = () => {
    const mock = targetFixture();
    mock.runsByWorkflow.set("1", blindReview());
    for (const key of ["2", "3"]) {
      mock.runsByWorkflow.get(key).unshift({
        ...failedRuns(1)[0], id: Number(key) * 100, event: "push", conclusion: "success",
      });
    }
    return mock;
  };

  const withheldMock = withShared();
  const first = await audit(withheldMock, { utcDate: TODAY });
  assert.match(first.fingerprint, /SHARED_STARTUP:2,3/);
  assert.deepEqual(
    first.rows.filter((row) => row.state !== "OK").map((row) => `${row.state} ${row.name}`),
    ["BLIND Review"],
  );
  // Checks falls below the 3-run sample. Triage still has three startup failures.
  withheldMock.runsByWorkflow.set("3", withheldMock.runsByWorkflow.get("3").slice(0, 2));
  const withheld = await audit(withheldMock, { utcDate: TODAY });
  assert.doesNotMatch(withheld.fingerprint, /SHARED_STARTUP/);
  assert.deepEqual(
    withheld.rows.filter((row) => row.state !== "OK").map((row) => `${row.state} ${row.name}`),
    ["BLIND Review"],
  );
  assert.equal(reportComments(withheldMock).at(-1), neutral);
  assert.doesNotMatch(reportComments(withheldMock).at(-1), /startup failures cleared/);

  const recovered = withShared();
  await audit(recovered, { utcDate: TODAY });
  for (const key of ["2", "3"]) {
    for (const target of recovered.runsByWorkflow.get(key)) {
      if (target.event === "pull_request_target") target.conclusion = "cancelled";
    }
  }
  const second = await audit(recovered, { utcDate: TODAY });
  assert.doesNotMatch(second.fingerprint, /SHARED_STARTUP/);
  assert.match(reportComments(recovered).at(-1), /startup failures cleared/);
  assert.match(reportComments(recovered).at(-1), /BLIND Review/);
  assert.doesNotMatch(reportComments(recovered).at(-1), /cleared or withheld/);
});

test("review: an inference-ineligible shared sample is not announced as startup failures cleared", async () => {
  // Mutation-proof (#732): sampleWithheld from targetSampleShort alone ignores inference ineligibility.
  const neutral = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
  const mock = targetFixture();
  mock.runsByWorkflow.set("1", failedRuns(3).map((entry, index) => ({
    ...entry, event: "push", run_attempt: 1, id: 500 + index,
  })));
  for (const key of ["2", "3"]) {
    mock.runsByWorkflow.get(key).unshift({
      ...failedRuns(1)[0], id: Number(key) * 100, event: "push", conclusion: "success",
    });
  }
  const first = await audit(mock, { utcDate: TODAY });
  assert.match(first.fingerprint, /SHARED_STARTUP:2,3/);
  assert.deepEqual(
    first.rows.filter((row) => row.state !== "OK").map((row) => `${row.state} ${row.name}`),
    ["BLIND Review"],
  );
  const retained = mock.runsByWorkflow.get("3").find((run) => run.event === "pull_request_target");
  retained.created_at = null;
  const withheld = await audit(mock, { utcDate: TODAY });
  const checks = withheld.rows.find((row) => row.name === "Checks");
  const triage = withheld.rows.find((row) => row.name === "Triage");
  assert.equal(checks.targetStartup, null);
  assert.equal(checks.targetSampleShort, false);
  assert.equal(checks.inferenceIneligible, true);
  assert.equal(triage.inferenceIneligible, false);
  assert.equal(triage.targetStartup.count, 3);
  assert.doesNotMatch(withheld.fingerprint, /SHARED_STARTUP/);
  assert.deepEqual(
    withheld.rows.filter((row) => row.state !== "OK").map((row) => `${row.state} ${row.name}`),
    ["BLIND Review"],
  );
  assert.equal(reportComments(mock).length, 2);
  assert.equal(reportComments(mock)[1], neutral);
  assert.doesNotMatch(reportComments(mock)[1], /startup failures cleared/);
});

test("an invalid in-window run identity refuses BLIND and shared inference", async () => {
  const unsafeIds = [
    undefined,
    null,
    "",
    "malformed",
    "01",
    "1.0",
    " 1",
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    String(Number.MAX_SAFE_INTEGER + 1),
    0,
    -1,
  ];

  for (const unsafeId of unsafeIds) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const valid = mock.runsByWorkflow.get(key)[1];
      const invalid = { ...mock.runsByWorkflow.get(key)[0], id: unsafeId };
      mock.runsByWorkflow.set(key, [invalid, { ...invalid }, { ...invalid }, valid]);
    }

    const { rows, fingerprint } = await audit(mock, { dates: THREE_DAYS });

    const body = reportIssue(mock).body;
    assert.doesNotMatch(body, /Shared startup failures/);
    assert.notEqual(rows.find((row) => row.name === "Review").state, "BLIND");
    assert.notEqual(rows.find((row) => row.name === "Triage").state, "BLIND");
    assert.doesNotMatch(fingerprint, /Review/);
    assert.equal(createdIssues(mock, blindIssueTitle("Review")).length, 0);
  }
});

test("an invalid participant vetoes shared inference even beside three valid runs", async () => {
  const mock = targetFixture();
  for (const key of ["1", "2"]) {
    const runs = mock.runsByWorkflow.get(key);
    runs.unshift({ ...runs[0], id: null });
  }

  const { rows } = await audit(mock);

  assert.doesNotMatch(reportIssue(mock).body, /Shared startup failures/);
  assert.equal(rows.find((row) => row.name === "Review").state, "BLIND");
  assert.equal(rows.find((row) => row.name === "Triage").state, "BLIND");
});

test("untrustworthy run identities conservatively refuse a target sample", async () => {
  const invalidIds = [
    undefined,
    null,
    "",
    "01",
    "1.0",
    " 1",
    String(Number.MAX_SAFE_INTEGER + 1),
    1.5,
    0,
    -1,
    Number.MAX_SAFE_INTEGER + 1,
  ];

  for (const id of invalidIds) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      mock.runsByWorkflow.get(key)[2].id = id;
    }

    await audit(mock);

    assert.doesNotMatch(
      reportIssue(mock).body,
      /Shared startup failures/,
      `invalid run id ${String(id)} must not count`
    );
  }

  const control = targetFixture();
  await audit(control);
  assert.match(reportIssue(control).body, /Shared startup failures/);
  assert.match(reportIssue(control).body, /in 3 workflows/);

  const stringControl = targetFixture();
  for (const key of ["1", "2", "3"]) {
    for (const run of stringControl.runsByWorkflow.get(key)) run.id = String(run.id);
  }
  await audit(stringControl);
  assert.match(reportIssue(stringControl).body, /Shared startup failures/);
  for (const id of [10, 20, 30]) {
    assert.ok(reportIssue(stringControl).body.includes(`/actions/runs/${id}`));
  }
});

test("malformed attempts cannot act as harmless attempt zero", async () => {
  const invalidAttempts = [undefined, null, "2", 1.5, 0, -1, Number.MAX_SAFE_INTEGER + 1];

  for (const run_attempt of invalidAttempts) {
    const mock = targetFixture();
    for (const key of ["1", "2"]) {
      const runs = mock.runsByWorkflow.get(key);
      runs[0].run_attempt = run_attempt;
    }

    await audit(mock);

    assert.doesNotMatch(
      reportIssue(mock).body,
      /Shared startup failures/,
      `invalid attempt ${String(run_attempt)} must veto grouping`
    );
  }
});

test("review: a green run with an invalid identity still counts as green", () => {
  const runs = [
    ...failedRuns(3),
    { id: null, run_attempt: 1, status: "completed", conclusion: "success", created_at: new Date().toISOString() },
  ];
  assert.notEqual(classify(runs).state, "BLIND");
});

function unidentifiedSuccess(id, runAttempt, createdAt) {
  return agedRun(id, "success", 1, runAttempt, createdAt);
}

test("review: a lone unidentified recent success stays visible through the production entry", async () => {
  const green = ageDate(1);
  for (const run of [
    unidentifiedSuccess(null, 1),
    unidentifiedSuccess(0, 1),
    unidentifiedSuccess("not-a-run-id", 1),
    unidentifiedSuccess(9_001, 0),
    unidentifiedSuccess(9_002, null),
  ]) {
    const mock = createGitHubMock();
    mock.runsByWorkflow.set(String(WORKFLOW_ID), [run]);
    const { rows } = await audit(mock, { utcDate: TODAY });
    const label = `id=${String(run.id)} attempt=${String(run.run_attempt)}`;
    assert.equal(rows[0].state, "OK", `${label} ${rows[0].detail}`);
    assert.ok(rows[0].detail.endsWith("last green " + green), `${label} ${rows[0].detail}`);
    assert.match(reportIssue(mock).body, new RegExp(`🟢 OK \\| last green ${green}`));
    assert.doesNotMatch(rows[0].detail, /no completed runs/);
    assert.doesNotMatch(rows[0].detail, /never green/);
    assert.doesNotMatch(reportIssue(mock).body, /⚪ IDLE/);
    assert.doesNotMatch(reportIssue(mock).body, /🔴 BLIND/);
  }
});

test("mutation proof: dropping a dated success from the activity decision reports no in-window run", async () => {
  const dated = unidentifiedSuccess(null, 1);
  const keptMock = createGitHubMock();
  keptMock.runsByWorkflow.set(String(WORKFLOW_ID), [dated]);
  const kept = await audit(keptMock, { utcDate: TODAY });
  assert.equal(kept.rows[0].state, "OK", kept.rows[0].detail);
  assert.ok(kept.rows[0].detail.endsWith("last green " + ageDate(1)), kept.rows[0].detail);

  const droppedMock = createGitHubMock();
  droppedMock.runsByWorkflow.set(String(WORKFLOW_ID), []);
  const dropped = await audit(droppedMock, { utcDate: TODAY });
  assert.equal(dropped.rows[0].state, "IDLE", dropped.rows[0].detail);
  assert.match(dropped.rows[0].detail, /no completed runs in 14d/);
  assert.notEqual(kept.rows[0].state, dropped.rows[0].state);

  // All-non-target-skips branch: the dated success is the only in-window activity.
  const skipWorkflow = [{
    id: WORKFLOW_ID,
    name: DEPENDABOT_WORKFLOW.name,
    path: DEPENDABOT_WORKFLOW.path,
    state: "active",
  }];
  const skips = actorRuns({ count: 3, conclusion: "skipped", login: "mrhinkle" });
  const activeMock = createGitHubMock({ workflows: skipWorkflow });
  activeMock.runsByWorkflow.set(String(WORKFLOW_ID), [...skips, dated]);
  const active = await audit(activeMock, { utcDate: TODAY });
  assert.equal(active.rows[0].state, "OK", active.rows[0].detail);
  assert.ok(active.rows[0].detail.endsWith("last green " + ageDate(1)), active.rows[0].detail);
  assert.doesNotMatch(active.rows[0].detail, /all non-target skips/);
  assert.match(reportIssue(activeMock).body, /🟢 OK \| last green /);

  const skipsMock = createGitHubMock({ workflows: skipWorkflow });
  skipsMock.runsByWorkflow.set(String(WORKFLOW_ID), skips);
  const skipsOnly = await audit(skipsMock, { utcDate: TODAY });
  assert.equal(skipsOnly.rows[0].state, "IDLE", skipsOnly.rows[0].detail);
  assert.match(skipsOnly.rows[0].detail, /all non-target skips/);
  assert.notEqual(active.rows[0].state, skipsOnly.rows[0].state);
});

test("review: unidentified failures and undated successes do not fill the window", () => {
  const identifiedFailures = [1, 2, 3].map((n) => agedRun(n, "failure", n, 1));
  const unidentifiedFailures = classify([1, 2, 3].map((n) => agedRun(null, "failure", n, 1)));
  assert.equal(unidentifiedFailures.state, "IDLE");
  assert.match(unidentifiedFailures.detail, /no completed runs in 14d/);
  assert.notEqual(unidentifiedFailures.state, "BLIND");
  assert.notEqual(unidentifiedFailures.state, "OK");

  const undated = classify([unidentifiedSuccess(null, 1, null)]);
  assert.equal(undated.state, "IDLE");
  assert.match(undated.detail, /no completed runs in 14d/);
  assert.doesNotMatch(undated.detail, /last green/);

  const offset = new Date(Date.now() - 86400_000).toISOString().slice(0, 19) + "+01:00";
  const unplaceable = classify([unidentifiedSuccess(null, 1, offset)]);
  assert.equal(unplaceable.state, "IDLE");
  assert.equal(unplaceable.detail.includes(offset.slice(0, 10)), false, unplaceable.detail);

  const staleAlone = classify([agedRun(null, "success", 30, 1)]);
  assert.equal(staleAlone.state, "IDLE");
  assert.match(staleAlone.detail, /no completed runs in 14d/);
  assert.notEqual(staleAlone.state, "OK");

  const besideFailure = classify([
    ...identifiedFailures,
    unidentifiedSuccess(null, 1, null),
  ]);
  assert.equal(besideFailure.state, "FAILING");
  assert.ok(besideFailure.detail.endsWith("last green unknown"), besideFailure.detail);
  assert.doesNotMatch(besideFailure.detail, /\d{4}-\d{2}-\d{2}/);

  const staleBesideFailure = classify([
    ...identifiedFailures,
    agedRun(null, "success", 30, 1),
  ]);
  assert.equal(staleBesideFailure.state, "FAILING");
  assert.match(staleBesideFailure.detail, /latest run failure/);
  assert.notEqual(staleBesideFailure.state, "OK");
  assert.notEqual(staleBesideFailure.state, "IDLE");

  const stillBlind = classify(identifiedFailures);
  assert.equal(stillBlind.state, "BLIND");
  assert.match(stillBlind.detail, /never green/);

  const besideSuccess = classify([
    ...identifiedFailures,
    unidentifiedSuccess(null, 1),
  ]);
  assert.equal(besideSuccess.state, "OK");
  assert.ok(besideSuccess.detail.endsWith("last green " + ageDate(1)), besideSuccess.detail);

  const skips = actorRuns({ count: 3, conclusion: "skipped", login: "mrhinkle" });
  const staleSkip = classify(
    [...skips, agedRun(null, "success", 30, 1)],
    14,
    DEPENDABOT_WORKFLOW
  );
  assert.equal(staleSkip.state, "IDLE");
  assert.match(staleSkip.detail, /all non-target skips/);

  const skipPlusFailure = classify(
    [...skips, agedRun(null, "failure", 1, 1)],
    14,
    DEPENDABOT_WORKFLOW
  );
  assert.equal(skipPlusFailure.state, "IDLE");
  assert.match(skipPlusFailure.detail, /all non-target skips/);
  assert.notEqual(skipPlusFailure.state, "BLIND");
  assert.notEqual(skipPlusFailure.state, "OK");

  const targetStillFires = classify([
    ...actorRuns({ count: MIN_RUNS_FOR_BLIND, conclusion: "failure", login: "dependabot[bot]" }),
    agedRun(null, "failure", 1, 1),
    agedRun(null, "success", 30, 1),
  ], 14, DEPENDABOT_WORKFLOW);
  assert.ok(
    targetStillFires.state === "BLIND" || targetStillFires.state === "FAILING",
    `expected BLIND or FAILING, got ${targetStillFires.state} ${targetStillFires.detail}`
  );
  assert.notEqual(targetStillFires.state, "OK");
  assert.notEqual(targetStillFires.state, "IDLE");
});


test("review: a SHARED_STARTUP suffix is not announced as healthy again", async () => {
  // Mutation-proof (#732): posting healthy again whenever findings.length === 0
  // announces a shared-only fingerprint as recovered.
  const neutral = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
  const healthy = "All previously reported sensors are healthy again. ✅";
  const suffix = /(?:^|\|)SHARED_STARTUP:[1-9]\d*(?:,[1-9]\d*)+$/;
  const previous = "SHARED_STARTUP:1,2";
  assert.match(previous, suffix);
  assert.equal(previous.replace(suffix, ""), "");

  const sharedOnly = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: ${previous} -->`,
  });
  sharedOnly.runsByWorkflow.set(
    String(WORKFLOW_ID),
    failedRuns(3).map((entry) => ({ ...entry, conclusion: "success" })),
  );
  const cleared = await audit(sharedOnly, { utcDate: TODAY });
  assert.equal(cleared.fingerprint, "clean");
  assert.equal(cleared.rows[0].state, "OK");
  assert.deepEqual(reportComments(sharedOnly), [neutral]);
  assert.doesNotMatch(reportComments(sharedOnly)[0], /healthy again/);

  const mixed = `BLIND:${SENSOR_PATH}|SHARED_STARTUP:11,12`;
  assert.match(mixed, suffix);
  const mixedMock = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: ${mixed} -->`,
  });
  mixedMock.runsByWorkflow.set(
    String(WORKFLOW_ID),
    failedRuns(3).map((entry) => ({ ...entry, conclusion: "success" })),
  );
  const mixedResult = await audit(mixedMock, { utcDate: TODAY });
  assert.equal(mixedResult.fingerprint, "clean");
  assert.deepEqual(reportComments(mixedMock), [neutral]);
  assert.doesNotMatch(reportComments(mixedMock)[0], /healthy again/);

  const ordinaryPrevious = `BLIND:${SENSOR_PATH}`;
  assert.equal(suffix.test(ordinaryPrevious), false);
  const ordinary = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: ${ordinaryPrevious} -->`,
  });
  ordinary.runsByWorkflow.set(
    String(WORKFLOW_ID),
    failedRuns(3).map((entry) => ({ ...entry, conclusion: "success" })),
  );
  const recovered = await audit(ordinary, { utcDate: TODAY });
  assert.equal(recovered.fingerprint, "clean");
  assert.deepEqual(reportComments(ordinary), [healthy]);

  const withFindings = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: ${previous} -->`,
  });
  const changed = await audit(withFindings, { utcDate: TODAY });
  assert.match(changed.fingerprint, /^BLIND:/);
  assert.match(reportComments(withFindings)[0], /^Finding set changed\. Current: BLIND /);
  assert.doesNotMatch(reportComments(withFindings)[0], /healthy again/);
  assert.doesNotMatch(reportComments(withFindings)[0], /cleared or withheld/);

  const steady = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: ${changed.fingerprint} -->`,
  });
  await audit(steady, { utcDate: TODAY });
  assert.deepEqual(reportComments(steady), []);
});

test("review: an unplaceable trusted pull_request_target timestamp vetoes the shared sample", async () => {
  // Mutation-proof (#732): restoring `if (stamp === null || stamp < cutoff) continue`
  // drops the unplaceable trusted pull_request_target success. The three remaining
  // in-window startup_failure runs then look shared beside the second workflow.
  // A placeable timestamp before the cutoff is still excluded, not a veto.
  const control = twoTargetWorkflows();
  await audit(control, { utcDate: TODAY });
  assert.match(reportIssue(control).body, /Shared startup failures/);

  const offset = new Date().toISOString().slice(0, 19) + "+01:00";
  const vetoed = twoTargetWorkflows();
  vetoed.runsByWorkflow.get("1").push({
    id: 9001,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    event: "pull_request_target",
    created_at: offset,
  });
  await audit(vetoed, { utcDate: TODAY });
  assert.doesNotMatch(reportIssue(vetoed).body, /Shared startup failures/);
  assert.doesNotMatch(
    reportIssue(vetoed).body,
    /shared `pull_request_target` startup failures/,
  );

  const stale = twoTargetWorkflows();
  stale.runsByWorkflow.get("1").push({
    id: 9002,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    event: "pull_request_target",
    created_at: "2000-01-01T00:00:00Z",
  });
  await audit(stale, { utcDate: TODAY });
  assert.match(reportIssue(stale).body, /Shared startup failures/);
});
function twoTargetWorkflows(extra = {}) {
  const workflows = ["Review", "Triage"].map((name, id) => ({
    name,
    id: id + 1,
    path: `.github/workflows/${name}.yml`,
    state: "active",
  }));
  const mock = createGitHubMock({ workflows, ...extra });
  for (const { id } of workflows) {
    mock.runsByWorkflow.set(
      String(id),
      failedRuns(3).map((entry, i) => ({
        ...entry,
        id: id * 10 + i,
        event: "pull_request_target",
        conclusion: "startup_failure",
      })),
    );
  }
  return mock;
}


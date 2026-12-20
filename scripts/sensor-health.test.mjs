/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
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

    const runsMatch = parsed.pathname.match(/\/actions\/workflows\/(\d+)\/runs$/);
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
      ...entry, id: id * 10 + i, event: "pull_request_target", conclusion: "startup_failure",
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

function agedRun(id, conclusion, ageDays, runAttempt, createdAt) {
  const created_at = createdAt === undefined
    ? new Date(Date.now() - ageDays * 86400_000).toISOString()
    : createdAt;
  return { id, run_attempt: runAttempt, status: "completed", conclusion, created_at, event: "push" };
}

function ageDate(ageDays) {
  return new Date(Date.now() - ageDays * 86400_000).toISOString().slice(0, 10);
}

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


function reportComments(mock) {
  const issue = reportIssue(mock);
  return mock.calls
    .filter((call) => call.method === "POST" && call.pathname === `/repos/${REPO}/issues/${issue.number}/comments`)
    .map((call) => call.body.body);
}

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

test("review: a still-present shared startup diagnosis is not announced as cleared", async () => {
  // Mutation-proof (#732): choosing cleared-or-withheld from the previous
  // SHARED_STARTUP suffix alone, ignoring the report being posted, announces
  // a diagnosis the body still shows.
  const previous = "SHARED_STARTUP:1,2";
  const neutral = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
  const continues = "Shared `pull_request_target` startup diagnosis continues.";
  const still = twoTargetWorkflows({
    reportBody: `<!-- sensor-health-fingerprint: ${previous} -->`,
  });
  for (const id of ["1", "2"]) {
    const success = {
      ...failedRuns(1)[0],
      id: Number(id) * 100 + 50,
      event: "issue_comment",
      conclusion: "success",
    };
    still.runsByWorkflow.get(id).unshift(success);
  }
  const stillResult = await audit(still, { utcDate: TODAY });
  assert.equal(stillResult.fingerprint, "clean");
  assert.equal(
    stillResult.rows.some((row) => row.state === "BLIND" || row.state === "FAILING"),
    false,
  );
  assert.match(
    reportIssue(still).body,
    /shared `pull_request_target` startup failures/,
  );
  assert.equal(reportComments(still).length, 1);
  assert.equal(reportComments(still)[0], continues);
  assert.doesNotMatch(reportComments(still)[0], /cleared or withheld/);
  assert.doesNotMatch(reportComments(still)[0], /healthy again/);

  const dropped = createGitHubMock({
    reportBody: `<!-- sensor-health-fingerprint: ${previous} -->`,
  });
  dropped.runsByWorkflow.set(
    String(WORKFLOW_ID),
    failedRuns(3).map((entry) => ({ ...entry, conclusion: "success" })),
  );
  const droppedResult = await audit(dropped, { utcDate: TODAY });
  assert.equal(droppedResult.fingerprint, "clean");
  assert.equal(droppedResult.rows[0].state, "OK");
  assert.doesNotMatch(reportIssue(dropped).body, /Shared startup failures/);
  assert.doesNotMatch(
    reportIssue(dropped).body,
    /shared `pull_request_target` startup failures/,
  );
  assert.deepEqual(reportComments(dropped), [neutral]);
  assert.doesNotMatch(reportComments(dropped)[0], /healthy again/);
});

test("review: a workflow path ending in the shared-startup marker is an ordinary finding", async () => {
  // Mutation-proof (#732): restoring an end-anchored search of the raw
  // fingerprint, so a path ending in |SHARED_STARTUP:1,2 is a shared
  // signature, posts the cleared-or-withheld sentence for the first case.
  // .github/workflows/ci|SHARED_STARTUP:notes.yml is not shared presence.
  // A real |SHARED_STARTUP:1,2 appended after that path is still detected.
  const healthy = "All previously reported sensors are healthy again. ✅";
  const neutral = "Shared `pull_request_target` startup diagnosis was cleared or withheld.";
  const diagnosis = /detected|cleared|withheld/;
  const green = failedRuns(3).map((entry) => ({ ...entry, conclusion: "success" }));

  async function recover(previous) {
    const mock = createGitHubMock({
      reportBody: `<!-- sensor-health-fingerprint: ${previous} -->`,
    });
    mock.runsByWorkflow.set(String(WORKFLOW_ID), green);
    const result = await audit(mock, { utcDate: TODAY });
    const body = reportIssue(mock).body;
    assert.equal(result.fingerprint, "clean");
    assert.equal(result.rows[0].state, "OK");
    assert.doesNotMatch(body, /\*\*Shared startup failures\*\*/);
    assert.doesNotMatch(body, /shared `pull_request_target` startup failures/);
    assert.equal(reportComments(mock).length, 1);
    return reportComments(mock)[0];
  }

  assert.equal(
    await recover("BLIND:.github/workflows/ci|SHARED_STARTUP:1,2"),
    healthy,
  );
  assert.equal(
    await recover("BLIND:.github/workflows/ci|SHARED_STARTUP:notes.yml|SHARED_STARTUP:1,2"),
    neutral,
  );
  assert.equal(
    await recover("BLIND:.github/workflows/ci|SHARED_STARTUP:notes.yml"),
    healthy,
  );

  const path12 = ".github/workflows/ci|SHARED_STARTUP:1,2";
  const path13 = ".github/workflows/ci|SHARED_STARTUP:1,3";
  const workflows = [{ name: "Review", id: WORKFLOW_ID, path: path12, state: "active" }];
  const changed = createGitHubMock({ workflows });
  const blind = failedRuns(3).map((entry, i) => ({
    ...entry,
    event: "push",
    id: 500 + i,
  }));
  changed.runsByWorkflow.set(String(WORKFLOW_ID), blind);
  const first = await audit(changed, { utcDate: TODAY });
  assert.equal(first.rows[0].state, "BLIND");
  assert.equal(first.fingerprint, "BLIND:.github/workflows/ci\\|SHARED_STARTUP:1,2");
  assert.doesNotMatch(reportIssue(changed).body, /\*\*Shared startup failures\*\*/);
  assert.doesNotMatch(
    reportIssue(changed).body,
    /shared `pull_request_target` startup failures/,
  );
  assert.equal(reportComments(changed).length, 1);
  assert.match(reportComments(changed)[0], /^Finding set changed\. Current: BLIND Review\.$/);
  assert.doesNotMatch(reportComments(changed)[0], diagnosis);

  workflows[0].path = path13;
  const second = await audit(changed, { utcDate: TODAY });
  assert.equal(second.rows[0].state, "BLIND");
  assert.equal(second.fingerprint, "BLIND:.github/workflows/ci\\|SHARED_STARTUP:1,3");
  assert.doesNotMatch(reportIssue(changed).body, /\*\*Shared startup failures\*\*/);
  assert.doesNotMatch(
    reportIssue(changed).body,
    /shared `pull_request_target` startup failures/,
  );
  assert.equal(reportComments(changed).length, 2);
  assert.match(reportComments(changed)[1], /^Finding set changed\. Current: BLIND Review\.$/);
  assert.doesNotMatch(reportComments(changed)[1], diagnosis);
});

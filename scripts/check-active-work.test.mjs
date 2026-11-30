/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  CLAIM_RENEWAL_WINDOW_MS,
  collectLivePullRequestClaims,
  fetchOpenPullRequests,
  isExemptFromActiveWorkGate,
  latestClaimSignal,
  parsePullRequestMetadata,
  validateGitHubClaimGate,
} from "./check-active-work.mjs";

const NOW = new Date("2026-07-20T12:00:00Z");
const VALID_BODY = `
## Risk and overlap

- Active-work claim: issue-775-active-work-gate
- Isolation: dedicated worktree
`;

function pullRequest({
  number = 775,
  body = VALID_BODY,
  createdAt = "2026-07-20T10:00:00Z",
  updatedAt = "2026-07-20T11:30:00Z",
} = {}) {
  return {
    number,
    body,
    created_at: createdAt,
    updated_at: updatedAt,
    html_url: `https://github.com/mrhinkle/conference-os/pull/${number}`,
    user: { login: "some-human" },
  };
}

function validate(target, others = [], now = NOW) {
  return validateGitHubClaimGate({
    pullRequestNumber: target.number,
    openPullRequests: [target, ...others],
    now,
  });
}

function apiResponse({
  status = 200,
  statusText = status === 200 ? "OK" : "Error",
  body = [],
  headers = {},
} = {}) {
  const normalizedHeaders = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: { get: (name) => normalizedHeaders.get(name.toLowerCase()) ?? null },
    json: async () => body,
  };
}

test("a PR with a valid GitHub-native claim passes", () => {
  const result = validate(pullRequest());

  assert.equal(result.valid, true);
  assert.equal(result.claim?.slug, "issue-775-active-work-gate");
  assert.equal(result.claim?.pullRequestNumber, 775);
  assert.equal(result.isolation, "dedicated worktree");
});

test("collects current claims from gh camelCase pull request fields", () => {
  const claims = collectLivePullRequestClaims(
    [
      {
        number: 812,
        body: VALID_BODY.replace(
          "issue-775-active-work-gate",
          "issue-812-live-claim"
        ),
        createdAt: "2026-07-20T10:00:00Z",
        updatedAt: "2026-07-20T11:30:00Z",
        url: "https://github.com/mrhinkle/conference-os/pull/812",
      },
    ],
    NOW
  );
  assert.equal(claims.length, 1);
  assert.equal(claims[0].slug, "issue-812-live-claim");
  assert.equal(claims[0].pullRequestNumber, 812);
  assert.equal(claims[0].url, "https://github.com/mrhinkle/conference-os/pull/812");
});

test("a PR with no claim fails the quality gate", () => {
  const result = validate(
    pullRequest({
      body: `
## Risk and overlap

- Isolation: dedicated worktree
`,
    })
  );

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /exactly one "- Active-work claim:"/i);
});

test("a PR with no isolation attestation fails the quality gate", () => {
  const result = validate(
    pullRequest({
      body: `
## Risk and overlap

- Active-work claim: issue-1739-active-work-body-gate
`,
    })
  );

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /exactly one "- Isolation:"/i);
});

test("#1739: the CI active-work step is blocking", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8"
  );
  const step = workflow.match(
    /- name: Active-work isolation gate\n(?<body>[\s\S]*?)\n\s+- run: npm ci/
  )?.groups?.body;

  assert.ok(step, "CI must contain the active-work isolation step");
  assert.match(step, /run: node scripts\/check-active-work\.mjs/);
  assert.doesNotMatch(step, /continue-on-error\s*:\s*true/);
});

test("a stale GitHub-native claim is treated as absent and fails", () => {
  const result = validate(
    pullRequest({
      createdAt: "2026-07-18T11:59:00Z",
      updatedAt: "2026-07-19T11:59:00Z",
    })
  );

  assert.equal(result.valid, false);
  assert.equal(result.claim, null);
  assert.match(result.errors.join("\n"), /older than the 24-hour renewal window/i);
  assert.match(result.errors.join("\n"), /treated as absent/i);
});

test("a fresher PR update renews an older claim without a claim commit", () => {
  const target = pullRequest({
    createdAt: "2026-07-18T10:00:00Z",
    updatedAt: "2026-07-20T11:45:00Z",
  });
  const result = validate(target);

  assert.equal(result.valid, true);
  assert.equal(
    latestClaimSignal(target)?.toISOString(),
    "2026-07-20T11:45:00.000Z"
  );
});

test("the 24-hour boundary is live and one millisecond older is expired", () => {
  const boundary = new Date(NOW.getTime() - CLAIM_RENEWAL_WINDOW_MS);
  const atBoundary = validate(
    pullRequest({
      createdAt: boundary.toISOString(),
      updatedAt: boundary.toISOString(),
    })
  );
  assert.equal(atBoundary.valid, true);

  const expired = new Date(boundary.getTime() - 1);
  const older = validate(
    pullRequest({
      createdAt: expired.toISOString(),
      updatedAt: expired.toISOString(),
    })
  );
  assert.equal(older.valid, false);
  assert.match(older.errors.join("\n"), /renewal window/i);
});

test("duplicate live claim slugs across open PRs fail", () => {
  const target = pullRequest();
  const duplicate = pullRequest({ number: 776 });
  const result = validate(target, [duplicate]);

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /duplicated across open PRs #775, #776/i);
});

test("an expired duplicate claim is absent and does not block fresh work", () => {
  const target = pullRequest();
  const expiredDuplicate = pullRequest({
    number: 776,
    createdAt: "2026-07-18T10:00:00Z",
    updatedAt: "2026-07-19T11:59:00Z",
  });
  const result = validate(target, [expiredDuplicate]);

  assert.equal(result.valid, true);
});

test("the target PR must be visible in the open-PR API response", () => {
  const result = validateGitHubClaimGate({
    pullRequestNumber: 775,
    openPullRequests: [pullRequest({ number: 776 })],
    now: NOW,
  });

  assert.equal(result.valid, false);
  assert.match(result.errors.join("\n"), /not visible.*open pull request API/i);
});

test("metadata still requires exactly one claim and supported isolation", () => {
  const duplicate = parsePullRequestMetadata(`${VALID_BODY}${VALID_BODY}`);
  assert.match(duplicate.errors.join("\n"), /more than one.*Active-work claim/i);
  assert.match(duplicate.errors.join("\n"), /more than one.*Isolation/i);

  const placeholder = parsePullRequestMetadata(
    VALID_BODY.replace("issue-775-active-work-gate", "<exact-claim-slug>")
  );
  assert.match(placeholder.errors.join("\n"), /non-placeholder/i);

  const unsupported = parsePullRequestMetadata(
    VALID_BODY.replace("dedicated worktree", "yes, trust me")
  );
  assert.match(unsupported.errors.join("\n"), /Isolation must be exactly/i);
});

test("an isolated hosted checkout remains an accepted attestation", () => {
  const result = validate(
    pullRequest({
      body: VALID_BODY.replace(
        "dedicated worktree",
        "isolated hosted checkout"
      ),
    })
  );

  assert.equal(result.valid, true);
  assert.equal(result.isolation, "isolated hosted checkout");
});

test("fetchOpenPullRequests authenticates and paginates GitHub REST results", async () => {
  const requests = [];
  const firstPage = Array.from({ length: 100 }, (_, index) =>
    pullRequest({ number: index + 1 })
  );
  const secondPage = [pullRequest({ number: 101 })];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => (requests.length === 1 ? firstPage : secondPage),
    };
  };

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl,
  });

  assert.equal(result.length, 101);
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /state=open/);
  assert.match(requests[0].url, /per_page=100/);
  assert.match(requests[1].url, /page=2/);
  assert.equal(requests[0].options.headers.Authorization, "Bearer test-token");
});

test("fetchOpenPullRequests follows the page retry state table", async (t) => {
  const initialNow = 1_784_550_000_000;
  const resetWithin = "1784550060";
  const resetBeyond = "1784550361";
  const resetAfterOneDay = "1784636401";
  const resetInPast = "1784549999";
  const resetAfterMixedRetries = "1784550240";
  const failure = ({
    status,
    statusText,
    remaining = null,
    reset = null,
    retryAfter = null,
    message,
    reason = null,
    resetAt = null,
  }) =>
    `GitHub open pull request API request failed (${status} ${statusText}); ` +
    `x-ratelimit-remaining=${remaining ?? "not provided"}; ` +
    `x-ratelimit-reset=${reset ?? "not provided"}; ` +
    `retry-after=${retryAfter ?? "not provided"}; ` +
    `message=${JSON.stringify(message)}.` +
    (reason ? ` ${reason}` : "") +
    (resetAt
      ? ` GitHub API primary rate limit resets at ${resetAt}. Re-run after that time.`
      : "");
  const success = () => apiResponse({ body: [pullRequest()] });
  const serverError = (message = "temporarily unavailable") =>
    apiResponse({
      status: 503,
      statusText: "Service Unavailable",
      body: { message },
    });
  const secondary = (message = "secondary rate limit") =>
    apiResponse({
      status: 429,
      statusText: "Too Many Requests",
      body: { message },
    });
  const primary = (reset, message = "API rate limit exceeded") =>
    apiResponse({
      status: 403,
      statusText: "Forbidden",
      body: { message },
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": reset,
      },
    });
  const retryAfter = (seconds, reset = null) =>
    apiResponse({
      status: 429,
      statusText: "Too Many Requests",
      body: { message: "Please wait before retrying" },
      headers: {
        ...(reset === null
          ? {}
          : {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": reset,
            }),
        "retry-after": String(seconds),
      },
    });
  const immediateFailure = (status, statusText, message, headers = {}) =>
    apiResponse({ status, statusText, body: { message }, headers });

  const pageBudget = "Rate limit persisted through the 3-request page attempt budget.";
  const waitBudget = "Retry would exceed the 5-minute page wait budget.";
  const serverRetryUsed = "Only one server-error retry is allowed per page request.";
  const scenarios = [
    {
      sequenceLabel: "200",
      waitsLabel: "none",
      outcomeLabel: "success",
      responses: [success()],
      waits: [],
      outcome: "success",
    },
    {
      sequenceLabel: "503, 200",
      waitsLabel: "1 s",
      outcomeLabel: "success",
      responses: [serverError(), success()],
      waits: [1_000],
      outcome: "success",
    },
    {
      sequenceLabel: "503, 503",
      waitsLabel: "1 s",
      outcomeLabel: "fail: one 5xx retry",
      responses: [serverError("first failure"), serverError("second failure")],
      waits: [1_000],
      outcome: failure({
        status: 503,
        statusText: "Service Unavailable",
        message: "second failure",
        reason: serverRetryUsed,
      }),
    },
    {
      sequenceLabel: "503, secondary, 200",
      waitsLabel: "1 s; 60 s",
      outcomeLabel: "success",
      responses: [serverError(), secondary(), success()],
      waits: [1_000, 60_000],
      outcome: "success",
    },
    {
      sequenceLabel: "secondary, secondary, 200",
      waitsLabel: "60 s; 120 s",
      outcomeLabel: "success",
      responses: [secondary(), secondary(), success()],
      waits: [60_000, 120_000],
      outcome: "success",
    },
    {
      sequenceLabel: "Retry-After: 2, 200",
      waitsLabel: "2 s",
      outcomeLabel: "success",
      responses: [retryAfter(2), success()],
      waits: [2_000],
      outcome: "success",
    },
    {
      sequenceLabel: "Retry-After: 301",
      waitsLabel: "none",
      outcomeLabel: "fail: wait cap without reset guidance",
      responses: [retryAfter(301, resetWithin)],
      waits: [],
      outcome: failure({
        status: 429,
        statusText: "Too Many Requests",
        remaining: "0",
        reset: resetWithin,
        retryAfter: "301",
        message: "Please wait before retrying",
        reason: waitBudget,
      }),
    },
    {
      sequenceLabel: "primary reset header missing",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary(null)],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header empty",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary("")],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: "",
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header nonnumeric",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary("tomorrow")],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: "tomorrow",
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header zero",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary("0")],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: "0",
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header negative",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary("-1")],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: "-1",
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header in the past",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary(resetInPast)],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: resetInPast,
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header beyond 24 h",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary(resetAfterOneDay)],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: resetAfterOneDay,
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset header with whitespace, 200",
      waitsLabel: "60 s",
      outcomeLabel: "success",
      responses: [primary(`  ${resetWithin}  `), success()],
      waits: [60_000],
      outcome: "success",
    },
    {
      sequenceLabel: "primary reset header with multiple values",
      waitsLabel: "none",
      outcomeLabel: "fail: invalid reset header",
      responses: [primary(`${resetWithin}, ${resetBeyond}`)],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: `${resetWithin}, ${resetBeyond}`,
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "primary reset +60 s, 200",
      waitsLabel: "60 s",
      outcomeLabel: "success",
      responses: [primary(resetWithin), success()],
      waits: [60_000],
      outcome: "success",
    },
    {
      sequenceLabel: "primary reset +361 s",
      waitsLabel: "none",
      outcomeLabel: "fail: wait cap + reset guidance",
      responses: [primary(resetBeyond, "Please wait before retrying")],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: resetBeyond,
        message: "Please wait before retrying",
        reason: waitBudget,
        resetAt: "2026-07-20T12:26:01.000Z",
      }),
    },
    {
      sequenceLabel: "secondary, secondary, primary exhausted",
      waitsLabel: "60 s; 120 s",
      outcomeLabel: "fail: request cap + reset guidance",
      responses: [secondary(), secondary(), primary(resetAfterMixedRetries)],
      waits: [60_000, 120_000],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: resetAfterMixedRetries,
        message: "API rate limit exceeded",
        reason: pageBudget,
        resetAt: "2026-07-20T12:24:00.000Z",
      }),
    },
    {
      sequenceLabel: "secondary, secondary, primary reset empty",
      waitsLabel: "60 s; 120 s",
      outcomeLabel: "fail: invalid reset header",
      responses: [secondary(), secondary(), primary("")],
      waits: [60_000, 120_000],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        remaining: "0",
        reset: "",
        message: "API rate limit exceeded",
        reason:
          "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets.",
      }),
    },
    {
      sequenceLabel: "403 without rate-limit evidence",
      waitsLabel: "none",
      outcomeLabel: "fail immediately",
      responses: [
        immediateFailure(
          403,
          "Forbidden",
          "Resource not accessible by integration"
        ),
      ],
      waits: [],
      outcome: failure({
        status: 403,
        statusText: "Forbidden",
        message: "Resource not accessible by integration",
      }),
    },
    {
      sequenceLabel: "401 with rate-limit headers",
      waitsLabel: "none",
      outcomeLabel: "fail immediately without reset guidance",
      responses: [
        immediateFailure(401, "Unauthorized", "Bad credentials", {
          "x-ratelimit-remaining": "4999",
          "x-ratelimit-reset": resetWithin,
        }),
      ],
      waits: [],
      outcome: failure({
        status: 401,
        statusText: "Unauthorized",
        remaining: "4999",
        reset: resetWithin,
        message: "Bad credentials",
      }),
    },
    {
      sequenceLabel: "404",
      waitsLabel: "none",
      outcomeLabel: "fail immediately",
      responses: [immediateFailure(404, "Not Found", "Not Found")],
      waits: [],
      outcome: failure({
        status: 404,
        statusText: "Not Found",
        message: "Not Found",
      }),
    },
    {
      sequenceLabel: "503, Retry-After: 0, secondary",
      waitsLabel: "1 s; 0 s",
      outcomeLabel: "fail: shared request cap",
      responses: [serverError(), retryAfter(0), secondary("mixed limit")],
      waits: [1_000, 0],
      outcome: failure({
        status: 429,
        statusText: "Too Many Requests",
        message: "mixed limit",
        reason: pageBudget,
      }),
    },
    {
      sequenceLabel: "Retry-After: 300, 503",
      waitsLabel: "300 s",
      outcomeLabel: "fail: shared wait cap",
      responses: [retryAfter(300), serverError("wait budget reached")],
      waits: [300_000],
      outcome: failure({
        status: 503,
        statusText: "Service Unavailable",
        message: "wait budget reached",
        reason: waitBudget,
      }),
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.sequenceLabel, async () => {
      const responses = [...scenario.responses];
      const sleeps = [];
      let now = initialNow;
      let requests = 0;
      const operation = fetchOpenPullRequests({
        repository: "mrhinkle/conference-os",
        token: "test-token",
        fetchImpl: async () => {
          requests += 1;
          return responses.shift();
        },
        nowImpl: () => now,
        sleepImpl: async (milliseconds) => {
          sleeps.push(milliseconds);
          now += milliseconds;
        },
      });

      if (scenario.outcome === "success") {
        assert.equal((await operation).length, 1);
      } else {
        await assert.rejects(operation, (error) => {
          assert.equal(error.message, scenario.outcome);
          return true;
        });
      }
      assert.deepEqual(sleeps, scenario.waits);
      assert.equal(requests, scenario.responses.length);
    });
  }

  const source = await readFile(
    new URL("./check-active-work.mjs", import.meta.url),
    "utf8"
  );
  const documentedTable = source.match(
    /PAGE RETRY STATE TABLE\n(?<table>[\s\S]*?)\nEND PAGE RETRY STATE TABLE/
  )?.groups?.table;
  const expectedTable = [
    "| Sequence | Exact waits | Outcome |",
    "| --- | --- | --- |",
    ...scenarios.map(
      ({ sequenceLabel, waitsLabel, outcomeLabel }) =>
        `| ${sequenceLabel} | ${waitsLabel} | ${outcomeLabel} |`
    ),
  ].join("\n");
  assert.equal(documentedTable, expectedTable);
});

test("fetchOpenPullRequests waits until an exhausted primary limit resets", async () => {
  const responses = [
    apiResponse({
      status: 403,
      statusText: "Forbidden",
      body: { message: "API rate limit exceeded" },
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "1784550060",
      },
    }),
    apiResponse({ body: [pullRequest()] }),
  ];
  let now = 1_784_550_000_000;
  const sleeps = [];

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl: async () => responses.shift(),
    nowImpl: () => now,
    sleepImpl: async (milliseconds) => {
      sleeps.push(milliseconds);
      now += milliseconds;
    },
  });

  assert.equal(result.length, 1);
  assert.deepEqual(sleeps, [60_000]);
});

test("fetchOpenPullRequests backs off secondary limits despite a primary reset", async () => {
  const responses = [
    apiResponse({
      status: 403,
      statusText: "Forbidden",
      body: { message: "You have exceeded a secondary rate limit." },
      headers: {
        "x-ratelimit-remaining": "100",
        "x-ratelimit-reset": "1784551800",
      },
    }),
    apiResponse({
      status: 403,
      statusText: "Forbidden",
      body: { message: "You have exceeded a secondary rate limit." },
      headers: {
        "x-ratelimit-remaining": "100",
        "x-ratelimit-reset": "1784551800",
      },
    }),
    apiResponse({ body: [pullRequest()] }),
  ];
  let now = 1_784_550_000_000;
  const sleeps = [];

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl: async () => responses.shift(),
    nowImpl: () => now,
    sleepImpl: async (milliseconds) => {
      sleeps.push(milliseconds);
      now += milliseconds;
    },
  });

  assert.equal(result.length, 1);
  assert.deepEqual(sleeps, [60_000, 120_000]);
});

test("fetchOpenPullRequests backs off secondary limits without a reset header", async () => {
  const responses = [
    apiResponse({
      status: 403,
      statusText: "Forbidden",
      body: { message: "Abuse detection mechanism triggered" },
      headers: { "x-ratelimit-remaining": "100" },
    }),
    apiResponse({ body: [pullRequest()] }),
  ];
  let now = 1_784_550_000_000;
  const sleeps = [];

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl: async () => responses.shift(),
    nowImpl: () => now,
    sleepImpl: async (milliseconds) => {
      sleeps.push(milliseconds);
      now += milliseconds;
    },
  });

  assert.equal(result.length, 1);
  assert.deepEqual(sleeps, [60_000]);
});

test("fetchOpenPullRequests shares one attempt budget across retry causes", async () => {
  const responses = [
    apiResponse({
      status: 503,
      statusText: "Service Unavailable",
      body: { message: "temporarily unavailable" },
    }),
    apiResponse({
      status: 429,
      statusText: "Too Many Requests",
      body: { message: "secondary rate limit" },
      headers: { "retry-after": "0" },
    }),
    apiResponse({ body: [pullRequest()] }),
  ];
  const sleeps = [];
  let requests = 0;

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl: async () => {
      requests += 1;
      return responses.shift();
    },
    sleepImpl: async (milliseconds) => sleeps.push(milliseconds),
  });

  assert.equal(result.length, 1);
  assert.equal(requests, 3);
  assert.deepEqual(sleeps, [1_000, 0]);
});

test("fetchOpenPullRequests exhausts its attempt budget through mixed retries", async () => {
  const responses = [
    apiResponse({
      status: 503,
      statusText: "Service Unavailable",
      body: { message: "first server failure" },
    }),
    apiResponse({
      status: 429,
      statusText: "Too Many Requests",
      body: { message: "secondary rate limit" },
      headers: { "retry-after": "0" },
    }),
    apiResponse({
      status: 503,
      statusText: "Service Unavailable",
      body: { message: "last server failure" },
    }),
  ];
  const sleeps = [];
  let requests = 0;

  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: "test-token",
      fetchImpl: async () => {
        requests += 1;
        return responses.shift();
      },
      sleepImpl: async (milliseconds) => sleeps.push(milliseconds),
    }),
    /503 Service Unavailable.*last server failure.*one server-error retry/i
  );

  assert.equal(requests, 3);
  assert.deepEqual(sleeps, [1_000, 0]);
});

test("fetchOpenPullRequests table-pins terminal rate-limit guidance", async (t) => {
  const reset = "1784550060";
  const resetAt = "2026-07-20T12:21:00.000Z";
  const scenarios = [
    {
      name: "429, 5xx, then exhausted primary quota",
      responses: [
        apiResponse({
          status: 429,
          statusText: "Too Many Requests",
          body: { message: "secondary rate limit" },
          headers: { "retry-after": "0" },
        }),
        apiResponse({
          status: 503,
          statusText: "Service Unavailable",
          body: { message: "temporarily unavailable" },
        }),
        apiResponse({
          status: 429,
          statusText: "Too Many Requests",
          body: { message: "API rate limit exceeded" },
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": reset,
          },
        }),
      ],
      expected:
        "GitHub open pull request API request failed (429 Too Many Requests); " +
        `x-ratelimit-remaining=0; x-ratelimit-reset=${reset}; ` +
        'retry-after=not provided; message="API rate limit exceeded". ' +
        "Rate limit persisted through the 3-request page attempt budget. " +
        `GitHub API primary rate limit resets at ${resetAt}. ` +
        "Re-run after that time.",
      sleeps: [0, 1_000],
    },
    {
      name: "retry-after exceeds page wait budget while primary quota is exhausted",
      responses: [
        apiResponse({
          status: 429,
          statusText: "Too Many Requests",
          body: { message: "API rate limit exceeded" },
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": reset,
            "retry-after": "301",
          },
        }),
      ],
      expected:
        "GitHub open pull request API request failed (429 Too Many Requests); " +
        `x-ratelimit-remaining=0; x-ratelimit-reset=${reset}; ` +
        'retry-after=301; message="API rate limit exceeded". ' +
        "Retry would exceed the 5-minute page wait budget.",
      sleeps: [],
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const responses = [...scenario.responses];
      const sleeps = [];

      await assert.rejects(
        fetchOpenPullRequests({
          repository: "mrhinkle/conference-os",
          token: "test-token",
          fetchImpl: async () => responses.shift(),
          nowImpl: () => 1_784_550_000_000,
          sleepImpl: async (milliseconds) => sleeps.push(milliseconds),
        }),
        (error) => {
          assert.equal(error.message, scenario.expected);
          return true;
        }
      );
      assert.deepEqual(sleeps, scenario.sleeps);
    });
  }
});

test("fetchOpenPullRequests stops after three rate-limit attempts", async () => {
  let requests = 0;
  const sleeps = [];

  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: "test-token",
      fetchImpl: async () => {
        requests += 1;
        return apiResponse({
          status: 429,
          statusText: "Too Many Requests",
          body: { message: "secondary rate limit" },
          headers: { "retry-after": "0" },
        });
      },
      sleepImpl: async (milliseconds) => sleeps.push(milliseconds),
    }),
    /429 Too Many Requests.*3-request page attempt budget/
  );

  assert.equal(requests, 3);
  assert.deepEqual(sleeps, [0, 0]);
});

test("fetchOpenPullRequests fails when rate-limit reset exceeds the wait cap", async () => {
  const sensitiveToken = "sensitive-value";
  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: sensitiveToken,
      fetchImpl: async () =>
        apiResponse({
          status: 429,
          statusText: "Too Many Requests",
          body: { message: "Please wait before retrying" },
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "1784550361",
          },
        }),
      nowImpl: () => 1_784_550_000_000,
      sleepImpl: async () => assert.fail("must not wait past the cap"),
    }),
    (error) => {
      assert.equal(
        error.message,
        "GitHub open pull request API request failed (429 Too Many Requests); " +
          "x-ratelimit-remaining=0; x-ratelimit-reset=1784550361; " +
          'retry-after=not provided; message="Please wait before retrying". ' +
          "Retry would exceed the 5-minute page wait budget. " +
          "GitHub API primary rate limit resets at 2026-07-20T12:26:01.000Z. " +
          "Re-run after that time."
      );
      assert.doesNotMatch(error.message, new RegExp(sensitiveToken));
      return true;
    }
  );
});

test("fetchOpenPullRequests does not retry a non-rate-limit 403", async () => {
  let requests = 0;
  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: "test-token",
      fetchImpl: async () => {
        requests += 1;
        return apiResponse({
          status: 403,
          statusText: "Forbidden",
          body: { message: "Resource not accessible by integration" },
        });
      },
      sleepImpl: async () => assert.fail("must not retry authorization errors"),
    }),
    /403 Forbidden.*Resource not accessible by integration/
  );
  assert.equal(requests, 1);
});

test("fetchOpenPullRequests retries one server error and then succeeds", async () => {
  const responses = [
    apiResponse({
      status: 503,
      statusText: "Service Unavailable",
      body: { message: "temporarily unavailable" },
    }),
    apiResponse({ body: [pullRequest()] }),
  ];
  const sleeps = [];

  const result = await fetchOpenPullRequests({
    repository: "mrhinkle/conference-os",
    token: "test-token",
    fetchImpl: async () => responses.shift(),
    sleepImpl: async (milliseconds) => sleeps.push(milliseconds),
  });

  assert.equal(result.length, 1);
  assert.deepEqual(sleeps, [1_000]);
});

test("fetchOpenPullRequests stops after one server-error retry", async () => {
  let requests = 0;
  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: "test-token",
      fetchImpl: async () => {
        requests += 1;
        return apiResponse({
          status: 503,
          statusText: "Service Unavailable",
          body: { message: "still unavailable" },
        });
      },
      sleepImpl: async () => {},
    }),
    /503 Service Unavailable.*still unavailable/
  );
  assert.equal(requests, 2);
});

test("fetchOpenPullRequests fails closed without an API token", async () => {
  await assert.rejects(
    fetchOpenPullRequests({
      repository: "mrhinkle/conference-os",
      token: "",
      fetchImpl: async () => {
        throw new Error("must not fetch");
      },
    }),
    /GITHUB_TOKEN or GH_TOKEN is required/i
  );
});

test("dependabot remains exempt from the claim and isolation protocol", () => {
  assert.equal(
    isExemptFromActiveWorkGate({ user: { login: "dependabot[bot]" } }),
    true
  );
  assert.equal(
    isExemptFromActiveWorkGate({ user: { login: "some-human" } }),
    false
  );
  assert.equal(isExemptFromActiveWorkGate(undefined), false);
});

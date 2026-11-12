/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { main, requestDevinReview, reviewRequestUrl } from "./request-devin-review.mjs";

const ORG_ID = "org-1234";
const API_KEY = "cog_test_key";
const PR_URL = "https://github.com/mrhinkle/conference-os/pull/1011";

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test("an accepted review reports the queued status as a notice", async () => {
  const calls = [];
  const result = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(200, {
        status: "pending",
        repo_path: "github.com/mrhinkle/conference-os",
        pr_number: 1011,
        commit_sha: "05f66ea6eda6f5430b43b40d3d31fab8bbaf9d5a",
      });
    },
  });

  assert.equal(result.level, "notice");
  assert.match(result.message, /pending for github\.com\/mrhinkle\/conference-os#1011/);
  assert.equal(calls[0].url, reviewRequestUrl(ORG_ID));
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(JSON.parse(calls[0].options.body), { pr_url: PR_URL });
});

test("a malformed 2xx body still resolves instead of throwing", async () => {
  const result = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON at position 0");
      },
    }),
  });

  assert.equal(result.level, "notice");
  assert.match(result.message, /not the documented object/);
});

test("a transport failure degrades to a warning rather than an error", async () => {
  const result = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });

  assert.equal(result.level, "warning");
  assert.match(result.message, /could not be delivered: fetch failed/);
});

test("a timeout aborts the request and warns", async () => {
  const result = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    timeoutMs: 1,
    fetchImpl: (url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  });

  assert.equal(result.level, "warning");
  assert.match(result.message, /timed out after 1ms/);
});

test("a duplicate in-flight review is a notice, other failures are warnings", async () => {
  const duplicate = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    fetchImpl: async () => jsonResponse(409, { detail: "already running" }),
  });
  assert.equal(duplicate.level, "notice");
  assert.match(duplicate.message, /already queued or running/);

  const unauthorized = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    fetchImpl: async () => jsonResponse(401, { detail: "Invalid token" }),
  });
  assert.equal(unauthorized.level, "warning");
  assert.match(unauthorized.message, /HTTP 401: Invalid token/);

  const unparsable = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: PR_URL,
    fetchImpl: async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError("no json");
      },
    }),
  });
  assert.equal(unparsable.level, "warning");
  assert.match(unparsable.message, /HTTP 502/);
});

test("missing configuration or PR URL skips without contacting the API", async () => {
  const unreachable = async () => {
    throw new Error("must not be called");
  };

  for (const options of [
    { orgId: "", apiKey: API_KEY, prUrl: PR_URL },
    { orgId: ORG_ID, apiKey: "", prUrl: PR_URL },
  ]) {
    const result = await requestDevinReview({ ...options, fetchImpl: unreachable });
    assert.equal(result.level, "warning");
    assert.match(result.message, /skipping Devin Review/);
  }

  const missingUrl = await requestDevinReview({
    orgId: ORG_ID,
    apiKey: API_KEY,
    prUrl: "",
    fetchImpl: unreachable,
  });
  assert.equal(missingUrl.level, "warning");
  assert.match(missingUrl.message, /No pull-request URL resolved/);
});

test("the CLI writes a workflow command and never rejects", async () => {
  const lines = [];
  await main(["--pr-url", PR_URL], {}, (line) => lines.push(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::warning::.*skipping Devin Review\./);
});

test("the workflow requests automatic reviews only for same-repository pull requests", async () => {
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(
    new URL("../.github/workflows/devin-review.yml", import.meta.url),
    "utf8"
  );
  const job = workflow.slice(workflow.indexOf("request-review:"));
  const condition = job.match(/^\s+if: >-\n((?:\s{6}.+\n)+)/m);
  assert.ok(condition, "request-review job has a folded if: condition");
  const text = condition[1].replace(/\s+/g, " ").trim();
  assert.equal(
    text,
    "github.event_name == 'workflow_dispatch' || (github.event.pull_request.draft == false && github.event.pull_request.head.repo.full_name == github.repository)"
  );
  assert.match(workflow, /^\s+DEVIN_API_KEY: \$\{\{ secrets\.DEVIN_API_KEY \}\}$/m);
  assert.doesNotMatch(workflow, /pull_request\.head\.(sha|ref)/);
});

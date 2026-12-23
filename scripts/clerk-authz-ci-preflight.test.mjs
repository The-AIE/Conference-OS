/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load } from "js-yaml";

import {
  evaluateClerkAuthzPreflight,
  main,
} from "./clerk-authz-ci-preflight.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/clerk-authz-matrix.yml", import.meta.url),
  "utf8"
);
const preflightPath = fileURLToPath(
  new URL("./clerk-authz-ci-preflight.mjs", import.meta.url)
);

const CONTRACT_FIXTURES = new URL(
  "../tests/fixtures/workflow-contract-1522/",
  import.meta.url
);

function assertStepHasNoIf(step, label) {
  assert.equal(
    Object.hasOwn(step ?? {}, "if"),
    false,
    `${label} must have no if: (unconditional terminal step); got if: ${JSON.stringify(step?.if)}`
  );
}

function authzMatrixTerminalStep(doc) {
  const job = doc?.jobs?.["clerk-authz-matrix"];
  assert.ok(job, "missing jobs.clerk-authz-matrix");
  const steps = job.steps;
  assert.ok(
    Array.isArray(steps) && steps.length > 0,
    "missing clerk-authz-matrix steps"
  );
  const step = steps.find(
    (entry) =>
      entry.name === "Authz route-guard matrix (require real sessions)"
  );
  assert.ok(step, "missing Authz route-guard matrix step");
  return { job, step, steps };
}

function testSecretKey(suffix = "ci_only", kind = "test") {
  return `${["sk", kind].join("_")}_${suffix}`;
}

function testPublishableKey(
  decoded = "abc.example$",
  { kind = "test", keepPadding = false } = {}
) {
  const encoded = btoa(decoded);
  const payload = keepPadding ? encoded : encoded.replace(/=+$/, "");
  return `${["pk", kind].join("_")}_${payload}`;
}

test("preflight accepts valid Clerk test-key shapes", () => {
  assert.deepEqual(
    evaluateClerkAuthzPreflight({
      AUTHZ_REQUIRE_REAL_CLERK: "1",
      CLERK_SECRET_KEY: testSecretKey(),
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: testPublishableKey(),
    }),
    { ok: true }
  );
});

test("preflight fails require mode when keys missing (no secret values)", () => {
  const result = evaluateClerkAuthzPreflight({
    AUTHZ_REQUIRE_REAL_CLERK: "1",
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /CLERK_SECRET_KEY/);
  assert.match(result.message, /NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY/);
  assert.match(result.message, /clerk-authz-ci/);
  assert.doesNotMatch(result.message, /sk_live_|pk_live_/);
});

test("preflight accepts valid padded and unpadded publishable keys", () => {
  for (const publishable of [
    testPublishableKey(),
    testPublishableKey("clerk.example$", { keepPadding: true }),
    testPublishableKey("a.example$", { keepPadding: true }),
  ]) {
    assert.deepEqual(
      evaluateClerkAuthzPreflight({
        AUTHZ_REQUIRE_REAL_CLERK: "1",
        CLERK_SECRET_KEY: testSecretKey(),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishable,
      }),
      { ok: true }
    );
  }
});

test("preflight rejects placeholder, live, and malformed key shapes", () => {
  // No test-key prefix here on purpose: this checks the literal
  // "placeholder" substring match, not key shape, and a Stripe-token-shaped
  // string here previously false-positived the gitleaks secrets scan.
  const result = evaluateClerkAuthzPreflight({
    AUTHZ_REQUIRE_REAL_CLERK: "1",
    CLERK_SECRET_KEY: "placeholder-value",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "placeholder-value",
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /Missing, placeholder, or invalid test key/);

  const malformedSecret = testSecretKey("placeholder");
  const malformedPublishable = `${["pk", "test"].join("_")}_${[
    "not",
    "base64",
  ].join("_")}`;
  const malformed = evaluateClerkAuthzPreflight({
    AUTHZ_REQUIRE_REAL_CLERK: "1",
    CLERK_SECRET_KEY: malformedSecret,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: malformedPublishable,
  });
  assert.equal(malformed.ok, false);
  assert.match(malformed.message, /CLERK_SECRET_KEY/);
  assert.match(malformed.message, /NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY/);
  assert.equal(malformed.message.includes(malformedSecret), false);
  assert.equal(malformed.message.includes(malformedPublishable), false);

  const live = evaluateClerkAuthzPreflight({
    AUTHZ_REQUIRE_REAL_CLERK: "1",
    CLERK_SECRET_KEY: testSecretKey("ci", "live"),
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: testPublishableKey("abc.example$", {
      kind: "live",
    }),
  });
  assert.equal(live.ok, false);
  assert.match(live.message, /CLERK_SECRET_KEY/);
  assert.match(live.message, /NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY/);
});

test("preflight rejects invalid publishable-key encoding and payload", () => {
  const validPadded = testPublishableKey("clerk.example$", {
    keepPadding: true,
  });
  const invalidPublishableKeys = [
    `${testPublishableKey()}A`,
    `${["pk", "test"].join("_")}_not*base64`,
    testPublishableKey("abc.example"),
    `${validPadded.slice(0, -1)}=A`,
    `${validPadded}=`,
    `${validPadded}==`,
  ];

  for (const publishable of invalidPublishableKeys) {
    const result = evaluateClerkAuthzPreflight({
      AUTHZ_REQUIRE_REAL_CLERK: "1",
      CLERK_SECRET_KEY: testSecretKey(),
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishable,
    });
    assert.equal(result.ok, false);
    assert.equal(result.message.includes(publishable), false);
    assert.equal(result.message.includes(testSecretKey()), false);
  }
});

test("main exits 0 only when require mode has real keys", () => {
  const logs = [];
  const errors = [];
  assert.equal(
    main(
      {
        AUTHZ_REQUIRE_REAL_CLERK: "1",
        CLERK_SECRET_KEY: testSecretKey("ci"),
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: testPublishableKey(),
      },
      { log: (s) => logs.push(s), error: (s) => errors.push(s) }
    ),
    0
  );
  assert.equal(errors.length, 0);
  assert.match(logs.join("\n"), /preflight OK/);

  assert.equal(
    main(
      { AUTHZ_REQUIRE_REAL_CLERK: "1" },
      { log: (s) => logs.push(s), error: (s) => errors.push(s) }
    ),
    1
  );
  assert.match(errors.at(-1) ?? "", /::error::/);
});

test("protected workflow wires require mode, environment, and preflight", () => {
  assert.match(workflow, /name:\s*Clerk authz matrix/);
  assert.match(workflow, /environment:\s*clerk-authz-ci/);
  assert.match(workflow, /AUTHZ_REQUIRE_REAL_CLERK:\s*["']?1["']?/);
  assert.match(workflow, /node scripts\/clerk-authz-ci-preflight\.mjs/);
  assert.match(
    workflow,
    /authz-route-guard-matrix\.spec\.ts/
  );
  // Must not run untrusted fork PR code with secrets (no PR triggers at all).
  // Comments may mention pull_request_target as forbidden; assert on `on:`.
  const onBlock = workflow.match(/^on:\n([\s\S]*?)\n(?:concurrency|permissions|jobs):/m);
  assert.ok(onBlock, "workflow must declare an on: block");
  assert.doesNotMatch(onBlock[1], /\bpull_request(_target)?\b/);
  // Secrets may be wired into env from the environment; never echo values.
  assert.match(
    workflow,
    /CLERK_SECRET_KEY:\s*\$\{\{\s*secrets\.CLERK_SECRET_KEY\s*\}\}/
  );
  assert.match(
    workflow,
    /NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:\s*\$\{\{\s*secrets\.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY\s*\}\}/
  );
  assert.doesNotMatch(workflow, /echo\s+.*\$\{\{\s*secrets\./);
  assert.doesNotMatch(workflow, /echo\s+"?\$CLERK_SECRET_KEY/);

  const { steps } = authzMatrixTerminalStep(load(workflow));
  const boot = steps.find((entry) => entry.name === "Boot app");
  assert.ok(boot, "missing Boot app step");
  assert.match(String(boot.run ?? ""), /api\/health/);
  assert.match(String(boot.run ?? ""), /deadline=\$\(\(SECONDS \+ 30\)\)/);
  assert.match(String(boot.run ?? ""), /while \(\( SECONDS < deadline \)\)/);
  assert.match(String(boot.run ?? ""), /tail -n 200 \/tmp\/server\.log/);
  assert.doesNotMatch(String(boot.run ?? ""), /\bnpx wait-on\b/);
});

test("preflight script is the one referenced by workflow", () => {
  assert.match(preflightPath, /clerk-authz-ci-preflight\.mjs$/);
});

test("the authz route-guard matrix enforcement step is unconditional (executes, not just wired)", () => {
  // The prior test asserts the matrix spec is wired into the job. Wiring is not
  // execution: `if: false` on the terminal matrix step would skip the whole
  // real-session authz assertion while the job still concluded success — the
  // required real-session coverage silently lost. Assert no falsy if:.
  const { step } = authzMatrixTerminalStep(load(workflow));
  assertStepHasNoIf(step, "Authz route-guard matrix (require real sessions)");
  assert.match(String(step.run ?? ""), /playwright test/);
  assert.match(String(step.run ?? ""), /authz-route-guard-matrix\.spec\.ts/);
});

test("a fixture that disables the authz matrix step turns the unconditional assertion red", () => {
  // Non-vacuity (#1450): `if: false` on the terminal enforcement step must
  // fail the assertion, or the assertion is tautological.
  const fixture = readFileSync(
    new URL("ca1-matrix-disabled.yml", CONTRACT_FIXTURES),
    "utf8"
  );
  const { step } = authzMatrixTerminalStep(load(fixture));
  assert.throws(
    () =>
      assertStepHasNoIf(
        step,
        "Authz route-guard matrix (require real sessions)"
      ),
    /must have no if/
  );
});

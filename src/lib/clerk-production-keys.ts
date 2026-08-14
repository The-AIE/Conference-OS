/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/* eslint-disable no-console -- #1322: injectable warn sink defaults to console (#1322 follow-up) */
/**
 * Production Clerk key hard-assert (issue #120).
 *
 * Canonical Production must never run against Clerk *development* keys
 * (`pk_test_` / `sk_test_`). Those hit development instances with strict
 * usage limits and can produce session refresh redirect loops.
 *
 * Production is detected the same way as `scripts/bootstrap.ts`:
 *   - `VERCEL_ENV=production`, or
 *   - `NEXT_PUBLIC_APP_ENV=production`
 *
 * `NODE_ENV=production` alone is **not** enough — local `next build` and CI
 * set NODE_ENV=production while still using legitimate test keys.
 *
 * Missing / placeholder keys are out of scope here: they fail closed to
 * `/setup-required` via `isClerkConfigured`. This module only rejects the
 * dangerous "looks configured but is a test instance" case.
 *
 * Escape hatch: `ALLOW_CLERK_TEST_KEYS=1` — temporary pre-launch break-glass
 * matching `ALLOW_PRODUCTION_DATABASE_URL` / `ALLOW_MISSING_SECRETS_ENCRYPTION_KEY`.
 * When set, the hard throw is suppressed but a loud multi-line warning is
 * emitted whenever production actually has test-key prefixes. Tracked by
 * issue #644 (remove override + install live keys before launch).
 *
 * Build-time twin: `scripts/clerk-production-keys.mjs` (used by
 * `scripts/build.mjs` on Vercel Production). Keep the prefix rules in sync.
 */

/** Env bag for pure checks — accepts `process.env` or a test fixture. */
export type ClerkKeyEnv = Record<string, string | undefined>;

/** Optional warn sink — defaults to `console.warn`; injectable for tests. */
export type ClerkKeyWarn = (message: string) => void;

const CLERK_TEST_PUBLISHABLE_PREFIX = "pk_test_";
const CLERK_TEST_SECRET_PREFIX = "sk_test_";

/**
 * True when this process is a Production auth environment.
 * Pure — no side effects; unit-tested.
 */
export function isProductionAuthEnvironment(
  env: ClerkKeyEnv = process.env,
): boolean {
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/**
 * Temporary pre-launch escape hatch (issue #644).
 * Same shape as ALLOW_PRODUCTION_DATABASE_URL / ALLOW_MISSING_SECRETS_ENCRYPTION_KEY.
 */
export function isClerkTestKeysOverrideEnabled(
  env: ClerkKeyEnv = process.env,
): boolean {
  return env.ALLOW_CLERK_TEST_KEYS === "1";
}

/**
 * True when a value is a Clerk development/test key (prefix only).
 * Never logs or returns the value.
 */
export function isClerkTestKey(
  value: string | undefined,
  kind: "publishable" | "secret",
): boolean {
  if (!value || !value.trim()) return false;
  const trimmed = value.trim();
  if (kind === "publishable") {
    return trimmed.startsWith(CLERK_TEST_PUBLISHABLE_PREFIX);
  }
  return trimmed.startsWith(CLERK_TEST_SECRET_PREFIX);
}

/**
 * Collect human-readable problem descriptions for test-key prefixes.
 * Never embeds key material — prefix names only.
 */
function findClerkTestKeyProblems(env: ClerkKeyEnv): string[] {
  const publishable = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secret = env.CLERK_SECRET_KEY;
  const problems: string[] = [];

  if (isClerkTestKey(publishable, "publishable")) {
    problems.push(
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY uses a Clerk development prefix (pk_test_)",
    );
  }
  if (isClerkTestKey(secret, "secret")) {
    problems.push(
      "CLERK_SECRET_KEY uses a Clerk development prefix (sk_test_)",
    );
  }

  return problems;
}

function buildClerkTestKeyError(problems: string[]): string {
  return (
    `Production refuses Clerk development keys (issue #120). ${problems.join("; ")}. ` +
    "Set matched Production instance keys (pk_live_ + sk_live_) in the Vercel Production env scope, " +
    "then redeploy. Procedure: docs/runbooks/issue-120-clerk-production-keys.md. " +
    "Local/dev/preview may keep pk_test_/sk_test_. " +
    "Temporary pre-launch override: ALLOW_CLERK_TEST_KEYS=1 (tracked by issue #644)."
  );
}

/**
 * Loud multi-line warning when the escape hatch is active and production is
 * still on Clerk development keys. No key material — prefixes only.
 */
export function formatClerkTestKeysOverrideWarning(): string {
  return [
    "",
    "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
    "!!!                                                                  !!!",
    "!!!  CRITICAL: PRODUCTION IS RUNNING CLERK DEVELOPMENT KEYS          !!!",
    "!!!                                                                  !!!",
    "!!!  ALLOW_CLERK_TEST_KEYS=1 is set. The production hard-assert is   !!!",
    "!!!  suppressed so the deploy can proceed, but auth is NOT           !!!",
    "!!!  production-grade (pk_test_ / sk_test_ prefixes detected).       !!!",
    "!!!                                                                  !!!",
    "!!!  This is a temporary pre-launch escape hatch only.               !!!",
    "!!!  Tracked by issue #644 — remove ALLOW_CLERK_TEST_KEYS and        !!!",
    "!!!  install matched live Clerk Production keys (pk_live_/sk_live_)  !!!",
    "!!!  before launch.                                                  !!!",
    "!!!  Runbook: docs/runbooks/issue-120-clerk-production-keys.md       !!!",
    "!!!                                                                  !!!",
    "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
    "",
  ].join("\n");
}

/**
 * Validate Clerk keys for the active environment.
 * Returns an error message, or `null` when acceptable (including when the
 * temporary ALLOW_CLERK_TEST_KEYS=1 escape hatch is set).
 * Pure — no side effects; unit-tested. Never embeds key material.
 */
export function validateClerkProductionKeys(
  env: ClerkKeyEnv = process.env,
): string | null {
  if (!isProductionAuthEnvironment(env)) {
    return null;
  }

  // Temporary pre-launch break-glass only — see issue #644.
  // assertClerkProductionKeys still emits a loud warning when test keys
  // are actually present under this override.
  if (isClerkTestKeysOverrideEnabled(env)) {
    return null;
  }

  const problems = findClerkTestKeyProblems(env);
  if (problems.length === 0) {
    return null;
  }

  return buildClerkTestKeyError(problems);
}

/**
 * Fail fast when Production is configured with Clerk test keys.
 * No-op outside production auth environments and when keys are unset.
 *
 * With ALLOW_CLERK_TEST_KEYS=1: does not throw, but emits an unmissable
 * multi-line warning when test-key prefixes are present (no warning when
 * live keys are already configured — nothing to warn about).
 */
export function assertClerkProductionKeys(
  env: ClerkKeyEnv = process.env,
  warn: ClerkKeyWarn = (message) => {
    console.warn(message);
  },
): void {
  if (!isProductionAuthEnvironment(env)) {
    return;
  }

  const problems = findClerkTestKeyProblems(env);
  if (problems.length === 0) {
    return;
  }

  if (isClerkTestKeysOverrideEnabled(env)) {
    warn(formatClerkTestKeysOverrideWarning());
    return;
  }

  throw new Error(buildClerkTestKeyError(problems));
}

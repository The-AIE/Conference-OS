/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Build-time twin of `src/lib/clerk-production-keys.ts` (issue #120).
 * Keep prefix / production-detection / override rules in sync with that module.
 *
 * Used by `scripts/build.mjs` so a Vercel Production deploy fails before
 * `next build` when Clerk development keys are present in the Production
 * environment scope — unless ALLOW_CLERK_TEST_KEYS=1 is set (temporary
 * pre-launch escape hatch tracked by issue #644), in which case a loud
 * multi-line warning is printed instead of throwing.
 */

const CLERK_TEST_PUBLISHABLE_PREFIX = "pk_test_";
const CLERK_TEST_SECRET_PREFIX = "sk_test_";

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
export function isProductionAuthEnvironment(env = process.env) {
  return (
    env.VERCEL_ENV === "production" ||
    env.NEXT_PUBLIC_APP_ENV === "production"
  );
}

/**
 * Temporary pre-launch escape hatch (issue #644).
 * Same shape as ALLOW_PRODUCTION_DATABASE_URL / ALLOW_MISSING_SECRETS_ENCRYPTION_KEY.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
export function isClerkTestKeysOverrideEnabled(env = process.env) {
  return env.ALLOW_CLERK_TEST_KEYS === "1";
}

/**
 * @param {string | undefined} value
 * @param {"publishable" | "secret"} kind
 */
export function isClerkTestKey(value, kind) {
  if (!value || !String(value).trim()) return false;
  const trimmed = String(value).trim();
  if (kind === "publishable") {
    return trimmed.startsWith(CLERK_TEST_PUBLISHABLE_PREFIX);
  }
  return trimmed.startsWith(CLERK_TEST_SECRET_PREFIX);
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string[]}
 */
function findClerkTestKeyProblems(env) {
  const publishable = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secret = env.CLERK_SECRET_KEY;
  const problems = [];

  if (isClerkTestKey(publishable, "publishable")) {
    problems.push(
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY uses a Clerk development prefix (pk_test_)"
    );
  }
  if (isClerkTestKey(secret, "secret")) {
    problems.push(
      "CLERK_SECRET_KEY uses a Clerk development prefix (sk_test_)"
    );
  }

  return problems;
}

/**
 * @param {string[]} problems
 * @returns {string}
 */
function buildClerkTestKeyError(problems) {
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
 *
 * @returns {string}
 */
export function formatClerkTestKeysOverrideWarning() {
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
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function validateClerkProductionKeys(env = process.env) {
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
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {(message: string) => void} [warn]
 */
export function assertClerkProductionKeys(
  env = process.env,
  warn = (message) => {
    console.warn(message);
  }
) {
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

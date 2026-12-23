/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Preflight for the protected Clerk authz CI lane (#690).
 *
 * Fails closed when AUTHZ_REQUIRE_REAL_CLERK=1 and Clerk keys are missing or
 * placeholder. Never prints secret values — only key *names* and docs path.
 *
 * Usage (from workflow):
 *   AUTHZ_REQUIRE_REAL_CLERK=1 node scripts/clerk-authz-ci-preflight.mjs
 */

import { isMainModule } from "./lib/is-main.mjs";

const REQUIRE_ENV = "AUTHZ_REQUIRE_REAL_CLERK";

function isClerkTestSecretKey(value) {
  return (
    /^sk_test_[A-Za-z0-9_-]+$/.test(value ?? "") &&
    !value.toLowerCase().includes("placeholder")
  );
}

function isClerkTestPublishableKey(value) {
  if (!/^pk_test_[A-Za-z0-9+/]+={0,2}$/.test(value ?? "")) return false;
  const encoded = value.split("_")[2];
  try {
    // Match Clerk's @clerk/shared parser: standard Base64 decoded by atob.
    // Valid terminal padding is accepted; malformed or misplaced padding throws.
    const decoded = atob(encoded);
    const frontendApi = decoded.slice(0, -1);
    return (
      decoded.endsWith("$") &&
      !frontendApi.includes("$") &&
      frontendApi.includes(".")
    );
  } catch {
    return false;
  }
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function evaluateClerkAuthzPreflight(env = process.env) {
  const requireMode = env[REQUIRE_ENV] === "1";
  const secret = env.CLERK_SECRET_KEY;
  const publishable = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const configured =
    isClerkTestSecretKey(secret) && isClerkTestPublishableKey(publishable);

  if (configured) {
    return { ok: true };
  }

  if (!requireMode) {
    return {
      ok: false,
      message:
        `${REQUIRE_ENV} is not set to 1; preflight is only for the protected lane. ` +
        "Secret-free PR CI should not invoke this script as a hard gate.",
    };
  }

  const missing = [];
  if (!isClerkTestSecretKey(secret)) {
    missing.push("CLERK_SECRET_KEY");
  }
  if (!isClerkTestPublishableKey(publishable)) {
    missing.push("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY");
  }

  return {
    ok: false,
    message:
      `${REQUIRE_ENV}=1 requires isolated Clerk test credentials on the ` +
      `clerk-authz-ci GitHub Environment. Missing, placeholder, or invalid test key: ${missing.join(", ")}. ` +
      "Do not reuse Production credentials. Values are never logged. " +
      "See docs/runbooks/clerk-authz-ci.md.",
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ log?: (s: string) => void, error?: (s: string) => void }} [io]
 */
export function main(env = process.env, io = {}) {
  const log = io.log ?? console.log;
  const error = io.error ?? console.error;
  const result = evaluateClerkAuthzPreflight(env);
  if (result.ok) {
    log(
      "Clerk authz preflight OK (valid test-key shapes; values not logged)."
    );
    return 0;
  }
  error(`::error::${result.message}`);
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}

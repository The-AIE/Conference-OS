/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const REQUIRE_ENV = "AUTHZ_REQUIRE_REAL_CLERK";

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function evaluateClerkAuthzPreflight(env = process.env) {
  const requireMode = env[REQUIRE_ENV] === "1";
  const secret = env.CLERK_SECRET_KEY;
  const publishable = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const configured = Boolean(
    secret &&
      publishable &&
      !secret.includes("placeholder") &&
      !publishable.includes("placeholder")
  );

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
  if (!secret || secret.includes("placeholder")) {
    missing.push("CLERK_SECRET_KEY");
  }
  if (!publishable || publishable.includes("placeholder")) {
    missing.push("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY");
  }

  return {
    ok: false,
    message:
      `${REQUIRE_ENV}=1 requires isolated Clerk test credentials on the ` +
      `clerk-authz-ci GitHub Environment. Missing or placeholder: ${missing.join(", ")}. ` +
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
      "Clerk authz preflight OK (keys present and non-placeholder; values not logged)."
    );
    return 0;
  }
  error(`::error::${result.message}`);
  return 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}

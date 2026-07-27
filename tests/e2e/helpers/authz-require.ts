/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Require-mode gate for the authz route-guard matrix (#690).
 *
 * Secret-free PR CI keeps authenticated rows skippable when Clerk keys are
 * absent. The protected `clerk-authz-ci` lane sets
 * `AUTHZ_REQUIRE_REAL_CLERK=1` so missing credentials **fail** instead of
 * skip — never weaken fail-closed auth and never print secret values.
 */

/** Env flag that forces authenticated matrix rows to run (or hard-fail). */
export const AUTHZ_REQUIRE_REAL_CLERK_ENV = 'AUTHZ_REQUIRE_REAL_CLERK';

export type AuthzClerkGate =
  | { ok: true; configured: true }
  | {
      ok: false;
      configured: false;
      /** `skip` = secret-free lane; `fail` = protected require lane. */
      mode: 'skip' | 'fail';
      /** Safe to log — never includes secret material. */
      reason: string;
    };

export type EnvLike = Record<string, string | undefined>;

export function isAuthzRequireRealClerk(env: EnvLike = process.env): boolean {
  return env[AUTHZ_REQUIRE_REAL_CLERK_ENV] === '1';
}

/**
 * Same rules as `isClerkConfigured` / e2e session helper: both keys present
 * and free of the literal substring `placeholder`.
 */
export function isClerkConfiguredFromEnv(env: EnvLike = process.env): boolean {
  const secret = env.CLERK_SECRET_KEY;
  const publishable = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  return Boolean(
    secret &&
      publishable &&
      !secret.includes('placeholder') &&
      !publishable.includes('placeholder')
  );
}

export function clerkAuthzMissingReason(): string {
  return (
    'Clerk keys absent or placeholder — authenticated route-guard rows require ' +
    'real CLERK_SECRET_KEY + NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ' +
    '(same fail-closed gate as production)'
  );
}

/**
 * Actionable failure copy for the protected lane. Names secret *keys* and the
 * GitHub Environment only — never values.
 */
export function clerkAuthzRequireFailureMessage(): string {
  return (
    `${AUTHZ_REQUIRE_REAL_CLERK_ENV}=1 requires isolated Clerk test credentials ` +
    'on the clerk-authz-ci GitHub Environment ' +
    '(CLERK_SECRET_KEY + NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY). ' +
    'Missing or placeholder keys fail this lane rather than skip. ' +
    'Do not reuse Production credentials. ' +
    'See docs/runbooks/clerk-authz-ci.md. ' +
    `(${clerkAuthzMissingReason()})`
  );
}

/**
 * Evaluate whether authenticated matrix rows may run.
 * - configured → ok
 * - not configured + require flag → fail mode
 * - not configured + no flag → skip mode (secret-free PR CI)
 */
export function evaluateAuthzClerkGate(
  env: EnvLike = process.env
): AuthzClerkGate {
  if (isClerkConfiguredFromEnv(env)) {
    return { ok: true, configured: true };
  }
  const reason = clerkAuthzMissingReason();
  if (isAuthzRequireRealClerk(env)) {
    return { ok: false, configured: false, mode: 'fail', reason };
  }
  return { ok: false, configured: false, mode: 'skip', reason };
}

/**
 * CI preflight / beforeAll hard gate. Throws only in require mode when
 * credentials are missing. Secret-free callers get a skip-style result.
 */
export function assertAuthzClerkReadyOrThrow(env: EnvLike = process.env): void {
  const gate = evaluateAuthzClerkGate(env);
  if (gate.ok) return;
  if (gate.mode === 'fail') {
    throw new Error(clerkAuthzRequireFailureMessage());
  }
}

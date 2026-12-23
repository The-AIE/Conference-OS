/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep Test Mode client-safe and disabled unless an explicit flag and non-production auth
 * environment both permit it; only an admin-gated server action may mint the signed HTTP-only
 * identity cookie, while the non-HTTP-only UI cookie controls display only and grants no authority.
 * Fabricated personas use synthetic test-mode IDs rather than real Clerk users, entry requires a
 * successful AuditLog write before cookies change, exit attempts its log first but always clears
 * cookies, and global auth and admin checks remain unaffected.
 */

/** Use a fixed catalog of fabricated test personas. */
export const TEST_PERSONAS = ["attendee", "speaker", "sponsor", "volunteer"] as const;

export type TestPersonaKey = (typeof TEST_PERSONAS)[number];

/** Display labels for {@link TEST_PERSONAS}. */
export const TEST_PERSONA_LABELS: Readonly<Record<TestPersonaKey, string>> = {
  attendee: "Test Attendee",
  speaker: "Test Speaker",
  sponsor: "Test Sponsor",
  volunteer: "Test Volunteer",
};

/**
 * Effective Clerk `publicMetadata.role` (`UserRole` from `./auth.ts`) each
 * persona presents as. Volunteer signup has no dedicated role gate in this
 * app (it only attaches `clerkUserId`), so it maps to the lowest-privilege
 * role, `attendee`, rather than inventing a role that doesn't exist.
 */
export const TEST_PERSONA_ROLES: Readonly<Record<TestPersonaKey, string>> = {
  attendee: "attendee",
  speaker: "speaker",
  sponsor: "sponsor",
  volunteer: "attendee",
};

export function isTestPersonaKey(value: unknown): value is TestPersonaKey {
  return (
    typeof value === "string" &&
    (TEST_PERSONAS as readonly string[]).includes(value)
  );
}

/** Env bag for pure checks — accepts `process.env` or a test fixture. */
export type TestModeEnv = Readonly<Record<string, string | undefined>>;

const CLERK_LIVE_PUBLISHABLE_PREFIX = "pk_live_";
const CLERK_LIVE_SECRET_PREFIX = "sk_live_";

/**
 * Detect live Clerk credentials independently of VERCEL_ENV and NEXT_PUBLIC_APP_ENV using the same
 * key-prefix convention as the production-key guard. This second signal prevents self-hosted or
 * preview deployments with live keys from enabling Test Mode merely because their environment label
 * is absent or incorrect.
 */
export function hasLiveClerkKeys(env: TestModeEnv = process.env): boolean {
  const publishable = env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
  const secret = env.CLERK_SECRET_KEY ?? "";
  return (
    publishable.startsWith(CLERK_LIVE_PUBLISHABLE_PREFIX) ||
    secret.startsWith(CLERK_LIVE_SECRET_PREFIX)
  );
}

/**
 * Whole feature gate — pure, mirrors `isProductionAuthEnvironment` from
 * `./clerk-production-keys.ts`. ALL conditions below must hold:
 *   1. NOT a production auth environment (VERCEL_ENV / NEXT_PUBLIC_APP_ENV
 *      === "production"). Checked independent of TEST_MODE_ENABLED so a
 *      stray flag left on in a promoted environment cannot activate it.
 *   2. No live-mode Clerk keys present ({@link hasLiveClerkKeys}) — a second,
 *      independent signal for environments condition 1 alone cannot see.
 *   3. `TEST_MODE_ENABLED === "true"` — off unless explicitly turned on.
 * Import `isProductionAuthEnvironment` at the call site rather than here to
 * avoid a circular import; see `./test-mode-server.ts`.
 */
export function isTestModeFeatureEnabled(
  isProductionAuthEnv: boolean,
  env: TestModeEnv = process.env
): boolean {
  if (isProductionAuthEnv) return false;
  if (hasLiveClerkKeys(env)) return false;
  return env.TEST_MODE_ENABLED === "true";
}

// ─── UI-only display cookie (non-httpOnly, no identity) ───────────────────

/** Non-httpOnly companion cookie: presence + value drive the banner only. */
export const TEST_MODE_UI_COOKIE = "cos-test-mode-active";

export function isTestModeUiCookieActive(
  value: string | null | undefined
): value is TestPersonaKey {
  return isTestPersonaKey(value);
}

/**
 * Whether a hostname should receive `Secure` cookies. Localhost and loopback
 * stay insecure so local HTTP dev still works. Same logic as
 * `isSecureDemoCookieHost` in `./demo-mode.ts`, duplicated (not imported) so
 * this module has no dependency on the demo-mode feature.
 */
export function isSecureCookieHost(hostname: string | null | undefined): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  return host !== "localhost" && host !== "127.0.0.1";
}

/**
 * Build the Set-Cookie attribute string for the UI-only banner cookie.
 * Client helpers (or a Server Action response) can apply this; it is never
 * used for authorization — see module docstring.
 */
export function buildTestModeUiCookieWrite(
  persona: TestPersonaKey,
  options?: { secure?: boolean; maxAgeSec?: number }
): string {
  const secureSuffix = options?.secure ? "; Secure" : "";
  const maxAge = options?.maxAgeSec ?? 60 * 60 * 4; // 4h, matches session TTL
  return `${TEST_MODE_UI_COOKIE}=${persona}; path=/; max-age=${maxAge}; samesite=lax${secureSuffix}`;
}

export function buildTestModeUiCookieClear(options?: { secure?: boolean }): string {
  const secureSuffix = options?.secure ? "; Secure" : "";
  return `${TEST_MODE_UI_COOKIE}=; path=/; max-age=0; samesite=lax${secureSuffix}`;
}

/** Read the UI-only cookie value out of a raw `document.cookie` string. */
export function readTestModeUiCookieClient(
  cookieName: string = TEST_MODE_UI_COOKIE
): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${cookieName}=`));
  if (!match) return null;
  return decodeURIComponent(match.slice(cookieName.length + 1)) || null;
}

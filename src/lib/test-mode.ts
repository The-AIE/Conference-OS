/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Admin-only Test Mode (#742) — client-safe types, constants, and pure
 * helpers. No Prisma, no Clerk, no Node `crypto` here so this module stays
 * importable from Client Components (the sitewide banner).
 *
 * SECURITY MODEL (full enforcement lives in `./test-mode-server.ts`):
 * - Test Mode lets a real, currently-signed-in Clerk **admin** assume a
 *   small, fixed catalog of **fabricated** test identities (never a real
 *   existing user) so registration/CFP/sponsor/volunteer form actions
 *   attach a synthetic `clerkUserId`/email instead of the admin's own real
 *   Clerk identity.
 * - Disabled by default. Fails closed unless BOTH an explicit env flag
 *   (`TEST_MODE_ENABLED=true`) AND a non-production auth environment are
 *   true — see `isTestModeFeatureEnabled` below. Mirrors the existing
 *   `isProductionAuthEnvironment` / `ALLOW_CLERK_TEST_KEYS` posture
 *   (`./clerk-production-keys.ts`) rather than inventing a new one.
 * - The authoritative signal is a **signed, httpOnly** cookie
 *   (`TEST_MODE_SESSION_COOKIE`, see `./test-mode-server.ts`) that only a
 *   server action gated by `requireAdmin()` can mint. This module's
 *   `TEST_MODE_UI_COOKIE` is a **non-httpOnly, display-only** companion —
 *   exactly like `cos-demo-session` in `./demo-mode.ts` — read by the
 *   sitewide banner to decide whether to render. It carries no identity and
 *   is never treated as authorization by itself.
 * - Only `getCurrentUserOrTestIdentity()` (server-only) ever returns the
 *   fabricated identity; the global `getCurrentUser()` in `./auth.ts` is
 *   untouched, so admin pages, `requireAuthorized()`, `requireAdmin()`, and
 *   every other Clerk-role check are completely unaffected by Test Mode.
 * - Entering requires an `AuditLog` row (`test_mode.enter`, actorType HUMAN,
 *   actorId = the real admin) before session cookies change — the write must
 *   succeed or no cookie is issued. Exiting attempts the matching
 *   `test_mode.exit` row first but still clears cookies even if that write
 *   fails, so a logging blip can never trap an admin in an active bypass.
 *   Fabricated personas only — never a real Clerk user id. Writes on public
 *   forms attribute records to synthetic `test-mode-*` ids; they never mint
 *   or swap a real Clerk session.
 */

/** Fixed catalog of fabricated test personas (#742 acceptance criteria). */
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
 * True when real, live-mode Clerk credentials are present — checked
 * independent of any self-reported `VERCEL_ENV`/`NEXT_PUBLIC_APP_ENV` label.
 * Same prefix convention `./clerk-production-keys.ts` uses in the opposite
 * direction (detecting *test* keys in a declared-production environment).
 * A self-hosted deploy that never sets `VERCEL_ENV`, or a Preview
 * environment accidentally wired to live Clerk keys, would otherwise slip
 * past `isProductionAuthEnvironment`'s two-string check (#978 round-1
 * finding 3) — this is a second, independent signal.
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

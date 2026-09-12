/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Admin-only Test Mode (#742) — server-only signing, cookie mechanics, and
 * the identity-override resolver. See `./test-mode.ts` for the client-safe
 * catalog/types and the full security-model docstring.
 *
 * Token format mirrors `./confirmation-token.ts`:
 *   base64url(JSON payload).hmac-sha256-base64url(payload)
 * signed with the same shared-secret chain as other short-lived capability
 * tokens in this app (`./hmac-signing-secret.ts`) — no new secret to
 * provision. `TEST_MODE_SECRET` is checked first for anyone who wants a
 * dedicated key, then falls back to the existing chain.
 */

import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { resolveSigningSecret } from "@/lib/hmac-signing-secret";
import { isProductionAuthEnvironment } from "@/lib/clerk-production-keys";
import {
  isTestModeFeatureEnabled,
  isTestPersonaKey,
  TEST_PERSONA_ROLES,
  type TestModeEnv,
  type TestPersonaKey,
} from "@/lib/test-mode";
import { getCurrentUser, type UserRole } from "@/lib/auth";
import type { IdentityActor } from "@/lib/identity/types";

/** Authoritative, httpOnly, signed cookie. Never readable/settable by client JS. */
export const TEST_MODE_SESSION_COOKIE = "cos-test-mode-session";

/** Session TTL — short-lived on purpose; re-activate to extend. */
export const TEST_MODE_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

export type TestModeTokenPayload = {
  kind: "test-mode";
  /** Fabricated persona to present as (never a real user). */
  persona: TestPersonaKey;
  /** Clerk userId of the admin who activated this session — rebinding guard. */
  activatedByClerkUserId: string;
  /** Unix ms expiry. */
  exp: number;
};

function testModeSecret(env: TestModeEnv = process.env): string {
  return resolveSigningSecret(
    ["TEST_MODE_SECRET", "CONFIRMATION_TOKEN_SECRET", "NEXTAUTH_SECRET", "CLERK_SECRET_KEY"],
    "test-mode-dev-only-secret",
    env
  );
}

function signBody(body: string, env: TestModeEnv = process.env): string {
  return createHmac("sha256", testModeSecret(env)).update(body).digest("base64url");
}

function verifySig(body: string, sig: string, env: TestModeEnv = process.env): boolean {
  const expected = signBody(body, env);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Mint a signed Test Mode token. Returns null on invalid inputs. */
export function issueTestModeToken(
  persona: TestPersonaKey,
  activatedByClerkUserId: string,
  now = Date.now(),
  ttlMs = TEST_MODE_SESSION_TTL_MS,
  env: TestModeEnv = process.env
): string | null {
  const clerkUserId = activatedByClerkUserId?.trim();
  if (!isTestPersonaKey(persona) || !clerkUserId) return null;
  const payload: TestModeTokenPayload = {
    kind: "test-mode",
    persona,
    activatedByClerkUserId: clerkUserId,
    exp: now + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signBody(body, env);
  return `${body}.${sig}`;
}

/**
 * Verify signature, shape, and expiry. Returns the payload or null.
 * Does NOT check who is currently signed in — see
 * {@link resolveTestIdentityOverride} for the full, defense-in-depth check.
 */
export function verifyTestModeToken(
  token: string | null | undefined,
  now = Date.now(),
  env: TestModeEnv = process.env
): TestModeTokenPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  if (!verifySig(body, sig, env)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<TestModeTokenPayload>;
    if (parsed.kind !== "test-mode") return null;
    if (!isTestPersonaKey(parsed.persona)) return null;
    if (typeof parsed.activatedByClerkUserId !== "string" || !parsed.activatedByClerkUserId.trim()) {
      return null;
    }
    if (typeof parsed.exp !== "number") return null;
    if (parsed.exp <= now) return null;
    // Reject far-future issued tokens (clock skew / tamper), same guard as
    // confirmation-token.ts.
    if (parsed.exp > now + TEST_MODE_SESSION_TTL_MS + 60_000) return null;
    return {
      kind: "test-mode",
      persona: parsed.persona,
      activatedByClerkUserId: parsed.activatedByClerkUserId.trim(),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

/** A resolved, real, currently-signed-in Clerk identity — never fabricated. */
export type RealAdminIdentity = { userId: string; isAdmin: boolean };

/**
 * Pure security boundary: given a raw cookie value, the env, and the
 * ALREADY-RESOLVED real Clerk identity of whoever is making the current
 * request, decide whether the fabricated persona override applies.
 *
 * Isolating this from the Clerk/cookie plumbing (impure, in
 * {@link getCurrentUserOrTestIdentity}) makes the actual security logic
 * fully unit-testable without mocking `@clerk/nextjs/server` or
 * `next/headers` — see `tests/unit/test-mode-server.test.ts`.
 *
 * Fails closed (returns null) unless ALL of:
 *   1. The feature is enabled for this env (non-production + explicit flag).
 *   2. The cookie is present, signed correctly, well-formed, and unexpired.
 *   3. The CURRENT request's real Clerk session is an admin.
 *   4. That admin's userId matches the one who minted the token (rebinding
 *      guard — a token can't be replayed by a different signed-in account
 *      even if it somehow leaked, and a revoked/rotated admin cannot keep
 *      riding an old token past their own session).
 */
export function resolveTestIdentityOverride(
  rawCookieValue: string | null | undefined,
  currentRealAdmin: RealAdminIdentity | null,
  now = Date.now(),
  env: TestModeEnv = process.env
): TestPersonaKey | null {
  if (!isTestModeFeatureEnabled(isProductionAuthEnvironment(env), env)) return null;
  const payload = verifyTestModeToken(rawCookieValue, now, env);
  if (!payload) return null;
  if (!currentRealAdmin || !currentRealAdmin.isAdmin) return null;
  if (currentRealAdmin.userId !== payload.activatedByClerkUserId) return null;
  return payload.persona;
}

/**
 * Build a fabricated identity for a persona. Deterministic, clearly
 * synthetic (never collides with a real Clerk id or deliverable email —
 * `.invalid` is an RFC 2606 reserved TLD that can never resolve).
 */
export function buildFabricatedIdentity(persona: TestPersonaKey): IdentityActor {
  return {
    id: `test-mode-${persona}`,
    email: `${persona}@test-mode.conferenceos.invalid`,
    verifiedEmails: [`${persona}@test-mode.conferenceos.invalid`],
    firstName: "Test",
    lastName: persona.charAt(0).toUpperCase() + persona.slice(1),
    imageUrl: null,
    role: TEST_PERSONA_ROLES[persona] as UserRole,
  };
}

/**
 * The one function public form actions should call instead of
 * `getCurrentUser()` when they want to honor an active admin Test Mode
 * session (registration, CFP, sponsor-dashboard, volunteer signup — see
 * issue #742's acceptance criteria). Every other call site in the app
 * (including `requireAdmin`, `requireAuthorized`, and `getCurrentUser`
 * itself) is completely unaffected — this function is additive, never a
 * patch to the shared identity primitive.
 *
 * Two distinct fail-closed outcomes, NOT one (#978 rounds 1-3 — see PR
 * history for the full incremental trace: naive expiry/tamper handling,
 * then an empty-string cookie value, then a URI-decode-failure cookie value
 * each independently fell back to the wrong outcome before this settled):
 *   - **No Test Mode cookie SENT at all** (checked against the raw `Cookie`
 *     header text, not a parsed accessor — see below): completely normal
 *     path, unaffected — returns the real `getCurrentUser()` result exactly
 *     as before.
 *   - **A Test Mode cookie WAS sent but failed validation** for ANY reason
 *     (expired, tampered, empty value, undecodable value, feature disabled,
 *     or bound to a different/no-longer-admin account) or any unexpected
 *     error occurs while evaluating it: returns `null` (a well-known "no
 *     confirmed identity" state already returned by `getCurrentUser()` for
 *     the unauthenticated case), NEVER the real signed-in admin's identity.
 *     Falling back to the real admin's identity in this case is exactly
 *     what rounds 1-3 each caught in a different guise: for the sponsor
 *     dashboard's separate `if (user.role === 'admin') return { user, es }`
 *     shortcut in `sponsor/[eventSponsorId]/actions.ts`, it meant an
 *     invalid Test Mode session silently ran the action with the admin's
 *     FULL real privilege instead of denying it or requiring the
 *     sponsor-ownership match a persona would need — while the banner could
 *     still claim a low-privilege persona was active.
 */
export async function getCurrentUserOrTestIdentity(): Promise<IdentityActor | null> {
  // Test Mode is structurally impossible in production. Ignore any stray or
  // stale cookie name there so an attacker-controlled cookie cannot degrade
  // normal signed-in form identity into an anonymous/denied request.
  if (isProductionAuthEnvironment(process.env)) return getCurrentUser();

  // Establish "was a cos-test-mode-session cookie pair sent at all" from the
  // RAW `Cookie` request header text, not from the parsed/decoded
  // `cookies().get()` accessor. Next's `RequestCookies` parser silently
  // DROPS a cookie pair whose value fails URI-decoding (e.g. a stray `%`),
  // so `.get()` returns `undefined` for a malformed-but-present cookie —
  // indistinguishable from true absence, and via the exact same fail-open
  // path as round-2 finding 1's empty-string case (#978 round-3 finding 1).
  // The cookie NAME itself is never URI-encoded, so a regex match against
  // the raw header text is a reliable presence signal even when the parsed
  // value comes back empty.
  let cookieNamePresent = false;
  let raw = "";
  try {
    const { headers, cookies } = await import("next/headers");
    const h = await headers();
    const rawHeader = h.get("cookie") ?? "";
    cookieNamePresent = new RegExp(
      `(?:^|;\\s*)${TEST_MODE_SESSION_COOKIE}=`
    ).test(rawHeader);
    if (cookieNamePresent) {
      const store = await cookies();
      // `.value` may itself be "" (round-2 finding 1) or the accessor may
      // throw/return undefined for a decode failure (this finding) — either
      // way, an empty string is the correct input to the strict path below:
      // `verifyTestModeToken` already rejects an empty/malformed token.
      raw = store.get(TEST_MODE_SESSION_COOKIE)?.value ?? "";
    }
  } catch {
    // Could not read headers/cookies at all — indistinguishable from "no
    // cookie sent"; only reachable when NOTHING about this request's cookie
    // state is known, so falling back to the real identity here is the
    // normal, not the fail-closed, path.
    cookieNamePresent = false;
  }

  if (!cookieNamePresent) return getCurrentUser();

  try {
    // `getCurrentUser()` resolves through the production identity adapter.
    // It never honors Test Mode, so the rebinding check always sees the real
    // signed-in actor and cannot recursively elevate a fabricated persona.
    const user = await getCurrentUser();
    const currentRealAdmin: RealAdminIdentity | null = user
      ? { userId: user.id, isAdmin: user.role === "admin" }
      : null;

    const persona = resolveTestIdentityOverride(raw, currentRealAdmin);
    if (!persona) return null;
    return buildFabricatedIdentity(persona);
  } catch {
    // A Test Mode cookie was present but something failed while evaluating
    // it — fail closed to `null`, never the real identity (see docstring).
    return null;
  }
}

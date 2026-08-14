"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server Actions for admin-only Test Mode (#742).
 *
 * Both actions call `requireAdmin()` themselves — never rely on the caller
 * (page-level gating) alone. `requireAdmin()` redirects a non-admin before
 * returning, so an unauthenticated/non-admin invocation never reaches the
 * cookie-write or audit-log code below (server-side, fail-closed).
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isProductionAuthEnvironment } from "@/lib/clerk-production-keys";
import {
  isSecureCookieHost,
  isTestModeFeatureEnabled,
  isTestPersonaKey,
  TEST_MODE_UI_COOKIE,
  type TestPersonaKey,
} from "@/lib/test-mode";
import {
  issueTestModeToken,
  resolveTestIdentityOverride,
  TEST_MODE_SESSION_COOKIE,
  TEST_MODE_SESSION_TTL_MS,
} from "@/lib/test-mode-server";

const log = createLogger("admin-test-mode-actions");

const ADMIN_TEST_MODE_PATH = "/organizer/admin/test-mode";

async function resolveSecure(): Promise<boolean> {
  const h = await headers();
  const hostname = (h.get("host") ?? "").split(":")[0] ?? null;
  return isSecureCookieHost(hostname);
}

export type ActivateTestModeResult =
  | { ok: true; persona: TestPersonaKey }
  | { ok: false; error: string };

/**
 * Activate Test Mode as a fabricated persona. Fails closed:
 * - Non-admin: `requireAdmin()` redirects before any cookie/audit write.
 * - Feature disabled for this env (production, or `TEST_MODE_ENABLED`
 *   unset): returns an error, writes nothing.
 * - Unknown persona key: returns an error, writes nothing.
 */
export async function activateTestMode(
  personaKey: string
): Promise<ActivateTestModeResult> {
  const clerkUserId = await requireAdmin();

  if (!isTestModeFeatureEnabled(isProductionAuthEnvironment())) {
    return {
      ok: false,
      error:
        "Test Mode is disabled in this environment (production, or TEST_MODE_ENABLED is not set).",
    };
  }
  if (!isTestPersonaKey(personaKey)) {
    return { ok: false, error: "Unknown test persona." };
  }

  const token = issueTestModeToken(personaKey, clerkUserId);
  if (!token) {
    return { ok: false, error: "Could not issue a Test Mode session." };
  }

  // Write the audit record BEFORE either cookie (#978 round-1 finding 2).
  // Next.js applies `cookies().set()` to the outgoing response headers
  // immediately, so if the DB write happened after and failed, the browser
  // could still end up holding a valid, active bypass cookie despite the
  // action reporting an error. Fail the whole activation — no cookie is
  // ever issued — when the required audit entry cannot be recorded.
  // Action names: `test_mode.enter` / `test_mode.exit` (issue #742 hard gate).
  try {
    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN",
        actorId: clerkUserId,
        action: "test_mode.enter",
        entityType: "TestPersona",
        entityId: personaKey,
        diff: {
          persona: personaKey,
          fabricatedId: `test-mode-${personaKey}`,
        },
      },
    });
  } catch (error) {
    log.error("Test Mode enter audit write failed; not activating.", error);
    return {
      ok: false,
      error: "Could not record the required audit entry. Test Mode was not activated.",
    };
  }

  const secure = await resolveSecure();
  const maxAgeSec = Math.floor(TEST_MODE_SESSION_TTL_MS / 1000);
  const store = await cookies();
  store.set({
    name: TEST_MODE_SESSION_COOKIE,
    value: token,
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSec,
  });
  // UI-only companion cookie — no identity, never authorization (module doc
  // in ./test-mode.ts). Attribute policy (path/samesite/secure/max-age) is
  // unit-tested via buildTestModeUiCookieWrite in ./test-mode.ts; applied
  // here through the Next.js cookies() API directly.
  store.set({
    name: TEST_MODE_UI_COOKIE,
    value: personaKey,
    httpOnly: false,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSec,
  });

  revalidatePath(ADMIN_TEST_MODE_PATH);
  return { ok: true, persona: personaKey };
}

export async function deactivateTestMode(): Promise<{ ok: true }> {
  const clerkUserId = await requireAdmin();

  // Capture the persona being exited (if any) for the audit row's entityId
  // before clearing cookies. Prefer the signed session cookie; fall back to
  // the UI cookie (display-only, catalog-validated). Never invent an identity.
  const store = await cookies();
  const sessionRaw = store.get(TEST_MODE_SESSION_COOKIE)?.value ?? null;
  const sessionPersona = resolveTestIdentityOverride(sessionRaw, {
    userId: clerkUserId,
    isAdmin: true,
  });
  const uiRaw = store.get(TEST_MODE_UI_COOKIE)?.value ?? null;
  const exitingPersona =
    sessionPersona ?? (isTestPersonaKey(uiRaw) ? uiRaw : null);

  // Audit first, same ordering discipline as activation — but unlike
  // activation, NEVER block deactivation on an audit-write failure: refusing
  // to clear an active bypass session because a log write failed would trap
  // the admin in it, which is strictly worse. Log loudly and proceed either
  // way.
  try {
    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN",
        actorId: clerkUserId,
        action: "test_mode.exit",
        entityType: "TestPersona",
        entityId: exitingPersona ?? "none",
        diff: exitingPersona
          ? {
              persona: exitingPersona,
              fabricatedId: `test-mode-${exitingPersona}`,
            }
          : { persona: null },
      },
    });
  } catch (error) {
    log.error("Test Mode exit audit write failed; deactivating anyway.", error);
  }

  const secure = await resolveSecure();
  store.set({
    name: TEST_MODE_SESSION_COOKIE,
    value: "",
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  store.set({
    name: TEST_MODE_UI_COOKIE,
    value: "",
    httpOnly: false,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  revalidatePath(ADMIN_TEST_MODE_PATH);
  return { ok: true };
}

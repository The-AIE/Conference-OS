/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { cookies } from "next/headers";
import { requireAdmin } from "@/lib/auth";
import { isProductionAuthEnvironment } from "@/lib/clerk-production-keys";
import { isTestModeFeatureEnabled, TEST_PERSONAS } from "@/lib/test-mode";
import {
  resolveTestIdentityOverride,
  TEST_MODE_SESSION_COOKIE,
} from "@/lib/test-mode-server";
import TestModeAdminClient from "./test-mode-admin-client";

export const metadata = {
  title: "Test Mode",
  robots: { index: false, follow: false },
};

/**
 * Site-admin hub for admin-only Test Mode (#742).
 *
 * `requireAdmin()` — not `requireAuthorized()` — on purpose: this page must
 * stay reachable to the real admin even while Test Mode is active. Test
 * Mode never overrides `requireAdmin()`/`getCurrentUser()`, only the
 * dedicated `getCurrentUserOrTestIdentity()` used by the four wired form
 * actions (registration, CFP, sponsor dashboard, volunteer signup) — see
 * `src/lib/test-mode-server.ts`'s module docstring.
 */
export default async function AdminTestModePage() {
  const clerkUserId = await requireAdmin();

  const enabled = isTestModeFeatureEnabled(isProductionAuthEnvironment());
  const store = await cookies();
  const raw = store.get(TEST_MODE_SESSION_COOKIE)?.value ?? null;
  const activePersona = enabled
    ? resolveTestIdentityOverride(raw, { userId: clerkUserId, isAdmin: true })
    : null;

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link
            href="/organizer/admin"
            className="hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Site administration
          </Link>
          {" · "}
          Test Mode
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Test Mode</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Switch your effective login to a fabricated test identity so you
          can submit registration, CFP, sponsor, and volunteer forms and see
          the resulting records — without a second real Clerk account.
          Admin-only, fails closed outside non-production environments
          (#742).
        </p>
      </div>

      <TestModeAdminClient
        enabled={enabled}
        personas={TEST_PERSONAS}
        activePersona={activePersona}
      />
    </div>
  );
}

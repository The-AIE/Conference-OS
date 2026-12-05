"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { requireAuthorized } from "@/lib/authz";
import {
  runHardeningPass,
  type HardeningReport,
} from "@/lib/hardening";

/**
 * Run a read-only hardening check for site admins and report names and states without secret
 * values. Host configuration changes remain the operator's responsibility.
 */
export async function runSiteHardeningCheck(): Promise<
  { ok: true; report: HardeningReport } | { ok: false; error: string }
> {
  try {
    await requireAuthorized("organizer:admin");
    const report = await runHardeningPass({
      applyFixes: false,
      // Grade production findings when this deploy is production-flagged.
      forceProduction:
        process.env.VERCEL_ENV === "production" ||
        process.env.NEXT_PUBLIC_APP_ENV === "production",
    });
    return { ok: true, report };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Hardening check failed.";
    // Never surface unexpected internal detail that might include env dumps.
    return {
      ok: false,
      error: message.includes("Unauthorized") || message.includes("authorized")
        ? message
        : "Unable to run hardening check. Try again or use `npm run harden` from a shell with the deploy env.",
    };
  }
}

"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAuthorized } from "@/lib/authz";
import {
  runHardeningPass,
  type HardeningReport,
} from "@/lib/hardening";

/**
 * On-demand hardening pass for site admins (issue #667).
 * Never applies auto-fixes from the UI (operators own host env consoles).
 * Report contains names/states only — no secret values.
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

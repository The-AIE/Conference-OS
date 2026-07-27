/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import { runHardeningPass } from "@/lib/hardening";
import HardeningClient from "./hardening-client";

export const metadata: Metadata = {
  title: "Site hardening",
  description:
    "Security posture report for this install — auto-fix safe items via CLI; remediate the rest.",
};

export default async function SiteHardeningPage() {
  await requireAuthorized("organizer:admin");

  // Initial report so the page is useful without an extra click; re-run is
  // available from the client. Never applyFixes from the server render.
  let initialReport = null;
  try {
    initialReport = await runHardeningPass({
      applyFixes: false,
      forceProduction:
        process.env.VERCEL_ENV === "production" ||
        process.env.NEXT_PUBLIC_APP_ENV === "production",
    });
  } catch {
    initialReport = null;
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-2">
        <Link
          href="/organizer/admin"
          className="text-sm text-blue-400 hover:text-blue-300"
        >
          ← Site Admin
        </Link>
      </div>
      <header className="mb-8">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          Site administration
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Site hardening</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Graded security posture for this install. Services reachability is{" "}
          <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
            npm run bootstrap
          </code>
          ; this pass answers whether the install is{" "}
          <em className="not-italic text-gray-300">secure</em>. Fail findings
          still block production deploys. Remediation links to{" "}
          <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
            docs/runbooks/production-setup.md
          </code>
          .
        </p>
      </header>

      <HardeningClient initialReport={initialReport} />
    </div>
  );
}

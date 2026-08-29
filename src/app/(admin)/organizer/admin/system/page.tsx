/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import { resolveDeploymentSnapshot } from "@/lib/status";

export const metadata: Metadata = {
  title: "System",
  description:
    "This deployment's version and build identity for ConferenceOS site admins.",
  robots: { index: false, follow: false },
};

function displayValue(value: string | null | undefined, empty = "Not available"): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : empty;
}

/**
 * Read-only System / About surface for site admins (#1125).
 *
 * Shows what *this* install is currently running — short version/SHA,
 * environment, and git ref when Vercel supplies them. Upstream comparison
 * and the one-button Update action live on /organizer/admin/updates (#1096).
 */
export default async function AdminSystemPage() {
  await requireAuthorized("organizer:admin");

  const snapshot = resolveDeploymentSnapshot();

  const rows: { label: string; value: string; mono?: boolean; hint?: string }[] =
    [
      {
        label: "Version",
        value: displayValue(snapshot.version),
        mono: true,
        hint:
          snapshot.commitSha != null
            ? "Short git SHA from this deployment (VERCEL_GIT_COMMIT_SHA)."
            : "Package version fallback when no commit SHA is present.",
      },
      {
        label: "Commit SHA",
        value: displayValue(snapshot.commitSha),
        mono: true,
      },
      {
        label: "Environment",
        value: displayValue(snapshot.environment),
        hint: "VERCEL_ENV when set; otherwise labeled local.",
      },
      {
        label: "Git ref",
        value: displayValue(snapshot.gitRef),
        mono: true,
        hint: "Branch or tag ref for this build when Vercel supplies it.",
      },
    ];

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
          Platform
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">System</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Identity of <strong className="font-medium text-gray-300">this
          deployment</strong> — the build currently serving this install. This
          is not a comparison against the latest upstream release, and there is
          no in-app update action.
        </p>
      </div>

      <section
        aria-labelledby="deployment-identity-heading"
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-5"
      >
        <h2
          id="deployment-identity-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          This deployment
        </h2>
        <dl className="mt-4 divide-y divide-gray-700/80">
          {rows.map((row) => (
            <div
              key={row.label}
              className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
            >
              <dt className="shrink-0 text-sm font-medium text-gray-300">
                {row.label}
              </dt>
              <dd className="min-w-0 text-right sm:text-left sm:flex-1 sm:text-right">
                <span
                  className={
                    row.mono
                      ? "break-all font-mono text-sm text-white"
                      : "text-sm text-white"
                  }
                  data-system-field={row.label.toLowerCase().replace(/\s+/g, "-")}
                >
                  {row.value}
                </span>
                {row.hint ? (
                  <p className="mt-0.5 text-xs text-gray-500">{row.hint}</p>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <p className="mt-6 text-xs leading-5 text-gray-500">
        Version resolution prefers the short git SHA on Vercel, then falls back
        to the process package version. Package version alone can lag behind
        hotfix tags — the commit SHA is the accurate runtime identity when
        present. To compare against the blessed release and apply it, open{" "}
        <Link
          href="/organizer/admin/updates"
          className="text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          Updates
        </Link>
        .
      </p>
    </div>
  );
}

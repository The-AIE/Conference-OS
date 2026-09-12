/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import { prisma } from "@/lib/db";
import {
  finalizeAccessDirectoryFreshness,
  loadAccessDirectory,
} from "@/lib/access-directory-server";
import { UsersAndRolesClient } from "./users-and-roles-client";

export const metadata = {
  title: "Users & roles",
  robots: { index: false, follow: false },
};

/**
 * Site Admin → Users & roles. One list of everyone who can manage the site:
 * site admins and MCP users (from a complete Clerk scan) plus every ACTIVE
 * event team member (from the database), one row per person.
 */
export default async function UsersAndRolesPage() {
  const currentUserId = await requireAuthorized("organizer:admin");

  const [loaded, events] = await Promise.all([
    loadAccessDirectory(),
    prisma.event.findMany({
      select: { id: true, name: true, slug: true },
      orderBy: [{ startDate: "desc" }, { name: "asc" }],
    }),
  ]);
  // The events query can settle after the loader returned. This is the last
  // await before render, so the five-minute bound is re-checked here: the
  // badge, the warning, and "checked across all" follow this result.
  const directory = finalizeAccessDirectoryFreshness(loaded);

  return (
    <div className="max-w-6xl">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link
            href="/organizer/admin"
            className="rounded-sm hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            Site administration
          </Link>
          <span className="mx-2 text-gray-600" aria-hidden="true">
            /
          </span>
          Users &amp; roles
        </p>
        <h1 className="mt-1 text-3xl font-semibold text-white">Users &amp; roles</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Everyone who can manage this site: site admins, event teams, and people
          with MCP access. Event access can be added before someone signs up — it
          applies when they sign in with that email.
        </p>
      </div>

      {directory.scan.status !== "complete" ? (
        <p
          role="alert"
          data-scan-status={directory.scan.status}
          data-scan-reason={
            directory.scan.status === "stale" ? directory.scan.reason : undefined
          }
          className={
            directory.scan.status === "stale"
              ? "mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
              : "mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
          }
        >
          {directory.scan.error}
        </p>
      ) : null}
      {directory.lookupError ? (
        <p
          role="alert"
          className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
        >
          {directory.lookupError}
        </p>
      ) : null}

      <UsersAndRolesClient
        currentUserId={currentUserId}
        rows={directory.rows}
        events={events}
        accountsScanned={
          directory.scan.status === "complete" ? directory.scan.accountsScanned : null
        }
      />
    </div>
  );
}

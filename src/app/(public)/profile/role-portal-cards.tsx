/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { ProfileRoleSection } from "@/lib/profile-role-sections";

interface RolePortalCardsProps {
  sections: ProfileRoleSection[];
  /** Optional one-line status under a portal card (e.g. "3 CFP submissions"). */
  statusById?: Partial<Record<ProfileRoleSection["id"], string>>;
}

/**
 * Link-out cards for role portals. Server-component-safe; no client state.
 * Always-on sections (identity / about / registrations) are rendered by the
 * page itself and should not be passed here.
 */
export function RolePortalCards({ sections, statusById }: RolePortalCardsProps) {
  const portals = sections.filter((s) => s.href);
  if (portals.length === 0) return null;

  return (
    <section aria-labelledby="profile-role-portals-heading" className="mt-10">
      <h2
        id="profile-role-portals-heading"
        className="text-sm font-semibold uppercase tracking-wide text-gray-900"
      >
        Your role portals
      </h2>
      <ul className="mt-4 space-y-3">
        {portals.map((section) => {
          const status = statusById?.[section.id];
          return (
            <li key={section.href}>
              <Link
                href={section.href!}
                prefetch={false}
                className="flex flex-col items-start justify-between gap-3 rounded-xl sm:flex-row sm:items-center border border-gray-200 bg-white p-5 transition-colors hover:border-[#0055FF] hover:bg-blue-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
              >
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <p className="font-semibold text-gray-900">{section.title}</p>
                  <p className="mt-1 text-sm text-gray-600">
                    {section.description}
                  </p>
                  {status ? (
                    <p className="mt-2 text-sm font-medium text-gray-900">
                      {status}
                    </p>
                  ) : null}
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-[#0055FF]">
                  {section.ctaLabel ?? "Open"}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

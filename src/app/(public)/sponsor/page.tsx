/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { requireAuth, getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { sponsorAccessForUser } from "@/lib/sponsor-access";
import { ArrowRight, Building2 } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sponsor Portal",
  robots: { index: false, follow: false },
};

type SponsorQuery = Record<string, string | string[] | undefined>;

export default async function SponsorPage({
  searchParams,
}: { searchParams?: Promise<SponsorQuery> } = {}) {
  const userId = await requireAuth();
  const user = await getCurrentUser();
  const { sponsorId, eventId } = (await searchParams) ?? {};
  const scoped = sponsorId !== undefined || eventId !== undefined;

  const available = user && user.id === userId ? await sponsorAccessForUser(user.id, user.email) : [];
  // Parameters may only narrow fresh grants. Missing, repeated or forged
  // values cannot match both strings and must never fall back to all deals.
  const grants = scoped
    ? available.filter(grant => grant.sponsorId === sponsorId && grant.eventId === eventId)
    : available;

  const sponsorships = grants.length
    ? await prisma.eventSponsor.findMany({
        where: { OR: grants },
        select: {
          id: true, boothNumber: true,
          sponsor: { select: { companyName: true } },
          event: { select: { name: true } },
          tier: { select: { name: true } },
          benefitStatuses: { select: { completed: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      })
    : [];

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-16 sm:px-6">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        Sponsor portal
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900">
        Your sponsorships
      </h1>

      {sponsorships.length === 0 ? (
        <div className="mt-8 rounded-lg border border-gray-200 bg-gray-50 p-6">
          <p className="text-gray-700">
            {scoped
              ? "This sponsorship is unavailable. Check your account or contact the organizing team for access."
              : "No sponsorship is linked to your account yet. Check that you signed in with the right account or contact the organizing team for access."}
          </p>
          <Link
            href={scoped ? "/sponsor" : "/events"}
            className="mt-4 inline-block rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC]"
          >
            {scoped ? "View all your sponsorships" : "Browse events"}
          </Link>
        </div>
      ) : (
        <ul className="mt-8 space-y-4">
          {sponsorships.map((es, index) => {
            const done = es.benefitStatuses.filter((s) => s.completed).length;
            return (
              <li key={es.id}>
                <Link
                  href={`/sponsor/${encodeURIComponent(es.id)}`}
                  prefetch={false}
                  className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 p-5 transition-colors hover:border-[#0055FF] hover:bg-blue-50/40"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <Building2 className="mt-1 h-5 w-5 text-[#0055FF]" />
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      {sponsorships.length > 1 && (
                        <p className="text-xs font-medium text-gray-600">
                          {`Sponsorship ${index + 1} of ${sponsorships.length}`}
                        </p>
                      )}
                      <p className="font-semibold text-gray-900 [overflow-wrap:anywhere]">{es.sponsor.companyName} · {es.event.name}</p>
                      <p className="text-sm text-gray-600">
                        {es.tier.name} sponsor
                        {es.boothNumber ? ` · Booth ${es.boothNumber}` : ""}
                        {` · ${done} benefit${done === 1 ? "" : "s"} used`}
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="h-5 w-5 shrink-0 text-gray-400" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

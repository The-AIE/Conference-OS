/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import { listBoothStaffTokensForEvent } from "@/lib/booth-lead-capture";
import { prisma } from "@/lib/db";
import LeadCaptureTokensPanel from "./lead-capture-tokens-panel";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export default async function LeadCapturePage({ params }: PageProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      sponsors: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          sponsor: { select: { companyName: true } },
          tier: { select: { name: true } },
        },
      },
    },
  });

  if (!event) notFound();

  const tokens = await listBoothStaffTokensForEvent(event.id);

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-5xl">
        <header className="mb-6">
          <h1 className="text-3xl font-bold">{event.name}</h1>
          <p className="text-gray-400">
            Booth lead-capture tokens — issue short-lived credentials for
            sponsor booth staff scanners.{" "}
            <a
              href={`/organizer/events/${slug}/sponsorship`}
              className="text-blue-400 hover:underline"
            >
              ← Back to Sponsors
            </a>
          </p>
        </header>
        <LeadCaptureTokensPanel
          slug={slug}
          readOnly={access.readOnly}
          sponsors={event.sponsors.map((s) => ({
            id: s.id,
            companyName: s.sponsor.companyName,
            tierName: s.tier.name,
          }))}
          tokens={tokens.map((t) => ({
            id: t.id,
            eventSponsorId: t.eventSponsorId,
            sponsorCompanyName: t.sponsorCompanyName,
            displayLabel: t.displayLabel,
            issuedAt: t.issuedAt.toISOString(),
            expiresAt: t.expiresAt.toISOString(),
            revokedAt: t.revokedAt?.toISOString() ?? null,
            lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
            deviceBound: t.deviceBound,
            status: t.status,
          }))}
        />
      </div>
    </div>
  );
}

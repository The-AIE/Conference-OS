/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import ReportsDashboard from "./reports-dashboard";
import ReportLibrary from "./report-library";

export const dynamic = "force-dynamic";

interface ReportsPageProps {
  params: Promise<{
    slug: string;
  }>;
}

export async function generateMetadata(props: ReportsPageProps) {
  const params = await props.params;
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
    select: { name: true },
  });

  return {
    title: event ? `Reports - ${event.name}` : "Reports",
  };
}

export default async function ReportsPage(props: ReportsPageProps) {
  const params = await props.params;
  await requireAdminOrDemoEvent(params.slug);

  // Fetch event
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      timezone: true,
    },
  });

  if (!event) {
    notFound();
  }

  const [reports, registrationGroups, ticketTypes, savedSegments] =
    await Promise.all([
      prisma.promoterReport.findMany({
        where: { eventId: event.id },
        orderBy: { generatedAt: "desc" },
        select: {
          id: true,
          promoterName: true,
          promoterEmail: true,
          reportType: true,
          periodStart: true,
          periodEnd: true,
          generatedAt: true,
          sentAt: true,
          token: true,
          reportData: true,
        },
      }),
      prisma.registration.groupBy({
        by: ["ticketTypeId"],
        where: { eventId: event.id },
        _count: { _all: true },
      }),
      prisma.ticketType.findMany({
        where: { eventId: event.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, name: true },
      }),
      prisma.savedSegment.findMany({
        where: { eventId: event.id },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: { id: true, name: true },
      }),
    ]);
  const countsByTicketId = new Map(
    registrationGroups.map((group) => [
      group.ticketTypeId,
      group._count._all,
    ])
  );
  const registrationSummary = {
    total: registrationGroups.reduce(
      (total, group) => total + group._count._all,
      0
    ),
    byTicketType: ticketTypes.map((ticketType) => ({
      id: ticketType.id,
      ticketType: ticketType.name,
      count: countsByTicketId.get(ticketType.id) ?? 0,
    })).filter((entry) => entry.count > 0),
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-white">{event.name}</h1>
        <p className="text-gray-400">Reports & Analytics</p>
      </div>

      <ReportLibrary slug={event.slug} savedSegments={savedSegments} />

      <ReportsDashboard
        event={{
          id: event.id,
          slug: event.slug,
          name: event.name,
          startDate: event.startDate,
          endDate: event.endDate,
        }}
        reports={reports.map((r) => ({
          ...r,
          generatedAt: r.generatedAt.toISOString(),
          generatedAtLabel: new Intl.DateTimeFormat("en-US", {
            dateStyle: "medium",
            timeZone: event.timezone,
          }).format(r.generatedAt),
          reportData: r.reportData as Record<string, unknown> | null,
        }))}
        registrationSummary={registrationSummary}
      />
    </div>
  );
}

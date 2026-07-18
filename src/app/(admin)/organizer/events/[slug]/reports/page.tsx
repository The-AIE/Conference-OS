/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import ReportsDashboard from "./reports-dashboard";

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
    title: event ? `Promoter Reports - ${event.name}` : "Promoter Reports",
  };
}

export default async function ReportsPage(props: ReportsPageProps) {
  const params = await props.params;
  await requireAdmin();

  // Fetch event
  const event = await prisma.event.findUnique({
    where: { slug: params.slug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
    },
  });

  if (!event) {
    notFound();
  }

  // Fetch all promoter reports for the event
  const reports = await prisma.promoterReport.findMany({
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
  });

  // Fetch registration stats for context
  const registrations = await prisma.registration.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      createdAt: true,
      ticketType: {
        select: {
          name: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-white">{event.name}</h1>
        <p className="text-gray-400">Promoter Reports & Analytics</p>
      </div>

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
          reportData: r.reportData as Record<string, unknown> | null,
        }))}
        registrations={registrations}
      />
    </div>
  );
}

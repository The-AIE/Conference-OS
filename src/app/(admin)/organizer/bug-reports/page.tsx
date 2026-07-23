/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import {
  isBugReportStatus,
  isGitHubBugReportConfigured,
  type BugReportStatus,
} from '@/lib/bug-reports';
import { prisma } from '@/lib/db';
import {
  BugReportsClient,
  type BugReportRow,
} from './bug-reports-client';

interface PageProps {
  searchParams?: Promise<{
    status?: string | string[];
  }>;
}

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

export default async function BugReportsTriagePage({ searchParams }: PageProps) {
  await requireAdmin();
  const params = await searchParams;
  const statusRaw = first(params?.status).toUpperCase();
  const statusFilter: BugReportStatus | undefined = isBugReportStatus(statusRaw)
    ? statusRaw
    : undefined;

  const rows = await prisma.bugReport.findMany({
    where: statusFilter ? { status: statusFilter } : undefined,
    orderBy: { createdAt: 'desc' },
    take: 500,
  });

  const clientRows: BugReportRow[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    pageUrl: row.pageUrl,
    pageContext: row.pageContext,
    screenshotUrl: row.screenshotUrl,
    reporterName: row.reporterName,
    reporterEmail: row.reporterEmail,
    reporterClerkId: row.reporterClerkId,
    eventId: row.eventId,
    githubIssueUrl: row.githubIssueUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));

  return (
    <BugReportsClient
      rows={clientRows}
      initialStatus={statusFilter ?? 'ALL'}
      githubConfigured={isGitHubBugReportConfigured()}
    />
  );
}

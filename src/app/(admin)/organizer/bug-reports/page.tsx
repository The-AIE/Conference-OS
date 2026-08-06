/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import {
  classifyBugReportSource,
  isBugReportSourceFilter,
  isBugReportStatus,
  isGitHubBugReportConfigured,
  type BugReportSourceFilter,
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
    source?: string | string[];
    page?: string | string[];
  }>;
}

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

const BUG_REPORT_PAGE_SIZE = 50;

export default async function BugReportsTriagePage({ searchParams }: PageProps) {
  await requireAdmin();
  const params = await searchParams;
  const statusRaw = first(params?.status).toUpperCase();
  const statusFilter: BugReportStatus | undefined = isBugReportStatus(statusRaw)
    ? statusRaw
    : undefined;
  const sourceRaw = first(params?.source).toUpperCase();
  const sourceFilter: BugReportSourceFilter = isBugReportSourceFilter(sourceRaw)
    ? sourceRaw
    : 'ALL';
  const pageRaw = Number.parseInt(first(params?.page), 10);
  const page = Number.isSafeInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const where = statusFilter ? { status: statusFilter } : undefined;

  let total: number;
  let rows: Awaited<ReturnType<typeof prisma.bugReport.findMany>>;

  if (sourceFilter === 'ALL') {
    [total, rows] = await Promise.all([
      prisma.bugReport.count({ where }),
      prisma.bugReport.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: BUG_REPORT_PAGE_SIZE,
        skip: (page - 1) * BUG_REPORT_PAGE_SIZE,
      }),
    ]);
  } else {
    // Source is derived from pageContext, not a DB column, so filter the
    // full status-filtered set in memory before paginating (#1073 review).
    const all = await prisma.bugReport.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    const matching = all.filter(
      (row) =>
        classifyBugReportSource({
          pageContext: row.pageContext,
          title: row.title,
          description: row.description,
        }) === sourceFilter
    );
    total = matching.length;
    rows = matching.slice(
      (page - 1) * BUG_REPORT_PAGE_SIZE,
      page * BUG_REPORT_PAGE_SIZE
    );
  }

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
      initialSource={sourceFilter}
      githubConfigured={isGitHubBugReportConfigured()}
      page={page}
      pageSize={BUG_REPORT_PAGE_SIZE}
      total={total}
    />
  );
}

'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { Prisma } from '@prisma/client';
import { getCurrentUser, isClerkConfigured, requireAdmin } from '@/lib/auth';
import {
  bugReportsToCsv,
  bugReportsToJson,
  createGitHubIssueFromBugReport,
  isBugReportStatus,
  isGitHubBugReportConfigured,
  normalizeCreateBugReportInput,
  type BugReportStatus,
  type CreateBugReportInput,
} from '@/lib/bug-reports';
import { prisma } from '@/lib/db';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';
import { InputSecurityError } from '@/lib/input-security';

const TRIAGE_PATH = '/organizer/bug-reports';

export type SubmitBugReportResult =
  | { success: true; id: string }
  | { success: false; error: string };

export type UpdateBugReportStatusResult =
  | { success: true; id: string; status: BugReportStatus }
  | { success: false; error: string };

export type ExportBugReportsResult =
  | {
      success: true;
      csv: string;
      json: string;
      count: number;
      filenameBase: string;
    }
  | { success: false; error: string };

export type SendToGitHubResult =
  | { success: true; githubIssueUrl: string; skipped?: false }
  | {
      success: false;
      error: string;
      skipped?: boolean;
      reason?: 'unconfigured' | 'api_error';
    };

async function isDemoSessionActive(): Promise<boolean> {
  try {
    // Same pairing as the banner: cookie + Event.demoMode (#1210 / #387).
    const session = await readDemoSessionCookies();
    return session.active;
  } catch {
    return false;
  }
}

/**
 * Anyone who can open the widget may submit: demo-session visitors or
 * signed-in users. Fail closed when neither is present.
 */
async function assertCanSubmitBugReport(): Promise<{
  clerkId: string | null;
}> {
  const demo = await isDemoSessionActive();
  if (demo) {
    const user = await getCurrentUser();
    return { clerkId: user?.id ?? null };
  }

  if (!isClerkConfigured) {
    throw new Error('Sign in or use demo mode to report a bug.');
  }

  const user = await getCurrentUser();
  if (!user) {
    throw new Error('Sign in or use demo mode to report a bug.');
  }
  return { clerkId: user.id };
}

export async function submitBugReportAction(
  raw: CreateBugReportInput
): Promise<SubmitBugReportResult> {
  try {
    const { clerkId } = await assertCanSubmitBugReport();
    const current = await getCurrentUser();

    const normalized = normalizeCreateBugReportInput({
      ...raw,
      // Prefer server-known Clerk id over client-supplied.
      reporterClerkId: clerkId ?? raw.reporterClerkId ?? null,
      reporterName:
        raw.reporterName ??
        ([current?.firstName, current?.lastName].filter(Boolean).join(' ') ||
          null),
      reporterEmail: raw.reporterEmail ?? current?.email ?? null,
    });

    const created = await prisma.bugReport.create({
      data: {
        title: normalized.title,
        description: normalized.description,
        pageUrl: normalized.pageUrl,
        pageContext:
          normalized.pageContext === null
            ? Prisma.JsonNull
            : (normalized.pageContext as Prisma.InputJsonValue),
        screenshotUrl: normalized.screenshotUrl,
        reporterName: normalized.reporterName,
        reporterEmail: normalized.reporterEmail,
        reporterClerkId: normalized.reporterClerkId,
        eventId: normalized.eventId,
        status: normalized.status,
        type: normalized.type,
        severity: normalized.severity,
      },
      select: { id: true },
    });

    revalidatePath(TRIAGE_PATH);
    return { success: true, id: created.id };
  } catch (err) {
    if (err instanceof InputSecurityError) {
      return { success: false, error: err.message };
    }
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to submit report.',
    };
  }
}

export async function updateBugReportStatusAction(
  id: string,
  status: string
): Promise<UpdateBugReportStatusResult> {
  try {
    await requireAdmin();
    if (!id || typeof id !== 'string') {
      return { success: false, error: 'Report id is required.' };
    }
    if (!isBugReportStatus(status)) {
      return {
        success: false,
        error: 'Status must be OPEN, TRIAGED, or CLOSED.',
      };
    }

    const updated = await prisma.bugReport.update({
      where: { id },
      data: { status },
      select: { id: true, status: true },
    });

    revalidatePath(TRIAGE_PATH);
    return {
      success: true,
      id: updated.id,
      status: updated.status as BugReportStatus,
    };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : 'Failed to update report status.',
    };
  }
}

export async function exportBugReportsAction(
  statusFilter?: string | null
): Promise<ExportBugReportsResult> {
  try {
    await requireAdmin();
    const where =
      statusFilter && isBugReportStatus(statusFilter)
        ? { status: statusFilter }
        : {};

    const rows = await prisma.bugReport.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 5_000,
    });

    const stamp = new Date().toISOString().slice(0, 10);
    const suffix =
      statusFilter && isBugReportStatus(statusFilter)
        ? statusFilter.toLowerCase()
        : 'all';

    return {
      success: true,
      csv: bugReportsToCsv(rows),
      json: bugReportsToJson(rows),
      count: rows.length,
      filenameBase: `bug-reports-${suffix}-${stamp}`,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Export failed.',
    };
  }
}

/** Whether the optional GitHub mirror is configured (admin UI gate). */
export async function getGitHubBugReportEnabledAction(): Promise<boolean> {
  try {
    await requireAdmin();
    return isGitHubBugReportConfigured();
  } catch {
    return false;
  }
}

/**
 * Optional: mirror a BugReport to GitHub Issues. Graceful when unconfigured —
 * never throws; returns skipped/unconfigured without mutating the row.
 */
export async function sendBugReportToGitHubAction(
  id: string
): Promise<SendToGitHubResult> {
  try {
    await requireAdmin();
    if (!id || typeof id !== 'string') {
      return { success: false, error: 'Report id is required.' };
    }

    if (!isGitHubBugReportConfigured()) {
      return {
        success: false,
        error: 'GitHub bug-report integration is not configured.',
        skipped: true,
        reason: 'unconfigured',
      };
    }

    const report = await prisma.bugReport.findUnique({ where: { id } });
    if (!report) {
      return { success: false, error: 'Bug report not found.' };
    }

    if (report.githubIssueUrl) {
      return { success: true, githubIssueUrl: report.githubIssueUrl };
    }

    const result = await createGitHubIssueFromBugReport(report);
    if (!result.ok) {
      return {
        success: false,
        error: result.message,
        skipped: result.reason === 'unconfigured',
        reason: result.reason,
      };
    }

    await prisma.bugReport.update({
      where: { id },
      data: { githubIssueUrl: result.url },
    });
    revalidatePath(TRIAGE_PATH);
    return { success: true, githubIssueUrl: result.url };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to create GitHub issue.',
    };
  }
}

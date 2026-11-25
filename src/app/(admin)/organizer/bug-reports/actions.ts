'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { Prisma } from '@prisma/client';
import {
  getCurrentUser,
  isClerkConfigured,
  resolveClerkAdminRole,
} from '@/lib/auth';
import { requireSiteAdmin } from '@/lib/event-permission';
import {
  BUG_REPORT_UNAUTHORIZED_REASON,
  bugReportsToCsv,
  bugReportsToJson,
  createGitHubIssueFromBugReport,
  isBugReportStatus,
  isGitHubBugReportConfigured,
  isQaWalkthroughContext,
  normalizeCreateBugReportInput,
  type BugReportPageContext,
  type BugReportStatus,
  type CreateBugReportInput,
} from '@/lib/bug-reports';
import { prisma } from '@/lib/db';
import { readDemoSessionCookies } from '@/lib/demo-mode-session-server';
import { InputSecurityError } from '@/lib/input-security';
import { createLogger } from '@/lib/logger';

const TRIAGE_PATH = '/organizer/bug-reports';
const SIGN_IN_OR_DEMO_REQUIRED = 'Sign in or use demo mode to report a bug.';
const GITHUB_MIRROR_TIMEOUT_MS = 10_000;
const log = createLogger('qa-bug-report-mirror');

const fetchGitHubMirror: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(GITHUB_MIRROR_TIMEOUT_MS),
  });

export type SubmitBugReportResult =
  | { success: true; id: string }
  | {
      success: false;
      error: string;
      reason?: typeof BUG_REPORT_UNAUTHORIZED_REASON;
    };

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
 * Signed-in users and demo sessions. Fail closed otherwise.
 * Signed-out visitors use POST /api/public/bug-reports (#2341), which is
 * rate-limited. Do not open this action to anonymous callers — it has no
 * per-IP limit and can mirror admin QA reports to GitHub.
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
    throw new Error(SIGN_IN_OR_DEMO_REQUIRED);
  }

  const user = await getCurrentUser();
  if (!user) {
    throw new Error(SIGN_IN_OR_DEMO_REQUIRED);
  }
  return { clerkId: user.id };
}

/**
 * QA mode's browser cookie is deliberately UI-only and client-writable. It
 * must never authorize publication to GitHub or bulk reads of shared QA
 * findings. Resolve the authenticated server-side role for those operations.
 */
async function canManageQaReports(): Promise<boolean> {
  try {
    const role = await resolveClerkAdminRole();
    return role.status === 'ok' && role.role === 'admin';
  } catch {
    return false;
  }
}

// server-action-guard: public — bug reporter widget on organizer and public pages writes only the caller's new BugReport row. Abuse control: a Clerk session or the server-checked demo-preview cookie (readDemoSessionCookies requires the cookie and Event.demoMode). Anonymous callers are refused before insert and use rate-limited POST /api/public/bug-reports.
export async function submitBugReportAction(
  raw: CreateBugReportInput,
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

    // Admin-authored QA reports (#1302): auto-mirror to GitHub immediately.
    // The QA cookie/context is client-writable UI state, so it cannot grant
    // publication authority. Non-admin reports remain safely persisted in
    // the internal BugReport inbox for normal triage. FEEDBACK -> enhancement;
    // BUG -> bug + needs-verification (unverified click-through report,
    // confirm before treating as an accepted defect). Public bug-reporter
    // widget submissions are untouched — still manually triaged first via
    // sendBugReportToGitHubAction, still label 'feedback'/'bug'. Never lets
    // a GitHub failure fail the submission — the BugReport row already
    // exists and is the source of truth regardless of mirror status.
    if (
      isQaWalkthroughContext(normalized.pageContext) &&
      isGitHubBugReportConfigured() &&
      (await canManageQaReports())
    ) {
      const qaLabels =
        normalized.type === 'FEEDBACK'
          ? ['enhancement']
          : ['bug', 'needs-verification'];
      try {
        const mirrored = await createGitHubIssueFromBugReport(
          {
            id: created.id,
            title: normalized.title,
            description: normalized.description,
            pageUrl: normalized.pageUrl,
            pageContext: normalized.pageContext,
            screenshotUrl: normalized.screenshotUrl,
            reporterName: normalized.reporterName,
            reporterEmail: normalized.reporterEmail,
            reporterClerkId: normalized.reporterClerkId,
            status: normalized.status,
            type: normalized.type,
            severity: normalized.severity,
          },
          { labels: qaLabels, fetchImpl: fetchGitHubMirror },
        );
        if (mirrored.ok) {
          try {
            await prisma.bugReport.update({
              where: { id: created.id },
              data: { githubIssueUrl: mirrored.url },
            });
            revalidatePath(TRIAGE_PATH);
          } catch (error) {
            log.error(
              'Failed to persist QA bug-report GitHub mirror URL',
              error,
              {
                bugReportId: created.id,
              },
            );
          }
        } else {
          log.warn('QA bug-report GitHub mirror failed', {
            bugReportId: created.id,
            reason: mirrored.reason,
          });
        }
      } catch (error) {
        // Swallow — the BugReport row is already created; mirroring is
        // best-effort and never blocks the tester's submission.
        log.error('Unexpected QA bug-report GitHub mirror failure', error, {
          bugReportId: created.id,
        });
      }
    }

    return { success: true, id: created.id };
  } catch (err) {
    if (err instanceof InputSecurityError) {
      return { success: false, error: err.message };
    }
    if (err instanceof Error && err.message === SIGN_IN_OR_DEMO_REQUIRED) {
      return {
        success: false,
        error: err.message,
        reason: BUG_REPORT_UNAUTHORIZED_REASON,
      };
    }
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to submit report.',
    };
  }
}

export async function updateBugReportStatusAction(
  id: string,
  status: string,
): Promise<UpdateBugReportStatusResult> {
  try {
    await requireSiteAdmin();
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
  statusFilter?: string | null,
): Promise<ExportBugReportsResult> {
  try {
    await requireSiteAdmin();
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

export type QaPageFeedbackEntry = {
  id: string;
  title: string;
  type: string;
  status: string;
  reporterName: string | null;
  githubIssueUrl: string | null;
  createdAt: string;
};

/**
 * Existing QA-walkthrough feedback, keyed by pageContext.qaPageKey. Drives
 * the panel's derived green/red status (#1302) and the inline "already
 * reported" list. Titles, reporter names, and issue URLs are shared QA
 * triage data, so this read is admin-only; the client-writable QA cookie is
 * never an authorization signal.
 */
export async function getQaPageFeedbackAction(
  pageKeys: string[],
): Promise<Record<string, QaPageFeedbackEntry[]>> {
  // Same site-admin gate as update/export/GitHub actions in this file.
  // A non-admin gets an empty map and no bug-report read. requireSiteAdmin
  // redirects; catch that and return the empty map this panel already expects.
  try {
    await requireSiteAdmin();
  } catch {
    return {};
  }

  const keys = new Set(
    pageKeys.filter((k) => typeof k === 'string' && k.trim()).slice(0, 500),
  );
  if (keys.size === 0) return {};

  const requestedKeys = [...keys];
  const rows = await prisma.bugReport.findMany({
    where: {
      AND: [
        { pageContext: { path: ['qaWalkthrough'], equals: true } },
        {
          OR: requestedKeys.map((key) => ({
            pageContext: { path: ['qaPageKey'], equals: key },
          })),
        },
      ],
    },
    orderBy: { createdAt: 'desc' },
    take: 2_000,
    select: {
      id: true,
      title: true,
      type: true,
      status: true,
      reporterName: true,
      githubIssueUrl: true,
      createdAt: true,
      pageContext: true,
    },
  });

  const out: Record<string, QaPageFeedbackEntry[]> = {};
  for (const row of rows) {
    const ctx = row.pageContext as BugReportPageContext | null;
    const key = ctx?.qaPageKey;
    if (!key || !keys.has(key)) continue;
    (out[key] ??= []).push({
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
      reporterName: row.reporterName,
      githubIssueUrl: row.githubIssueUrl,
      createdAt: row.createdAt.toISOString(),
    });
  }
  return out;
}

/** Whether the optional GitHub mirror is configured (admin UI gate). */
export async function getGitHubBugReportEnabledAction(): Promise<boolean> {
  try {
    await requireSiteAdmin();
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
  id: string,
): Promise<SendToGitHubResult> {
  try {
    await requireSiteAdmin();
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
        err instanceof Error ? err.message : 'Failed to create GitHub issue.',
    };
  }
}

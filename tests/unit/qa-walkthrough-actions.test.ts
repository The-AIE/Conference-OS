/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  create,
  createGitHubIssueFromBugReport,
  findMany,
  getCurrentUser,
  isGitHubBugReportConfigured,
  resolveClerkAdminRole,
  update,
} = vi.hoisted(() => ({
    create: vi.fn(),
    createGitHubIssueFromBugReport: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    getCurrentUser: vi.fn(),
    isGitHubBugReportConfigured: vi.fn(),
    resolveClerkAdminRole: vi.fn(),
  }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  getCurrentUser,
  isClerkConfigured: true,
  requireAdmin: vi.fn(),
  resolveClerkAdminRole,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    bugReport: {
      create,
      findMany,
      update,
    },
  },
}));
vi.mock('@/lib/demo-mode-session-server', () => ({
  readDemoSessionCookies: vi.fn().mockResolvedValue({ active: true }),
}));
vi.mock('@/lib/bug-reports', async () => ({
  ...(await vi.importActual('@/lib/bug-reports')),
  createGitHubIssueFromBugReport,
  isGitHubBugReportConfigured,
}));

import {
  getQaPageFeedbackAction,
  submitBugReportAction,
} from '@/app/(admin)/organizer/bug-reports/actions';

describe('QA walkthrough feedback lookup (#1302)', () => {
  beforeEach(() => {
    create.mockReset();
    createGitHubIssueFromBugReport.mockReset();
    findMany.mockReset();
    update.mockReset();
    getCurrentUser.mockReset();
    getCurrentUser.mockResolvedValue(null);
    isGitHubBugReportConfigured.mockReset();
    isGitHubBugReportConfigured.mockReturnValue(true);
    resolveClerkAdminRole.mockReset();
    resolveClerkAdminRole.mockResolvedValue({
      status: 'ok',
      userId: 'admin-1',
      role: 'admin',
    });
  });

  it('filters requested page keys in the database and omits reporter email', async () => {
    findMany.mockResolvedValue([
      {
        id: 'report-1',
        title: 'Broken CTA',
        type: 'BUG',
        status: 'OPEN',
        reporterName: null,
        githubIssueUrl: null,
        createdAt: new Date('2026-08-12T00:00:00.000Z'),
        pageContext: {
          qaWalkthrough: true,
          qaPageKey: 'events.landing',
        },
      },
    ]);

    const result = await getQaPageFeedbackAction(['events.landing']);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { pageContext: { path: ['qaWalkthrough'], equals: true } },
            {
              OR: [
                {
                  pageContext: {
                    path: ['qaPageKey'],
                    equals: 'events.landing',
                  },
                },
              ],
            },
          ],
        },
        take: 2_000,
        select: expect.not.objectContaining({ reporterEmail: true }),
      }),
    );
    expect(result['events.landing']).toEqual([
      expect.not.objectContaining({ reporterEmail: expect.anything() }),
    ]);
  });

  it('does not expose shared QA findings to a non-admin', async () => {
    resolveClerkAdminRole.mockResolvedValue({
      status: 'ok',
      userId: 'attendee-1',
      role: 'attendee',
    });

    await expect(getQaPageFeedbackAction(['events.landing'])).resolves.toEqual(
      {},
    );
    expect(findMany).not.toHaveBeenCalled();
  });

  it('mirrors admin QA reports with type-specific labels', async () => {
    create.mockResolvedValue({ id: 'report-2' });
    update.mockResolvedValue({ id: 'report-2' });
    createGitHubIssueFromBugReport.mockResolvedValue({
      ok: true,
      url: 'https://github.com/The-AIE/conference-os/issues/2000',
    });

    await expect(
      submitBugReportAction({
        title: 'Directory is broken',
        description: 'The attendee directory fails to load.',
        type: 'BUG',
        pageContext: {
          qaWalkthrough: true,
          qaPageKey: 'events.directory',
        },
      }),
    ).resolves.toEqual({ success: true, id: 'report-2' });

    expect(createGitHubIssueFromBugReport).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'report-2', type: 'BUG' }),
      expect.objectContaining({
        labels: ['bug', 'needs-verification'],
        fetchImpl: expect.any(Function),
      }),
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'report-2' },
      data: {
        githubIssueUrl: 'https://github.com/The-AIE/conference-os/issues/2000',
      },
    });

    create.mockResolvedValue({ id: 'report-3' });
    createGitHubIssueFromBugReport.mockResolvedValue({
      ok: false,
      reason: 'api_error',
      message: 'GitHub unavailable',
    });
    await expect(
      submitBugReportAction({
        title: 'Add another directory filter',
        description: 'A company filter would help attendees.',
        type: 'FEEDBACK',
        pageContext: {
          qaWalkthrough: true,
          qaPageKey: 'events.directory',
        },
      }),
    ).resolves.toEqual({ success: true, id: 'report-3' });
    expect(createGitHubIssueFromBugReport).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'report-3', type: 'FEEDBACK' }),
      expect.objectContaining({ labels: ['enhancement'] }),
    );
  });

  it('persists but does not mirror non-admin QA reports', async () => {
    resolveClerkAdminRole.mockResolvedValue({
      status: 'ok',
      userId: 'attendee-1',
      role: 'attendee',
    });
    create.mockResolvedValue({ id: 'report-4' });

    await expect(
      submitBugReportAction({
        title: 'Possible issue',
        description: 'This should wait for internal triage.',
        pageContext: {
          qaWalkthrough: true,
          qaPageKey: 'events.landing',
        },
      }),
    ).resolves.toEqual({ success: true, id: 'report-4' });
    expect(create).toHaveBeenCalled();
    expect(createGitHubIssueFromBugReport).not.toHaveBeenCalled();
  });
});

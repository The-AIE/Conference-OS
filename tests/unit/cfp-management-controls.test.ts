/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  averageOverallScore,
  buildCfpSubmissionsCsv,
  CfpSubmissionDetail,
  default as CfpManagementClient,
  type CfpSubmissionWithScores,
} from '../../src/app/(admin)/organizer/events/[slug]/cfp/cfp-management-client';
import {
  bulkUpdateCfpSubmissionStatus,
  updateCfpSubmissionStatus,
} from '../../src/app/(public)/events/[eventSlug]/cfp/actions';
import {
  DEFAULT_REVIEW_SCORES,
  hydrateReviewForm,
  type CfpSubmissionForReview,
} from '../../src/app/(admin)/organizer/events/[slug]/cfp/review/review-content';
import { DEFAULT_CFP_COMMUNICATION_SETTINGS } from '../../src/lib/cfp-templates';
import { toast } from 'sonner';
import { render, screen, within } from '../helpers/component-render';

const CLIENT_PATH =
  'src/app/(admin)/organizer/events/[slug]/cfp/cfp-management-client.tsx';
const PAGE_PATH = 'src/app/(admin)/organizer/events/[slug]/cfp/page.tsx';
const REVIEW_PAGE_PATH =
  'src/app/(admin)/organizer/events/[slug]/cfp/review/page.tsx';
const REVIEW_CONTENT_PATH =
  'src/app/(admin)/organizer/events/[slug]/cfp/review/review-content.tsx';
const ACTIONS_PATH = 'src/app/(public)/events/[eventSlug]/cfp/actions.ts';

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => createElement('a', { href }, children),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/app/(public)/events/[eventSlug]/cfp/actions', () => ({
  addCfpSubmissionNote: vi.fn(),
  saveCfpCommunicationSettings: vi.fn(),
  updateCfpSubmissionStatus: vi.fn(),
  bulkUpdateCfpSubmissionStatus: vi.fn(),
  scoreCfpSubmission: vi.fn(),
  clearCfpRecusal: vi.fn(),
  recuseCfpSubmission: vi.fn(),
}));

function sampleSubmission(
  overrides: Partial<CfpSubmissionWithScores> = {}
): CfpSubmissionWithScores {
  return {
    id: 'sub_1',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: 'grace@example.com',
    bio: 'Admiral of the Navy and COBOL pioneer.',
    organization: 'US Navy',
    jobTitle: 'Rear Admiral',
    linkedinUrl: 'https://linkedin.com/in/ghopper',
    xHandle: 'ghopper',
    websiteUrl: 'https://example.com',
    talkTitle: 'Compilers for Humans',
    talkAbstract:
      'How high-level languages free operators from machine code toil.',
    talkFormat: 'SESSION',
    talkLevel: 'INTERMEDIATE',
    trackPreference: 'Engineering',
    speakerNotes: 'Prefer a whiteboard.',
    travelNeeds: true,
    travelDetails: 'From DC',
    avNeeds: 'HDMI',
    shirtSize: 'M',
    status: 'SUBMITTED',
    createdAt: new Date('2026-03-01T12:00:00.000Z'),
    scores: [{ id: 'sc1', relevance: 4, clarity: 5, speakerCred: 5, overall: 5 }],
    ...overrides,
  };
}

function renderManagement(readOnly = false) {
  return render(
    createElement(CfpManagementClient, {
      slug: 'test-event',
      eventId: 'event_1',
      submissions: [sampleSubmission()],
      reviewers: [],
      communicationSettings: DEFAULT_CFP_COMMUNICATION_SETTINGS,
      readOnly,
    })
  );
}

describe('averageOverallScore', () => {
  it('returns null without scores and averages populated scores', () => {
    expect(averageOverallScore([])).toBeNull();
    expect(
      averageOverallScore([
        { id: 'score_1', relevance: 3, clarity: 3, speakerCred: 3, overall: 2 },
        { id: 'score_2', relevance: 4, clarity: 4, speakerCred: 4, overall: 5 },
      ])
    ).toBe(3.5);
  });
});

describe('buildCfpSubmissionsCsv', () => {
  it('includes abstract and speaker fields with a header row', () => {
    const csv = buildCfpSubmissionsCsv([sampleSubmission()]);
    expect(csv).toContain('Abstract');
    expect(csv).toContain('Talk Title');
    expect(csv).toContain('Compilers for Humans');
    expect(csv).toContain(
      'How high-level languages free operators from machine code toil.'
    );
    expect(csv).toContain('grace@example.com');
  });

  it('escapes commas and quotes in abstract text', () => {
    const csv = buildCfpSubmissionsCsv([
      sampleSubmission({
        talkAbstract: 'Hello, "world"',
      }),
    ]);
    expect(csv).toContain('"Hello, ""world"""');
  });
});

describe('CfpSubmissionDetail', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders abstract, bio, and key proposal fields', async () => {
    const submission = sampleSubmission({
      videoUrl: 'https://youtube.com/watch?v=demo',
      slidesUrl: 'https://slides.example/talk',
    });

    await act(async () => {
      root.render(createElement(CfpSubmissionDetail, { submission }));
    });

    const detail = container.querySelector('[data-testid="cfp-detail-sub_1"]');
    expect(detail).not.toBeNull();
    const text = container.textContent || '';

    expect(text).toContain('Abstract');
    expect(text).toContain(submission.talkAbstract);
    expect(text).toContain('Bio');
    expect(text).toContain(submission.bio);
    expect(text).toContain(submission.talkTitle);
    expect(text).toContain('From DC');
    expect(text).toContain('Past talk recording');
    expect(text).toContain('https://youtube.com/watch?v=demo');
    expect(text).toContain('Past slides');
  });

  it('shows aggregate avg overall, reviewer count, and individual review notes', async () => {
    const submission = sampleSubmission({
      scores: [
        {
          id: 'sc1',
          reviewerClerkId: 'user_a',
          relevance: 4,
          clarity: 5,
          speakerCred: 5,
          overall: 5,
          notes: 'Excellent abstract',
        },
        {
          id: 'sc2',
          reviewerClerkId: 'user_b',
          relevance: 3,
          clarity: 3,
          speakerCred: 4,
          overall: 3,
          notes: 'Needs tighter scope',
        },
      ],
    });

    await act(async () => {
      root.render(createElement(CfpSubmissionDetail, { submission }));
    });

    expect(averageOverallScore(submission.scores)).toBe(4);
    const text = container.textContent || '';
    expect(text).toContain('Avg overall');
    expect(text).toContain('4.0');
    expect(text).toContain('2 reviewers');
    expect(text).toContain('Excellent abstract');
    expect(text).toContain('Needs tighter scope');
    expect(
      container.querySelector('[data-testid="cfp-score-aggregate-sub_1"]')
    ).not.toBeNull();
  });

  it('renders persistent organizer notes with author, stage, and timestamp', async () => {
    const submission = sampleSubmission({
      organizerNotes: [
        {
          id: 'note_1',
          authorClerkId: 'admin_1',
          authorName: 'Grace Hopper',
          stage: 'UNDER_REVIEW',
          body: 'Strong fit for this track.',
          createdAt: '2026-08-30T12:00:00.000Z',
        },
      ],
    });

    await act(async () => {
      root.render(createElement(CfpSubmissionDetail, { submission }));
    });

    const text = container.textContent || '';
    expect(text).toContain('Organizer notes');
    expect(text).toContain('Grace Hopper');
    expect(text).toContain('UNDER REVIEW');
    expect(text).toContain('Strong fit for this track.');
  });
});

describe('CfpManagementClient mutation controls', () => {
  beforeEach(() => {
    vi.mocked(updateCfpSubmissionStatus).mockReset();
    vi.mocked(bulkUpdateCfpSubmissionStatus).mockReset();
  });

  it.each(['unknown', 'refused', 'accepted but unrecorded'])('preserves the single %s delivery result in the banner and toast', async outcome => {
    const emailError = outcome === 'refused' ? 'Email delivery failed'
      : 'Email delivery outcome unknown. Check delivery before taking manual action.';
    vi.mocked(updateCfpSubmissionStatus).mockResolvedValue({
      success: true, emailSent: outcome === 'accepted but unrecorded', emailError,
      emailApplicable: true, emailAlreadySent: undefined,
      data: { id: 'sub_1', eventId: 'event_1', firstName: 'Grace', lastName: 'Hopper',
        email: 'grace@example.com', talkTitle: 'Compilers for Humans', talkFormat: 'SESSION',
        talkLevel: 'INTERMEDIATE', status: 'ACCEPTED', updatedAt: new Date() },
    });
    renderManagement();
    fireEvent.click(screen.getByRole('button', { name: 'SUBMITTED' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'ACCEPTED' }));
    const message = `Status updated to ACCEPTED. ${emailError}`;
    await waitFor(() => expect(screen.getByText(message)).not.toBeNull());
    expect(toast.error).toHaveBeenLastCalledWith(message);
    expect(screen.getByRole('button', { name: 'ACCEPTED' })).not.toBeNull();
  });

  it.each(['unknown', 'refused', 'accepted but unrecorded'])('preserves the bulk %s delivery result in the banner and toast', async outcome => {
    const error = outcome === 'refused' ? undefined
      : 'Email delivery outcome unknown. Check delivery before taking manual action.';
    vi.mocked(bulkUpdateCfpSubmissionStatus).mockResolvedValue({
      success: true, updatedCount: 1, emailFailedCount: 1, error,
    });
    renderManagement();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Grace Hopper' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Bulk status' }), { target: { value: 'ACCEPTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply status' }));
    const message = `Updated 1 submission to ACCEPTED. ${error ?? '1 applicant email could not be sent; retry the same status after email delivery recovers.'}`;
    await waitFor(() => expect(screen.getByText(message)).not.toBeNull());
    expect(toast.error).toHaveBeenLastCalledWith(message);
    expect(screen.getByRole('button', { name: 'ACCEPTED' })).not.toBeNull();
  });

  it('leaves no enabled status mutation control in read-only mode', () => {
    renderManagement(true);

    const statusTrigger = screen.getByRole('button', { name: 'SUBMITTED' });
    expect((statusTrigger as HTMLButtonElement).disabled).toBe(true);
    expect(statusTrigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(statusTrigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(statusTrigger);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Grace Hopper' })
    );
    const bulkControls = screen.getByTestId('cfp-bulk-actions');
    expect(
      within(bulkControls).queryByRole('combobox', { name: 'Bulk status' })
    ).toBeNull();
    expect(
      within(bulkControls).queryByRole('button', { name: 'Apply status' })
    ).toBeNull();
    expect(
      within(bulkControls).getByRole('button', { name: 'Export selected' })
    ).not.toBeNull();

    expect(updateCfpSubmissionStatus).not.toHaveBeenCalled();
    expect(bulkUpdateCfpSubmissionStatus).not.toHaveBeenCalled();
  });

  it('preserves editable row menu semantics and pending-state disabling', async () => {
    let releaseStatus!: () => void;
    vi.mocked(updateCfpSubmissionStatus).mockReturnValue(
      new Promise<Awaited<ReturnType<typeof updateCfpSubmissionStatus>>>((resolve) => {
        releaseStatus = () => resolve({ success: false, error: 'Test completion' });
      })
    );
    renderManagement();

    const statusTrigger = screen.getByRole('button', { name: 'SUBMITTED' });
    expect((statusTrigger as HTMLButtonElement).disabled).toBe(false);
    expect(statusTrigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(statusTrigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(statusTrigger);
    expect(statusTrigger.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(8);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'ACCEPTED' }));

    expect(updateCfpSubmissionStatus).toHaveBeenCalledWith('sub_1', 'ACCEPTED');
    expect(
      (screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    releaseStatus();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'SUBMITTED' })).not.toBeNull();
    });
  });

  it('preserves editable bulk status behavior and disables bulk controls while pending', async () => {
    let resolveBulk!: (value: { success: true; updatedCount: number }) => void;
    vi.mocked(bulkUpdateCfpSubmissionStatus).mockReturnValue(
      new Promise((resolve) => {
        resolveBulk = resolve;
      })
    );
    renderManagement();

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select Grace Hopper' })
    );
    const bulkControls = screen.getByTestId('cfp-bulk-actions');
    const statusSelect = within(bulkControls).getByRole('combobox', {
      name: 'Bulk status',
    });
    const apply = within(bulkControls).getByRole('button', {
      name: 'Apply status',
    });
    expect((statusSelect as HTMLSelectElement).disabled).toBe(false);
    expect((apply as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(statusSelect, { target: { value: 'WAITLISTED' } });
    fireEvent.click(apply);

    expect(bulkUpdateCfpSubmissionStatus).toHaveBeenCalledWith(
      ['sub_1'],
      'WAITLISTED'
    );
    expect((statusSelect as HTMLSelectElement).disabled).toBe(true);
    expect(
      (within(bulkControls).getByRole('button', {
        name: 'Updating…',
      }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(
      (within(bulkControls).getByRole('button', {
        name: 'Export selected',
      }) as HTMLButtonElement).disabled
    ).toBe(true);

    resolveBulk({ success: true, updatedCount: 1 });
    await waitFor(() => {
      expect(screen.queryByTestId('cfp-bulk-actions')).toBeNull();
      expect(screen.getByRole('button', { name: 'WAITLISTED' })).not.toBeNull();
    });
  });
});

describe('hydrateReviewForm', () => {
  it('returns defaults when the reviewer has no saved score', () => {
    const sub: CfpSubmissionForReview = {
      id: 's1',
      talkTitle: 'Talk',
      talkAbstract: 'Abs',
      talkFormat: 'SESSION',
      talkLevel: 'BEGINNER',
      createdAt: '2026-01-01T00:00:00.000Z',
      scores: [],
    };
    const result = hydrateReviewForm(sub);
    expect(result.hasExisting).toBe(false);
    expect(result.scores).toEqual({ ...DEFAULT_REVIEW_SCORES });
    expect(result.notes).toBe('');
  });

  it('hydrates the current reviewer saved scores and notes', () => {
    const sub: CfpSubmissionForReview = {
      id: 's1',
      talkTitle: 'Talk',
      talkAbstract: 'Abs',
      talkFormat: 'SESSION',
      talkLevel: 'BEGINNER',
      createdAt: '2026-01-01T00:00:00.000Z',
      scores: [
        {
          id: 'sc1',
          relevance: 5,
          clarity: 4,
          speakerCred: 2,
          overall: 4,
          notes: 'Strong abstract',
        },
      ],
    };
    const result = hydrateReviewForm(sub);
    expect(result.hasExisting).toBe(true);
    expect(result.scores).toEqual({
      relevance: 5,
      clarity: 4,
      speakerCred: 2,
      overall: 4,
    });
    expect(result.notes).toBe('Strong abstract');
  });
});

describe('CFP control wiring (source contracts)', () => {
  const root = process.cwd();

  it('management client wires export, bulk actions, click status menu, and details', () => {
    const source = readFileSync(join(root, CLIENT_PATH), 'utf8');
    expect(source).toContain('buildCfpSubmissionsCsv');
    expect(source).toContain('handleExport');
    expect(source).toContain('bulkUpdateCfpSubmissionStatus');
    expect(source).toContain('cfp-bulk-actions');
    expect(source).toContain('openStatusMenuId');
    expect(source).toContain('aria-expanded');
    expect(source).toContain('aria-haspopup');
    expect(source).not.toContain('group-hover:block');
    expect(source).toContain('CfpSubmissionDetail');
    expect(source).toContain('toast.error');
    expect(source).toContain('savingIds');
    // #24 side-by-side compare
    expect(source).toContain('cfp-compare-open');
    expect(source).toContain('cfp-compare-panel');
    expect(source).toContain('compareMode');
    expect(source).toContain('Past talk recording');
    expect(source.match(/function averageOverallScore/g)).toHaveLength(1);
    expect(source).not.toContain('getAverageScore');
  });

  it('CFP page loads abstract, detail fields, scores with notes, and reviewers', () => {
    const source = readFileSync(join(root, PAGE_PATH), 'utf8');
    expect(source).toContain('talkAbstract: true');
    expect(source).toContain('bio: true');
    expect(source).toContain('speakerNotes: true');
    expect(source).toContain('reviewerClerkId: true');
    expect(source).toContain('notes: true');
    expect(source).toContain('cfpReviewer.findMany');
    expect(source).toContain('videoUrl: true');
    expect(source).toContain('slidesUrl: true');
    expect(source).toContain('organizerNotes');
    expect(source).toContain('cfpCommunicationSettings.findUnique');
  });

  it('management client mounts Reviewers section', () => {
    const source = readFileSync(join(root, CLIENT_PATH), 'utf8');
    expect(source).toContain('ReviewersSection');
    expect(source).toContain('cfp-score-aggregate');
    expect(source).toContain('CfpCommunicationSettings');
    expect(source).toContain('cfp-organizer-notes');
    expect(source).toContain('emailFailedCount');
  });

  it('review page filters scores to the current reviewer', () => {
    const source = readFileSync(join(root, REVIEW_PAGE_PATH), 'utf8');
    expect(source).toContain('reviewerClerkId: reviewerId');
    expect(source).toContain("where: { reviewerClerkId: reviewerId }");
  });

  it('review content hydrates scores and updates local reviewed state after save', () => {
    const source = readFileSync(join(root, REVIEW_CONTENT_PATH), 'utf8');
    expect(source).toContain('hydrateReviewForm');
    expect(source).toContain('setLocalSubmissions');
    expect(source).toContain('scores: [nextScore]');
    // Must not hard-reset to 3 on prev/next without hydration
    expect(source).not.toMatch(
      /setScores\(\{\s*relevance:\s*3,\s*clarity:\s*3/
    );
  });

  it('actions expose bulk status update and keep status changes requireAdmin', () => {
    const source = readFileSync(join(root, ACTIONS_PATH), 'utf8');
    expect(source).toContain('export async function bulkUpdateCfpSubmissionStatus');
    expect(source).toContain('Invalid status');
    expect(source).toContain('export async function updateCfpSubmissionStatus');
    // Status mutations must stay admin-gated; scoring uses event access helper.
    expect(source).toMatch(
      /updateCfpSubmissionStatus[\s\S]*?requireAdmin\(\)/
    );
    expect(source).toContain('getEventCfpReviewerAccess');
  });
});

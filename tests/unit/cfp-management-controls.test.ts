/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  averageOverallScore,
  buildCfpSubmissionsCsv,
  CfpSubmissionDetail,
  type CfpSubmissionWithScores,
} from '../../src/app/(admin)/organizer/events/[slug]/cfp/cfp-management-client';
import {
  DEFAULT_REVIEW_SCORES,
  hydrateReviewForm,
  type CfpSubmissionForReview,
} from '../../src/app/(admin)/organizer/events/[slug]/cfp/review/review-content';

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

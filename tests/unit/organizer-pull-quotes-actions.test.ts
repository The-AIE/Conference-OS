/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * SEAM-ONLY — src/app/(admin)/organizer/events/[slug]/pull-quotes/actions.ts
 * This file tests extractSessionPullQuotes only. It does not exercise
 * updateSessionPullQuote, createManualPullQuote, or deleteSessionPullQuote.
 * No $transaction. extract deleteMany+createMany are sequential, not atomic.
 * extractSessionPullQuotes: requireAdmin; zod→Invalid input; Event not found
 * throw; session findFirst where id+eventId else Session not found for this
 * event; no transcript; 0 candidates; deleteMany CANDIDATE; createMany
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
  quoteDeleteMany: vi.fn(),
  quoteCount: vi.fn(),
  quoteCreateMany: vi.fn(),
  extractCandidates: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/pull-quotes-server', () => ({
  extractPullQuoteCandidates: mocks.extractCandidates,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    session: { findFirst: mocks.sessionFindFirst },
    sessionPullQuote: {
      deleteMany: mocks.quoteDeleteMany,
      count: mocks.quoteCount,
      createMany: mocks.quoteCreateMany,
    },
  },
}));

import { extractSessionPullQuotes } from '@/app/(admin)/organizer/events/[slug]/pull-quotes/actions';

const TRANSCRIPT =
  'We must treat model evaluation as a product surface, not a research afterthought.';
const CANDIDATE = {
  quoteText: TRANSCRIPT,
  speakerName: 'Ada',
  source: 'HEURISTIC',
  sourceExcerpt: TRANSCRIPT.slice(0, 40),
};
const SESSIONS = [
  { id: 'sess-1', eventId: 'event-1', title: 'Keynote', speakerName: 'Ada', description: null, recordingUrl: null },
  { id: 'sess-foreign', eventId: 'event-other', title: 'Other', speakerName: 'Eve', description: null, recordingUrl: null },
];
function matchSession(where: Record<string, unknown>) {
  return SESSIONS.find((row) => Object.entries(where).every(([k, v]) => (row as Record<string, unknown>)[k] === v)) ?? null;
}

describe('extractSessionPullQuotes', () => {
  const created: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    created.length = 0;
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-1', slug: 'jam' });
    mocks.sessionFindFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => matchSession(where)
    );
    mocks.quoteCount.mockResolvedValue(0);
    mocks.quoteDeleteMany.mockResolvedValue({ count: 0 });
    mocks.extractCandidates.mockResolvedValue({
      candidates: [CANDIDATE],
      usedAi: false,
    });
    mocks.quoteCreateMany.mockImplementation(
      async ({ data }: { data: Array<Record<string, unknown>> }) => {
        created.push(...data);
        return { count: data.length };
      }
    );
  });

  it('extractSessionPullQuotes denies when requireAdmin throws', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    await expect(
      extractSessionPullQuotes({
        eventSlug: 'jam',
        sessionId: 'sess-1',
        transcriptText: TRANSCRIPT,
        replaceCandidates: true,
      })
    ).rejects.toThrow('Unauthorized');
    expect(mocks.quoteDeleteMany).not.toHaveBeenCalled();
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });

  it('extractSessionPullQuotes returns Invalid input for empty eventSlug', async () => {
    const result = await extractSessionPullQuotes({
      eventSlug: '', sessionId: 'sess-1', transcriptText: TRANSCRIPT,
    });
    expect(result).toEqual({ ok: false, error: 'Invalid input' });
    expect(mocks.quoteDeleteMany).not.toHaveBeenCalled();
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes throws Event not found without writing', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    await expect(
      extractSessionPullQuotes({ eventSlug: 'missing', sessionId: 'sess-1', transcriptText: TRANSCRIPT })
    ).rejects.toThrow('Event not found');
    expect(mocks.quoteDeleteMany).not.toHaveBeenCalled();
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes returns Session not found for this event', async () => {
    const result = await extractSessionPullQuotes({
      eventSlug: 'jam',
      sessionId: 'sess-foreign',
      transcriptText: TRANSCRIPT,
      replaceCandidates: true,
    });
    expect(result).toEqual({ ok: false, error: 'Session not found for this event' });
    expect(mocks.quoteDeleteMany).not.toHaveBeenCalled();
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes requires transcript text or a long description', async () => {
    const result = await extractSessionPullQuotes({
      eventSlug: 'jam', sessionId: 'sess-1', transcriptText: 'too short',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Paste a session transcript/);
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes returns no quotable lines when extraction is empty', async () => {
    mocks.extractCandidates.mockResolvedValue({ candidates: [], usedAi: false });
    const result = await extractSessionPullQuotes({
      eventSlug: 'jam', sessionId: 'sess-1', transcriptText: TRANSCRIPT,
    });
    expect(result).toEqual({
      ok: false,
      error: 'No quotable lines found. Try a longer transcript or add a manual quote.',
    });
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes creates CANDIDATE rows and returns created count', async () => {
    const result = await extractSessionPullQuotes({
      eventSlug: 'jam',
      sessionId: 'sess-1',
      transcriptText: TRANSCRIPT,
      replaceCandidates: true,
    });
    expect(result).toEqual({
      ok: true,
      created: 1,
      usedAi: false,
      transcriptSource: 'paste',
    });
    expect(mocks.quoteDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: 'sess-1', status: 'CANDIDATE' },
    });
    expect(created).toEqual([
      expect.objectContaining({
        eventId: 'event-1',
        sessionId: 'sess-1',
        quoteText: TRANSCRIPT,
        status: 'CANDIDATE',
        displayOrder: 0,
      }),
    ]);
  });
});

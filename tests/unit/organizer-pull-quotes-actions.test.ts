/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * SEAM-ONLY — src/app/(admin)/organizer/events/[slug]/pull-quotes/actions.ts
 * Happy paths cover extractSessionPullQuotes. Deny paths also cover
 * updateSessionPullQuote, createManualPullQuote, and deleteSessionPullQuote.
 * No $transaction. extract deleteMany+createMany are sequential, not atomic.
 * extractSessionPullQuotes: requireEventPermission; zod→Invalid input; Event not found
 * throw; session findFirst where id+eventId else Session not found for this
 * event; no transcript; 0 candidates; deleteMany CANDIDATE; createMany
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
  quoteDeleteMany: vi.fn(),
  quoteCount: vi.fn(),
  quoteCreateMany: vi.fn(),
  quoteFindFirst: vi.fn(),
  quoteUpdate: vi.fn(),
  quoteCreate: vi.fn(),
  extractCandidates: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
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
      findFirst: mocks.quoteFindFirst,
      update: mocks.quoteUpdate,
      create: mocks.quoteCreate,
    },
  },
}));

import {
  createManualPullQuote,
  deleteSessionPullQuote,
  extractSessionPullQuotes,
  updateSessionPullQuote,
} from '@/app/(admin)/organizer/events/[slug]/pull-quotes/actions';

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
    mocks.quoteFindFirst.mockResolvedValue(null);
    mocks.quoteUpdate.mockResolvedValue({});
    mocks.quoteCreate.mockResolvedValue({ id: 'quote-new' });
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
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.quoteDeleteMany).not.toHaveBeenCalled();
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });

  it('updateSessionPullQuote does not read when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    await expect(
      updateSessionPullQuote({
        eventSlug: 'jam',
        quoteId: 'quote-1',
        quoteText: 'A quote long enough to pass the organizer editor.',
      })
    ).rejects.toThrow('Unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('createManualPullQuote does not write when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    await expect(
      createManualPullQuote({
        eventSlug: 'jam',
        sessionId: 'sess-1',
        quoteText: 'A quote long enough to pass the organizer editor.',
      })
    ).rejects.toThrow('Unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.quoteCreateMany).not.toHaveBeenCalled();
  });

  it('deleteSessionPullQuote does not delete when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    await expect(deleteSessionPullQuote('jam', 'quote-1')).rejects.toThrow('Unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.quoteDeleteMany).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes returns Invalid input for null and does not call the guard', async () => {
    const result = await extractSessionPullQuotes(null as never);
    expect(result).toEqual({ ok: false, error: 'Invalid input' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('extractSessionPullQuotes calls the guard before any database read', async () => {
    await extractSessionPullQuotes({
      eventSlug: 'jam',
      sessionId: 'sess-1',
      transcriptText: TRANSCRIPT,
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]!,
    );
  });

  it('updateSessionPullQuote returns Invalid input for null and does not call the guard', async () => {
    const result = await updateSessionPullQuote(null as never);
    expect(result).toEqual({ ok: false, error: 'Invalid input' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('updateSessionPullQuote calls the guard before any database read', async () => {
    const result = await updateSessionPullQuote({
      eventSlug: 'jam',
      quoteId: 'quote-1',
    });
    expect(result).toEqual({ ok: false, error: 'Quote not found' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]!,
    );
  });

  it('createManualPullQuote returns Invalid input for null and does not call the guard', async () => {
    const result = await createManualPullQuote(null as never);
    expect(result).toEqual({ ok: false, error: 'Invalid input' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.quoteCreate).not.toHaveBeenCalled();
  });

  it('createManualPullQuote calls the guard before any database read', async () => {
    const result = await createManualPullQuote({
      eventSlug: 'jam',
      sessionId: 'sess-1',
      quoteText: 'A quote long enough to pass the organizer editor.',
    });
    expect(result).toEqual({ ok: true, quoteId: 'quote-new' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindUnique.mock.invocationCallOrder[0]!,
    );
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
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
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

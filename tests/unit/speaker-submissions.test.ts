/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { expect, it, vi } from 'vitest';
import { loadSpeakerSubmissions } from '@/lib/speaker-submissions';

const mocks = vi.hoisted(() => ({ query: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/db', () => ({
  prisma: { $queryRaw: mocks.query, cfpSubmission: { findMany: mocks.read } },
}));

it('rechecks ownership when the address or account changes between the two reads', async () => {
  const actor = { id: 'a', email: 'speaker@example.org', verifiedEmails: [] };
  const row = {
    clerkUserId: null, email: actor.email, status: 'UNDER_REVIEW', talkTitle: 'Signals',
    event: { name: 'Forum', cfpOpen: true, demoMode: true },
  };
  mocks.query.mockResolvedValue([{ id: 'changed' }, { id: 'claimed' }, { id: 'match' }]);
  mocks.read.mockResolvedValue([
    { ...row, id: 'changed', email: 'other@example.org' },
    { ...row, id: 'claimed', clerkUserId: 'b' },
    { ...row, id: 'match' },
  ]);
  const { rows, partial } = await loadSpeakerSubmissions(actor);
  expect(partial).toBe(false);
  expect(rows).toMatchObject([
    { id: 'match', editBlockReason: 'Proposals cannot be edited in demo mode.' },
  ]);
});

it('fails closed on email lookup failure and distinguishes a verified empty response', async () => {
  const actor = { id: 'a', email: 'speaker@example.org', verifiedEmails: [] };
  const row = {
    clerkUserId: 'a', email: actor.email, status: 'WITHDRAWN', talkTitle: 'Signals', event: { name: 'Forum' },
  };
  mocks.query.mockRejectedValueOnce(new Error('lookup unavailable')).mockResolvedValueOnce([]);
  mocks.read.mockResolvedValueOnce([
    { ...row, id: 'owned' },
    { ...row, id: 'unclaimed', clerkUserId: null },
    { ...row, id: 'foreign', clerkUserId: 'b' },
  ]).mockResolvedValueOnce([]);
  const { partial, rows } = await loadSpeakerSubmissions(actor);
  expect(partial).toBe(true);
  expect(rows.map(item => item.id)).toEqual(['owned']);
  expect(mocks.read.mock.lastCall![0].where).toEqual({ clerkUserId: actor.id });
  expect(JSON.stringify(mocks.read.mock.lastCall![0])).not.toContain('organizerNotes');
  expect(await loadSpeakerSubmissions(actor)).toEqual({ partial: false, rows: [] });
});

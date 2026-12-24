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
    event: { name: 'Forum', cfpOpen: true, demoMode: true }, _count: { organizerNotes: 0 },
  };
  mocks.query.mockResolvedValue([{ id: 'changed' }, { id: 'claimed' }, { id: 'match' }]);
  mocks.read.mockResolvedValue([
    { ...row, id: 'changed', email: 'other@example.org' },
    { ...row, id: 'claimed', clerkUserId: 'b' },
    { ...row, id: 'match' },
  ]);
  expect(await loadSpeakerSubmissions(actor)).toMatchObject([
    { id: 'match', editBlockReason: 'Proposals cannot be edited in demo mode.' },
  ]);
});

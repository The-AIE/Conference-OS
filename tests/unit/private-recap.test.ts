/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({ event: { findUnique: vi.fn() }, session: { findMany: vi.fn() } }));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('../../src/app/(public)/events/[eventSlug]/recap/RecapClient', () => ({ RecapClient: () => null }));
import RecapPage from '../../src/app/(public)/events/[eventSlug]/recap/page';
it('never serializes an unpublished recap summary into client props (#528)', async () => {
  db.event.findUnique.mockResolvedValue({ id: 'event', slug: 'event', status: 'COMPLETED', scheduleStatus: 'PUBLISHED' });
  db.session.findMany.mockResolvedValue([
    { id: 'draft', recapSummary: 'Unpublished summary', recapPublished: false, reviews: [], pullQuotes: [] },
    { id: 'live', recapSummary: 'Published summary', recapPublished: true, reviews: [], pullQuotes: [] },
  ]);
  const page = await RecapPage({ params: Promise.resolve({ eventSlug: 'event' }), searchParams: Promise.resolve({}) });
  expect(page.props.sessions.map((s: { recapSummary: string | null }) => s.recapSummary)).toEqual([null, 'Published summary']);
  expect(JSON.stringify(page.props)).not.toContain('Unpublished summary');
});

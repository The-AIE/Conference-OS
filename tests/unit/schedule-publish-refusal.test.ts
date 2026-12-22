/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: organizer publish actions return the refusal as data. A thrown
 * server-action message is redacted in production, so the caller must not
 * depend on error.message.
 */
import { expect, it, vi } from 'vitest';
import { PresenterConfirmationRequiredError } from '@/lib/session-publish-guard';

const db = vi.hoisted(() => ({
  transaction: vi.fn(),
  findUnique: vi.fn(async () => ({ isPublished: false, eventId: 'event-1' })),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    session: { findUnique: db.findUnique, findMany: vi.fn(async () => []) },
    event: { findUnique: vi.fn(async () => ({ slug: 'demo' })) },
    $transaction: db.transaction,
  },
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: vi.fn(async () => 'organizer'),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { bulkPublishSessions, togglePublishSession } from '@/app/(admin)/organizer/events/[slug]/schedule/actions';
import { PRESENTER_CONFIRMATION_REQUIRED } from '@/lib/session-publish-guard';

const REFUSAL = { refused: PRESENTER_CONFIRMATION_REQUIRED };

it('returns a presenter-confirmation refusal from toggle and bulk publish without throwing', async () => {
  db.transaction.mockRejectedValue(new PresenterConfirmationRequiredError());
  await expect(togglePublishSession('sess-1')).resolves.toEqual(REFUSAL);
  await expect(bulkPublishSessions(['sess-1'])).resolves.toEqual(REFUSAL);
});

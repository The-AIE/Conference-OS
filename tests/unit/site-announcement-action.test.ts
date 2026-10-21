/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  transaction: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/db', () => ({
  prisma: { $transaction: mocks.transaction, siteAnnouncement: {}, auditLog: {} },
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: mocks.revalidateTag,
  unstable_cache: (fn: unknown) => fn,
}));

import { saveSiteAnnouncement } from '@/app/(admin)/organizer/admin/announcement/actions';
import { EMPTY_SITE_ANNOUNCEMENT } from '@/lib/site-announcement';

beforeEach(() => vi.clearAllMocks());

describe('saveSiteAnnouncement', () => {
  it('authorizes before parsing or touching the database', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(saveSiteAnnouncement({ ...EMPTY_SITE_ANNOUNCEMENT, enabled: true, headline: 'x' })).rejects.toThrow(
      'NEXT_REDIRECT'
    );
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it('returns the validation error and writes nothing for a bad patch', async () => {
    mocks.requireAdmin.mockResolvedValue('user_1');
    const result = await saveSiteAnnouncement({ ...EMPTY_SITE_ANNOUNCEMENT, headline: 'x'.repeat(81) });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('headline') });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

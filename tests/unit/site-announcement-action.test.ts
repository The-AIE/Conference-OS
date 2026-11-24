/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  transaction: vi.fn(),
  auditCreate: vi.fn(),
  upsert: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({
  prisma: { $transaction: mocks.transaction },
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: mocks.revalidateTag,
  unstable_cache: (fn: unknown) => fn,
}));

import { saveSiteAnnouncement } from '@/app/(admin)/organizer/admin/announcement/actions';
import { EMPTY_SITE_ANNOUNCEMENT } from '@/lib/site-announcement';

beforeEach(() => {
  vi.clearAllMocks();
  const tx = {
    siteAnnouncement: { findUnique: async () => null, upsert: mocks.upsert },
    auditLog: { create: mocks.auditCreate },
  };
  mocks.transaction.mockImplementation(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx));
});

describe('saveSiteAnnouncement', () => {
  it('authorizes before any database or cache effect', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(saveSiteAnnouncement({ ...EMPTY_SITE_ANNOUNCEMENT, enabled: true, headline: 'x' })).rejects.toThrow(
      'NEXT_REDIRECT'
    );
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it('returns the parse error and writes nothing for a bad patch', async () => {
    mocks.requireAdmin.mockResolvedValue('user_1');
    const result = await saveSiteAnnouncement({ ...EMPTY_SITE_ANNOUNCEMENT, headline: 'x'.repeat(81) });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('headline') });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('saves, audits as the signed-in admin in the same transaction, and invalidates the cache', async () => {
    mocks.requireAdmin.mockResolvedValue('user_1');
    const result = await saveSiteAnnouncement({
      ...EMPTY_SITE_ANNOUNCEMENT,
      enabled: true,
      headline: 'Example Conf 2027',
    });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(result).toMatchObject({ ok: true, announcement: { enabled: true, headline: 'Example Conf 2027' } });
    expect(mocks.upsert).toHaveBeenCalledOnce();
    expect(mocks.auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorType: 'HUMAN', actorId: 'user_1', action: 'UPDATE_SITE_ANNOUNCEMENT' }),
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith('site-announcement', { expire: 0 });
  });

  it('returns the merged-result error and writes nothing when the strip would be empty', async () => {
    mocks.requireAdmin.mockResolvedValue('user_1');
    const result = await saveSiteAnnouncement({ ...EMPTY_SITE_ANNOUNCEMENT, enabled: true });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('needs a headline') });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });
});

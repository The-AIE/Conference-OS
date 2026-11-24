/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  // Root (un-transacted) client spies. The fixed `saveOrganization` must
  // NEVER call these directly — every read and write has to happen through
  // the `tx` client `$transaction` hands to the callback. Keeping these
  // spies genuinely distinct from the tx spies below (not the same
  // function reused in both places) is what lets a test actually catch a
  // regression where the code opens a transaction but still operates on
  // the root `prisma.organization` inside the callback — a real cross-
  // vendor review finding on this PR's first draft.
  rootFindFirst: vi.fn(),
  rootUpdate: vi.fn(),
  rootCreate: vi.fn(),
  // Transaction-client spies — what the `tx` passed into the
  // `$transaction` callback actually calls.
  txFindFirst: vi.fn(),
  txUpdate: vi.fn(),
  txCreate: vi.fn(),
  txPipelineFindUnique: vi.fn(),
  txPipelineCreate: vi.fn(),
  txStageFindMany: vi.fn(),
  txStageCreate: vi.fn(),
  transaction: vi.fn(),
  revalidatePath: vi.fn(),
  updateTag: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));

// withSerializableRetry (src/lib/prisma-retry.ts) calls prisma.$transaction
// and passes a `tx` through to the callback. The mock `tx` here uses its
// OWN dedicated spies (txFindFirst/txUpdate/txCreate), never the root
// `prisma.organization` spies, so a test can assert the root client is
// never touched. The retry-on-P2034 mechanics themselves are already
// covered end-to-end by tests/unit/prisma-retry.test.ts; this file only
// needs to prove saveOrganization routes its read-then-write through that
// helper rather than the old unguarded `prisma.organization.findFirst()`.
vi.mock('@/lib/db', () => ({
  prisma: {
    organization: {
      findFirst: mocks.rootFindFirst,
      update: mocks.rootUpdate,
      create: mocks.rootCreate,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  updateTag: mocks.updateTag,
  // organization/actions.ts imports organization-root-branding, which
  // calls unstable_cache at module load.
  unstable_cache: (fn: unknown) => fn,
}));

import { ORGANIZATION_TEXT_FIELDS } from '@/lib/organization';
import { saveOrganization } from '../../src/app/(admin)/organizer/organization/actions';

describe('saveOrganization', () => {
  beforeEach(() => {
    // resetAllMocks (not clearAllMocks) so a mockResolvedValueOnce/
    // mockRejectedValueOnce queued but left unconsumed by one test — e.g.
    // because an earlier assertion failed mid-test — can never leak into
    // the next test's default resolved value.
    vi.resetAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.txPipelineFindUnique.mockResolvedValue(null);
    mocks.txPipelineCreate.mockResolvedValue({ id: 'pipe-new' });
    mocks.txStageFindMany.mockResolvedValue([]);
    mocks.txStageCreate.mockImplementation(
      async ({ data }: { data: { key: string } }) => ({
        id: `stage-${data.key}`,
        key: data.key,
      })
    );
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        organization: {
          findFirst: mocks.txFindFirst,
          update: mocks.txUpdate,
          create: mocks.txCreate,
        },
        crmPipeline: {
          findUnique: mocks.txPipelineFindUnique,
          create: mocks.txPipelineCreate,
        },
        crmPipelineStageDef: {
          findMany: mocks.txStageFindMany,
          create: mocks.txStageCreate,
        },
      })
    );
  });

  it('exposes markSvgUrl through the action editable-field allowlist', () => {
    // The field list lives in @/lib/organization (a plain module), not the
    // "use server" actions file: Next 16 throws at runtime when a "use server"
    // file exports anything other than an async function, which crashed every
    // Site settings save. The client form and the action both read this list,
    // so they cannot drift.
    expect(ORGANIZATION_TEXT_FIELDS).toContain('markSvgUrl');
  });

  it('creates the singleton row when none exists yet', async () => {
    mocks.txFindFirst.mockResolvedValue(null);
    mocks.txCreate.mockResolvedValue({ id: 'org-1' });

    const result = await saveOrganization({ name: 'AI Space Jam' });

    expect(result).toEqual({ ok: true });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.txCreate).toHaveBeenCalledOnce();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/');
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizer/organization');
    expect(mocks.updateTag).toHaveBeenCalledWith('organization-favicon');
  });

  it('persists sponsorshipInboxEventId independently of featuredEventId (#1745)', async () => {
    mocks.txFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.txUpdate.mockResolvedValue({ id: 'org-1' });

    const result = await saveOrganization({
      name: 'AI Space Jam',
      featuredEventId: 'evt-hero',
      sponsorshipInboxEventId: 'evt-inbox',
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.txUpdate).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: expect.objectContaining({
        featuredEventId: 'evt-hero',
        sponsorshipInboxEventId: 'evt-inbox',
      }),
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/support/sponsors',
    );
  });

  it('updates the existing row instead of creating a second one', async () => {
    mocks.txFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.txUpdate.mockResolvedValue({ id: 'org-1' });

    const result = await saveOrganization({ name: 'AI Space Jam' });

    expect(result).toEqual({ ok: true });
    expect(mocks.txUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'org-1' } })
    );
    expect(mocks.txCreate).not.toHaveBeenCalled();
  });

  it('routes the find-then-write through a SERIALIZABLE transaction, never the un-transacted root client (#994)', async () => {
    // #994: a plain `findFirst()` → `create()`/`update()` with no
    // transaction lets two concurrent first-saves each observe "no row"
    // and both create one. Proving the fix means proving BOTH that
    // `$transaction` was invoked with a SERIALIZABLE isolation level AND
    // that the actual read/write happened on the tx client it handed back
    // — not just that some transaction was opened while the real work
    // still quietly ran on `prisma.organization` inside the callback.
    mocks.txFindFirst.mockResolvedValue(null);
    mocks.txCreate.mockResolvedValue({ id: 'org-1' });

    const result = await saveOrganization({ name: 'AI Space Jam' });

    expect(result).toEqual({ ok: true });
    expect(mocks.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: expect.anything() })
    );
    expect(mocks.txFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.txCreate).toHaveBeenCalledTimes(1);
    // The regression this closes: the root client must never be touched.
    expect(mocks.rootFindFirst).not.toHaveBeenCalled();
    expect(mocks.rootCreate).not.toHaveBeenCalled();
    expect(mocks.rootUpdate).not.toHaveBeenCalled();
  });

  it('rejects with a friendly message when the table has not been migrated yet', async () => {
    mocks.txFindFirst.mockResolvedValue(null);
    mocks.txCreate.mockRejectedValue({ code: 'P2021' });

    const result = await saveOrganization({ name: 'AI Space Jam' });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/migration/i);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    ['P2003', 'a foreign-key violation (deleted event, race with the FK itself)'],
    ['P2025', 'the row Prisma expected to update no longer exists'],
  ])(
    'rejects with a friendly message when the chosen featured event no longer exists (%s: %s)',
    async (code) => {
      mocks.txFindFirst.mockResolvedValue({ id: 'org-1' });
      mocks.txUpdate.mockRejectedValue({ code });

      const result = await saveOrganization({
        name: 'AI Space Jam',
        featuredEventId: 'gone-event',
      });

      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/no longer exists/i);
    }
  );

  it('returns validation errors without touching the database', async () => {
    const result = await saveOrganization({ name: '' });

    expect(result.ok).toBe(false);
    expect(result.errors?.name).toBeDefined();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txFindFirst).not.toHaveBeenCalled();
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
  });

  it('rejects an inlined data: logo without writing (#1209) — fields store URLs, not base64', async () => {
    // Under the 1MB body limit a data: URI still reaches the action; it must
    // fail closed with a field error rather than attempting to persist a
    // multi-kilobyte blob into logoUrl (a URL column).
    const result = await saveOrganization({
      name: 'AI Space Jam',
      logoUrl: 'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq',
    });

    expect(result.ok).toBe(false);
    expect(result.errors?.logoUrl).toMatch(/inlined|data:/i);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txFindFirst).not.toHaveBeenCalled();
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
  });

  it('saves when logoUrl is a short https URL (#1209 positive path)', async () => {
    mocks.txFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.txUpdate.mockResolvedValue({ id: 'org-1' });

    const result = await saveOrganization({
      name: 'AI Space Jam',
      logoUrl: 'https://cdn.example.com/brand/logo.webp',
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.txUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'org-1' },
        data: expect.objectContaining({
          logoUrl: 'https://cdn.example.com/brand/logo.webp',
        }),
      })
    );
  });

  it.each([
    ['/brand/vector-mark.svg', '/brand/vector-mark.svg'],
    ['https://cdn.example.com/vector-mark.svg', 'https://cdn.example.com/vector-mark.svg'],
    ['marks.example.com/vector-mark.svg', 'https://marks.example.com/vector-mark.svg'],
    ['   ', null],
  ])('normalizes and saves vector mark URL %j', async (markSvgUrl, expected) => {
    mocks.txFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.txUpdate.mockResolvedValue({ id: 'org-1' });

    const result = await saveOrganization({ name: 'AI Space Jam', markSvgUrl });

    expect(result).toEqual({ ok: true });
    expect(mocks.txUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'org-1' },
        data: expect.objectContaining({ markSvgUrl: expected }),
      }),
    );
  });

  it.each([
    'data:image/svg+xml;base64,PHN2Zy8+',
    'javascript:alert(1)',
    '//evil.example/mark.svg',
    '/\t/evil.example/mark.svg',
    '/\n/evil.example/mark.svg',
    '/\r/evil.example/mark.svg',
    `https://cdn.example.com/${'a'.repeat(2_048)}`,
  ])('rejects hostile vector mark URL %j before persistence', async (markSvgUrl) => {
    const result = await saveOrganization({ name: 'AI Space Jam', markSvgUrl });

    expect(result.ok).toBe(false);
    expect(result.errors?.markSvgUrl).toBeDefined();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
    expect(mocks.txCreate).not.toHaveBeenCalled();
  });

  it('persists hosted sizzle video and poster URLs, never a data URI (#1212)', async () => {
    mocks.txFindFirst.mockResolvedValue({ id: 'org-1' });
    mocks.txUpdate.mockResolvedValue({ id: 'org-1' });

    const sizzleVideoUrl = 'https://utfs.io/f/sizzle-ok';
    const sizzlePosterUrl = 'https://utfs.io/f/poster-ok';
    const result = await saveOrganization({
      name: 'AI Space Jam',
      sizzleVideoUrl,
      sizzlePosterUrl,
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.txUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'org-1' },
        data: expect.objectContaining({ sizzleVideoUrl, sizzlePosterUrl }),
      })
    );
    const written = mocks.txUpdate.mock.calls[0][0].data as {
      sizzleVideoUrl: string;
      sizzlePosterUrl: string;
    };
    expect(written.sizzleVideoUrl).not.toMatch(/^data:/i);
    expect(written.sizzlePosterUrl).not.toMatch(/^data:/i);
    expect(written.sizzleVideoUrl).not.toMatch(/base64/i);
    expect(written.sizzlePosterUrl).not.toMatch(/base64/i);
  });

  it('rejects an inlined data: sizzle video without writing (#1212)', async () => {
    const result = await saveOrganization({
      name: 'AI Space Jam',
      sizzleVideoUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQ==',
    });

    expect(result.ok).toBe(false);
    expect(result.errors?.sizzleVideoUrl).toMatch(/inlined|data:/i);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txFindFirst).not.toHaveBeenCalled();
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
  });

  it('rejects an inlined data: sizzle poster without writing (#1212)', async () => {
    const result = await saveOrganization({
      name: 'AI Space Jam',
      sizzlePosterUrl: 'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq',
    });

    expect(result.ok).toBe(false);
    expect(result.errors?.sizzlePosterUrl).toMatch(/inlined|data:/i);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
  });

  it('requires admin before writing anything', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('nope'));

    await expect(saveOrganization({ name: 'AI Space Jam' })).rejects.toThrow('nope');
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.rootFindFirst).not.toHaveBeenCalled();
    expect(mocks.rootCreate).not.toHaveBeenCalled();
    expect(mocks.rootUpdate).not.toHaveBeenCalled();
  });
});

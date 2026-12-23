/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  resolveCrmSubject: vi.fn(),
  eventFindUnique: vi.fn(),
  crmDeliverableCreate: vi.fn(),
  crmDeliverableFindFirst: vi.fn(),
  crmDeliverableFindMany: vi.fn(),
  crmDeliverableUpdate: vi.fn(),
  crmDeliverableTemplateFindFirst: vi.fn(),
  crmDeliverableTemplateCreate: vi.fn(),
  supportCaseFindFirst: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  sponsorBenefitFindFirst: vi.fn(),
  revalidatePath: vi.fn(),
  /**
   * Interactive $transaction mock: runs the callback against the same
   * prisma mock surface so findMany/create share the hoisted fns.
   * Callers can override with custom sequential-state behavior.
   */
  transaction: vi.fn(
    async (fn: (tx: unknown) => Promise<unknown>, _opts?: unknown) => {
      void _opts;
      const { prisma } = await import('@/lib/db');
      return fn(prisma);
    },
  ),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: (...args: unknown[]) => mocks.requireAdmin(...args),
}));

vi.mock('@/lib/crm/subject', () => ({
  resolveCrmSubject: (...args: unknown[]) => mocks.resolveCrmSubject(...args),
}));
vi.mock('@/lib/crm/activity', () => ({ recordCrmActivity: vi.fn() }));

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mocks.revalidatePath(...args),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: (...args: unknown[]) => mocks.eventFindUnique(...args) },
    crmDeliverable: {
      create: (...args: unknown[]) => mocks.crmDeliverableCreate(...args),
      findFirst: (...args: unknown[]) => mocks.crmDeliverableFindFirst(...args),
      findMany: (...args: unknown[]) => mocks.crmDeliverableFindMany(...args),
      update: (...args: unknown[]) => mocks.crmDeliverableUpdate(...args),
    },
    crmDeliverableTemplate: {
      findFirst: (...args: unknown[]) =>
        mocks.crmDeliverableTemplateFindFirst(...args),
      create: (...args: unknown[]) => mocks.crmDeliverableTemplateCreate(...args),
      findMany: vi.fn(),
    },
    supportCase: {
      findFirst: (...args: unknown[]) => mocks.supportCaseFindFirst(...args),
    },
    eventSponsor: {
      findFirst: (...args: unknown[]) => mocks.eventSponsorFindFirst(...args),
    },
    sponsorBenefit: {
      findFirst: (...args: unknown[]) => mocks.sponsorBenefitFindFirst(...args),
    },
    $transaction: (
      fn: (tx: unknown) => Promise<unknown>,
      opts?: unknown,
    ) => mocks.transaction(fn, opts),
  },
}));

import {
  DEFAULT_SPEAKER_PACK_ITEMS,
  applyDeliverableTemplate,
  assertDeliverableEventScopedRefs,
  createDeliverable,
  deliverableProgress,
} from '@/lib/crm/deliverables';
import {
  applySpeakerPackTemplateAction,
  createCrmDeliverableAction,
  generateSponsorDeliverablesAction,
} from '../../src/app/(admin)/organizer/events/[slug]/crm/actions';

// deliverables.ts is server-only — vitest aliases server-only to empty.

describe('crm deliverables (#895)', () => {
  it('progress counts RECEIVED and WAIVED as complete', () => {
    const p = deliverableProgress([
      { status: 'PENDING' },
      { status: 'RECEIVED' },
      { status: 'WAIVED' },
      { status: 'OVERDUE' },
    ]);
    expect(p.total).toBe(4);
    expect(p.complete).toBe(2);
    expect(p.label).toBe('2 of 4 complete');
  });

  it('speaker pack has ASSET and DECISION items (F-6 absorbed pack)', () => {
    expect(DEFAULT_SPEAKER_PACK_ITEMS.length).toBeGreaterThanOrEqual(3);
    expect(DEFAULT_SPEAKER_PACK_ITEMS.some((i) => i.kind === 'DECISION')).toBe(
      true,
    );
    expect(DEFAULT_SPEAKER_PACK_ITEMS.some((i) => i.name.includes('slides'))).toBe(
      true,
    );
  });
});

describe('crm deliverables #924 hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_clerk');
    mocks.eventFindUnique.mockResolvedValue({ id: 'evt_a', slug: 'evt-a' });
    // Default: $transaction runs callback against the prisma mock surface.
    mocks.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const { prisma } = await import('@/lib/db');
        return fn(prisma);
      },
    );
  });

  describe('assertDeliverableEventScopedRefs / createDeliverable', () => {
    it('allows create when no optional FKs are provided', async () => {
      mocks.crmDeliverableCreate.mockResolvedValue({ id: 'd1' });
      await createDeliverable({
        eventId: 'evt_a',
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
        name: 'Headshot',
      });
      expect(mocks.supportCaseFindFirst).not.toHaveBeenCalled();
      expect(mocks.eventSponsorFindFirst).not.toHaveBeenCalled();
      expect(mocks.crmDeliverableTemplateFindFirst).not.toHaveBeenCalled();
      expect(mocks.sponsorBenefitFindFirst).not.toHaveBeenCalled();
      expect(mocks.crmDeliverableCreate).toHaveBeenCalledOnce();
    });

    it('rejects caseId that does not belong to the event', async () => {
      mocks.supportCaseFindFirst.mockResolvedValue(null);
      await expect(
        assertDeliverableEventScopedRefs({
          eventId: 'evt_a',
          caseId: 'case_other',
        }),
      ).rejects.toThrow(/caseId does not belong to this event/);
      expect(mocks.supportCaseFindFirst).toHaveBeenCalledWith({
        where: { id: 'case_other', eventId: 'evt_a' },
        select: { id: true },
      });
    });

    it('rejects eventSponsorId from another event', async () => {
      mocks.eventSponsorFindFirst.mockResolvedValue(null);
      await expect(
        createDeliverable({
          eventId: 'evt_a',
          subjectKind: 'EVENT_SPONSOR',
          subjectId: 'es_b',
          name: 'Booth graphic',
          eventSponsorId: 'es_b',
        }),
      ).rejects.toThrow(/eventSponsorId does not belong to this event/);
      expect(mocks.crmDeliverableCreate).not.toHaveBeenCalled();
    });

    it('rejects templateId from another event', async () => {
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(null);
      await expect(
        createDeliverable({
          eventId: 'evt_a',
          subjectKind: 'SPEAKER',
          subjectId: 'spk_1',
          name: 'Bio',
          templateId: 'tmpl_other',
        }),
      ).rejects.toThrow(/templateId does not belong to this event/);
      expect(mocks.crmDeliverableCreate).not.toHaveBeenCalled();
    });

    it('rejects sponsorBenefitId whose tier is scoped to another event', async () => {
      mocks.sponsorBenefitFindFirst.mockResolvedValue({
        id: 'ben_x',
        tier: { eventId: 'evt_other' },
      });
      await expect(
        assertDeliverableEventScopedRefs({
          eventId: 'evt_a',
          sponsorBenefitId: 'ben_x',
        }),
      ).rejects.toThrow(/sponsorBenefitId does not belong to this event/);
    });

    it('allows sponsorBenefitId on a global tier (tier.eventId null)', async () => {
      mocks.sponsorBenefitFindFirst.mockResolvedValue({
        id: 'ben_global',
        tier: { eventId: null },
      });
      await expect(
        assertDeliverableEventScopedRefs({
          eventId: 'evt_a',
          sponsorBenefitId: 'ben_global',
        }),
      ).resolves.toBeUndefined();
    });

    it('allows matching event-scoped FKs through createDeliverable', async () => {
      mocks.supportCaseFindFirst.mockResolvedValue({ id: 'case_1' });
      mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es_1' });
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue({ id: 'tmpl_1' });
      mocks.sponsorBenefitFindFirst.mockResolvedValue({
        id: 'ben_1',
        tier: { eventId: 'evt_a' },
      });
      mocks.crmDeliverableCreate.mockResolvedValue({ id: 'd_ok' });

      const row = await createDeliverable({
        eventId: 'evt_a',
        subjectKind: 'EVENT_SPONSOR',
        subjectId: 'es_1',
        name: 'Logo',
        caseId: 'case_1',
        eventSponsorId: 'es_1',
        templateId: 'tmpl_1',
        sponsorBenefitId: 'ben_1',
      });
      expect(row).toEqual({ id: 'd_ok' });
      expect(mocks.crmDeliverableCreate).toHaveBeenCalledOnce();
    });
  });

  describe('applyDeliverableTemplate idempotency', () => {
    const template = {
      id: 'tmpl_speaker',
      eventId: 'evt_a',
      name: 'Speaker pack',
      sponsorBenefitId: null,
      itemsJson: [
        { name: 'Headshot', kind: 'ASSET', dueOffsetDays: 21 },
        { name: 'Bio', kind: 'ASSET', dueOffsetDays: 21 },
      ],
    };

    it('materializes items when no prior rows exist for subject+template', async () => {
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(template);
      mocks.crmDeliverableFindMany.mockResolvedValue([]);
      mocks.crmDeliverableCreate.mockImplementation(
        async ({ data }: { data: { name: string } }) => ({
          id: `d_${data.name}`,
        }),
      );

      const result = await applyDeliverableTemplate({
        eventId: 'evt_a',
        templateId: 'tmpl_speaker',
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
      });

      expect(result).toEqual({ created: 2, alreadyApplied: false });
      expect(mocks.crmDeliverableCreate).toHaveBeenCalledTimes(2);
      expect(mocks.transaction).toHaveBeenCalledOnce();
      expect(mocks.crmDeliverableFindMany).toHaveBeenCalledWith({
        where: {
          eventId: 'evt_a',
          subjectKind: 'SPEAKER',
          subjectId: 'spk_1',
          templateId: 'tmpl_speaker',
        },
        select: { id: true, name: true },
      });
      // Serializable isolation so concurrent applies serialize.
      expect(mocks.transaction.mock.calls[0][1]).toEqual({
        isolationLevel: 'Serializable',
      });
    });

    it('skips insert and reports alreadyApplied when COMPLETE set exists', async () => {
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(template);
      // Complete expected-item-count match (2 of 2) — not merely "any row".
      mocks.crmDeliverableFindMany.mockResolvedValue([
        { id: 'd_1', name: 'Headshot' },
        { id: 'd_2', name: 'Bio' },
      ]);

      const result = await applyDeliverableTemplate({
        eventId: 'evt_a',
        templateId: 'tmpl_speaker',
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
      });

      expect(result).toEqual({ created: 0, alreadyApplied: true });
      expect(mocks.crmDeliverableCreate).not.toHaveBeenCalled();
    });

    it('completes a partial checklist instead of freezing on any single row', async () => {
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(template);
      // Legacy mid-loop failure left only 1 of 2 items.
      mocks.crmDeliverableFindMany.mockResolvedValue([
        { id: 'd_1', name: 'Headshot' },
      ]);
      mocks.crmDeliverableCreate.mockImplementation(
        async ({ data }: { data: { name: string } }) => ({
          id: `d_${data.name}`,
        }),
      );

      const result = await applyDeliverableTemplate({
        eventId: 'evt_a',
        templateId: 'tmpl_speaker',
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
      });

      expect(result).toEqual({ created: 1, alreadyApplied: false });
      expect(mocks.crmDeliverableCreate).toHaveBeenCalledTimes(1);
      expect(mocks.crmDeliverableCreate.mock.calls[0][0].data.name).toBe('Bio');
    });

    it('returns created:0 when template is missing for the event', async () => {
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(null);
      const result = await applyDeliverableTemplate({
        eventId: 'evt_a',
        templateId: 'tmpl_missing',
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
      });
      expect(result).toEqual({ created: 0, alreadyApplied: false });
      expect(mocks.transaction).not.toHaveBeenCalled();
      expect(mocks.crmDeliverableFindMany).not.toHaveBeenCalled();
    });

    it('concurrent apply is idempotent: second call does not double-insert', async () => {
      // Shared in-memory store simulates two applies racing through the same
      // check+insert path under a serialized $transaction.
      const store: Array<{ id: string; name: string }> = [];
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(template);

      mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          crmDeliverable: {
            findMany: async () => [...store],
            create: async ({ data }: { data: { name: string } }) => {
              const row = {
                id: `d_${data.name}_${store.length}`,
                name: data.name,
              };
              store.push(row);
              return row;
            },
          },
        };
        return fn(tx);
      });

      const input = {
        eventId: 'evt_a',
        templateId: 'tmpl_speaker',
        subjectKind: 'SPEAKER' as const,
        subjectId: 'spk_1',
      };

      // Sequential under one serialized store = the post-Serializable outcome
      // of two concurrent applies (one winner, one re-read complete set).
      const first = await applyDeliverableTemplate(input);
      const second = await applyDeliverableTemplate(input);

      expect(first).toEqual({ created: 2, alreadyApplied: false });
      expect(second).toEqual({ created: 0, alreadyApplied: true });
      expect(store).toHaveLength(2);
      expect(store.map((r) => r.name).sort()).toEqual(['Bio', 'Headshot']);
    });

    it('all-or-nothing: mid-loop create failure creates zero rows (transaction abort)', async () => {
      mocks.crmDeliverableTemplateFindFirst.mockResolvedValue(template);
      const staged: string[] = [];

      mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const local: string[] = [];
        try {
          const result = await fn({
            crmDeliverable: {
              findMany: async () => [],
              create: async ({ data }: { data: { name: string } }) => {
                if (data.name === 'Bio') {
                  throw new Error('simulated mid-loop failure');
                }
                local.push(data.name);
                return { id: `d_${data.name}`, name: data.name };
              },
            },
          });
          // Commit only on success.
          staged.push(...local);
          return result;
        } catch (error) {
          // Rollback: local discarded, store stays empty.
          throw error;
        }
      });

      await expect(
        applyDeliverableTemplate({
          eventId: 'evt_a',
          templateId: 'tmpl_speaker',
          subjectKind: 'SPEAKER',
          subjectId: 'spk_1',
        }),
      ).rejects.toThrow(/simulated mid-loop failure/);

      expect(staged).toHaveLength(0);
    });
  });

  describe('actions assertSubject gate (#924)', () => {
    it('createCrmDeliverableAction rejects subject not on this event', async () => {
      mocks.resolveCrmSubject.mockResolvedValue(null);
      const result = await createCrmDeliverableAction('evt-a', {
        subjectKind: 'SPEAKER',
        subjectId: 'spk_foreign',
        name: 'Headshot',
      });
      expect(result).toEqual({
        success: false,
        error: 'Subject not found for this event',
      });
      expect(mocks.crmDeliverableCreate).not.toHaveBeenCalled();
    });

    it('createCrmDeliverableAction creates when subject resolves', async () => {
      mocks.resolveCrmSubject.mockResolvedValue({
        kind: 'SPEAKER',
        id: 'spk_1',
        label: 'Ada',
      });
      mocks.crmDeliverableCreate.mockResolvedValue({ id: 'd_new' });
      const result = await createCrmDeliverableAction('evt-a', {
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
        name: 'Headshot',
      });
      expect(result).toEqual({ success: true, id: 'd_new' });
      expect(mocks.resolveCrmSubject).toHaveBeenCalledWith(
        'evt_a',
        'SPEAKER',
        'spk_1',
      );
    });

    it('applySpeakerPackTemplateAction rejects foreign subject', async () => {
      mocks.resolveCrmSubject.mockResolvedValue(null);
      const result = await applySpeakerPackTemplateAction(
        'evt-a',
        'SPEAKER',
        'spk_foreign',
      );
      expect(result).toEqual({
        success: false,
        error: 'Subject not found for this event',
      });
      expect(mocks.crmDeliverableTemplateFindFirst).not.toHaveBeenCalled();
    });

    it('applySpeakerPackTemplateAction reports already-applied pack', async () => {
      mocks.resolveCrmSubject.mockResolvedValue({
        kind: 'SPEAKER',
        id: 'spk_1',
        label: 'Ada',
      });
      // action find-or-create then applyDeliverableTemplate re-fetch
      mocks.crmDeliverableTemplateFindFirst
        .mockResolvedValueOnce({ id: 'tmpl_speaker' })
        .mockResolvedValueOnce({
          id: 'tmpl_speaker',
          eventId: 'evt_a',
          sponsorBenefitId: null,
          itemsJson: DEFAULT_SPEAKER_PACK_ITEMS,
        });
      // Complete set for every speaker-pack item → alreadyApplied
      mocks.crmDeliverableFindMany.mockResolvedValue(
        DEFAULT_SPEAKER_PACK_ITEMS.map((item, i) => ({
          id: `d_${i}`,
          name: item.name,
        })),
      );

      const result = await applySpeakerPackTemplateAction(
        'evt-a',
        'SPEAKER',
        'spk_1',
      );
      expect(result.success).toBe(true);
      expect(result.message).toMatch(/already applied/i);
      expect(mocks.crmDeliverableCreate).not.toHaveBeenCalled();
    });

    it('generateSponsorDeliverablesAction rejects foreign event sponsor', async () => {
      mocks.resolveCrmSubject.mockResolvedValue(null);
      const result = await generateSponsorDeliverablesAction(
        'evt-a',
        'es_foreign',
      );
      expect(result).toEqual({
        success: false,
        error: 'Subject not found for this event',
      });
    });
  });

  describe('actions generic client errors (no raw error.message leak)', () => {
    it('createCrmDeliverableAction logs server-side and returns generic message', async () => {
      mocks.resolveCrmSubject.mockResolvedValue({
        kind: 'SPEAKER',
        id: 'spk_1',
        label: 'Ada',
      });
      mocks.crmDeliverableCreate.mockRejectedValue(
        new Error('prisma secret detail XYZ unique constraint on foo'),
      );
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await createCrmDeliverableAction('evt-a', {
        subjectKind: 'SPEAKER',
        subjectId: 'spk_1',
        name: 'Headshot',
      });

      expect(result).toEqual({
        success: false,
        error: 'Failed to create deliverable',
      });
      expect(JSON.stringify(result)).not.toMatch(/prisma secret|unique constraint/i);
      expect(spy).toHaveBeenCalledWith(
        'createCrmDeliverableAction failed:',
        expect.any(Error),
      );
      spy.mockRestore();
    });

    it('applySpeakerPackTemplateAction logs server-side and returns generic message', async () => {
      mocks.resolveCrmSubject.mockResolvedValue({
        kind: 'SPEAKER',
        id: 'spk_1',
        label: 'Ada',
      });
      mocks.crmDeliverableTemplateFindFirst.mockRejectedValue(
        new Error('Internal Prisma connection pool exhausted at 10.0.0.1'),
      );
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await applySpeakerPackTemplateAction(
        'evt-a',
        'SPEAKER',
        'spk_1',
      );

      expect(result).toEqual({
        success: false,
        error: 'Failed to apply template',
      });
      expect(JSON.stringify(result)).not.toMatch(
        /Prisma|connection pool|10\.0\.0\.1/i,
      );
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(spy.mock.calls[0][0]))).toMatchObject({ message: 'applySpeakerPackTemplateAction failed:' });
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(/Internal Prisma|10\.0\.0\.1|Raw DB stack|does not exist/);
      spy.mockRestore();
    });

    it('generateSponsorDeliverablesAction logs server-side and returns generic message', async () => {
      mocks.resolveCrmSubject.mockResolvedValue({
        kind: 'EVENT_SPONSOR',
        id: 'es_1',
        label: 'Acme',
      });
      // generateDeliverablesForEventSponsor will call eventSponsor.findFirst
      mocks.eventSponsorFindFirst.mockRejectedValue(
        new Error('Raw DB stack: relation "CrmDeliverable" does not exist'),
      );
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await generateSponsorDeliverablesAction('evt-a', 'es_1');

      expect(result).toEqual({
        success: false,
        error: 'Failed to generate deliverables',
      });
      expect(JSON.stringify(result)).not.toMatch(
        /Raw DB stack|does not exist|CrmDeliverable/i,
      );
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(spy.mock.calls[0][0]))).toMatchObject({ message: 'generateSponsorDeliverablesAction failed:' });
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(/Internal Prisma|10\.0\.0\.1|Raw DB stack|does not exist/);
      spy.mockRestore();
    });
  });
});

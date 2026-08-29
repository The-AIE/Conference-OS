/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventFindUnique: vi.fn(),
  setCrmPipelineStage: vi.fn(),
  recordActivity: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: (...args: unknown[]) => mocks.requireAdmin(...args),
}));

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mocks.revalidatePath(...args),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: (...args: unknown[]) => mocks.eventFindUnique(...args),
    },
  },
}));

vi.mock('@/lib/crm/subject', () => ({
  resolveCrmSubject: vi.fn(),
}));
vi.mock('@/lib/crm/pipeline-command', () => ({
  setCrmPipelineStage: (...args: unknown[]) =>
    mocks.setCrmPipelineStage(...args),
}));
vi.mock('@/lib/crm/activity', () => ({ recordCrmActivity: vi.fn() }));

vi.mock('@/lib/crm/local-core', () => ({
  isValidCrmNoteBody: () => true,
  isValidCrmTagName: () => true,
  isValidCrmTaskTitle: () => true,
  isCrmSubjectKind: () => true,
  normalizeCrmNoteBody: (value: string) => value,
  normalizeCrmTagName: (value: string) => value,
  normalizeCrmTaskTitle: (value: string) => value,
}));

vi.mock('@/lib/activity-write', () => ({
  ACTIVITY_EVENT_NAMES: {
    sponsorStageChanged: 'SPONSOR_STAGE_CHANGED',
  },
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: (...args: unknown[]) => mocks.recordActivity(...args),
}));

vi.mock('@/lib/crm/contact-spine', () => ({
  ensureCrmContact: vi.fn(),
  ensureCrmContactLink: vi.fn(),
  getSiteOrganizationId: vi.fn(),
}));

vi.mock('@/lib/crm/prospect-import', () => ({
  planProspectCsvImport: vi.fn(),
}));

import { setPipelineStageAction } from '../../src/app/(admin)/organizer/events/[slug]/crm/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin-1');
  mocks.eventFindUnique.mockResolvedValue({ id: 'event-1', slug: 'event' });
  mocks.setCrmPipelineStage.mockResolvedValue({
    ok: true,
    dryRun: false,
    applied: {
      eventSponsorId: 'deal-1',
      stage: 'nurture',
      stageDefinitionId: 'stage-nurture-real',
      paid: false,
      previousStage: 'paid',
      amountCents: 100_000,
      expectedCloseAt: null,
    },
  });
  mocks.recordActivity.mockResolvedValue(undefined);
});

describe('setPipelineStageAction shared mutation path', () => {
  it('delegates dynamic stage validation/persistence before recording organizer activity', async () => {
    const result = await setPipelineStageAction(
      'event',
      'deal-1',
      'nurture',
      100_000,
      null,
      'transition-request-1',
    );

    expect(result).toEqual({ success: true });
    expect(mocks.setCrmPipelineStage).toHaveBeenCalledWith({
      eventId: 'event-1',
      eventSponsorId: 'deal-1',
      stage: 'nurture',
      amountCents: 100_000,
      expectedCloseAtIso: null,
      actorClerkId: 'admin-1',
      dryRun: false,
    });
    expect(mocks.recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-1',
        summary: 'Sponsor pipeline → nurture',
        subject: { kind: 'event_sponsor', id: 'deal-1' },
        fields: {
          stage: 'nurture',
          paid: false,
          previousStage: 'paid',
        },
        idempotencyKey: 'SPONSOR_STAGE_CHANGED:deal-1:transition-request-1',
      }),
    );
    expect(
      mocks.setCrmPipelineStage.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.recordActivity.mock.invocationCallOrder[0]);
  });

  it('does not record activity when the shared service rejects the stage', async () => {
    mocks.setCrmPipelineStage.mockResolvedValue({
      ok: false,
      error: 'Invalid pipeline stage',
    });

    const result = await setPipelineStageAction(
      'event',
      'deal-1',
      'foreign-only',
    );

    expect(result).toEqual({
      success: false,
      error: 'Invalid pipeline stage',
    });
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('uses distinct activity keys for repeated real transitions through the same pair', async () => {
    await setPipelineStageAction(
      'event',
      'deal-1',
      'nurture',
      undefined,
      undefined,
      'transition-request-a',
    );
    await setPipelineStageAction(
      'event',
      'deal-1',
      'nurture',
      undefined,
      undefined,
      'transition-request-b',
    );

    const keys = mocks.recordActivity.mock.calls.map(
      ([input]) => input.idempotencyKey,
    );
    expect(keys).toEqual([
      'SPONSOR_STAGE_CHANGED:deal-1:transition-request-a',
      'SPONSOR_STAGE_CHANGED:deal-1:transition-request-b',
    ]);
    expect(new Set(keys).size).toBe(2);
  });

  it('keeps the activity key stable when the same transition request is retried', async () => {
    mocks.setCrmPipelineStage
      .mockResolvedValueOnce({
        ok: true,
        dryRun: false,
        applied: {
          eventSponsorId: 'deal-1',
          stage: 'nurture',
          stageDefinitionId: 'stage-nurture-real',
          paid: false,
          previousStage: 'paid',
          amountCents: 100_000,
          expectedCloseAt: null,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        dryRun: false,
        applied: {
          eventSponsorId: 'deal-1',
          stage: 'nurture',
          stageDefinitionId: 'stage-nurture-real',
          paid: false,
          previousStage: 'nurture',
          amountCents: 100_000,
          expectedCloseAt: null,
        },
      });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await setPipelineStageAction(
        'event',
        'deal-1',
        'nurture',
        undefined,
        undefined,
        'retry-stable-request',
      );
    }

    const keys = mocks.recordActivity.mock.calls.map(
      ([input]) => input.idempotencyKey,
    );
    expect(keys).toEqual([
      'SPONSOR_STAGE_CHANGED:deal-1:retry-stable-request',
      'SPONSOR_STAGE_CHANGED:deal-1:retry-stable-request',
    ]);
    expect(
      mocks.recordActivity.mock.calls.map(
        ([input]) => input.fields.previousStage,
      ),
    ).toEqual([
      'paid',
      'nurture',
    ]);
  });
});

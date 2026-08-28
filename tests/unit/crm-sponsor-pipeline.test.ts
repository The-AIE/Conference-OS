/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { CrmPipelineStage } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSiteOrganizationId: vi.fn(),
  ensureSponsorDealPipeline: vi.fn(),
  pipelineFindUnique: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorUpdate: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    crmPipeline: {
      findUnique: (...args: unknown[]) => mocks.pipelineFindUnique(...args),
    },
    eventSponsor: {
      findFirst: (...args: unknown[]) => mocks.eventSponsorFindFirst(...args),
      update: (...args: unknown[]) => mocks.eventSponsorUpdate(...args),
    },
  },
}));

vi.mock('@/lib/crm/contact-spine', () => ({
  getSiteOrganizationId: (...args: unknown[]) =>
    mocks.getSiteOrganizationId(...args),
}));

vi.mock('@/lib/crm/ensure-sponsor-pipeline', () => ({
  ensureSponsorDealPipeline: (...args: unknown[]) =>
    mocks.ensureSponsorDealPipeline(...args),
}));

import {
  canonicalSponsorStageKey,
  groupSponsorPipelineDeals,
  loadSponsorPipeline,
  persistSponsorPipelineStage,
  resolveSponsorDealStageKey,
  type SponsorPipelineDto,
  type SponsorPipelineStageDto,
} from '../../src/lib/crm/sponsor-pipeline';

const SEEDED: SponsorPipelineStageDto[] = [
  { id: 'stage-lead-real', key: 'lead', name: 'Lead', position: 0, legacyStage: 'LEAD' },
  { id: 'stage-prospect-real', key: 'prospect', name: 'Prospect', position: 1, legacyStage: 'PROSPECT' },
  { id: 'stage-qualified-real', key: 'qualified', name: 'Qualified', position: 2, legacyStage: 'QUALIFIED' },
  { id: 'stage-proposal-real', key: 'proposal', name: 'Proposal', position: 3, legacyStage: 'PROPOSAL' },
  { id: 'stage-committed-real', key: 'committed', name: 'Committed', position: 4, legacyStage: 'COMMITTED' },
  { id: 'stage-paid-real', key: 'paid', name: 'Paid', position: 5, legacyStage: 'PAID' },
  { id: 'stage-lost-real', key: 'lost', name: 'Lost', position: 6, legacyStage: 'LOST' },
];

const CUSTOM: SponsorPipelineStageDto = {
  id: 'stage-nurture-real',
  key: 'nurture',
  name: 'Nurture',
  position: 2,
  legacyStage: null,
};

function pipelineWith(
  stages: SponsorPipelineStageDto[] = SEEDED,
): SponsorPipelineDto {
  return {
    id: 'pipeline-sponsor-real',
    organizationId: 'org-a',
    key: 'sponsor_deal',
    stages,
  };
}

function mockPipelineRows(stages: SponsorPipelineStageDto[] = SEEDED): void {
  mocks.pipelineFindUnique.mockImplementation(async () => ({
    ...pipelineWith(),
    stages: [...stages].sort(
      (a, b) => a.position - b.position || a.key.localeCompare(b.key),
    ),
  }));
}

function deal(overrides?: {
  paid?: boolean;
  pipelineStage?: CrmPipelineStage | null;
  pipelineStageId?: string | null;
  pipelineStageDef?: {
    id: string;
    key: string;
    pipelineId: string;
  } | null;
}) {
  return {
    id: 'deal-1',
    paid: overrides?.paid ?? false,
    pipelineStage: overrides?.pipelineStage ?? 'COMMITTED',
    pipelineStageId: overrides?.pipelineStageId ?? null,
    pipelineAmountCents: 42_000,
    expectedCloseAt: new Date('2026-12-15T00:00:00.000Z'),
    pipelineStageDef: overrides?.pipelineStageDef ?? null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSiteOrganizationId.mockResolvedValue('org-a');
  mocks.ensureSponsorDealPipeline.mockResolvedValue({
    pipelineId: 'pipeline-sponsor-real',
    createdPipeline: true,
    createdStageKeys: [],
    existingStageKeys: [],
  });
  mocks.eventSponsorUpdate.mockResolvedValue({ id: 'deal-1' });
  mockPipelineRows();
});

describe('dynamic sponsor pipeline reads', () => {
  it('loads the seven seeded database rows by position then key using real IDs and names', async () => {
    const pipeline = await loadSponsorPipeline();

    expect(pipeline.stages).toHaveLength(7);
    expect(pipeline.stages.map((stage) => stage.name)).toEqual([
      'Lead',
      'Prospect',
      'Qualified',
      'Proposal',
      'Committed',
      'Paid',
      'Lost',
    ]);
    expect(pipeline.stages[0].id).toBe('stage-lead-real');
    expect(mocks.pipelineFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId_key: {
            organizationId: 'org-a',
            key: 'sponsor_deal',
          },
        },
        select: expect.objectContaining({
          stages: expect.objectContaining({
            orderBy: [{ position: 'asc' }, { key: 'asc' }],
          }),
        }),
      }),
    );
  });

  it('changes board order when database positions change and includes host stages', async () => {
    const reordered = [
      ...SEEDED.map((stage) =>
        stage.key === 'paid'
          ? { ...stage, position: 0 }
          : stage.key === 'lead'
            ? { ...stage, position: 5 }
            : stage,
      ),
      CUSTOM,
    ];
    mockPipelineRows(reordered);

    const pipeline = await loadSponsorPipeline();

    expect(pipeline.stages[0].key).toBe('paid');
    expect(pipeline.stages.map((stage) => stage.key)).toContain('nurture');
  });

  it('groups valid relations, foreign relations via legacy fallback, and relationless paid deals', () => {
    const pipeline = pipelineWith([...SEEDED, CUSTOM]);
    const rows = [
      {
        ...deal({
          pipelineStageId: CUSTOM.id,
          pipelineStageDef: {
            id: CUSTOM.id,
            key: CUSTOM.key,
            pipelineId: pipeline.id,
          },
        }),
        stage: 'nurture',
      },
      {
        ...deal({
          pipelineStage: 'PROPOSAL',
          pipelineStageId: 'foreign-stage',
          pipelineStageDef: {
            id: 'foreign-stage',
            key: 'foreign',
            pipelineId: 'pipeline-other',
          },
        }),
        id: 'deal-foreign',
        stage: 'proposal',
      },
      {
        ...deal({ paid: true, pipelineStage: null }),
        id: 'deal-paid',
        stage: 'paid',
      },
    ];

    expect(resolveSponsorDealStageKey(rows[0], pipeline)).toBe('nurture');
    expect(resolveSponsorDealStageKey(rows[1], pipeline)).toBe('proposal');
    expect(resolveSponsorDealStageKey(rows[2], pipeline)).toBe('paid');

    const grouped = groupSponsorPipelineDeals(pipeline.stages, rows);
    expect(grouped.columns.nurture.map((row) => row.id)).toEqual(['deal-1']);
    expect(grouped.columns.proposal.map((row) => row.id)).toEqual([
      'deal-foreign',
    ]);
    expect(grouped.columns.paid.map((row) => row.id)).toEqual(['deal-paid']);
    expect(grouped.unmatched.deals).toEqual([]);
  });

  it('returns unconfigured fallback keys in a stable explicit bucket', () => {
    const unmatchedDeal = {
      id: 'deal-unmatched',
      stage: 'qualified',
    };

    const grouped = groupSponsorPipelineDeals([CUSTOM], [unmatchedDeal]);

    expect(grouped.columns).toEqual({ nurture: [] });
    expect(grouped.unmatched).toEqual({
      key: 'unmatched_legacy_stage',
      name: 'Needs stage mapping',
      deals: [unmatchedDeal],
    });
  });
});

describe('shared sponsor pipeline mutation', () => {
  it('persists a host stage real ID, clears legacy enum, and runs paid exit hooks', async () => {
    mockPipelineRows([...SEEDED, CUSTOM]);
    mocks.eventSponsorFindFirst.mockResolvedValue(
      deal({
        paid: true,
        pipelineStage: 'PAID',
        pipelineStageId: 'stage-paid-real',
        pipelineStageDef: {
          id: 'stage-paid-real',
          key: 'paid',
          pipelineId: 'pipeline-sponsor-real',
        },
      }),
    );

    const result = await persistSponsorPipelineStage({
      eventId: 'event-1',
      eventSponsorId: 'deal-1',
      stage: 'nurture',
      dryRun: false,
    });

    expect(result).toMatchObject({
      stage: 'nurture',
      stageDefinitionId: 'stage-nurture-real',
      previousStage: 'paid',
      paid: false,
    });
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith({
      where: { id: 'deal-1' },
      data: {
        pipelineStageId: 'stage-nurture-real',
        pipelineStage: null,
        paid: false,
      },
    });
  });

  it('accepts a seeded uppercase alias and persists the local sponsor row, never a colliding foreign row', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(deal());

    const result = await persistSponsorPipelineStage({
      eventId: 'event-1',
      eventSponsorId: 'deal-1',
      stage: 'PAID',
      dryRun: false,
    });

    expect(canonicalSponsorStageKey('PAID')).toBe('paid');
    expect(result.stageDefinitionId).toBe('stage-paid-real');
    expect(result.paid).toBe(true);
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pipelineStageId: 'stage-paid-real',
          pipelineStage: 'PAID',
          paid: true,
        }),
      }),
    );
  });

  it.each(['foreign-only', 'other-pipeline-only', 'UNKNOWN'])(
    'rejects unscoped stage key %s without persisting',
    async (stage) => {
      mocks.eventSponsorFindFirst.mockResolvedValue(deal());

      await expect(
        persistSponsorPipelineStage({
          eventId: 'event-1',
          eventSponsorId: 'deal-1',
          stage,
          dryRun: false,
        }),
      ).rejects.toThrow('Invalid pipeline stage');
      expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
    },
  );

  it('does not provision or persist during a dry run when the pipeline is absent', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(deal());
    mocks.pipelineFindUnique.mockResolvedValue(null);

    await expect(
      persistSponsorPipelineStage({
        eventId: 'event-1',
        eventSponsorId: 'deal-1',
        stage: 'paid',
        dryRun: true,
      }),
    ).rejects.toThrow('CRM sponsor pipeline is not configured');
    expect(mocks.ensureSponsorDealPipeline).not.toHaveBeenCalled();
    expect(mocks.eventSponsorUpdate).not.toHaveBeenCalled();
  });

  it('event-scopes the deal before allowing a pipeline repair write', async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(null);
    mocks.pipelineFindUnique.mockResolvedValue(null);

    await expect(
      persistSponsorPipelineStage({
        eventId: 'event-1',
        eventSponsorId: 'deal-from-another-event',
        stage: 'paid',
        dryRun: false,
      }),
    ).rejects.toThrow('Sponsor deal not found');
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'deal-from-another-event',
          eventId: 'event-1',
        },
      }),
    );
    expect(mocks.ensureSponsorDealPipeline).not.toHaveBeenCalled();
  });
});

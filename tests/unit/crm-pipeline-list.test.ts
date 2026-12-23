/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  pipelineFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  tagAssignmentFindMany: vi.fn(),
  taskGroupBy: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: {
      findFirst: (...args: unknown[]) => mocks.organizationFindFirst(...args),
    },
    crmPipeline: {
      findUnique: (...args: unknown[]) => mocks.pipelineFindUnique(...args),
    },
    eventSponsor: {
      findMany: (...args: unknown[]) => mocks.eventSponsorFindMany(...args),
    },
    crmTagAssignment: {
      findMany: (...args: unknown[]) => mocks.tagAssignmentFindMany(...args),
    },
    crmTask: {
      groupBy: (...args: unknown[]) => mocks.taskGroupBy(...args),
    },
  },
}));

vi.mock('@/lib/crm/ensure-sponsor-pipeline', () => ({
  ensureSponsorDealPipeline: vi.fn(),
}));

import { listCrmPipelineDeals } from '../../src/lib/crm/pipeline-read';
import { groupSponsorPipelineDeals } from '../../src/lib/crm/sponsor-pipeline';

const stages = [
  {
    id: 'stage-paid-real',
    key: 'paid',
    name: 'Paid',
    position: 0,
    legacyStage: 'PAID',
  },
  {
    id: 'stage-nurture-real',
    key: 'nurture',
    name: 'Nurture',
    position: 1,
    legacyStage: null,
  },
  {
    id: 'stage-proposal-real',
    key: 'proposal',
    name: 'Proposal',
    position: 2,
    legacyStage: 'PROPOSAL',
  },
];

function sponsor(companyName: string) {
  return {
    companyName,
    contactName: 'Pat',
    contactEmail: 'pat@example.test',
    contacts: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organizationFindFirst.mockResolvedValue({ id: 'org-a' });
  mocks.pipelineFindUnique.mockResolvedValue({
    id: 'pipeline-sponsor-real',
    organizationId: 'org-a',
    key: 'sponsor_deal',
    stages,
  });
  mocks.tagAssignmentFindMany.mockResolvedValue([]);
  mocks.taskGroupBy.mockResolvedValue([]);
  mocks.eventSponsorFindMany.mockResolvedValue([
    {
      id: 'deal-custom',
      paid: false,
      pipelineStage: null,
      pipelineStageId: 'stage-nurture-real',
      pipelineStageDef: {
        id: 'stage-nurture-real',
        key: 'nurture',
        pipelineId: 'pipeline-sponsor-real',
      },
      pipelineAmountCents: 50_000,
      expectedCloseAt: null,
      sponsor: sponsor('Custom Co'),
      tier: { name: 'Gold' },
    },
    {
      id: 'deal-foreign',
      paid: false,
      pipelineStage: 'PROPOSAL',
      pipelineStageId: 'foreign-stage',
      pipelineStageDef: {
        id: 'foreign-stage',
        key: 'foreign',
        pipelineId: 'foreign-pipeline',
      },
      pipelineAmountCents: 25_000,
      expectedCloseAt: null,
      sponsor: sponsor('Fallback Co'),
      tier: { name: 'Silver' },
    },
    {
      id: 'deal-paid',
      paid: true,
      pipelineStage: null,
      pipelineStageId: null,
      pipelineStageDef: null,
      pipelineAmountCents: 75_000,
      expectedCloseAt: null,
      sponsor: sponsor('Paid Co'),
      tier: { name: 'Platinum' },
    },
    {
      id: 'deal-unmatched',
      paid: false,
      pipelineStage: 'QUALIFIED',
      pipelineStageId: null,
      pipelineStageDef: null,
      pipelineAmountCents: 10_000,
      expectedCloseAt: null,
      sponsor: sponsor('Legacy Co'),
      tier: { name: 'Bronze' },
    },
  ]);
});

describe('listCrmPipelineDeals dynamic board read path', () => {
  it('relists configured deals and retains unmatched legacy deals in the explicit fallback bucket', async () => {
    const result = await listCrmPipelineDeals('event-1', 'event');
    const grouped = groupSponsorPipelineDeals(result.stages, result.deals);

    expect(result.stages.map((stage) => stage.key)).toEqual([
      'paid',
      'nurture',
      'proposal',
    ]);
    expect(grouped.columns.nurture.map((row) => row.id)).toEqual([
      'deal-custom',
    ]);
    expect(grouped.columns.proposal.map((row) => row.id)).toEqual([
      'deal-foreign',
    ]);
    expect(grouped.columns.paid.map((row) => row.id)).toEqual(['deal-paid']);
    expect(grouped.unmatched).toMatchObject({
      key: 'unmatched_legacy_stage',
      name: 'Needs stage mapping',
      deals: [{ id: 'deal-unmatched', stage: 'qualified' }],
    });
    expect(
      result.deals.find((row) => row.id === 'deal-unmatched'),
    ).toMatchObject({
      stage: 'qualified',
      stageConfigured: false,
    });
    expect(result.deals.filter((row) => row.stageConfigured)).toHaveLength(3);
    expect(result.deals.map((row) => row.href)).toEqual(
      expect.arrayContaining([
        "/organizer/events/event/crm/pipeline/deals/deal-custom",
        "/organizer/events/event/crm/pipeline/deals/deal-foreign",
        "/organizer/events/event/crm/pipeline/deals/deal-paid",
        "/organizer/events/event/crm/pipeline/deals/deal-unmatched",
      ]),
    );
    expect([
      ...Object.values(grouped.columns).flat(),
      ...grouped.unmatched.deals,
    ]).toHaveLength(result.deals.length);
    expect(mocks.eventSponsorFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: 'event-1',
          sponsor: { NOT: { contactEmail: { endsWith: '@tombstone.invalid' } } },
        },
        select: expect.objectContaining({
          pipelineStageId: true,
          pipelineStageDef: {
            select: { id: true, key: true, pipelineId: true },
          },
        }),
      }),
    );
  });
});

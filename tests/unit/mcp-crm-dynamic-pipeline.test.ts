/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  auditCreate: vi.fn(),
  listCrmPipelineDeals: vi.fn(),
  setCrmPipelineStage: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: (...args: unknown[]) => mocks.eventFindUnique(...args),
    },
    auditLog: {
      create: (...args: unknown[]) => mocks.auditCreate(...args),
    },
  },
}));

vi.mock('@/lib/crm/subject-commands', () => ({
  addCrmNote: vi.fn(),
  addCrmTask: vi.fn(),
  assignCrmTag: vi.fn(),
}));

vi.mock('@/lib/crm/contact-history', () => ({
  getCrmContactRoleHistory: vi.fn(),
}));

vi.mock('@/lib/crm/people-read', () => ({
  listCrmPeople: vi.fn(),
}));

vi.mock('@/lib/crm/support-case-read', () => ({
  listSupportCases: vi.fn(),
}));

vi.mock('@/lib/crm/renewal-read', () => ({
  listUnrenewedSponsors: vi.fn(),
}));

vi.mock('@/lib/crm/subject-bundle', () => ({
  getCrmSubjectBundle: vi.fn(),
}));

vi.mock('@/lib/crm/pipeline-command', () => ({
  setCrmPipelineStage: (...args: unknown[]) =>
    mocks.setCrmPipelineStage(...args),
}));

vi.mock('@/lib/crm/pipeline-read', () => ({
  listCrmPipelineDeals: (...args: unknown[]) =>
    mocks.listCrmPipelineDeals(...args),
}));

import type { McpAuthContext } from '../../src/lib/mcp-acl';
import { MCP_CRM_TOOLS } from '../../src/lib/mcp-crm';

const eventAdmin: McpAuthContext = {
  keyId: 'key-1',
  eventId: 'event-1',
  scopes: ['mcp'],
  role: 'event_admin',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockResolvedValue({ slug: 'event' });
  mocks.auditCreate.mockResolvedValue({ id: 'audit-1' });
});

describe('MCP dynamic sponsor pipeline contract', () => {
  it('returns dynamic stage DTOs from the same local listing path', async () => {
    mocks.listCrmPipelineDeals.mockResolvedValue({
      stages: [
        {
          id: 'stage-nurture-real',
          key: 'nurture',
          name: 'Nurture',
          position: 2,
          legacyStage: null,
        },
      ],
      deals: [
        { id: 'deal-1', stage: 'legacy-only', stageConfigured: false, paid: false, invoiceSentDate: '2026-12-17', invoiceReference: 'ref 😀' },
      ],
    });
    const tool = MCP_CRM_TOOLS.find(
      (candidate) => candidate.name === 'crm_list_pipeline',
    );
    expect(tool).toBeDefined();

    const result = await tool!.handler(
      { eventId: 'client-value-is-not-authority' },
      eventAdmin,
      'event-1',
    );

    expect(mocks.listCrmPipelineDeals).toHaveBeenCalledWith(
      'event-1',
      'event',
    );
    expect(result).toEqual({
      eventId: 'event-1',
      stages: [
        {
          id: 'stage-nurture-real',
          key: 'nurture',
          name: 'Nurture',
          position: 2,
          legacyStage: null,
        },
      ],
      deals: [
        { id: 'deal-1', stage: 'legacy-only', stageConfigured: false, paid: false, invoiceSentDate: '2026-12-17', invoiceReference: 'ref 😀' },
      ],
    });
    expect(tool!.behaviorSummary).toContain('flat deals array');
  });

  it('delegates mutation keys to the shared local service and advertises dynamic help', async () => {
    mocks.setCrmPipelineStage.mockResolvedValue({
      ok: true,
      dryRun: false,
      applied: {
        eventSponsorId: 'deal-1',
        stage: 'nurture',
        stageDefinitionId: 'stage-nurture-real',
        paid: false,
        previousStage: 'paid',
        amountCents: null,
        expectedCloseAt: null,
      },
    });
    const tool = MCP_CRM_TOOLS.find(
      (candidate) => candidate.name === 'crm_set_pipeline_stage',
    );
    expect(tool).toBeDefined();

    const result = await tool!.handler(
      {
        eventId: 'event-1',
        eventSponsorId: 'deal-1',
        stage: 'nurture',
        dryRun: false,
      },
      eventAdmin,
      'event-1',
    );

    expect(mocks.setCrmPipelineStage).toHaveBeenCalledWith({
      eventId: 'event-1',
      eventSponsorId: 'deal-1',
      stage: 'nurture',
      amountCents: undefined,
      expectedCloseAtIso: undefined,
      actorClerkId: null,
      dryRun: false,
    });
    expect(result).toMatchObject({
      ok: true,
      applied: { stage: 'nurture' },
    });
    expect(mocks.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'CRM_PIPELINE_STAGE',
          entityType: 'event_sponsor',
          entityId: 'deal-1',
          diff: expect.objectContaining({
            eventId: 'event-1',
            stage: 'nurture',
            stageDefinitionId: 'stage-nurture-real',
            previousStage: 'paid',
          }),
        }),
      }),
    );
    expect(tool!.inputSchema.properties.stage.description).toContain(
      'crm_list_pipeline.stages',
    );
  });
});

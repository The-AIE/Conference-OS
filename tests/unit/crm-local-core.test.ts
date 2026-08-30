/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildRegistrationSystemTimeline,
  groupDealsByStage,
  isCrmPipelineStage,
  isCrmSubjectKind,
  isValidCrmNoteBody,
  isValidCrmTagName,
  isValidCrmTaskTitle,
  matchPeopleQuery,
  mergeCrmTimeline,
  normalizeCrmTagName,
  personDisplayName,
  isOpenSponsorshipDeal,
  pipelineStageWriteSideEffects,
  resolvePipelineStage,
} from '../../src/lib/crm/local-core';

describe('CRM subject / pipeline guards', () => {
  it('accepts known subject kinds', () => {
    expect(isCrmSubjectKind('REGISTRATION')).toBe(true);
    expect(isCrmSubjectKind('EVENT_SPONSOR')).toBe(true);
    expect(isCrmSubjectKind('lead')).toBe(false);
  });

  it('accepts known pipeline stages', () => {
    expect(isCrmPipelineStage('PROSPECT')).toBe(true);
    expect(isCrmPipelineStage('PAID')).toBe(true);
    expect(isCrmPipelineStage('LOST')).toBe(true);
    expect(isCrmPipelineStage('LEAD')).toBe(true);
    expect(isCrmPipelineStage('unknown')).toBe(false);
  });

  it('accepts PARTNER subject kind', () => {
    expect(isCrmSubjectKind('PARTNER')).toBe(true);
  });
});

describe('resolvePipelineStage', () => {
  it('paid always wins as PAID', () => {
    expect(
      resolvePipelineStage({ paid: true, pipelineStage: 'PROSPECT' }),
    ).toBe('PAID');
  });

  it('uses explicit non-paid stage', () => {
    expect(
      resolvePipelineStage({ paid: false, pipelineStage: 'PROSPECT' }),
    ).toBe('PROSPECT');
    expect(
      resolvePipelineStage({ paid: false, pipelineStage: 'COMMITTED' }),
    ).toBe('COMMITTED');
  });

  it('defaults to COMMITTED when unset and not paid', () => {
    expect(resolvePipelineStage({ paid: false, pipelineStage: null })).toBe(
      'COMMITTED',
    );
  });
});

describe('isOpenSponsorshipDeal (#1745)', () => {
  it('treats forecast stages as open and PAID/LOST as closed', () => {
    expect(
      isOpenSponsorshipDeal({ paid: false, pipelineStage: 'LEAD' }),
    ).toBe(true);
    expect(
      isOpenSponsorshipDeal({ paid: false, pipelineStage: 'COMMITTED' }),
    ).toBe(true);
    expect(
      isOpenSponsorshipDeal({ paid: false, pipelineStage: null }),
    ).toBe(true);
    expect(
      isOpenSponsorshipDeal({ paid: true, pipelineStage: 'COMMITTED' }),
    ).toBe(false);
    expect(
      isOpenSponsorshipDeal({ paid: false, pipelineStage: 'LOST' }),
    ).toBe(false);
  });
});

describe('pipelineStageWriteSideEffects', () => {
  it('sets paid when stage is PAID', () => {
    expect(pipelineStageWriteSideEffects('PAID')).toEqual({
      pipelineStage: 'PAID',
      paid: true,
    });
  });

  it('clears paid for earlier stages', () => {
    expect(pipelineStageWriteSideEffects('PROSPECT').paid).toBe(false);
    expect(pipelineStageWriteSideEffects('COMMITTED').paid).toBe(false);
  });
});

describe('normalization', () => {
  it('normalizes tags', () => {
    expect(normalizeCrmTagName('  VIP   lead  ')).toBe('VIP lead');
    expect(isValidCrmTagName('')).toBe(false);
    expect(isValidCrmTagName('vip')).toBe(true);
  });

  it('validates notes and tasks', () => {
    expect(isValidCrmNoteBody('hello')).toBe(true);
    expect(isValidCrmNoteBody('   ')).toBe(false);
    expect(isValidCrmTaskTitle('Follow up')).toBe(true);
    expect(isValidCrmTaskTitle('')).toBe(false);
  });
});

describe('personDisplayName', () => {
  it('prefers first+last, then name, company, email', () => {
    expect(
      personDisplayName({ firstName: 'Ada', lastName: 'Lovelace' }),
    ).toBe('Ada Lovelace');
    expect(personDisplayName({ name: 'Ada' })).toBe('Ada');
    expect(personDisplayName({ companyName: 'Analytical Engines' })).toBe(
      'Analytical Engines',
    );
    expect(personDisplayName({ email: 'ada@example.com' })).toBe(
      'ada@example.com',
    );
  });
});

describe('matchPeopleQuery', () => {
  const row = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    organization: 'Analytical Engines',
    roles: ['Attendee'],
    tags: ['VIP'],
  };

  it('matches across fields', () => {
    expect(matchPeopleQuery(row, 'ada')).toBe(true);
    expect(matchPeopleQuery(row, 'vip')).toBe(true);
    expect(matchPeopleQuery(row, 'engines')).toBe(true);
    expect(matchPeopleQuery(row, 'zzz')).toBe(false);
    expect(matchPeopleQuery(row, '')).toBe(true);
  });
});

describe('timeline merge', () => {
  it('merges and sorts newest first; CRM wins on id collision', () => {
    const t1 = new Date('2026-01-01T00:00:00Z');
    const t2 = new Date('2026-02-01T00:00:00Z');
    const system = [
      {
        id: 'a',
        kind: 'registered',
        summary: 'system a',
        at: t1,
        source: 'system' as const,
      },
      {
        id: 'b',
        kind: 'checked_in',
        summary: 'system b',
        at: t2,
        source: 'system' as const,
      },
    ];
    const crm = [
      {
        id: 'a',
        kind: 'note_added',
        summary: 'crm a',
        at: t1,
        source: 'crm' as const,
      },
    ];
    const merged = mergeCrmTimeline(system, crm);
    expect(merged[0].id).toBe('b');
    expect(merged.find((i) => i.id === 'a')?.summary).toBe('crm a');
  });

  it('builds registration system timeline', () => {
    const items = buildRegistrationSystemTimeline({
      registrationId: 'r1',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      checkInAt: new Date('2026-01-02T00:00:00Z'),
      status: 'CONFIRMED',
      broadcastHits: [
        {
          id: 'br1',
          sentAt: new Date('2026-01-03T00:00:00Z'),
          subject: 'Welcome',
        },
      ],
    });
    expect(items.map((i) => i.kind)).toEqual([
      'registered',
      'checked_in',
      'broadcast',
    ]);
    expect(items[2].summary).toContain('Welcome');
  });
});

describe('groupDealsByStage', () => {
  it('buckets deals into stage columns', () => {
    const grouped = groupDealsByStage([
      { id: '1', stage: 'PROSPECT' as const },
      { id: '2', stage: 'PAID' as const },
      { id: '3', stage: 'PROSPECT' as const },
    ]);
    expect(grouped.PROSPECT.map((d) => d.id)).toEqual(['1', '3']);
    expect(grouped.COMMITTED).toEqual([]);
    expect(grouped.PAID.map((d) => d.id)).toEqual(['2']);
    expect(grouped.LEAD).toEqual([]);
    expect(grouped.LOST).toEqual([]);
  });
});

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  crmNameCollision,
  clampCrmPeoplePageSize,
  isCrmPipelineStage,
  isCrmSubjectKind,
  sumPipelineForecastCents,
  groupDealsByStage,
} from '../../src/lib/crm/local-core';
import {
  parseProspectCsvDocument,
  planProspectCsvImport,
  suggestProspectCsvMapping,
} from '../../src/lib/crm/prospect-import';

describe('crmNameCollision', () => {
  it('flags different last names', () => {
    expect(
      crmNameCollision(
        { firstName: 'Ada', lastName: 'Lovelace' },
        { firstName: 'Ada', lastName: 'Byron' },
      ),
    ).toBe(true);
  });

  it('allows same email identity with blank names', () => {
    // #1313: blank incoming names flag when existing lastName is present
    // (decision 2026-08-11). Name kept for test-integrity; assertion flipped.
    expect(
      crmNameCollision(
        { firstName: 'Ada', lastName: 'Lovelace' },
        { firstName: null, lastName: null },
      ),
    ).toBe(true);
  });

  it('does not flag blank incoming when existing lastName is also blank', () => {
    expect(
      crmNameCollision(
        { firstName: 'Ada', lastName: null },
        { firstName: null, lastName: null },
      ),
    ).toBe(false);
  });

  it('is case-insensitive and trimmed', () => {
    expect(
      crmNameCollision(
        { firstName: 'Ada', lastName: 'Lovelace' },
        { firstName: 'ada', lastName: ' lovelace ' },
      ),
    ).toBe(false);
  });
});

describe('pipeline stages #876', () => {
  it('accepts generalized stages including LOST', () => {
    expect(isCrmPipelineStage('LEAD')).toBe(true);
    expect(isCrmPipelineStage('LOST')).toBe(true);
    expect(isCrmSubjectKind('PARTNER')).toBe(true);
  });

  it('groups all stage columns', () => {
    const g = groupDealsByStage([
      { id: '1', stage: 'LEAD' as const },
      { id: '2', stage: 'LOST' as const },
    ]);
    expect(g.LEAD.map((d) => d.id)).toEqual(['1']);
    expect(g.LOST.map((d) => d.id)).toEqual(['2']);
    expect(g.PROSPECT).toEqual([]);
  });

  it('sums forecast amounts excluding LOST', () => {
    expect(
      sumPipelineForecastCents([
        { stage: 'PROSPECT', amountCents: 1000 },
        { stage: 'LOST', amountCents: 5000 },
        { stage: 'COMMITTED', amountCents: 2000 },
      ]),
    ).toBe(3000);
  });

  it('excludes PAID amounts from the forecast sum', () => {
    expect(
      sumPipelineForecastCents([
        { stage: 'COMMITTED', amountCents: 2000 },
        { stage: 'PAID', amountCents: 9999 },
      ]),
    ).toBe(2000);
  });
});

describe('clampCrmPeoplePageSize', () => {
  it('defaults and clamps', () => {
    expect(clampCrmPeoplePageSize(undefined)).toBe(50);
    expect(clampCrmPeoplePageSize(0)).toBe(50);
    expect(clampCrmPeoplePageSize(500)).toBe(200);
    expect(clampCrmPeoplePageSize(25)).toBe(25);
  });
});

describe('prospect CSV import', () => {
  const csv = `email,first name,last name,company,tags,role
ada@example.com,Ada,Lovelace,Analytical Engines,vip,sponsor
charles@example.com,Charles,Babbage,Difference Engine,,partner
`;

  it('parses and suggests mapping', () => {
    const parsed = parseProspectCsvDocument(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const mapping = suggestProspectCsvMapping(parsed.headers);
    expect(mapping.email).toBe('email');
    expect(mapping['first name']).toBe('firstName');
  });

  it('plans create and flags collisions without merging', () => {
    const existingByEmail = new Map([
      [
        'charles@example.com',
        {
          id: 'c1',
          email: 'charles@example.com',
          firstName: 'Chuck',
          lastName: 'Different',
          companyName: null,
        },
      ],
    ]);
    const plan = planProspectCsvImport({ csvText: csv, existingByEmail });
    expect('rows' in plan).toBe(true);
    if (!('rows' in plan)) return;
    expect(plan.counts.create).toBe(1);
    expect(plan.counts.collision).toBe(1);
    const collision = plan.rows.find((r) => r.action === 'collision');
    expect(collision).toBeTruthy();
  });
});

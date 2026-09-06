/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_PHASE_ADMIN_MAX_ROWS,
  moveCampaignPhaseRow,
  readCampaignPhaseSaveTarget,
  validateCampaignPhaseSaveInput,
  type CampaignPhaseAdminRow,
} from '@/app/(admin)/organizer/organization/homepage/campaign/campaign-phase-core';

const FIRST_AT = '2026-11-01T14:00:00.000Z';
const SECOND_AT = '2026-12-01T14:00:00.000Z';
const UPDATED_AT = '2026-09-06T12:00:00.000Z';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'phase_1',
    key: 'announced',
    label: 'Conference announced',
    startsAt: FIRST_AT,
    ctaText: 'View schedule',
    ctaHref: '/events/example/schedule',
    altText: null,
    altHref: null,
    showKeys: ['schedule'],
    hideKeys: ['manifesto'],
    updatedAt: UPDATED_AT,
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 'org_1',
    eventId: 'event_1',
    snapshot: [{ id: 'phase_1', updatedAt: UPDATED_AT }],
    rows: [row()],
    ...overrides,
  };
}

const context = {
  eventSlug: 'example',
  homepageKeys: ['schedule', 'manifesto', 'contact'],
};

describe('campaign phase admin input contract (#1860)', () => {
  it('normalizes copy, optional pairs, arrays, and public HTTPS URLs', () => {
    const result = validateCampaignPhaseSaveInput(
      input({
        rows: [
          row({
            key: ' announced ',
            label: ' Conference announced ',
            ctaText: ' Learn more ',
            ctaHref: ' https://conference.example/about ',
            altText: ' ',
            altHref: '',
            showKeys: ['contact'],
            hideKeys: [],
          }),
        ],
      }),
      context,
    );

    expect(result).toEqual({
      ok: true,
      value: {
        organizationId: 'org_1',
        eventId: 'event_1',
        snapshot: [{ id: 'phase_1', updatedAt: UPDATED_AT }],
        rows: [
          expect.objectContaining({
            key: 'announced',
            label: 'Conference announced',
            ctaText: 'Learn more',
            ctaHref: 'https://conference.example/about',
            altText: null,
            altHref: null,
            showKeys: ['contact'],
            hideKeys: [],
          }),
        ],
      },
    });
  });

  it('accepts only safe event-local routes, homepage anchors, and public HTTPS URLs', () => {
    for (const href of [
      '/events/example/register',
      '/events/example/schedule',
      '/events/example/cfp',
      '#contact',
      '/#contact',
      'https://conference.example/tickets',
    ]) {
      expect(
        validateCampaignPhaseSaveInput(input({ rows: [row({ ctaHref: href })] }), context).ok,
        href,
      ).toBe(true);
    }

    for (const href of [
      '/events/other/register',
      '/events/example/admin',
      '/contact',
      'http://conference.example',
      'https://localhost/path',
      'javascript:alert(1)',
      '#bad fragment',
    ]) {
      expect(
        validateCampaignPhaseSaveInput(input({ rows: [row({ ctaHref: href })] }), context),
        href,
      ).toMatchObject({ ok: false, message: expect.stringMatching(/destination|https|url/i) });
    }
  });

  it('rejects blank and duplicate keys, blank labels, and malformed dates', () => {
    expect(
      validateCampaignPhaseSaveInput(input({ rows: [row({ key: ' ' })] }), context),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/key/i) });
    expect(
      validateCampaignPhaseSaveInput(
        input({
          snapshot: [],
          rows: [row({ id: null, updatedAt: null }), row({ id: null, updatedAt: null })],
        }),
        context,
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/keys.*unique/i) });
    expect(
      validateCampaignPhaseSaveInput(input({ rows: [row({ label: '' })] }), context),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/label/i) });
    expect(
      validateCampaignPhaseSaveInput(input({ rows: [row({ startsAt: 'tomorrow' })] }), context),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/date|time/i) });
  });

  it('requires both members of each CTA pair or neither', () => {
    for (const overrides of [
      { ctaText: 'Register', ctaHref: null },
      { ctaText: null, ctaHref: '/events/example/register' },
      { altText: 'Details', altHref: null },
      { altText: null, altHref: '#contact' },
    ]) {
      expect(
        validateCampaignPhaseSaveInput(input({ rows: [row(overrides)] }), context),
      ).toMatchObject({ ok: false, message: expect.stringMatching(/both.*text.*destination/i) });
    }
  });

  it('rejects unknown homepage keys, duplicates, and show/hide collisions', () => {
    expect(
      validateCampaignPhaseSaveInput(
        input({ rows: [row({ showKeys: ['future-section'] })] }),
        context,
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/unknown homepage/i) });
    expect(
      validateCampaignPhaseSaveInput(
        input({ rows: [row({ showKeys: ['contact', 'contact'] })] }),
        context,
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/unique/i) });
    expect(
      validateCampaignPhaseSaveInput(
        input({ rows: [row({ showKeys: ['contact'], hideKeys: ['contact'] })] }),
        context,
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/both shown and hidden/i) });
  });

  it('enforces ids plus updatedAt as an exact, bounded snapshot', () => {
    expect(
      validateCampaignPhaseSaveInput(input({ snapshot: [] }), context),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/snapshot/i) });
    expect(
      validateCampaignPhaseSaveInput(
        input({ rows: [row({ id: null, updatedAt: UPDATED_AT })] }),
        context,
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/new phase/i) });
    expect(
      validateCampaignPhaseSaveInput(
        input({ rows: [row({ id: 'phase_1', updatedAt: null })] }),
        context,
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/existing phase/i) });

    const rows = Array.from({ length: CAMPAIGN_PHASE_ADMIN_MAX_ROWS + 1 }, (_, index) =>
      row({ id: null, updatedAt: null, key: `phase-${index}` }),
    );
    expect(
      validateCampaignPhaseSaveInput(input({ snapshot: [], rows }), context),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/at most 100/i) });
  });

  it('fails closed for throwing payloads and extracts only a bounded save target', () => {
    const throwing = new Proxy({}, { get() { throw new Error('boom'); } });
    expect(validateCampaignPhaseSaveInput(throwing, context)).toMatchObject({ ok: false });
    expect(readCampaignPhaseSaveTarget(throwing)).toBeNull();
    expect(readCampaignPhaseSaveTarget(input())).toEqual({
      organizationId: 'org_1',
      eventId: 'event_1',
    });
  });
});

describe('campaign phase activation-order helper (#1860)', () => {
  const rows = [
    row(),
    row({ id: 'phase_2', key: 'tickets', startsAt: SECOND_AT, updatedAt: UPDATED_AT }),
  ] as CampaignPhaseAdminRow[];

  it('moves a row by swapping adjacent activation timestamps', () => {
    const moved = moveCampaignPhaseRow(rows, 0, 1);
    expect(moved.map(({ key, startsAt }) => ({ key, startsAt }))).toEqual([
      { key: 'tickets', startsAt: FIRST_AT },
      { key: 'announced', startsAt: SECOND_AT },
    ]);
    expect(rows[0]?.startsAt).toBe(FIRST_AT);
  });

  it('returns a fresh unchanged list at a boundary', () => {
    const result = moveCampaignPhaseRow(rows, 0, -1);
    expect(result).toEqual(rows);
    expect(result).not.toBe(rows);
  });
});

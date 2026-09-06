/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  HOMEPAGE_ADMIN_MAX_ROWS,
  moveHomepageRow,
  validateHomepageOrderSaveInput,
  type HomepageAdminRow,
} from '@/app/(admin)/organizer/organization/homepage/homepage-order-core';
import {
  HOMEPAGE_SECTION_TYPES,
  isHomepageSectionType,
} from '@/lib/homepage-sections';

const UPDATED_AT = '2026-09-06T12:00:00.000Z';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'section_1',
    key: 'hero',
    type: 'HERO',
    isVisible: true,
    updatedAt: UPDATED_AT,
    ...overrides,
  };
}

function validate(input: unknown) {
  return validateHomepageOrderSaveInput(
    input,
    isHomepageSectionType,
    HOMEPAGE_SECTION_TYPES,
  );
}

describe('homepage order admin input contract (#1866)', () => {
  it('accepts a complete valid payload and preserves row order', () => {
    const result = validate({
      organizationId: 'org_1',
      rows: [row(), row({ id: 'section_2', key: 'news', type: 'NEWS' })],
    });

    expect(result).toMatchObject({
      ok: true,
      value: { rows: [{ key: 'hero' }, { key: 'news' }] },
    });
  });

  it('rejects duplicate ids and duplicate keys', () => {
    expect(
      validate({
        organizationId: 'org_1',
        rows: [row(), row({ key: 'news', type: 'NEWS' })],
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/ids.*unique/i) });

    expect(
      validate({
        organizationId: 'org_1',
        rows: [row(), row({ id: 'section_2' })],
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/keys.*unique/i) });
  });

  it('rejects unknown types and malformed timestamps', () => {
    expect(
      validate({ organizationId: 'org_1', rows: [row({ type: 'NOT_A_SECTION' })] }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/unknown.*type/i) });
    expect(
      validate({ organizationId: 'org_1', rows: [row({ updatedAt: 'yesterday' })] }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/timestamp/i) });
  });

  it('rejects config and orderIndex fields so configuration cannot cross the action boundary', () => {
    expect(
      validate({ organizationId: 'org_1', rows: [row({ config: { title: 'Injected' } })] }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/invalid.*row/i) });
    expect(
      validate({ organizationId: 'org_1', rows: [row({ orderIndex: 99 })] }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/invalid.*row/i) });
  });

  it('accepts exactly the defensive cap and rejects one row beyond it', () => {
    const rows = Array.from({ length: HOMEPAGE_ADMIN_MAX_ROWS }, (_, index) =>
      row({ id: `section_${index}`, key: `section-${index}` }),
    );
    expect(validate({ organizationId: 'org_1', rows }).ok).toBe(true);
    expect(
      validate({
        organizationId: 'org_1',
        rows: [...rows, row({ id: 'overflow', key: 'overflow' })],
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/at most 100/i) });
  });
});

describe('homepage order keyboard-control state helper (#1866)', () => {
  const rows: HomepageAdminRow[] = [
    { ...row(), orderIndex: 0, config: { title: 'Hero' } } as HomepageAdminRow,
    {
      ...row({ id: 'section_2', key: 'news', type: 'NEWS' }),
      orderIndex: 1,
      config: null,
    } as HomepageAdminRow,
  ];

  it('moves a row and normalizes every orderIndex from array position', () => {
    const moved = moveHomepageRow(rows, 0, 1);
    expect(moved.map(({ key, orderIndex }) => ({ key, orderIndex }))).toEqual([
      { key: 'news', orderIndex: 0 },
      { key: 'hero', orderIndex: 1 },
    ]);
  });

  it('keeps the list unchanged at either boundary', () => {
    expect(moveHomepageRow(rows, 0, -1)).toEqual(rows);
    expect(moveHomepageRow(rows, rows.length - 1, 1)).toEqual(rows);
  });
});
